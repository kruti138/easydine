import crypto from 'crypto';
import { Router } from 'express';
import { getDb, withTransaction } from '../db/database.ts';
import { authenticate, requireRole, resolveTenantRestaurantId, type AuthedRequest } from '../middleware/auth.ts';
import { dispatchNotification } from '../services/notification.ts';
import { getIO } from '../services/socket.ts';

const router = Router();
router.use(authenticate, requireRole('WAITER', 'OWNER', 'MANAGER', 'SUPER_ADMIN'));

router.get('/overview', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const tables = await db
    .prepare(
      `SELECT t.*, f.name as floor_name, u.name as assigned_waiter_name
       FROM tables t
       LEFT JOIN floors f ON f.id = t.floor_id
       LEFT JOIN users u ON u.id = t.assigned_waiter_id
       WHERE t.restaurant_id = ?
       ORDER BY t.table_number ASC`
    )
    .all(restaurantId);

  const readyOrders = await Promise.all((await db
    .prepare(
      `SELECT o.*, t.table_number, t.label as table_label
       FROM orders o
       JOIN tables t ON t.id = o.table_id
       WHERE o.restaurant_id = ? AND o.status IN ('READY','PARTIALLY_READY')
       ORDER BY o.ready_at ASC, o.created_at ASC`
    )
    .all(restaurantId)).map(async (o: any) => ({
      ...o,
      items: await db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(o.id),
    })));

  const serviceRequests = await db
    .prepare(
      `SELECT sr.*, t.table_number, t.label as table_label,
              u_acc.name as accepted_by_name, u_asg.name as assigned_waiter_name
       FROM service_requests sr
       JOIN tables t ON t.id = sr.table_id
       LEFT JOIN users u_acc ON u_acc.id = sr.accepted_by_user_id
       LEFT JOIN users u_asg ON u_asg.id = sr.assigned_waiter_id
       WHERE sr.restaurant_id = ?
       ORDER BY CASE sr.status WHEN 'PENDING' THEN 0 WHEN 'ACCEPTED' THEN 1 WHEN 'IN_PROGRESS' THEN 2 ELSE 3 END, sr.created_at DESC
       LIMIT 40`
    )
    .all(restaurantId);

  const notifications = await db
    .prepare(
      `SELECT * FROM notifications
       WHERE restaurant_id = ? AND target_role IN ('WAITER','ALL')
       ORDER BY created_at DESC LIMIT 20`
    )
    .all(restaurantId);

  res.json({ tables, readyOrders, serviceRequests, notifications });
});

router.post('/orders/:orderId/serve', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const order = await db
    .prepare('SELECT * FROM orders WHERE id = ? AND restaurant_id = ?')
    .get(req.params.orderId, restaurantId) as
    | { id: string; status: string; table_id: string; table_session_id: string; order_number: string }
    | undefined;

  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }

  await withTransaction(async (txDb) => {
    await txDb.prepare("UPDATE orders SET status = 'SERVED', served_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
    await txDb.prepare("UPDATE order_items SET status = 'SERVED' WHERE order_id = ?").run(order.id);
    await txDb.prepare("UPDATE tables SET status = 'OCCUPIED' WHERE id = ?").run(order.table_id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id) VALUES (?, ?, ?, ?, 'SERVED', ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, order.status, req.user?.userId);
  });

  const updated = await db
    .prepare('SELECT o.*, t.table_number FROM orders o JOIN tables t ON t.id = o.table_id WHERE o.id = ?')
    .get(order.id) as any;
  updated.items = await db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);

  const io = getIO();
  if (io) {
    io.to(`restaurant:${restaurantId}:waiter`).emit('order:updated', updated);
    io.to(`restaurant:${restaurantId}:kitchen`).emit('order:updated', updated);
    io.to(`restaurant:${restaurantId}:owner`).emit('order:updated', updated);
    if (updated.customer_session_id) io.to(`customer:${updated.customer_session_id}`).emit('order:updated', updated);
  }

  await dispatchNotification({
    restaurantId,
    tableSessionId: order.table_session_id,
    type: 'ORDER_SERVED',
    title: `Order ${order.order_number} Served`,
    message: 'Enjoy your meal! Let us know anytime via Service Requests.',
  });

  res.json({ order: updated });
});

function getHydratedServiceRequest(requestId: string) {
  return getDb()
    .prepare(
      `SELECT sr.*, t.table_number, t.label as table_label,
              u_acc.name as accepted_by_name, u_asg.name as assigned_waiter_name
       FROM service_requests sr
       JOIN tables t ON t.id = sr.table_id
       LEFT JOIN users u_acc ON u_acc.id = sr.accepted_by_user_id
       LEFT JOIN users u_asg ON u_asg.id = sr.assigned_waiter_id
       WHERE sr.id = ?`
    )
    .get(requestId);
}

router.post('/requests/:requestId/accept', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const sr = await db
    .prepare('SELECT * FROM service_requests WHERE id = ? AND restaurant_id = ?')
    .get(req.params.requestId, restaurantId) as
    | { id: string; table_session_id: string; customer_session_id: string | null; status: string; accepted_by_user_id: string | null }
    | undefined;
  if (!sr) {
    res.status(404).json({ error: 'Service request not found' });
    return;
  }

  // Atomic single-waiter assignment: only PENDING requests can be accepted
  const result = await db
    .prepare(
      `UPDATE service_requests
       SET status = 'ACCEPTED', accepted_by_user_id = ?, assigned_waiter_id = ?, accepted_at = CURRENT_TIMESTAMP::text
       WHERE id = ? AND restaurant_id = ? AND status = 'PENDING'`
    )
    .run(req.user?.userId, req.user?.userId, sr.id, restaurantId);

  if (result.changes === 0) {
    res.status(409).json({ error: 'This request has already been accepted by another waiter' });
    return;
  }

  const updated = await getHydratedServiceRequest(sr.id);

  const io = getIO();
  if (io) {
    io.to(`restaurant:${restaurantId}:waiter`).emit('service:updated', updated);
    if (sr.customer_session_id) io.to(`customer:${sr.customer_session_id}`).emit('service:updated', updated);
  }
  res.json({ serviceRequest: updated });
});

router.post('/requests/:requestId/in-progress', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const sr = await db
    .prepare('SELECT * FROM service_requests WHERE id = ? AND restaurant_id = ?')
    .get(req.params.requestId, restaurantId) as
    | { id: string; table_session_id: string; customer_session_id: string | null; status: string; accepted_by_user_id: string | null }
    | undefined;
  if (!sr) {
    res.status(404).json({ error: 'Service request not found' });
    return;
  }

  if (sr.accepted_by_user_id && sr.accepted_by_user_id !== req.user?.userId && req.user?.role === 'WAITER') {
    res.status(403).json({ error: 'This request is assigned to another waiter' });
    return;
  }

  await db.prepare(
    `UPDATE service_requests
     SET status = 'IN_PROGRESS',
         accepted_by_user_id = COALESCE(accepted_by_user_id, ?),
         assigned_waiter_id = COALESCE(assigned_waiter_id, ?)
     WHERE id = ?`
  ).run(req.user?.userId, req.user?.userId, sr.id);

  const updated = await getHydratedServiceRequest(sr.id);
  const io = getIO();
  if (io) {
    io.to(`restaurant:${restaurantId}:waiter`).emit('service:updated', updated);
    if (sr.customer_session_id) io.to(`customer:${sr.customer_session_id}`).emit('service:updated', updated);
  }
  res.json({ serviceRequest: updated });
});

router.post('/requests/:requestId/complete', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const sr = await db
    .prepare('SELECT * FROM service_requests WHERE id = ? AND restaurant_id = ?')
    .get(req.params.requestId, restaurantId) as
    | { id: string; table_session_id: string; customer_session_id: string | null; accepted_by_user_id: string | null }
    | undefined;
  if (!sr) {
    res.status(404).json({ error: 'Service request not found' });
    return;
  }

  if (sr.accepted_by_user_id && sr.accepted_by_user_id !== req.user?.userId && req.user?.role === 'WAITER') {
    res.status(403).json({ error: 'Only the assigned waiter can complete this request' });
    return;
  }

  await db.prepare("UPDATE service_requests SET status = 'COMPLETED', completed_by_user_id = ?, completed_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(
    req.user?.userId,
    sr.id
  );
  const updated = await getHydratedServiceRequest(sr.id);

  const io = getIO();
  if (io) {
    io.to(`restaurant:${restaurantId}:waiter`).emit('service:updated', updated);
    if (sr.customer_session_id) io.to(`customer:${sr.customer_session_id}`).emit('service:updated', updated);
  }
  res.json({ serviceRequest: updated });
});

router.post('/requests/:requestId/status', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const nextStatus = req.body?.status as string;
  if (!['PENDING', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED'].includes(nextStatus)) {
    res.status(400).json({ error: 'Invalid request status' });
    return;
  }
  const db = getDb();
  const sr = await db
    .prepare('SELECT * FROM service_requests WHERE id = ? AND restaurant_id = ?')
    .get(req.params.requestId, restaurantId) as any;
  if (!sr) {
    res.status(404).json({ error: 'Service request not found' });
    return;
  }
  if (sr.accepted_by_user_id && sr.accepted_by_user_id !== req.user?.userId && req.user?.role === 'WAITER') {
    res.status(403).json({ error: 'This request is assigned to another waiter' });
    return;
  }
  if (nextStatus === 'PENDING') {
    await db.prepare(
      "UPDATE service_requests SET status = 'PENDING', accepted_by_user_id = NULL, assigned_waiter_id = NULL, accepted_at = NULL, completed_by_user_id = NULL, completed_at = NULL WHERE id = ?"
    ).run(sr.id);
  } else if (nextStatus === 'ACCEPTED') {
    await db.prepare(
      "UPDATE service_requests SET status = 'ACCEPTED', accepted_by_user_id = ?, assigned_waiter_id = ?, accepted_at = COALESCE(accepted_at, CURRENT_TIMESTAMP::text) WHERE id = ?"
    ).run(req.user?.userId, req.user?.userId, sr.id);
  } else if (nextStatus === 'IN_PROGRESS') {
    await db.prepare(
      "UPDATE service_requests SET status = 'IN_PROGRESS', accepted_by_user_id = COALESCE(accepted_by_user_id, ?), assigned_waiter_id = COALESCE(assigned_waiter_id, ?) WHERE id = ?"
    ).run(req.user?.userId, req.user?.userId, sr.id);
  } else {
    await db.prepare("UPDATE service_requests SET status = 'COMPLETED', completed_by_user_id = ?, completed_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(
      req.user?.userId,
      sr.id
    );
  }
  const updated = await getHydratedServiceRequest(sr.id);
  const io = getIO();
  if (io) {
    io.to(`restaurant:${restaurantId}:waiter`).emit('service:updated', updated);
    if (sr.customer_session_id) io.to(`customer:${sr.customer_session_id}`).emit('service:updated', updated);
  }
  res.json({ serviceRequest: updated });
});

router.post('/tables/:tableId/status', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const status = req.body?.status as string;
  const allowed = ['AVAILABLE', 'OCCUPIED', 'CLEANING'];
  if (!allowed.includes(status)) {
    res.status(400).json({ error: 'Invalid status transition' });
    return;
  }

  const db = getDb();
  const table = await db.prepare('SELECT id FROM tables WHERE id = ? AND restaurant_id = ?').get(req.params.tableId, restaurantId);
  if (!table) {
    res.status(404).json({ error: 'Table not found' });
    return;
  }

  await withTransaction(async (txDb) => {
    await txDb.prepare('UPDATE tables SET status = ? WHERE id = ? AND restaurant_id = ?')
      .run(status, req.params.tableId, restaurantId);
    if (status === 'AVAILABLE') {
      await txDb.prepare(`
        UPDATE table_sessions SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP::text
        WHERE table_id = ? AND restaurant_id = ? AND status = 'ACTIVE'
      `).run(req.params.tableId, restaurantId);
      await txDb.prepare(`
        UPDATE customer_sessions SET revoked_at = CURRENT_TIMESTAMP
        WHERE table_session_id IN (
          SELECT id FROM table_sessions
          WHERE restaurant_id = ? AND table_id = ? AND status = 'CLOSED'
        ) AND revoked_at IS NULL
      `).run(restaurantId, req.params.tableId);
    }
  });

  const updated = await db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.tableId);
  res.json({ table: updated });
});

export default router;

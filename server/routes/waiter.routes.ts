import { closeTableSessions, hasUnresolvedTableWork, lockTableSession } from '../services/table-operations.ts';
import { canTransitionOrder } from '../lib/operations.ts';
import crypto from 'crypto';
import { Router, type Response } from 'express';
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
       WHERE restaurant_id = ? AND (
         target_user_id = ? OR (target_user_id IS NULL AND target_role IN ('WAITER','ALL'))
       )
       ORDER BY created_at DESC LIMIT 20`
    )
    .all(restaurantId, req.user?.userId);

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

  const changed = await withTransaction(async (txDb) => {
    const current = await txDb.prepare('SELECT status FROM orders WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(order.id, restaurantId);
    if (!current || !canTransitionOrder(current.status, 'SERVED')) return false;

    await txDb.prepare("UPDATE orders SET status = 'SERVED', served_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
    await txDb.prepare("UPDATE order_items SET status = 'SERVED' WHERE order_id = ?").run(order.id);
    await txDb.prepare("UPDATE tables SET status = 'OCCUPIED' WHERE id = ? AND status NOT IN ('BILL_REQUESTED','CLEANING','INACTIVE')").run(order.table_id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id) VALUES (?, ?, ?, ?, 'SERVED', ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, current.status, req.user?.userId);
    return true;
  });
  if (!changed) {
    res.status(409).json({ error: 'Order status has changed. Refresh before trying again.' });
    return;
  }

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

const requestTransitions: Record<string, readonly string[]> = {
  PENDING: ['ACCEPTED'],
  ACCEPTED: ['PENDING'],
  IN_PROGRESS: ['ACCEPTED'],
  COMPLETED: ['ACCEPTED', 'IN_PROGRESS'],
};

async function changeServiceStatus(req: AuthedRequest, res: Response, status: string) {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const predecessors = requestTransitions[status];
  if (!Array.isArray(predecessors)) {
    res.status(400).json({ error: 'Invalid request status' });
    return;
  }
  const userId = req.user!.userId;
  const waiter = req.user!.role === 'WAITER';
  const row = await getDb().prepare(`
    UPDATE service_requests sr SET
      status = ?,
      accepted_by_user_id = CASE WHEN ? = 'PENDING' THEN NULL ELSE COALESCE(sr.accepted_by_user_id, ?) END,
      assigned_waiter_id = CASE WHEN ? = 'PENDING' THEN NULL ELSE COALESCE(sr.assigned_waiter_id, ?) END,
      accepted_at = CASE WHEN ? = 'PENDING' THEN NULL ELSE COALESCE(sr.accepted_at, CURRENT_TIMESTAMP::text) END,
      completed_by_user_id = CASE WHEN ? = 'COMPLETED' THEN ? ELSE sr.completed_by_user_id END,
      completed_at = CASE WHEN ? = 'COMPLETED' THEN CURRENT_TIMESTAMP::text ELSE sr.completed_at END
    WHERE sr.id = ? AND sr.restaurant_id = ? AND sr.status = ANY(?::text[])
      AND (NOT ?::boolean OR (
        (sr.accepted_by_user_id IS NULL OR sr.accepted_by_user_id = ?)
        AND sr.type <> 'REQUEST_BILL'
        AND (sr.accepted_by_user_id = ? OR NOT EXISTS (
          SELECT 1 FROM tables t JOIN users u ON u.id = t.assigned_waiter_id AND u.restaurant_id = t.restaurant_id
          WHERE t.id = sr.table_id AND t.restaurant_id = sr.restaurant_id AND u.is_active = 1
            AND u.role = 'WAITER' AND u.id <> ?
        ))
      ))
    RETURNING id, customer_session_id
  `).get(status, status, userId, status, userId, status, status, userId, status,
    req.params.requestId, restaurantId, predecessors, waiter, userId, userId, userId);
  if (!row) {
    const current = await getDb().prepare('SELECT accepted_by_user_id FROM service_requests WHERE id = ? AND restaurant_id = ?')
      .get(req.params.requestId, restaurantId);
    if (waiter && status !== 'ACCEPTED' && current?.accepted_by_user_id && current.accepted_by_user_id !== userId) {
      res.status(403).json({ error: 'This request belongs to another waiter' });
      return;
    }
    res.status(409).json({ error: 'This request has changed or is assigned to another staff member' });
    return;
  }
  const updated = await getHydratedServiceRequest(row.id);
  const io = getIO();
  if (io) {
    io.to(`restaurant:${restaurantId}:waiter`).emit('service:updated', updated);
    if (row.customer_session_id) io.to(`customer:${row.customer_session_id}`).emit('service:updated', updated);
  }
  res.json({ serviceRequest: updated });
}

router.post('/requests/:requestId/accept', (req, res) => changeServiceStatus(req, res, 'ACCEPTED'));
router.post('/requests/:requestId/in-progress', (req, res) => changeServiceStatus(req, res, 'IN_PROGRESS'));
router.post('/requests/:requestId/complete', (req, res) => changeServiceStatus(req, res, 'COMPLETED'));
router.post('/requests/:requestId/status', (req, res) => changeServiceStatus(req, res, req.body?.status));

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

  const reset = await withTransaction(async (txDb) => {
    await lockTableSession(txDb, restaurantId, req.params.tableId);
    if (status === 'AVAILABLE') {
      if (await hasUnresolvedTableWork(txDb, restaurantId, req.params.tableId)) return false;
      await closeTableSessions(txDb, restaurantId, req.params.tableId);
    }
    const changes = await txDb.prepare(`
      UPDATE tables SET status = ? WHERE id = ? AND restaurant_id = ?
        AND status <> 'INACTIVE'
        AND (? = 'AVAILABLE' OR status NOT IN ('BILL_REQUESTED','CLEANING'))
    `).run(status, req.params.tableId, restaurantId, status);
    return changes.changes === 1;
  });
  if (!reset) {
    res.status(409).json({ error: 'The table has unresolved orders, payments or service requests, or its state cannot be changed' });
    return;
  }

  const updated = await db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.tableId);
  res.json({ table: updated });
});

export default router;

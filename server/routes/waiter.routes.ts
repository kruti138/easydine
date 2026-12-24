import { updatePaidFloor } from '../services/session-billing.ts';
import { closeTableSessions, tableWork, tableWorkSql, tableWorkMessage, lockTableSession } from '../services/table-operations.ts';
import { canTransitionOrder } from '../lib/operations.ts';
import crypto from 'crypto';
import { Router, type Response } from 'express';
import { getDb, withTransaction } from '../db/database.ts';
import { recordAuditLog, authenticate, requireRole, resolveTenantRestaurantId, type AuthedRequest } from '../middleware/auth.ts';
import { dispatchNotification } from '../services/notification.ts';
import { getIO, publishTableChange } from '../services/socket.ts';

const router = Router();
router.use(authenticate, requireRole('WAITER', 'OWNER', 'MANAGER', 'SUPER_ADMIN'));

const floorSql = `SELECT t.id, t.status, t.table_number, t.label, t.capacity,
          CASE WHEN t.status NOT IN ('AVAILABLE','INACTIVE') THEN
            (SELECT row_to_json(summary) FROM (${tableWorkSql}) summary) END AS blockers,
          (SELECT ts.id FROM table_sessions ts WHERE ts.restaurant_id=t.restaurant_id AND ts.table_id=t.id
             AND ts.status IN ('ACTIVE','EXPIRED') ORDER BY ts.started_at DESC, ts.id DESC LIMIT 1) AS visit_id, f.name as floor_name, u.name as assigned_waiter_name
        FROM tables t
        LEFT JOIN floors f ON f.id = t.floor_id
        LEFT JOIN users u ON u.id = t.assigned_waiter_id
        WHERE t.restaurant_id = ?
        ORDER BY t.table_number ASC`;

function floorCard({ blockers, ...table }: Record<string,any>) {
  return { ...table, releaseReason: blockers ? tableWorkMessage(blockers) : '' };
}

router.get('/tables', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  res.json({ tables: (await getDb().prepare(floorSql).all(restaurantId)).map(floorCard) });
});

router.get('/overview', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  // Independent aggregates share one RLS snapshot without a cross product.
  const overview = await db.prepare(`
    SELECT
      COALESCE((SELECT json_agg(rows) FROM (
        ${floorSql}
      ) rows), '[]') AS "tables",
      COALESCE((SELECT json_agg(rows) FROM (
        SELECT o.*, t.table_number, t.label as table_label,
               COALESCE((SELECT json_agg(i) FROM order_items i
                         WHERE i.order_id = o.id AND i.restaurant_id = o.restaurant_id), '[]') AS items
        FROM orders o
        JOIN tables t ON t.id = o.table_id AND t.restaurant_id = o.restaurant_id
        WHERE o.restaurant_id = ? AND o.status IN ('READY','PARTIALLY_READY')
        ORDER BY o.ready_at ASC, o.created_at ASC
      ) rows), '[]') AS "readyOrders",
      COALESCE((SELECT json_agg(rows) FROM (
        SELECT sr.*, t.table_number, t.label as table_label,
               u_acc.name as accepted_by_name, u_asg.name as assigned_waiter_name
        FROM service_requests sr
        JOIN tables t ON t.id = sr.table_id
        LEFT JOIN users u_acc ON u_acc.id = sr.accepted_by_user_id
        LEFT JOIN users u_asg ON u_asg.id = sr.assigned_waiter_id
        WHERE sr.restaurant_id = ?
        ORDER BY CASE sr.status WHEN 'PENDING' THEN 0 WHEN 'ACCEPTED' THEN 1 WHEN 'IN_PROGRESS' THEN 2 ELSE 3 END, sr.created_at DESC
        LIMIT 40
      ) rows), '[]') AS "serviceRequests",
      COALESCE((SELECT json_agg(rows) FROM (
        SELECT * FROM notifications
        WHERE restaurant_id = ? AND (
          target_user_id = ? OR (target_user_id IS NULL AND target_role IN ('WAITER','ALL'))
        )
        ORDER BY created_at DESC LIMIT 20
      ) rows), '[]') AS "notifications"
  `).get(restaurantId, restaurantId, restaurantId, restaurantId, req.user?.userId);
  res.json({ ...overview, tables: overview?.tables.map(floorCard) ?? [] });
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
    await lockTableSession(txDb, restaurantId, order.table_id);
    const current = await txDb.prepare('SELECT status FROM orders WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(order.id, restaurantId);
    if (!current || !canTransitionOrder(current.status, 'SERVED')) return false;

    await txDb.prepare("UPDATE orders SET status = 'SERVED', served_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
    await txDb.prepare("UPDATE order_items SET status = 'SERVED' WHERE order_id = ?").run(order.id);
    const paid = await txDb.prepare("SELECT id FROM bills WHERE restaurant_id=? AND table_session_id=? AND status='PAID' LIMIT 1")
      .get(restaurantId, order.table_session_id);
    if (paid) await updatePaidFloor(txDb, restaurantId, order.table_id, order.table_session_id);
    else await txDb.prepare("UPDATE tables SET status = 'OCCUPIED' WHERE id = ? AND status NOT IN ('BILL_REQUESTED','CLEANING','INACTIVE')").run(order.table_id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id) VALUES (?, ?, ?, ?, 'SERVED', ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, current.status, req.user?.userId);
    return true;
  });
  if (!changed) {
    res.status(409).json({ error: 'Order status has changed. Refresh before trying again.' });
    return;
  }

  const updated = await db.prepare(`
    SELECT o.*, t.table_number,
      COALESCE((SELECT json_agg(i)
        FROM order_items i WHERE i.order_id = o.id AND i.restaurant_id = o.restaurant_id), '[]'::json) AS items
    FROM orders o
    JOIN tables t ON t.id = o.table_id AND t.restaurant_id = o.restaurant_id
    WHERE o.id = ? AND o.restaurant_id = ?
  `).get(order.id, restaurantId) as any;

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
    WITH changed AS (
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
      RETURNING sr.*
    )
    SELECT changed.*, t.table_number, t.label AS table_label,
           u_acc.name AS accepted_by_name, u_asg.name AS assigned_waiter_name
    FROM changed
    JOIN tables t ON t.id = changed.table_id AND t.restaurant_id = changed.restaurant_id
    LEFT JOIN users u_acc ON u_acc.id = changed.accepted_by_user_id
    LEFT JOIN users u_asg ON u_asg.id = changed.assigned_waiter_id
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
  const io = getIO();
  if (io) {
    io.to(`restaurant:${restaurantId}:waiter`).emit('service:updated', row);
    if (row.customer_session_id) io.to(`customer:${row.customer_session_id}`).emit('service:updated', row);
  }
  res.json({ serviceRequest: row });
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

  const tableId = String(req.params.tableId);
  const result = await withTransaction(async tx => {
    await lockTableSession(tx, restaurantId, tableId);
    const table = await tx.prepare(`
      SELECT t.id, t.status, (SELECT ts.id FROM table_sessions ts
        WHERE ts.table_id=t.id AND ts.restaurant_id=t.restaurant_id AND ts.status IN ('ACTIVE','EXPIRED')
        ORDER BY ts.started_at DESC, ts.id DESC LIMIT 1) AS visit_id
      FROM tables t WHERE t.id=? AND t.restaurant_id=? FOR UPDATE
    `).get(tableId, restaurantId);
    if (!table) return { code:'TABLE_NOT_FOUND', error:'Table not found' };
    if (status === 'OCCUPIED') {
      if (table.status !== 'AVAILABLE') return { code:'INVALID_TABLE_STATE', error:'Only available tables can be occupied.' };
      const work = await tableWork(tx, restaurantId, tableId);
      if (work.message) return { code:'TABLE_HAS_UNRESOLVED_ITEMS', error:work.message, details:work.details };
      const sessionId = `ts_${crypto.randomBytes(12).toString('hex')}`;
      await tx.prepare(`
        INSERT INTO table_sessions
          (id, restaurant_id, table_id, session_token_hash, status, guest_count, expires_at, last_activity_at)
        VALUES (?, ?, ?, ?, 'ACTIVE', 2, CURRENT_TIMESTAMP + INTERVAL '12 hours', CURRENT_TIMESTAMP)
      `).run(sessionId, restaurantId, tableId, crypto.randomBytes(32).toString('hex'));
      const updated = await tx.prepare('UPDATE tables SET status=? WHERE id=? AND restaurant_id=? RETURNING id,status')
        .get(status, tableId, restaurantId);
      await recordAuditLog({ restaurantId, userId:req.user?.userId, action:'TABLE_STATUS_CHANGED',
        resource:'table', resourceId:tableId, details:{ from:table.status, to:status, tableSessionId:sessionId } }, tx);
      return { table:updated, visitId:sessionId, revoked:[] };
    }
    if (table.status === 'AVAILABLE' && status === 'AVAILABLE' && !table.visit_id) return { table };
    if (req.body.visitId !== undefined && req.body.visitId !== table.visit_id) {
      return { code:'VISIT_CHANGED', error:'This table has a different visit. Check the refreshed table.' };
    }
    const validStates = ['AVAILABLE','OCCUPIED','ORDERING','PREPARING','READY','BILL_REQUESTED','CLEANING'];
    if (!validStates.includes(table.status) || (status !== 'AVAILABLE' && ['BILL_REQUESTED','CLEANING'].includes(table.status))) {
      return { code:'INVALID_TABLE_STATE', error:'This table cannot change state right now.' };
    }
    if (status === 'AVAILABLE') {
      const work = await tableWork(tx, restaurantId, tableId);
      if (work.message) return { code:'TABLE_HAS_UNRESOLVED_ITEMS', error:work.message, details:work.details };
    }
    const updated = await tx.prepare('UPDATE tables SET status=? WHERE id=? AND restaurant_id=? RETURNING id,status')
      .get(status, tableId, restaurantId);
    if (!updated) throw new Error('Table update failed');
    const revoked = status === 'AVAILABLE' ? await closeTableSessions(tx, restaurantId, tableId) : [];
    await recordAuditLog({ restaurantId, userId:req.user?.userId, action:'TABLE_STATUS_CHANGED',
      resource:'table', resourceId:tableId, details:{ from:table.status, to:status } }, tx);
    return { table:updated, revoked };
  });
  if (result.code) {
    res.status(result.code === 'TABLE_NOT_FOUND' ? 404 : 409).json({ success:false, ...result });
    return;
  }
  if (result.revoked) publishTableChange(restaurantId, tableId, result.revoked);
  res.json({ table:result.table, visitId:result.visitId });
});

export default router;

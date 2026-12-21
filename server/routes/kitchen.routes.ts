import { lockTableSession } from '../services/table-operations.ts';
import { canTransitionOrder } from '../lib/operations.ts';
import crypto from 'crypto';
import { Router } from 'express';
import { getDb, withTransaction } from '../db/database.ts';
import { authenticate, requireRole, resolveTenantRestaurantId, type AuthedRequest } from '../middleware/auth.ts';
import { dispatchNotification } from '../services/notification.ts';
import { getIO } from '../services/socket.ts';

const router = Router();
router.use(authenticate, requireRole('KITCHEN_STAFF', 'OWNER', 'MANAGER', 'SUPER_ADMIN'));

router.get('/queue', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;

  const stationId = (req.query.stationId as string | undefined) || '';
  const db = getDb();

  const stations = await db
    .prepare('SELECT * FROM kitchen_stations WHERE restaurant_id = ? AND is_active = 1 ORDER BY sort_order ASC')
    .all(restaurantId);

  const orders = await db.prepare(`
    SELECT o.*, t.table_number, t.label as table_label,
      COALESCE((SELECT json_agg(item_rows) FROM (
        SELECT oi.*, ks.name AS station_name, ks.code AS station_code
        FROM order_items oi
        LEFT JOIN kitchen_stations ks ON ks.id = oi.kitchen_station_id AND ks.restaurant_id = oi.restaurant_id
        WHERE oi.order_id = o.id AND oi.restaurant_id = o.restaurant_id
          ${stationId ? 'AND oi.kitchen_station_id = ?' : ''}
      ) item_rows), '[]'::json) AS items
    FROM orders o
    JOIN tables t ON t.id = o.table_id
    WHERE o.restaurant_id = ? AND o.status IN ('PENDING','ACCEPTED','PREPARING','PARTIALLY_READY','READY')
      ${stationId ? 'AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.restaurant_id = o.restaurant_id AND oi.kitchen_station_id = ?)' : ''}
    ORDER BY o.created_at ASC
  `).all(...(stationId ? [stationId, restaurantId, stationId] : [restaurantId]));

  const completed = req.query.includeCompleted === 'false' ? [] : await db
    .prepare(
      `SELECT o.*, t.table_number
       FROM orders o
       JOIN tables t ON t.id = o.table_id
       WHERE o.restaurant_id = ? AND o.status IN ('SERVED','COMPLETED','REJECTED')
       ORDER BY o.created_at DESC LIMIT 15`
    )
    .all(restaurantId);

  res.json({ stations, orders, completed });
});

async function broadcastOrderUpdate(restaurantId: string, orderId: string): Promise<Record<string, unknown>> {
  const db = getDb();
  const order = await db
    .prepare(`
      SELECT o.*, t.table_number,
        COALESCE((
          SELECT json_agg(item_rows) FROM (
            SELECT oi.*, ks.name AS station_name, ks.code AS station_code
            FROM order_items oi
            LEFT JOIN kitchen_stations ks ON ks.id = oi.kitchen_station_id AND ks.restaurant_id = oi.restaurant_id
            WHERE oi.order_id = o.id AND oi.restaurant_id = o.restaurant_id
          ) item_rows
        ), '[]'::json) AS items
      FROM orders o
      JOIN tables t ON t.id = o.table_id AND t.restaurant_id = o.restaurant_id
      WHERE o.id = ? AND o.restaurant_id = ?
    `)
    .get(orderId, restaurantId) as any;
  const full = order;

  const io = getIO();
  if (io && order) {
    io.to(`restaurant:${restaurantId}:kitchen`).emit('order:updated', full);
    io.to(`restaurant:${restaurantId}:waiter`).emit('order:updated', full);
    io.to(`restaurant:${restaurantId}:owner`).emit('order:updated', full);
    if (order.customer_session_id) io.to(`customer:${order.customer_session_id}`).emit('order:updated', full);
  }
  return full;
}

router.post('/orders/:orderId/accept', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const order = await db
    .prepare('SELECT * FROM orders WHERE id = ? AND restaurant_id = ?')
    .get(req.params.orderId, restaurantId) as { id: string; status: string; table_id: string; table_session_id: string; order_number: string } | undefined;

  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }

  const changed = await withTransaction(async (txDb) => {
    const current = await txDb.prepare('SELECT status FROM orders WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(order.id, restaurantId);
    if (!current || !canTransitionOrder(current.status, 'ACCEPTED')) return false;

    await txDb.prepare("UPDATE orders SET status = 'ACCEPTED', accepted_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id) VALUES (?, ?, ?, ?, 'ACCEPTED', ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, current.status, req.user?.userId);
    await txDb.prepare("UPDATE kitchen_tickets SET status = 'ACCEPTED' WHERE order_id = ? AND restaurant_id = ?")
      .run(order.id, restaurantId);
    return true;
  });
  if (!changed) {
    res.status(409).json({ error: 'Order status has changed. Refresh before trying again.' });
    return;
  }

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  await dispatchNotification({
    restaurantId,
    tableSessionId: order.table_session_id,
    type: 'ORDER_ACCEPTED',
    dedupKey: order.id,
    title: `Order ${order.order_number} Accepted`,
    message: 'Kitchen has accepted your order and queued it for preparation.',
  });

  res.json({ order: full });
});

router.post('/orders/:orderId/reject', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const reason = ((req.body?.reason as string) || 'Item temporarily out of stock').trim();
  const db = getDb();

  const order = await db
    .prepare('SELECT * FROM orders WHERE id = ? AND restaurant_id = ?')
    .get(req.params.orderId, restaurantId) as { id: string; status: string; table_id: string; table_session_id: string; order_number: string } | undefined;

  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }

  const changed = await withTransaction(async (txDb) => {
    await lockTableSession(txDb, restaurantId, order.table_id);
    const table = await txDb.prepare('SELECT status FROM tables WHERE id = ? AND restaurant_id = ?').get(order.table_id, restaurantId);
    if (!table || ['BILL_REQUESTED','CLEANING','INACTIVE'].includes(table.status)) return false;
    const current = await txDb.prepare('SELECT status FROM orders WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(order.id, restaurantId);
    if (!current || !canTransitionOrder(current.status, 'REJECTED')) return false;

    await txDb
      .prepare("UPDATE orders SET status = 'REJECTED', rejection_reason = ? WHERE id = ?")
      .run(reason, order.id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id, note) VALUES (?, ?, ?, ?, 'REJECTED', ?, ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, current.status, req.user?.userId, reason);
    await txDb.prepare(`
      UPDATE order_inventory_reservations SET status = 'RELEASED'
      WHERE restaurant_id = ? AND order_id = ? AND status = 'RESERVED'
    `).run(restaurantId, order.id);
    await txDb.prepare("UPDATE kitchen_tickets SET status = 'REJECTED' WHERE order_id = ? AND restaurant_id = ?")
      .run(order.id, restaurantId);
    return true;
  });
  if (!changed) {
    res.status(409).json({ error: 'Order status has changed. Refresh before trying again.' });
    return;
  }

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  await dispatchNotification({
    restaurantId,
    tableSessionId: order.table_session_id,
    type: 'ORDER_REJECTED',
    dedupKey: order.id,
    title: `Order ${order.order_number} Cancelled`,
    message: reason,
  });

  res.json({ order: full });
});

router.post('/orders/:orderId/start-prep', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const order = await db
    .prepare('SELECT * FROM orders WHERE id = ? AND restaurant_id = ?')
    .get(req.params.orderId, restaurantId) as { id: string; status: string; table_id: string; table_session_id: string; order_number: string } | undefined;
  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }

  const changed = await withTransaction(async (txDb) => {
    const current = await txDb.prepare('SELECT status FROM orders WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(order.id, restaurantId);
    if (!current || !canTransitionOrder(current.status, 'PREPARING')) return false;

    await txDb.prepare("UPDATE orders SET status = 'PREPARING', preparing_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
    await txDb.prepare("UPDATE order_items SET status = 'PREPARING' WHERE order_id = ? AND status = 'PENDING'").run(order.id);
    await txDb.prepare("UPDATE tables SET status = 'PREPARING' WHERE id = ? AND status NOT IN ('BILL_REQUESTED','CLEANING','INACTIVE')").run(order.table_id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id) VALUES (?, ?, ?, ?, 'PREPARING', ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, current.status, req.user?.userId);
    await txDb.prepare("UPDATE kitchen_tickets SET status = 'PREPARING' WHERE order_id = ? AND restaurant_id = ?")
      .run(order.id, restaurantId);
    return true;
  });
  if (!changed) {
    res.status(409).json({ error: 'Order status has changed. Refresh before trying again.' });
    return;
  }

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  await dispatchNotification({
    restaurantId,
    tableSessionId: order.table_session_id,
    type: 'ORDER_PREPARING',
    dedupKey: order.id,
    title: `Cooking ${order.order_number}`,
    message: 'Our chefs have fired up your order!',
  });

  res.json({ order: full });
});

router.post('/items/:itemId/ready', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const item = await db
    .prepare('SELECT * FROM order_items WHERE id = ? AND restaurant_id = ?')
    .get(req.params.itemId, restaurantId) as { id: string; order_id: string; item_name: string } | undefined;
  if (!item) {
    res.status(404).json({ error: 'Order item not found' });
    return;
  }

  const order = await db
    .prepare('SELECT * FROM orders WHERE id = ?')
    .get(item.order_id) as { id: string; table_id: string; table_session_id: string; order_number: string; status: string };

  const changed = await withTransaction(async (txDb) => {
    const current = await txDb.prepare('SELECT status FROM orders WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(order.id, restaurantId);
    if (!current || !canTransitionOrder(current.status, 'READY')) return false;
    const changedItem = await txDb.prepare("UPDATE order_items SET status = 'READY', prepared_at = CURRENT_TIMESTAMP::text WHERE id = ? AND status IN ('PENDING','PREPARING')").run(item.id);
    if (!changedItem.changes) return false;
    const remaining = await txDb
      .prepare("SELECT COUNT(*) as cnt FROM order_items WHERE order_id = ? AND status NOT IN ('READY','SERVED')")
      .get(order.id) as { cnt: number };

    if (Number(remaining.cnt) === 0) {
      await txDb.prepare("UPDATE orders SET status = 'READY', ready_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
      await txDb.prepare("UPDATE tables SET status = 'READY' WHERE id = ? AND status NOT IN ('BILL_REQUESTED','CLEANING','INACTIVE')").run(order.table_id);
    } else {
      await txDb.prepare("UPDATE orders SET status = 'PARTIALLY_READY' WHERE id = ?").run(order.id);
    }
    const next = Number(remaining.cnt) === 0 ? 'READY' : 'PARTIALLY_READY';
    if (next !== current.status) {
      await txDb.prepare(`
        INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run('osh_' + crypto.randomBytes(8).toString('hex'), order.id, restaurantId, current.status, next, req.user?.userId);
    }
    await txDb.prepare('UPDATE kitchen_tickets SET status = ? WHERE order_id = ? AND restaurant_id = ?')
      .run(next, order.id, restaurantId);
    return true;
  });
  if (!changed) {
    res.status(409).json({ error: 'This kitchen item cannot be marked ready in its current state' });
    return;
  }

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  if ((full as any).status === 'READY') {
    await dispatchNotification({
      restaurantId,
      targetRole: 'WAITER',
      tableSessionId: order.table_session_id,
      type: 'ORDER_READY',
      dedupKey: order.id,
      title: `Order ${order.order_number} Ready!`,
      message: `Table ${(full as any).table_number} is ready for pickup at the pass.`,
    });
  }

  res.json({ order: full });
});

router.post('/orders/:orderId/ready', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const order = await db
    .prepare('SELECT * FROM orders WHERE id = ? AND restaurant_id = ?')
    .get(req.params.orderId, restaurantId) as { id: string; status: string; table_id: string; table_session_id: string; order_number: string } | undefined;
  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }

  const changed = await withTransaction(async (txDb) => {
    const current = await txDb.prepare('SELECT status FROM orders WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(order.id, restaurantId);
    if (!current || !canTransitionOrder(current.status, 'READY')) return false;

    await txDb.prepare("UPDATE orders SET status = 'READY', ready_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
    await txDb.prepare("UPDATE order_items SET status = 'READY', prepared_at = CURRENT_TIMESTAMP::text WHERE order_id = ? AND status NOT IN ('READY','SERVED')").run(order.id);
    await txDb.prepare("UPDATE tables SET status = 'READY' WHERE id = ? AND status NOT IN ('BILL_REQUESTED','CLEANING','INACTIVE')").run(order.table_id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id) VALUES (?, ?, ?, ?, 'READY', ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, current.status, req.user?.userId);
    await txDb.prepare("UPDATE kitchen_tickets SET status = 'READY' WHERE order_id = ? AND restaurant_id = ?")
      .run(order.id, restaurantId);
    return true;
  });
  if (!changed) {
    res.status(409).json({ error: 'Order status has changed. Refresh before trying again.' });
    return;
  }

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  await dispatchNotification({
    restaurantId,
    targetRole: 'WAITER',
    tableSessionId: order.table_session_id,
    type: 'ORDER_READY',
    dedupKey: order.id,
    title: `Order ${order.order_number} Ready to Serve!`,
    message: `Table ${(full as any).table_number} dishes are plated and ready.`,
  });

  res.json({ order: full });
});

export default router;

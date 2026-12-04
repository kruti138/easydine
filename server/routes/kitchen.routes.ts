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

  const orders = await Promise.all((await db
    .prepare(
      `SELECT o.*, t.table_number, t.label as table_label
       FROM orders o
       JOIN tables t ON t.id = o.table_id
       WHERE o.restaurant_id = ? AND o.status IN ('PENDING','ACCEPTED','PREPARING','PARTIALLY_READY','READY')
       ORDER BY o.created_at ASC`
    )
    .all(restaurantId)).map(async (o: any) => {
      let items = await db
        .prepare(
          `SELECT oi.*, ks.name as station_name, ks.code as station_code
           FROM order_items oi
           LEFT JOIN kitchen_stations ks ON ks.id = oi.kitchen_station_id
           WHERE oi.order_id = ?`
        )
        .all(o.id) as any[];
      if (stationId) {
        items = items.filter((i) => i.kitchen_station_id === stationId);
      }
      return { ...o, items };
    }));
  const filteredOrders = orders.filter((o: any) => !stationId || o.items.length > 0);

  const completed = await db
    .prepare(
      `SELECT o.*, t.table_number
       FROM orders o
       JOIN tables t ON t.id = o.table_id
       WHERE o.restaurant_id = ? AND o.status IN ('SERVED','COMPLETED','REJECTED')
       ORDER BY o.created_at DESC LIMIT 15`
    )
    .all(restaurantId);

  res.json({ stations, orders: filteredOrders, completed });
});

async function broadcastOrderUpdate(restaurantId: string, orderId: string): Promise<Record<string, unknown>> {
  const db = getDb();
  const order = await db
    .prepare('SELECT o.*, t.table_number FROM orders o JOIN tables t ON t.id = o.table_id WHERE o.id = ? AND o.restaurant_id = ?')
    .get(orderId, restaurantId) as any;
  const items = await db
    .prepare(
      `SELECT oi.*, ks.name as station_name, ks.code as station_code
       FROM order_items oi LEFT JOIN kitchen_stations ks ON ks.id = oi.kitchen_station_id WHERE oi.order_id = ?`
    )
    .all(orderId);
  const full = { ...order, items };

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

  await withTransaction(async (txDb) => {
    await txDb.prepare("UPDATE orders SET status = 'ACCEPTED', accepted_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id) VALUES (?, ?, ?, ?, 'ACCEPTED', ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, order.status, req.user?.userId);
  });

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  await dispatchNotification({
    restaurantId,
    tableSessionId: order.table_session_id,
    type: 'ORDER_ACCEPTED',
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
    .get(req.params.orderId, restaurantId) as { id: string; status: string; table_session_id: string; order_number: string } | undefined;

  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }

  await withTransaction(async (txDb) => {
    await txDb
      .prepare("UPDATE orders SET status = 'REJECTED', rejection_reason = ? WHERE id = ?")
      .run(reason, order.id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id, note) VALUES (?, ?, ?, ?, 'REJECTED', ?, ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, order.status, req.user?.userId, reason);
  });

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  await dispatchNotification({
    restaurantId,
    tableSessionId: order.table_session_id,
    type: 'ORDER_REJECTED',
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

  await withTransaction(async (txDb) => {
    await txDb.prepare("UPDATE orders SET status = 'PREPARING', preparing_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
    await txDb.prepare("UPDATE order_items SET status = 'PREPARING' WHERE order_id = ? AND status = 'PENDING'").run(order.id);
    await txDb.prepare("UPDATE tables SET status = 'PREPARING' WHERE id = ?").run(order.table_id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id) VALUES (?, ?, ?, ?, 'PREPARING', ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, order.status, req.user?.userId);
  });

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  await dispatchNotification({
    restaurantId,
    tableSessionId: order.table_session_id,
    type: 'ORDER_PREPARING',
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

  await withTransaction(async (txDb) => {
    await txDb.prepare("UPDATE order_items SET status = 'READY', prepared_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(item.id);
    const remaining = await txDb
      .prepare("SELECT COUNT(*) as cnt FROM order_items WHERE order_id = ? AND status NOT IN ('READY','SERVED')")
      .get(order.id) as { cnt: number };

    if (remaining.cnt === 0) {
      await txDb.prepare("UPDATE orders SET status = 'READY', ready_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
      await txDb.prepare("UPDATE tables SET status = 'READY' WHERE id = ?").run(order.table_id);
    } else {
      await txDb.prepare("UPDATE orders SET status = 'PARTIALLY_READY' WHERE id = ?").run(order.id);
    }
  });

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  if ((full as any).status === 'READY') {
    await dispatchNotification({
      restaurantId,
      targetRole: 'WAITER',
      tableSessionId: order.table_session_id,
      type: 'ORDER_READY',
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

  await withTransaction(async (txDb) => {
    await txDb.prepare("UPDATE orders SET status = 'READY', ready_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(order.id);
    await txDb.prepare("UPDATE order_items SET status = 'READY', prepared_at = CURRENT_TIMESTAMP::text WHERE order_id = ?").run(order.id);
    await txDb.prepare("UPDATE tables SET status = 'READY' WHERE id = ?").run(order.table_id);
    await txDb
      .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, changed_by_user_id) VALUES (?, ?, ?, ?, 'READY', ?)")
      .run(`osh_${crypto.randomBytes(5).toString('hex')}`, order.id, restaurantId, order.status, req.user?.userId);
  });

  const full = await broadcastOrderUpdate(restaurantId, order.id);
  await dispatchNotification({
    restaurantId,
    targetRole: 'WAITER',
    tableSessionId: order.table_session_id,
    type: 'ORDER_READY',
    title: `Order ${order.order_number} Ready to Serve!`,
    message: `Table ${(full as any).table_number} dishes are plated and ready.`,
  });

  res.json({ order: full });
});

export default router;

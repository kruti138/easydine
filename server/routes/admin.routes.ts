import crypto from 'crypto';
import { Router } from 'express';
import { getDb } from '../db/database.ts';
import { authenticate, recordAuditLog, requireRole, type AuthedRequest } from '../middleware/auth.ts';

const router = Router();
router.use(authenticate, requireRole('SUPER_ADMIN'));

router.get('/overview', async (_req: AuthedRequest, res) => {
  const db = getDb();

  const restaurants = await db
    .prepare(
      `SELECT r.*, p.name as plan_name, p.code as plan_code,
              (SELECT COUNT(*) FROM orders o WHERE o.restaurant_id = r.id) as order_count,
              (SELECT COALESCE(SUM(amount),0) FROM payments py WHERE py.restaurant_id = r.id AND py.status = 'PAID') as gmv
       FROM restaurants r
       LEFT JOIN plans p ON p.id = r.subscription_plan_id
       ORDER BY r.created_at DESC`
    )
    .all();

  const plans = await db.prepare('SELECT * FROM plans ORDER BY monthly_price ASC').all();
  const users = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, u.is_active, u.last_login_at, r.name as restaurant_name
       FROM users u LEFT JOIN restaurants r ON r.id = u.restaurant_id
       ORDER BY u.created_at DESC LIMIT 100`
    )
    .all();

  const subscriptionRevenue = await db
    .prepare("SELECT COALESCE(SUM(amount), 0) as total FROM subscriptions WHERE status = 'ACTIVE'")
    .get() as { total: number };

  const supportTickets = await db
    .prepare(
      `SELECT st.*, r.name as restaurant_name
       FROM support_tickets st JOIN restaurants r ON r.id = st.restaurant_id
       ORDER BY st.created_at DESC LIMIT 50`
    )
    .all();

  const auditLogs = await db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 50').all();

  const totalRestaurants = restaurants.length;
  const activeRestaurants = restaurants.filter((r: any) => r.is_active === 1).length;

  res.json({
    metrics: {
      totalRestaurants,
      activeRestaurants,
      inactiveRestaurants: totalRestaurants - activeRestaurants,
      subscriptionRevenue: subscriptionRevenue.total,
      totalUsers: users.length,
    },
    restaurants,
    plans,
    users,
    supportTickets,
    auditLogs,
  });
});

router.patch('/restaurants/:id/status', async (req: AuthedRequest, res) => {
  const { isActive } = req.body as { isActive: boolean };
  const db = getDb();
  await db.prepare('UPDATE restaurants SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, req.params.id);
  await recordAuditLog({
    restaurantId: req.params.id,
    userId: req.user?.userId,
    actorEmail: req.user?.email,
    action: isActive ? 'ACTIVATE_RESTAURANT' : 'SUSPEND_RESTAURANT',
    resource: 'RESTAURANT',
    resourceId: req.params.id,
  });
  res.json({ restaurant: await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id) });
});

router.patch('/plans/:planId', async (req: AuthedRequest, res) => {
  const { monthlyPrice, annualPrice, maxTables, maxMenuItems, gamesEnabled, analyticsEnabled, inventoryEnabled } = req.body as Record<
    string,
    any
  >;
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.planId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }

  await db.prepare(
    `UPDATE plans SET monthly_price = ?, annual_price = ?, max_tables = ?, max_menu_items = ?,
     games_enabled = ?, analytics_enabled = ?, inventory_enabled = ? WHERE id = ?`
  ).run(
    monthlyPrice !== undefined ? Number(monthlyPrice) : existing.monthly_price,
    annualPrice !== undefined ? Number(annualPrice) : existing.annual_price,
    maxTables !== undefined ? Number(maxTables) : existing.max_tables,
    maxMenuItems !== undefined ? Number(maxMenuItems) : existing.max_menu_items,
    gamesEnabled !== undefined ? (gamesEnabled ? 1 : 0) : existing.games_enabled,
    analyticsEnabled !== undefined ? (analyticsEnabled ? 1 : 0) : existing.analytics_enabled,
    inventoryEnabled !== undefined ? (inventoryEnabled ? 1 : 0) : existing.inventory_enabled,
    req.params.planId
  );

  await recordAuditLog({
    restaurantId: null,
    userId: req.user?.userId,
    actorEmail: req.user?.email,
    action: 'UPDATE_PLAN',
    resource: 'PLAN',
    resourceId: req.params.planId,
  });

  res.json({ plan: await db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.planId) });
});

router.post('/tickets/:ticketId/reply', async (req: AuthedRequest, res) => {
  const { reply, status } = req.body as { reply?: string; status?: string };
  getDb()
    .prepare("UPDATE support_tickets SET admin_reply = ?, status = ?, updated_at = CURRENT_TIMESTAMP::text WHERE id = ?")
    .run(reply ?? '', status ?? 'RESOLVED', req.params.ticketId);
  res.json({ ticket: getDb().prepare('SELECT * FROM support_tickets WHERE id = ?').get(req.params.ticketId) });
});

router.patch('/users/:userId/status', async (req: AuthedRequest, res) => {
  const { isActive } = req.body as { isActive: boolean };
  getDb().prepare('UPDATE users SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, req.params.userId);
  res.json({ updated: true, id: crypto.randomBytes(2).toString('hex') });
});

export default router;

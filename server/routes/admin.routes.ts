import { enqueueSecurityEmail } from '../services/email.ts';
import crypto from 'crypto';
import { Router } from 'express';
import { getDb, withTransaction } from '../db/database.ts';
import { authenticate, recordAuditLog, requireRole, type AuthedRequest } from '../middleware/auth.ts';

const router = Router();
router.use(authenticate, requireRole('SUPER_ADMIN'));

const listPlans = (db: ReturnType<typeof getDb>) =>
  db.prepare('SELECT * FROM plans ORDER BY monthly_price ASC').all();
const listUsers = (db: ReturnType<typeof getDb>) => db.prepare(`
  SELECT u.id, u.name, u.email, u.role, u.is_active, u.last_login_at, r.name as restaurant_name
  FROM users u LEFT JOIN restaurants r ON r.id = u.restaurant_id
  ORDER BY u.created_at DESC LIMIT 100
`).all();
const listAuditLogs = (db: ReturnType<typeof getDb>) =>
  db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 50').all();

router.get('/overview', async (req: AuthedRequest, res) => {
  const db = getDb();
  const view = req.query.view;
  if (view === 'plans') {
    res.json({ plans: await listPlans(db) });
    return;
  }
  if (view === 'users') {
    res.json({ users: await listUsers(db) });
    return;
  }
  if (view === 'logs') {
    const [auditLogs, securityEvents, failedEmails] = await Promise.all([
      listAuditLogs(db),
      db.prepare(`
        SELECT id, event_type AS action, 'SECURITY' AS resource, created_at
        FROM security_events WHERE event_type IN ('REGISTRATION', 'REFRESH_TOKEN_REUSE', 'SESSION_REVOKED')
        ORDER BY created_at DESC LIMIT 25
      `).all(),
      db.prepare(`
        SELECT id, 'EMAIL_DELIVERY_FAILED' AS action, category AS resource, updated_at::text AS created_at
        FROM security_email_outbox
        WHERE status = 'FAILED' OR delivery_status IN ('bounced', 'complained', 'failed', 'suppressed')
        ORDER BY updated_at DESC LIMIT 25
      `).all(),
    ]);
    res.json({ auditLogs: [...auditLogs, ...securityEvents, ...failedEmails]
      .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at)).slice(0, 50) });
    return;
  }

  const paged = view === 'restaurants';
  const pageSize = 24;
  const offset = Number(req.query.offset ?? 0);
  if (paged && (!Number.isSafeInteger(offset) || offset < 0)) {
    res.status(400).json({ error: 'Invalid restaurant offset' });
    return;
  }
  const restaurants = paged
    ? await db.prepare(`
        SELECT r.id, r.name, r.slug, r.is_active, p.name as plan_name,
               (SELECT COUNT(*) FROM orders o WHERE o.restaurant_id = r.id) as order_count,
               (SELECT COALESCE(SUM(amount),0) FROM payments py WHERE py.restaurant_id = r.id AND py.status = 'PAID') as gmv
        FROM (
          SELECT id, name, slug, is_active, subscription_plan_id, created_at
          FROM restaurants ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
        ) r
        LEFT JOIN plans p ON p.id = r.subscription_plan_id
        ORDER BY r.created_at DESC, r.id DESC
      `).all(pageSize, offset)
    : await db.prepare(`
        SELECT r.*, p.name as plan_name, p.code as plan_code,
               (SELECT COUNT(*) FROM orders o WHERE o.restaurant_id = r.id) as order_count,
               (SELECT COALESCE(SUM(amount),0) FROM payments py WHERE py.restaurant_id = r.id AND py.status = 'PAID') as gmv
        FROM restaurants r LEFT JOIN plans p ON p.id = r.subscription_plan_id
        ORDER BY r.created_at DESC
      `).all();

  if (paged) {
    const [restaurantCounts, subscriptionRevenue, userCount] = await Promise.all([
      db.prepare(`
        SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE is_active = 1) AS active
        FROM restaurants
      `).get(),
      db.prepare("SELECT COALESCE(SUM(amount), 0) as total FROM subscriptions WHERE status = 'ACTIVE'").get(),
      db.prepare('SELECT COUNT(*) as total FROM users').get(),
    ]);
    const totalRestaurants = Number(restaurantCounts?.total ?? 0);
    const activeRestaurants = Number(restaurantCounts?.active ?? 0);
    res.json({
      metrics: {
        totalRestaurants,
        activeRestaurants,
        inactiveRestaurants: totalRestaurants - activeRestaurants,
        subscriptionRevenue: subscriptionRevenue?.total ?? 0,
        totalUsers: Number(userCount?.total ?? 0),
      },
      restaurants,
      nextOffset: offset + restaurants.length < totalRestaurants && restaurants.length > 0
        ? offset + restaurants.length : null,
    });
    return;
  }

  const [plans, users, subscriptionRevenue, supportTickets, auditLogs] = await Promise.all([
    listPlans(db),
    listUsers(db),
    db.prepare("SELECT COALESCE(SUM(amount), 0) as total FROM subscriptions WHERE status = 'ACTIVE'").get(),
    db.prepare(`
      SELECT st.*, r.name as restaurant_name
      FROM support_tickets st JOIN restaurants r ON r.id = st.restaurant_id
      ORDER BY st.created_at DESC LIMIT 50
    `).all(),
    listAuditLogs(db),
  ]);
  const activeRestaurants = restaurants.filter((restaurant) => restaurant.is_active === 1).length;
  res.json({
    metrics: {
      totalRestaurants: restaurants.length,
      activeRestaurants,
      inactiveRestaurants: restaurants.length - activeRestaurants,
      subscriptionRevenue: subscriptionRevenue?.total ?? 0,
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
  if (typeof isActive !== 'boolean') { res.status(400).json({ error: 'Choose an account status' }); return; }
  const restaurant = await withTransaction(async (tx) => {
    const updated = await tx.prepare('UPDATE restaurants SET is_active = ? WHERE id = ? AND is_active <> ? RETURNING *')
      .get(isActive ? 1 : 0, req.params.id, isActive ? 1 : 0);
    if (!updated) return tx.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
    const owner = await tx.prepare(`
      SELECT email FROM users WHERE restaurant_id = ? AND role = 'OWNER' AND email_verified = 1 AND is_active = 1
      ORDER BY created_at, id LIMIT 1
    `).get(req.params.id);
    if (owner) await enqueueSecurityEmail({
      dedupKey: 'restaurant-status:' + crypto.randomUUID(),
      restaurantId: req.params.id, to: owner.email, category: 'account',
      subject: 'EasyDine restaurant account status changed',
      text: `${updated.name} is now ${isActive ? 'active' : 'suspended'} in EasyDine.`,
    }, tx);
    return updated;
  });
  if (!restaurant) { res.status(404).json({ error: 'Restaurant not found' }); return; }
  await recordAuditLog({
    restaurantId: req.params.id,
    userId: req.user?.userId,
    actorEmail: req.user?.email,
    action: isActive ? 'ACTIVATE_RESTAURANT' : 'SUSPEND_RESTAURANT',
    resource: 'RESTAURANT',
    resourceId: req.params.id,
  });
  res.json({ restaurant });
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
  const db = getDb();
  const updated = await db
    .prepare("UPDATE support_tickets SET admin_reply = ?, status = ?, updated_at = CURRENT_TIMESTAMP::text WHERE id = ?")
    .run(reply ?? '', status ?? 'RESOLVED', req.params.ticketId);
  if (updated.changes === 0) {
    res.status(404).json({ error: 'Support ticket not found' });
    return;
  }
  res.json({ ticket: await db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(req.params.ticketId) });
});

router.patch('/users/:userId/status', async (req: AuthedRequest, res) => {
  const { isActive } = req.body as { isActive: boolean };
  const updated = await getDb().prepare('UPDATE users SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, req.params.userId);
  if (updated.changes === 0) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  res.json({ updated: true, id: crypto.randomBytes(2).toString('hex') });
});

export default router;

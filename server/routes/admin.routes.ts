import { enqueueSecurityEmail } from '../services/email.ts';
import crypto from 'crypto';
import { Router } from 'express';
import { getDb, withTransaction } from '../db/database.ts';
import { authenticate, recordAuditLog, requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { subscriptionConfigCache, getRedisNamespace } from '../services/redis.ts';
import { publishPlanCatalogChange } from '../services/socket.ts';
import { addCalendarMonths, computeSubscriptionState, generateSubscriptionInvoiceNumber, rupeesToPaise } from '../services/subscription-billing.ts';
import {
  cancelScheduledDowngrade,
  invalidateSubscriptionCache,
  notifySubscriptionEvent,
  scheduleDowngrade,
} from '../services/subscription-lifecycle.ts';
import {
  approveAndActivateSubscriptionRequest,
  calculateAdminApprovalQuote,
  getAdminSubscriptionDashboard,
  recordAdminManualPayment,
  updateAdminRequestStatus,
} from '../services/subscription-requests.ts';
import { setDatabaseSystemAccess, withDatabaseTenant } from '../db/tenant-context.ts';

const router = Router();
router.use(authenticate, requireRole('SUPER_ADMIN'));

const listPlans = (db: ReturnType<typeof getDb>) =>
  db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM restaurants r WHERE r.subscription_plan_id = p.id) AS subscriber_count
              FROM plans p ORDER BY p.display_order, p.monthly_price`).all();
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
    const [auditLogs, subAuditLogs, securityEvents, failedEmails] = await Promise.all([
      listAuditLogs(db),
      db.prepare(`
        SELECT sal.id, sal.action, 'SUBSCRIPTION' AS resource, sal.admin_email AS actor_email,
               sal.request_ref, sal.reason, sal.created_at
        FROM subscription_audit_logs sal
        ORDER BY sal.created_at DESC LIMIT 50
      `).all(),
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
    res.json({ auditLogs: [...auditLogs, ...subAuditLogs, ...securityEvents, ...failedEmails]
      .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at)).slice(0, 75) });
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
      subject: 'SoftDine restaurant account status changed',
      text: `${updated.name} is now ${isActive ? 'active' : 'suspended'} in SoftDine.`,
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

router.patch('/restaurants/:id/subscription', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  if (!b.reason || typeof b.reason !== 'string' || b.reason.trim().length < 3) return res.status(400).json({ error: 'An administrative reason is required' });
  const db = getDb();
  const before = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id) as any;
  if (!before) return res.status(404).json({ error: 'Restaurant not found' });
  const planId = b.planId ?? before.subscription_plan_id;
  if (b.planId && !await db.prepare('SELECT id FROM plans WHERE id = ?').get(b.planId)) return res.status(400).json({ error: 'Plan not found' });
  const status = b.status ?? before.subscription_status;
  const updated = await db.prepare(`UPDATE restaurants SET subscription_plan_id=?, subscription_status=?, subscription_ends_at=COALESCE(?, subscription_ends_at) WHERE id=? RETURNING *`).get(planId, status, b.expiresAt ?? null, req.params.id);
  await recordAuditLog({ restaurantId: req.params.id, userId: req.user?.userId, actorEmail: req.user?.email, action: 'UPDATE_RESTAURANT_SUBSCRIPTION', resource: 'RESTAURANT_SUBSCRIPTION', resourceId: req.params.id, details: { reason: b.reason, previous: before, requested: b } });
  await subscriptionConfigCache.invalidate(`${getRedisNamespace()}:subscription:restaurant:${req.params.id}`);
  res.json({ restaurant: updated });
});

router.patch('/plans/:planId', async (req: AuthedRequest, res) => {
  const { monthlyPrice, annualPrice, maxTables, maxMenuItems, maxStaff, maxCategories, name, description, targetCategory, displayOrder, recommended, isPublic, isActive, currency, billingIntervals, features, gamesEnabled, analyticsEnabled, inventoryEnabled, reason } = req.body as Record<
    string,
    any
  >;
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.planId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }

  const unlimited = (value: unknown, fallback: number) => value === 'UNLIMITED' || value === null ? -1 : value === undefined ? fallback : Number(value);
  const plan = await db.prepare(
    `UPDATE plans SET name = ?, description = ?, target_category = ?, display_order = ?, is_recommended = ?, is_public = ?, is_active = ?, currency = ?, monthly_price = ?, annual_price = ?, max_tables = ?, max_menu_items = ?, max_staff = ?, max_categories = ?, billing_intervals_json = ?, features_json = ?,
     games_enabled = ?, analytics_enabled = ?, inventory_enabled = ? WHERE id = ? RETURNING *`
  ).get(
    name ?? existing.name, description ?? existing.description, targetCategory ?? existing.target_category, Number(displayOrder ?? existing.display_order), recommended === undefined ? existing.is_recommended : (recommended ? 1 : 0), isPublic === undefined ? existing.is_public : (isPublic ? 1 : 0), isActive === undefined ? existing.is_active : (isActive ? 1 : 0), currency ?? existing.currency,
    monthlyPrice !== undefined ? Number(monthlyPrice) : existing.monthly_price,
    annualPrice !== undefined ? Number(annualPrice) : existing.annual_price,
    unlimited(maxTables, existing.max_tables),
    maxMenuItems !== undefined ? Number(maxMenuItems) : existing.max_menu_items,
    unlimited(maxStaff, existing.max_staff), maxCategories === undefined ? existing.max_categories : unlimited(maxCategories, existing.max_categories), JSON.stringify(billingIntervals ?? JSON.parse(existing.billing_intervals_json || '["MONTHLY","YEARLY"]')), JSON.stringify(features ?? JSON.parse(existing.features_json || '[]')),
    gamesEnabled !== undefined ? (gamesEnabled ? 1 : 0) : existing.games_enabled,
    analyticsEnabled !== undefined ? (analyticsEnabled ? 1 : 0) : existing.analytics_enabled,
    inventoryEnabled !== undefined ? (inventoryEnabled ? 1 : 0) : existing.inventory_enabled,
    req.params.planId
  );
  await subscriptionConfigCache.invalidate(`${getRedisNamespace()}:subscription:public-catalog`);
  publishPlanCatalogChange();

  await recordAuditLog({
    restaurantId: null,
    userId: req.user?.userId,
    actorEmail: req.user?.email,
    action: 'UPDATE_PLAN',
    resource: 'PLAN',
    resourceId: req.params.planId,
    details: { reason: reason ?? '', changed: req.body },
  });

  res.json({ plan });
});

router.get('/plans/:planId/versions', async (req, res) => {
  res.json({ versions: await getDb().prepare('SELECT * FROM plan_versions WHERE plan_id = ? ORDER BY version DESC').all(req.params.planId) });
});

router.post('/plans/:planId/versions', async (req: AuthedRequest, res) => {
  const plan = await getDb().prepare('SELECT * FROM plans WHERE id = ?').get(req.params.planId) as any;
  if (!plan) return res.status(404).json({ error: 'Plan not found' });
  const next = await getDb().prepare('SELECT COALESCE(MAX(version), 0) + 1 AS version FROM plan_versions WHERE plan_id = ?').get(req.params.planId) as any;
  const config = { ...plan, ...req.body.config };
  const version = await getDb().prepare(`INSERT INTO plan_versions (id,plan_id,version,status,config_json,effective_at,apply_to_existing,created_by_user_id,reason) VALUES (?,?,?,?,?,?,?,?,?) RETURNING *`).get(crypto.randomUUID(), req.params.planId, Number(next.version), 'DRAFT', JSON.stringify(config), req.body.effectiveAt ?? null, req.body.applyToExisting ?? 'NEW_ONLY', req.user?.userId, req.body.reason ?? '');
  res.status(201).json({ version });
});

router.post('/plans/:planId/versions/:version/publish', async (req: AuthedRequest, res) => {
  const db = getDb();
  const version = await db.prepare('SELECT * FROM plan_versions WHERE plan_id = ? AND version = ?').get(req.params.planId, Number(req.params.version)) as any;
  if (!version) return res.status(404).json({ error: 'Plan version not found' });
  const config = JSON.parse(version.config_json);
  const published = await db.prepare(`UPDATE plans SET name=?,description=?,monthly_price=?,annual_price=?,max_tables=?,max_menu_items=?,max_staff=?,games_enabled=?,analytics_enabled=?,inventory_enabled=?,features_json=?,version=?,published_at=? WHERE id=? RETURNING *`).get(config.name, config.description, Number(config.monthly_price), Number(config.annual_price), config.max_tables === 'UNLIMITED' ? -1 : Number(config.max_tables), Number(config.max_menu_items), config.max_staff === 'UNLIMITED' ? -1 : Number(config.max_staff), config.games_enabled ? 1 : 0, config.analytics_enabled ? 1 : 0, config.inventory_enabled ? 1 : 0, JSON.stringify(config.features ?? []), version.version, version.effective_at ?? new Date().toISOString(), req.params.planId);
  await db.prepare("UPDATE plan_versions SET status='ARCHIVED' WHERE plan_id=? AND status='PUBLISHED'").run(req.params.planId);
  await db.prepare("UPDATE plan_versions SET status='PUBLISHED' WHERE plan_id=? AND version=?").run(req.params.planId, Number(req.params.version));
  await subscriptionConfigCache.invalidate(`${getRedisNamespace()}:subscription:public-catalog`);
  publishPlanCatalogChange();
  await recordAuditLog({ restaurantId: null, userId: req.user?.userId, actorEmail: req.user?.email, action: 'PUBLISH_PLAN_VERSION', resource: 'PLAN', resourceId: req.params.planId, details: { version: version.version, reason: req.body.reason ?? '' } });
  res.json({ plan: published });
});

router.get('/offers', async (_req, res) => {
  res.json({ offers: await getDb().prepare('SELECT * FROM subscription_offers ORDER BY created_at DESC').all() });
});

router.post('/offers', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  if (!b.name || !['PERCENTAGE', 'FIXED'].includes(b.discountType) || !Number.isFinite(Number(b.discountValue)) || Number(b.discountValue) < 0 || (b.discountType === 'PERCENTAGE' && Number(b.discountValue) > 100) || !b.startsAt) return res.status(400).json({ error: 'Invalid offer configuration' });
  const offer = await getDb().prepare(`INSERT INTO subscription_offers (id,name,description,coupon_code,discount_type,discount_value,applicable_plan_ids_json,billing_intervals_json,starts_at,expires_at,max_redemptions,max_redemptions_per_restaurant,first_time_only,combinable,restaurant_id,is_active,created_by_user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`).get(crypto.randomUUID(), b.name, b.description ?? '', b.couponCode?.toUpperCase() ?? null, b.discountType, Number(b.discountValue), JSON.stringify(b.planIds ?? []), JSON.stringify(b.billingIntervals ?? ['MONTHLY','YEARLY']), b.startsAt, b.expiresAt ?? null, b.maxRedemptions ?? null, b.maxPerRestaurant ?? null, b.firstTimeOnly ? 1 : 0, b.combinable ? 1 : 0, b.restaurantId ?? null, 0, req.user?.userId);
  await recordAuditLog({ restaurantId: null, userId: req.user?.userId, actorEmail: req.user?.email, action: 'CREATE_OFFER', resource: 'SUBSCRIPTION_OFFER', resourceId: (offer as any).id, details: { reason: b.reason ?? '' } });
  res.status(201).json({ offer });
});

router.patch('/offers/:offerId', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  const current = await getDb().prepare('SELECT * FROM subscription_offers WHERE id = ?').get(req.params.offerId) as any;
  if (!current) return res.status(404).json({ error: 'Offer not found' });
  if (b.discountType && !['PERCENTAGE', 'FIXED'].includes(b.discountType)) return res.status(400).json({ error: 'Invalid discount type' });
  const nextType = b.discountType ?? current.discount_type;
  const nextValue = Number(b.discountValue ?? current.discount_value);
  if (!Number.isFinite(nextValue) || nextValue < 0 || (nextType === 'PERCENTAGE' && nextValue > 100)) return res.status(400).json({ error: 'Invalid discount value' });
  const offer = await getDb().prepare(`UPDATE subscription_offers SET name=?, description=?, coupon_code=?, discount_type=?, discount_value=?, applicable_plan_ids_json=?, billing_intervals_json=?, starts_at=?, expires_at=?, max_redemptions=?, max_redemptions_per_restaurant=?, first_time_only=?, combinable=?, is_active=? WHERE id=? RETURNING *`).get(b.name ?? current.name, b.description ?? current.description, b.couponCode?.toUpperCase() ?? current.coupon_code, nextType, nextValue, JSON.stringify(b.planIds ?? JSON.parse(current.applicable_plan_ids_json)), JSON.stringify(b.billingIntervals ?? JSON.parse(current.billing_intervals_json)), b.startsAt ?? current.starts_at, b.expiresAt ?? current.expires_at, b.maxRedemptions ?? current.max_redemptions, b.maxPerRestaurant ?? current.max_redemptions_per_restaurant, b.firstTimeOnly === undefined ? current.first_time_only : (b.firstTimeOnly ? 1 : 0), b.combinable === undefined ? current.combinable : (b.combinable ? 1 : 0), b.isActive === undefined ? current.is_active : (b.isActive ? 1 : 0), req.params.offerId);
  await recordAuditLog({ restaurantId: null, userId: req.user?.userId, actorEmail: req.user?.email, action: 'UPDATE_OFFER', resource: 'SUBSCRIPTION_OFFER', resourceId: req.params.offerId, details: { reason: b.reason ?? '' } });
  res.json({ offer });
});

router.get('/offers/:offerId/redemptions', async (req, res) => {
  res.json({ redemptions: await getDb().prepare(`SELECT r.*, rest.name AS restaurant_name FROM subscription_offer_redemptions r JOIN restaurants rest ON rest.id = r.restaurant_id WHERE r.offer_id = ? ORDER BY r.created_at DESC`).all(req.params.offerId) });
});

router.post('/tickets/:ticketId/reply', async (req: AuthedRequest, res) => {
  const { reply, status } = req.body as { reply?: string; status?: string };
  const db = getDb();
  const ticket = await db
    .prepare("UPDATE support_tickets SET admin_reply = ?, status = ?, updated_at = CURRENT_TIMESTAMP::text WHERE id = ? RETURNING *")
    .get(reply ?? '', status ?? 'RESOLVED', req.params.ticketId);
  if (!ticket) {
    res.status(404).json({ error: 'Support ticket not found' });
    return;
  }
  res.json({ ticket });
});

router.patch('/users/:userId/status', async (req: AuthedRequest, res) => {
  const { isActive } = req.body as { isActive: boolean };
  const updated = await getDb().prepare('UPDATE users SET is_active = ? WHERE id = ? RETURNING id').get(isActive ? 1 : 0, req.params.userId);
  if (!updated) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  res.json({ updated: true, id: crypto.randomBytes(2).toString('hex') });
});

router.get('/subscriptions', async (req: AuthedRequest, res) => {
  const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
  const planFilter = typeof req.query.planId === 'string' ? req.query.planId : '';
  const expiringWithinDays = req.query.expiringWithinDays ? Number(req.query.expiringWithinDays) : null;
  const search = typeof req.query.search === 'string' ? req.query.search : '';

  const dashboard = await getAdminSubscriptionDashboard({
    status: statusFilter,
    planId: planFilter,
    expiringWithinDays,
    search,
  });
  res.json(dashboard);
});

router.get('/subscriptions/requests/:requestId', async (req: AuthedRequest, res) => {
  const db = getDb();
  const request = await db.prepare(`
    SELECT sr.*, r.name AS restaurant_name, r.slug AS restaurant_slug, r.email AS restaurant_email, r.phone AS restaurant_phone,
           r.billing_cycle AS live_billing_cycle, r.subscription_ends_at AS live_expires_at, r.subscription_status AS live_status,
           u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone,
           cp.name AS current_plan_name, cp.monthly_price AS current_monthly_price, cp.annual_price AS current_annual_price,
           rp.name AS requested_plan_name, rp.monthly_price AS requested_monthly_price, rp.annual_price AS requested_annual_price
    FROM subscription_requests sr
    JOIN restaurants r ON r.id = sr.restaurant_id
    LEFT JOIN users u ON u.id = sr.owner_user_id
    LEFT JOIN plans cp ON cp.id = sr.current_plan_id
    JOIN plans rp ON rp.id = sr.requested_plan_id
    WHERE sr.id = ?
  `).get(req.params.requestId) as Record<string, any> | undefined;
  if (!request) { res.status(404).json({ error: 'Subscription request not found' }); return; }

  const [history, payments] = await Promise.all([
    db.prepare('SELECT * FROM subscription_request_history WHERE request_id = ? ORDER BY created_at ASC').all(req.params.requestId),
    db.prepare('SELECT * FROM subscription_transactions WHERE request_id = ? ORDER BY created_at DESC').all(req.params.requestId),
  ]);
  res.json({ request, history, payments });
});

router.post('/subscriptions/requests/:requestId/recalculate', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  try {
    const quote = await calculateAdminApprovalQuote({
      requestId: req.params.requestId,
      planId: typeof b.planId === 'string' && b.planId ? b.planId : undefined,
      billingCycle: b.billingCycle === 'YEARLY' ? 'YEARLY' : b.billingCycle === 'MONTHLY' ? 'MONTHLY' : undefined,
      months: b.months ? Number(b.months) : undefined,
      activationDate: typeof b.activationDate === 'string' && b.activationDate ? b.activationDate : undefined,
      discountPaise: b.discountRupees !== undefined ? rupeesToPaise(Number(b.discountRupees)) : undefined,
      taxPaise: b.taxRupees !== undefined ? rupeesToPaise(Number(b.taxRupees)) : undefined,
      isComplimentary: Boolean(b.isComplimentary),
      scheduleAtPeriodEnd: b.scheduleAtPeriodEnd === undefined ? undefined : Boolean(b.scheduleAtPeriodEnd),
    });
    res.json({ quote });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to recalculate quote' });
  }
});

router.post('/subscriptions/requests/:requestId/status', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  if (!['UNDER_REVIEW', 'AWAITING_PAYMENT', 'REJECTED', 'CANCELLED'].includes(b.status)) {
    res.status(400).json({ error: 'Invalid target request status' });
    return;
  }
  try {
    const updated = await updateAdminRequestStatus({
      adminUserId: req.user?.userId || '',
      adminEmail: req.user?.email || '',
      requestId: req.params.requestId,
      nextStatus: b.status,
      adminResponse: typeof b.adminResponse === 'string' ? b.adminResponse : undefined,
      internalNotes: typeof b.internalNotes === 'string' ? b.internalNotes : undefined,
      rejectionReason: typeof b.rejectionReason === 'string' ? b.rejectionReason : undefined,
      approvedAmountPaise: b.approvedAmountRupees !== undefined ? rupeesToPaise(Number(b.approvedAmountRupees)) : undefined,
    });
    res.json({ request: updated });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to update request status' });
  }
});

router.post('/subscriptions/requests/:requestId/approve', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  try {
    const result = await approveAndActivateSubscriptionRequest({
      adminUserId: req.user?.userId || '',
      adminEmail: req.user?.email || '',
      requestId: req.params.requestId,
      planId: typeof b.planId === 'string' && b.planId ? b.planId : undefined,
      billingCycle: b.billingCycle === 'YEARLY' ? 'YEARLY' : b.billingCycle === 'MONTHLY' ? 'MONTHLY' : undefined,
      months: b.months ? Number(b.months) : undefined,
      activationDate: typeof b.activationDate === 'string' && b.activationDate ? b.activationDate : undefined,
      expiryDate: typeof b.expiryDate === 'string' && b.expiryDate ? b.expiryDate : undefined,
      finalAmountPaise: b.finalAmountRupees !== undefined ? rupeesToPaise(Number(b.finalAmountRupees)) : undefined,
      discountPaise: b.discountRupees !== undefined ? rupeesToPaise(Number(b.discountRupees)) : undefined,
      taxPaise: b.taxRupees !== undefined ? rupeesToPaise(Number(b.taxRupees)) : undefined,
      isComplimentary: Boolean(b.isComplimentary),
      scheduleAtPeriodEnd: b.scheduleAtPeriodEnd === undefined ? undefined : Boolean(b.scheduleAtPeriodEnd),
      reason: String(b.reason || ''),
      adminResponse: typeof b.adminResponse === 'string' ? b.adminResponse : undefined,
      internalNotes: typeof b.internalNotes === 'string' ? b.internalNotes : undefined,
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to approve subscription request' });
  }
});

router.post('/subscriptions/payments', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  if (!b.restaurantId || !b.amountRupees) {
    res.status(400).json({ error: 'Restaurant and payment amount are required' });
    return;
  }
  try {
    const result = await recordAdminManualPayment({
      adminUserId: req.user?.userId || '',
      adminEmail: req.user?.email || '',
      requestId: typeof b.requestId === 'string' && b.requestId ? b.requestId : null,
      restaurantId: String(b.restaurantId),
      planId: typeof b.planId === 'string' && b.planId ? b.planId : undefined,
      amountPaise: rupeesToPaise(Number(b.amountRupees)),
      paymentMethod: ['UPI', 'BANK_TRANSFER', 'CASH', 'CHEQUE', 'OTHER'].includes(b.paymentMethod) ? b.paymentMethod : 'OTHER',
      transactionReference: String(b.transactionReference || ''),
      paymentDate: typeof b.paymentDate === 'string' && b.paymentDate ? b.paymentDate : undefined,
      verifyImmediately: Boolean(b.verifyImmediately),
      internalNotes: typeof b.internalNotes === 'string' ? b.internalNotes : undefined,
      paymentProofUrl: typeof b.paymentProofUrl === 'string' ? b.paymentProofUrl : undefined,
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to record manual payment' });
  }
});

router.post('/subscriptions/:restaurantId/schedule-downgrade', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  if (!b.targetPlanId || !b.reason || String(b.reason).trim().length < 3) {
    res.status(400).json({ error: 'Target plan and administrative reason are required' });
    return;
  }
  try {
    const result = await scheduleDowngrade({
      restaurantId: req.params.restaurantId,
      userId: req.user?.userId || '',
      targetPlanId: String(b.targetPlanId),
      reason: String(b.reason).trim(),
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to schedule downgrade' });
  }
});

router.post('/subscriptions/:restaurantId/cancel-scheduled-change', async (req: AuthedRequest, res) => {
  const cancelled = await cancelScheduledDowngrade(req.params.restaurantId, req.user?.userId || '');
  res.json({ cancelled: Boolean(cancelled) });
});

router.get('/subscriptions/:restaurantId/audit', async (req: AuthedRequest, res) => {
  const db = getDb();
  const [auditLogs, transactions, events] = await Promise.all([
    db.prepare('SELECT * FROM subscription_audit_logs WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 50').all(req.params.restaurantId),
    db.prepare('SELECT st.*, p.name AS plan_name FROM subscription_transactions st JOIN plans p ON p.id = st.plan_id WHERE st.restaurant_id = ? ORDER BY st.created_at DESC LIMIT 50').all(req.params.restaurantId),
    db.prepare('SELECT * FROM subscription_events WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 50').all(req.params.restaurantId),
  ]);
  res.json({ auditLogs, transactions, events });
});

router.post('/subscriptions/:restaurantId/manual-activate', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  if (!b.reason || typeof b.reason !== 'string' || b.reason.trim().length < 3) {
    res.status(400).json({ error: 'An administrative reason is required' });
    return;
  }
  const db = getDb();
  const restaurant = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.restaurantId) as Record<string, any> | undefined;
  if (!restaurant) { res.status(404).json({ error: 'Restaurant not found' }); return; }
  const planId = String(b.planId || restaurant.subscription_plan_id || '');
  const plan = await db.prepare('SELECT * FROM plans WHERE id = ?').get(planId) as Record<string, any> | undefined;
  if (!plan) { res.status(400).json({ error: 'Plan not found' }); return; }

  const billingCycle = b.billingCycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY';
  const months = Number(b.months) > 0 ? Math.min(36, Math.floor(Number(b.months))) : (billingCycle === 'YEARLY' ? 12 : 1);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = typeof b.expiresAt === 'string' && !Number.isNaN(Date.parse(b.expiresAt))
    ? new Date(b.expiresAt).toISOString()
    : addCalendarMonths(now, months).toISOString();
  const amountPaise = rupeesToPaise(billingCycle === 'YEARLY' ? Number(plan.annual_price) : Number(plan.monthly_price));
  const invoiceNumber = generateSubscriptionInvoiceNumber(now);
  const txId = `stx_${crypto.randomBytes(12).toString('hex')}`;

  await withTransaction(async (tx) => {
    await withDatabaseTenant(req.params.restaurantId, async () => {
      setDatabaseSystemAccess(true);
      await tx.prepare(`
        UPDATE restaurants
        SET subscription_plan_id = ?, subscription_status = 'ACTIVE', billing_cycle = ?,
            is_active = 1, subscription_activated_at = COALESCE(subscription_activated_at, ?),
            current_period_start = ?, subscription_ends_at = ?
        WHERE id = ?
      `).run(plan.id, billingCycle, nowIso, nowIso, expiresAtIso, req.params.restaurantId);

      await tx.prepare(`
        INSERT INTO subscription_transactions
        (id, restaurant_id, plan_id, previous_plan_id, payment_type, billing_cycle,
         amount_paise, tax_paise, total_paise, currency, payment_method, payment_status,
         invoice_number, validity_start, validity_end, notes, created_by_user_id, verified_at)
        VALUES (?, ?, ?, ?, 'MANUAL_ACTIVATION', ?, ?, 0, ?, 'INR', ?, 'PAID', ?, ?, ?, ?, ?, ?)
      `).run(
        txId, req.params.restaurantId, plan.id, restaurant.subscription_plan_id ?? null, billingCycle,
        amountPaise, amountPaise, String(b.paymentMethod || 'OFFLINE'), invoiceNumber,
        nowIso, expiresAtIso, b.reason.trim(), req.user?.userId ?? null, nowIso
      );

      await tx.prepare(`
        INSERT INTO subscription_audit_logs
        (id, restaurant_id, admin_user_id, admin_email, action, previous_values_json, new_values_json, reason)
        VALUES (?, ?, ?, ?, 'MANUAL_ACTIVATION', ?, ?, ?)
      `).run(
        `sal_${crypto.randomBytes(12).toString('hex')}`, req.params.restaurantId, req.user?.userId ?? null, req.user?.email ?? '',
        JSON.stringify({ planId: restaurant.subscription_plan_id, status: restaurant.subscription_status, expiresAt: restaurant.subscription_ends_at }),
        JSON.stringify({ planId: plan.id, status: 'ACTIVE', expiresAt: expiresAtIso, invoiceNumber }),
        b.reason.trim()
      );
    });
  });

  await invalidateSubscriptionCache(req.params.restaurantId);
  await notifySubscriptionEvent(req.params.restaurantId, `MANUAL_${txId}`, txId, {
    title: 'SoftDine subscription activated',
    message: `Your ${plan.name} subscription is now active until ${expiresAtIso.slice(0, 10)} (Invoice ${invoiceNumber}).`,
  });

  res.json({ activated: true, invoiceNumber, expiresAt: expiresAtIso });
});

router.post('/subscriptions/:restaurantId/extend', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  if (!b.reason || typeof b.reason !== 'string' || b.reason.trim().length < 3) {
    res.status(400).json({ error: 'An administrative reason is required' });
    return;
  }
  const days = Number(b.days ?? 0);
  if (!Number.isSafeInteger(days) || days < 1 || days > 365) {
    res.status(400).json({ error: 'Extension days must be between 1 and 365' });
    return;
  }
  const db = getDb();
  const restaurant = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.restaurantId) as Record<string, any> | undefined;
  if (!restaurant) { res.status(404).json({ error: 'Restaurant not found' }); return; }

  const computed = computeSubscriptionState(restaurant);
  const baseMs = computed.expiresAtMs && computed.expiresAtMs > Date.now() ? computed.expiresAtMs : Date.now();
  const newExpiresAt = new Date(baseMs + days * 86_400_000).toISOString();
  const nextStatus = restaurant.subscription_status === 'TRIAL' ? 'TRIAL' : 'ACTIVE';

  await withTransaction(async (tx) => {
    await withDatabaseTenant(req.params.restaurantId, async () => {
      setDatabaseSystemAccess(true);
      await tx.prepare(`
        UPDATE restaurants
        SET subscription_status = ?,
            subscription_ends_at = ?,
            trial_ends_at = CASE WHEN ? = 'TRIAL' THEN ? ELSE trial_ends_at END
        WHERE id = ?
      `).run(nextStatus, newExpiresAt, nextStatus, newExpiresAt, req.params.restaurantId);

      await tx.prepare(`
        INSERT INTO subscription_audit_logs
        (id, restaurant_id, admin_user_id, admin_email, action, previous_values_json, new_values_json, reason)
        VALUES (?, ?, ?, ?, 'EXTEND_VALIDITY', ?, ?, ?)
      `).run(
        `sal_${crypto.randomBytes(12).toString('hex')}`, req.params.restaurantId, req.user?.userId ?? null, req.user?.email ?? '',
        JSON.stringify({ status: restaurant.subscription_status, expiresAt: restaurant.subscription_ends_at }),
        JSON.stringify({ status: nextStatus, expiresAt: newExpiresAt, daysAdded: days }),
        b.reason.trim()
      );
    });
  });

  await invalidateSubscriptionCache(req.params.restaurantId);
  res.json({ extended: true, expiresAt: newExpiresAt });
});

router.post('/subscriptions/:restaurantId/suspend', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  if (!b.reason || typeof b.reason !== 'string' || b.reason.trim().length < 3) {
    res.status(400).json({ error: 'An administrative reason is required' });
    return;
  }
  const db = getDb();
  const restaurant = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.restaurantId) as Record<string, any> | undefined;
  if (!restaurant) { res.status(404).json({ error: 'Restaurant not found' }); return; }

  await withTransaction(async (tx) => {
    await withDatabaseTenant(req.params.restaurantId, async () => {
      setDatabaseSystemAccess(true);
      await tx.prepare(`UPDATE restaurants SET subscription_status = 'SUSPENDED' WHERE id = ?`).run(req.params.restaurantId);
      await tx.prepare(`
        INSERT INTO subscription_audit_logs
        (id, restaurant_id, admin_user_id, admin_email, action, previous_values_json, new_values_json, reason)
        VALUES (?, ?, ?, ?, 'SUSPEND_SUBSCRIPTION', ?, ?, ?)
      `).run(
        `sal_${crypto.randomBytes(12).toString('hex')}`, req.params.restaurantId, req.user?.userId ?? null, req.user?.email ?? '',
        JSON.stringify({ status: restaurant.subscription_status }),
        JSON.stringify({ status: 'SUSPENDED' }),
        b.reason.trim()
      );
    });
  });

  await invalidateSubscriptionCache(req.params.restaurantId);
  await notifySubscriptionEvent(req.params.restaurantId, `SUSPENDED_${Date.now()}`, new Date().toISOString().slice(0, 10), {
    title: 'SoftDine subscription suspended',
    message: `Your SoftDine subscription has been suspended. Reason: ${b.reason.trim()}`,
  });
  res.json({ suspended: true });
});

router.post('/subscriptions/:restaurantId/reactivate', async (req: AuthedRequest, res) => {
  const b = req.body as Record<string, any>;
  if (!b.reason || typeof b.reason !== 'string' || b.reason.trim().length < 3) {
    res.status(400).json({ error: 'An administrative reason is required' });
    return;
  }
  const db = getDb();
  const restaurant = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.restaurantId) as Record<string, any> | undefined;
  if (!restaurant) { res.status(404).json({ error: 'Restaurant not found' }); return; }

  const computed = computeSubscriptionState({ ...restaurant, subscription_status: 'ACTIVE' });
  const nextStatus = computed.isExpired ? 'EXPIRED' : 'ACTIVE';

  await withTransaction(async (tx) => {
    await withDatabaseTenant(req.params.restaurantId, async () => {
      setDatabaseSystemAccess(true);
      await tx.prepare(`UPDATE restaurants SET subscription_status = ?, is_active = 1 WHERE id = ?`).run(nextStatus, req.params.restaurantId);
      await tx.prepare(`
        INSERT INTO subscription_audit_logs
        (id, restaurant_id, admin_user_id, admin_email, action, previous_values_json, new_values_json, reason)
        VALUES (?, ?, ?, ?, 'REACTIVATE_SUBSCRIPTION', ?, ?, ?)
      `).run(
        `sal_${crypto.randomBytes(12).toString('hex')}`, req.params.restaurantId, req.user?.userId ?? null, req.user?.email ?? '',
        JSON.stringify({ status: restaurant.subscription_status, is_active: restaurant.is_active }),
        JSON.stringify({ status: nextStatus, is_active: 1 }),
        b.reason.trim()
      );
    });
  });

  await invalidateSubscriptionCache(req.params.restaurantId);
  await notifySubscriptionEvent(req.params.restaurantId, `REACTIVATED_${Date.now()}`, new Date().toISOString().slice(0, 10), {
    title: 'SoftDine subscription reactivated',
    message: 'Your SoftDine subscription has been reactivated.',
  });
  res.json({ reactivated: true, status: nextStatus });
});

export default router;

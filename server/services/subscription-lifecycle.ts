import crypto from 'node:crypto';
import type { RequestHandler } from 'express';
import { getDb, withTransaction } from '../db/database.ts';
import { setDatabaseSystemAccess, withDatabaseTenant } from '../db/tenant-context.ts';
import { resolveTenantRestaurantId, type AuthedRequest } from '../middleware/auth.ts';
import { getRedisClient, getRedisNamespace, subscriptionConfigCache } from './redis.ts';
import { enqueueSecurityEmail } from './email.ts';
import {
  addCalendarMonths,
  billingIntervalMonths,
  calculateCrossCycleConversionPaise,
  calculateProratedUpgradePaise,
  calculateTaxAndTotalPaise,
  calculateUnusedCreditPaise,
  computeSubscriptionState,
  DEFAULT_RESTAURANT_TIMEZONE,
  formatInTimezone,
  generateSubscriptionInvoiceNumber,
  rupeesToPaise,
  signSubscriptionQuote,
  verifySubscriptionQuote,
  type BillingInterval,
  type ComputedSubscriptionState,
  type EffectiveSubscriptionStatus,
  type SignedQuotePayload,
  type SubscriptionActionType,
} from './subscription-billing.ts';

const id = (prefix: string) => `${prefix}_${crypto.randomBytes(12).toString('hex')}`;

export interface PlanRow {
  id: string;
  code: string;
  name: string;
  description: string;
  monthly_price: number;
  annual_price: number;
  trial_days: number;
  max_tables: number;
  max_menu_items: number;
  max_staff: number;
  games_enabled: number;
  analytics_enabled: number;
  inventory_enabled: number;
  features_json: string;
  is_active: number;
  display_order?: number;
  is_recommended?: number;
  currency?: string;
}

export interface RestaurantEntitlement {
  restaurantId: string;
  status: EffectiveSubscriptionStatus;
  isOperational: boolean;
  isExpired: boolean;
  isTrial: boolean;
  isSuspended: boolean;
  planId: string | null;
  planCode: string | null;
  planName: string | null;
  maxTables: number;
  maxMenuItems: number;
  maxStaff: number;
  gamesEnabled: boolean;
  analyticsEnabled: boolean;
  inventoryEnabled: boolean;
  expiresAtIso: string | null;
  expiresAtMs: number | null;
  timezone: string;
  cachedAtMs: number;
}

export function isSubscriptionPaymentConfigured(): boolean {
  if (process.env.SUBSCRIPTION_PAYMENT_ENABLED !== 'true') return false;
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  return Boolean(
    keyId &&
      keySecret &&
      !/^(your_|change[-_]?me|example)/i.test(keyId) &&
      !/^(your_|change[-_]?me|example)/i.test(keySecret)
  );
}

function entitlementCacheKey(restaurantId: string): string {
  return `${getRedisNamespace()}:subscription:entitlement:${restaurantId}`;
}

export async function invalidateSubscriptionCache(restaurantId: string): Promise<void> {
  await Promise.allSettled([
    subscriptionConfigCache.invalidate(entitlementCacheKey(restaurantId)),
    subscriptionConfigCache.invalidate(`${getRedisNamespace()}:subscription:restaurant:${restaurantId}`),
  ]);
  try {
    const { publishMenuChange } = await import('./socket.ts');
    publishMenuChange(restaurantId);
  } catch {
    // Socket emission is best-effort.
  }
}

async function markRestaurantExpiredInDb(restaurantId: string, previousStatus: string, planId: string | null): Promise<void> {
  try {
    await withTransaction(async (tx) => {
      await withDatabaseTenant(restaurantId, async () => {
        setDatabaseSystemAccess(true);
        const updated = await tx
          .prepare(
            `UPDATE restaurants SET subscription_status = 'EXPIRED'
             WHERE id = ? AND subscription_status IN ('TRIAL', 'ACTIVE')
             RETURNING id`
          )
          .get(restaurantId);
        if (updated) {
          await tx
            .prepare(
              `INSERT INTO subscription_events
               (id, restaurant_id, event_type, previous_status, new_status, previous_plan_id, new_plan_id, actor_type, actor_id, metadata_json)
               VALUES (?, ?, 'SUBSCRIPTION_EXPIRED', ?, 'EXPIRED', ?, ?, 'SYSTEM', 'EXPIRY_ENFORCER', '{}')`
            )
            .run(id('sev'), restaurantId, previousStatus, planId ?? '', planId ?? '');
        }
      });
    });
    await notifySubscriptionEvent(restaurantId, 'EXPIRED', 'auto-expired', {
      title: 'SoftDine subscription expired',
      message: 'Your SoftDine subscription has expired. Renew your subscription to resume restaurant operations.',
    });
  } catch {
    // Never let background status sync block API expiry enforcement.
  }
}

export async function getRestaurantEntitlement(restaurantId: string): Promise<RestaurantEntitlement | null> {
  const key = entitlementCacheKey(restaurantId);
  const store = getRedisClient();

  if (store) {
    try {
      const raw = await store.get(key);
      if (raw) {
        const parsed = JSON.parse(raw) as RestaurantEntitlement;
        if (parsed.expiresAtMs && Date.now() >= parsed.expiresAtMs && parsed.isOperational) {
          await subscriptionConfigCache.invalidate(key);
        } else {
          return parsed;
        }
      }
    } catch {
      // Fall back to DB when Redis is unavailable.
    }
  }

  const db = getDb();
  const row = (await db
    .prepare(
      `SELECT r.id, r.subscription_status, r.subscription_ends_at, r.trial_ends_at,
              r.current_period_start, r.subscription_activated_at, r.created_at,
              r.subscription_plan_id, r.timezone, r.is_active,
              p.code AS plan_code, p.name AS plan_name, p.max_tables, p.max_menu_items, p.max_staff,
              p.games_enabled, p.analytics_enabled, p.inventory_enabled
       FROM restaurants r
       LEFT JOIN plans p ON p.id = r.subscription_plan_id
       WHERE r.id = ?`
    )
    .get(restaurantId)) as Record<string, any> | undefined;

  if (!row) return null;

  const computed = computeSubscriptionState(row);
  if (computed.isExpired && ['TRIAL', 'ACTIVE'].includes(String(row.subscription_status || '').toUpperCase())) {
    void markRestaurantExpiredInDb(restaurantId, String(row.subscription_status), row.subscription_plan_id ?? null);
  }

  const effectiveStatus: EffectiveSubscriptionStatus =
    Number(row.is_active) === 0 ? 'SUSPENDED' : computed.status;

  const entitlement: RestaurantEntitlement = {
    restaurantId,
    status: effectiveStatus,
    isOperational: effectiveStatus === 'ACTIVE' || effectiveStatus === 'TRIAL',
    isExpired: effectiveStatus === 'EXPIRED',
    isTrial: effectiveStatus === 'TRIAL',
    isSuspended: effectiveStatus === 'SUSPENDED',
    planId: row.subscription_plan_id ?? null,
    planCode: row.plan_code ?? null,
    planName: row.plan_name ?? null,
    maxTables: Number(row.max_tables ?? 0),
    maxMenuItems: Number(row.max_menu_items ?? 0),
    maxStaff: Number(row.max_staff ?? 0),
    gamesEnabled: Number(row.games_enabled ?? 0) === 1,
    analyticsEnabled: Number(row.analytics_enabled ?? 0) === 1,
    inventoryEnabled: Number(row.inventory_enabled ?? 0) === 1,
    expiresAtIso: computed.expiresAtIso,
    expiresAtMs: computed.expiresAtMs,
    timezone: row.timezone || DEFAULT_RESTAURANT_TIMEZONE,
    cachedAtMs: Date.now(),
  };

  if (store) {
    try {
      const ttlSeconds = entitlement.expiresAtMs
        ? Math.max(1, Math.min(300, Math.floor((entitlement.expiresAtMs - Date.now()) / 1000)))
        : 120;
      await store.set(key, JSON.stringify(entitlement), 'EX', ttlSeconds);
    } catch {
      // Best-effort cache write.
    }
  }

  return entitlement;
}

export const requireActiveSubscription: RequestHandler = async (req, res, next) => {
  const restaurantId = resolveTenantRestaurantId(req as AuthedRequest, res);
  if (!restaurantId) return;
  const ent = await getRestaurantEntitlement(restaurantId);
  if (!ent) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }
  if (ent.isSuspended) {
    res.status(403).json({
      error: 'Your SoftDine subscription is currently suspended. Contact SoftDine support for assistance.',
      code: 'SUBSCRIPTION_SUSPENDED',
    });
    return;
  }
  if (!ent.isOperational) {
    res.status(403).json({
      error: 'Your SoftDine subscription has expired. Renew your subscription to resume restaurant operations.',
      code: 'SUBSCRIPTION_EXPIRED',
    });
    return;
  }
  next();
};

export async function notifySubscriptionEvent(
  restaurantId: string,
  reminderType: string,
  cycleKey: string,
  content: { title: string; message: string; emailSubject?: string; emailText?: string }
): Promise<void> {
  try {
    const db = getDb();
    let inserted = false;
    await withDatabaseTenant(restaurantId, async () => {
      setDatabaseSystemAccess(true);
      const res = await db
        .prepare(
          `INSERT INTO subscription_reminders (id, restaurant_id, reminder_type, cycle_key, channel, status)
           VALUES (?, ?, ?, ?, 'ALL', 'SENT')
           ON CONFLICT (restaurant_id, reminder_type, cycle_key) DO NOTHING`
        )
        .run(id('srem'), restaurantId, reminderType, cycleKey);
      inserted = res.changes === 1;
      if (inserted) {
        await db
          .prepare(
            `INSERT INTO notifications (id, restaurant_id, target_role, type, title, message, channel)
             VALUES (?, ?, 'OWNER', ?, ?, ?, 'IN_APP')`
          )
          .run(id('ntf'), restaurantId, `SUBSCRIPTION_${reminderType}`, content.title, content.message);

        const owner = (await db
          .prepare(
            `SELECT email FROM users
             WHERE restaurant_id = ? AND role = 'OWNER' AND is_active = 1
             ORDER BY created_at, id LIMIT 1`
          )
          .get(restaurantId)) as { email?: string } | undefined;

        if (owner?.email) {
          await enqueueSecurityEmail(
            {
              dedupKey: `sub:${restaurantId}:${reminderType}:${cycleKey}`,
              restaurantId,
              to: owner.email,
              category: 'account',
              subject: content.emailSubject || content.title,
              text: content.emailText || content.message,
            },
            db
          );
        }
      }
    });
  } catch {
    // Notification failures must never interfere with subscription functionality.
  }
}

export async function getSubscriptionOverview(restaurantId: string) {
  const db = getDb();
  const ent = await getRestaurantEntitlement(restaurantId);
  const [plans, restaurant, scheduledChange, transactions, usageRow, lastPaidTx, events, requests] = await Promise.all([
    db.prepare('SELECT * FROM plans WHERE is_active = 1 ORDER BY display_order ASC, monthly_price ASC').all() as Promise<PlanRow[]>,
    db
      .prepare(
        `SELECT id, name, slug, email, timezone, is_active, subscription_plan_id, subscription_status,
                billing_cycle, trial_ends_at, subscription_ends_at, subscription_activated_at,
                current_period_start, auto_renew, cancel_at_period_end, scheduled_plan_id,
                scheduled_change_at, scheduled_change_reason, trial_used, created_at
         FROM restaurants WHERE id = ?`
      )
      .get(restaurantId) as Promise<Record<string, any> | undefined>,
    db
      .prepare(
        `SELECT sc.*, tp.name AS target_plan_name, tp.code AS target_plan_code, tp.monthly_price AS target_monthly_price, tp.annual_price AS target_annual_price
         FROM scheduled_plan_changes sc
         JOIN plans tp ON tp.id = sc.target_plan_id
         WHERE sc.restaurant_id = ? AND sc.status = 'SCHEDULED'
         ORDER BY sc.created_at DESC LIMIT 1`
      )
      .get(restaurantId) as Promise<Record<string, any> | undefined>,
    db
      .prepare(
        `SELECT st.*, p.name AS plan_name, p.code AS plan_code, pp.name AS previous_plan_name
         FROM subscription_transactions st
         JOIN plans p ON p.id = st.plan_id
         LEFT JOIN plans pp ON pp.id = st.previous_plan_id
         WHERE st.restaurant_id = ?
         ORDER BY st.created_at DESC LIMIT 50`
      )
      .all(restaurantId) as Promise<Array<Record<string, any>>>,
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*)::int FROM tables WHERE restaurant_id = ?) AS tables_count,
           (SELECT COUNT(*)::int FROM menu_items WHERE restaurant_id = ?) AS menu_items_count,
           (SELECT COUNT(*)::int FROM users WHERE restaurant_id = ? AND role IN ('MANAGER','WAITER','CASHIER','KITCHEN_STAFF') AND is_active = 1) AS staff_count`
      )
      .get(restaurantId, restaurantId, restaurantId) as Promise<{ tables_count: number; menu_items_count: number; staff_count: number }>,
    db
      .prepare(
        `SELECT st.*, p.name AS plan_name
         FROM subscription_transactions st
         JOIN plans p ON p.id = st.plan_id
         WHERE st.restaurant_id = ? AND st.payment_status = 'PAID'
         ORDER BY st.verified_at DESC NULLS LAST, st.created_at DESC LIMIT 1`
      )
      .get(restaurantId) as Promise<Record<string, any> | undefined>,
    db
      .prepare(
        `SELECT * FROM subscription_events WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 25`
      )
      .all(restaurantId) as Promise<Array<Record<string, any>>>,
    db
      .prepare(
        `SELECT sr.*, cp.name AS current_plan_name, rp.name AS requested_plan_name
         FROM subscription_requests sr
         LEFT JOIN plans cp ON cp.id = sr.current_plan_id
         JOIN plans rp ON rp.id = sr.requested_plan_id
         WHERE sr.restaurant_id = ?
         ORDER BY sr.created_at DESC LIMIT 30`
      )
      .all(restaurantId) as Promise<Array<Record<string, any>>>,
  ]);

  if (!restaurant) return null;

  const computed: ComputedSubscriptionState = computeSubscriptionState(restaurant);
  const effectiveStatus = ent?.status ?? computed.status;
  const currentPlan = plans.find((p) => p.id === restaurant.subscription_plan_id) ?? null;
  const timezone = restaurant.timezone || DEFAULT_RESTAURANT_TIMEZONE;
  const nextRenewalPlan = scheduledChange
    ? plans.find((p) => p.id === scheduledChange.target_plan_id) ?? currentPlan
    : currentPlan;
  const billingCycle: BillingInterval = restaurant.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY';
  const nextRenewalAmount = nextRenewalPlan
    ? billingCycle === 'YEARLY'
      ? Number(nextRenewalPlan.annual_price)
      : Number(nextRenewalPlan.monthly_price)
    : 0;

  const annotatedPlans = plans.map((plan) => {
    const isCurrent = currentPlan?.id === plan.id;
    const isScheduled = scheduledChange?.target_plan_id === plan.id;
    let relation: 'CURRENT' | 'SCHEDULED' | 'UPGRADE' | 'DOWNGRADE' | 'SELECT' = 'SELECT';
    if (isCurrent) relation = 'CURRENT';
    else if (isScheduled) relation = 'SCHEDULED';
    else if (currentPlan) {
      relation = Number(plan.monthly_price) > Number(currentPlan.monthly_price) ? 'UPGRADE' : 'DOWNGRADE';
    }
    return {
      ...plan,
      relation,
      isCurrent,
      isScheduled,
    };
  });

  return {
    restaurant: {
      ...restaurant,
      subscription_status: effectiveStatus,
      timezone,
    },
    subscription: {
      status: effectiveStatus,
      rawStatus: computed.rawStatus,
      isOperational: effectiveStatus === 'ACTIVE' || effectiveStatus === 'TRIAL',
      isExpired: effectiveStatus === 'EXPIRED',
      isTrial: effectiveStatus === 'TRIAL',
      isSuspended: effectiveStatus === 'SUSPENDED',
      missingExpiryTimestamp: computed.missingExpiryTimestamp,
      planId: currentPlan?.id ?? null,
      planCode: currentPlan?.code ?? null,
      planName: currentPlan?.name ?? null,
      monthlyPrice: currentPlan ? Number(currentPlan.monthly_price) : 0,
      annualPrice: currentPlan ? Number(currentPlan.annual_price) : 0,
      billingCycle,
      timezone,
      activatedAt: restaurant.subscription_activated_at || restaurant.created_at || null,
      activatedAtFormatted: formatInTimezone(restaurant.subscription_activated_at || restaurant.created_at, timezone),
      currentPeriodStart: computed.periodStartIso,
      currentPeriodStartFormatted: formatInTimezone(computed.periodStartIso, timezone),
      expiresAt: computed.expiresAtIso,
      expiresAtFormatted: formatInTimezone(computed.expiresAtIso, timezone),
      remainingDays: computed.remainingDays,
      remainingMs: computed.remainingMs,
      progressPercent: computed.progressPercent,
      nextRenewalDate: computed.expiresAtIso,
      nextRenewalDateFormatted: formatInTimezone(computed.expiresAtIso, timezone),
      nextRenewalAmount,
      autoRenewSupported: false,
      autoRenewEnabled: Boolean(restaurant.auto_renew),
      cancelAtPeriodEnd: Boolean(restaurant.cancel_at_period_end),
      scheduledChange: scheduledChange || null,
      lastPayment: lastPaidTx || null,
    },
    usage: {
      tables: Number(usageRow?.tables_count ?? 0),
      menuItems: Number(usageRow?.menu_items_count ?? 0),
      staff: Number(usageRow?.staff_count ?? 0),
    },
    plans: annotatedPlans,
    transactions,
    events,
    requests,
    billingMode: 'MANUAL_REQUEST' as const,
    paymentGatewayConfigured: isSubscriptionPaymentConfigured(),
  };
}

export async function buildPlanChangeQuote(params: {
  restaurantId: string;
  targetPlanIdOrCode: string;
  actionType: SubscriptionActionType;
  billingCycle?: BillingInterval;
  nowMs?: number;
}) {
  const nowMs = params.nowMs ?? Date.now();
  const db = getDb();
  const [restaurant, targetPlan, usage] = await Promise.all([
    db
      .prepare(
        `SELECT r.*, p.id AS p_id, p.code AS p_code, p.name AS p_name,
                p.monthly_price AS p_monthly_price, p.annual_price AS p_annual_price,
                p.max_tables AS p_max_tables, p.max_menu_items AS p_max_menu_items, p.max_staff AS p_max_staff,
                p.games_enabled AS p_games_enabled, p.analytics_enabled AS p_analytics_enabled, p.inventory_enabled AS p_inventory_enabled
         FROM restaurants r
         LEFT JOIN plans p ON p.id = r.subscription_plan_id
         WHERE r.id = ?`
      )
      .get(params.restaurantId) as Promise<Record<string, any> | undefined>,
    db
      .prepare('SELECT * FROM plans WHERE (id = ? OR code = ?) AND is_active = 1 LIMIT 1')
      .get(params.targetPlanIdOrCode, params.targetPlanIdOrCode) as Promise<PlanRow | undefined>,
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*)::int FROM tables WHERE restaurant_id = ?) AS tables_count,
           (SELECT COUNT(*)::int FROM menu_items WHERE restaurant_id = ?) AS menu_items_count,
           (SELECT COUNT(*)::int FROM users WHERE restaurant_id = ? AND role IN ('MANAGER','WAITER','CASHIER','KITCHEN_STAFF') AND is_active = 1) AS staff_count`
      )
      .get(params.restaurantId, params.restaurantId, params.restaurantId) as Promise<{
      tables_count: number;
      menu_items_count: number;
      staff_count: number;
    }>,
  ]);

  if (!restaurant) throw new Error('Restaurant not found');
  if (!targetPlan) throw new Error('Selected plan not found');

  const computed = computeSubscriptionState(restaurant, nowMs);
  const currentBillingCycle: BillingInterval = restaurant.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY';
  const billingCycle: BillingInterval = params.billingCycle ?? currentBillingCycle;
  const months = billingIntervalMonths(billingCycle);
  const currentMonthly = Number(restaurant.p_monthly_price ?? 0);
  const targetMonthly = Number(targetPlan.monthly_price);
  const targetCyclePrice = billingCycle === 'YEARLY' ? Number(targetPlan.annual_price) : targetMonthly;
  const currentActualCyclePrice =
    currentBillingCycle === 'YEARLY' ? Number(restaurant.p_annual_price ?? currentMonthly * 12) : currentMonthly;

  const actionType = params.actionType;
  if (actionType === 'UPGRADE') {
    if (!computed.isOperational || computed.isTrial) {
      throw new Error('Prorated upgrades apply only to active paid subscriptions. Choose purchase or trial conversion instead.');
    }
    if (targetMonthly <= currentMonthly) {
      throw new Error('Selected plan is not higher than your current plan.');
    }
  } else if (actionType === 'BILLING_CYCLE_CHANGE') {
    if (!computed.isOperational || computed.isTrial) {
      throw new Error('Billing cycle conversion applies only to active paid subscriptions.');
    }
    if (targetPlan.id !== restaurant.subscription_plan_id || billingCycle === currentBillingCycle) {
      throw new Error('Billing cycle conversion requires the same plan with a different billing interval.');
    }
  } else if (actionType === 'DOWNGRADE') {
    if (!computed.isOperational || computed.isTrial) {
      throw new Error('Downgrades can only be scheduled for active paid subscriptions.');
    }
    if (targetMonthly >= currentMonthly) {
      throw new Error('Selected plan is not lower than your current plan.');
    }
  }

  let amountPaise = 0;
  let taxPaise = 0;
  let totalPaise = 0;
  let unusedCreditPaise = 0;
  const requestedStandardPaise = rupeesToPaise(targetCyclePrice);
  let effectiveAt: string;
  let expiresAt: string;

  const periodStartMs = computed.periodStartIso ? Date.parse(computed.periodStartIso) : nowMs;
  const periodEndMs = computed.expiresAtMs ?? addCalendarMonths(new Date(nowMs), billingIntervalMonths(currentBillingCycle)).getTime();

  if (actionType === 'UPGRADE' && billingCycle === currentBillingCycle) {
    const proration = calculateProratedUpgradePaise({
      currentPricePaise: rupeesToPaise(currentActualCyclePrice),
      newPricePaise: requestedStandardPaise,
      periodStartMs,
      periodEndMs,
      nowMs,
    });
    unusedCreditPaise = calculateUnusedCreditPaise({
      currentCyclePricePaise: rupeesToPaise(currentActualCyclePrice),
      periodStartMs,
      periodEndMs,
      nowMs,
    }).unusedCreditPaise;
    amountPaise = proration.proratedPaise;
    taxPaise = proration.taxPaise;
    totalPaise = proration.totalPaise;
    effectiveAt = new Date(nowMs).toISOString();
    expiresAt = new Date(periodEndMs).toISOString();
  } else if (
    (actionType === 'UPGRADE' && billingCycle !== currentBillingCycle) ||
    actionType === 'BILLING_CYCLE_CHANGE'
  ) {
    const conversion = calculateCrossCycleConversionPaise({
      currentCyclePricePaise: rupeesToPaise(currentActualCyclePrice),
      targetCyclePricePaise: requestedStandardPaise,
      periodStartMs,
      periodEndMs,
      nowMs,
    });
    unusedCreditPaise = conversion.unusedCreditPaise;
    amountPaise = conversion.netAmountPaise;
    taxPaise = conversion.taxPaise;
    totalPaise = conversion.totalPaise;
    effectiveAt = new Date(nowMs).toISOString();
    expiresAt = addCalendarMonths(new Date(nowMs), months).toISOString();
  } else if (actionType === 'DOWNGRADE') {
    effectiveAt = computed.expiresAtIso ?? new Date(nowMs).toISOString();
    expiresAt = effectiveAt;
  } else {
    // RENEWAL, TRIAL_CONVERSION, REACTIVATION, NEW_SUBSCRIPTION
    const pricing = calculateTaxAndTotalPaise(requestedStandardPaise);
    amountPaise = pricing.amountPaise;
    taxPaise = pricing.taxPaise;
    totalPaise = pricing.totalPaise;

    if (actionType === 'RENEWAL' && computed.status === 'ACTIVE' && computed.expiresAtMs && computed.expiresAtMs > nowMs) {
      effectiveAt = new Date(nowMs).toISOString();
      expiresAt = addCalendarMonths(new Date(computed.expiresAtMs), months).toISOString();
    } else {
      effectiveAt = new Date(nowMs).toISOString();
      expiresAt = addCalendarMonths(new Date(nowMs), months).toISOString();
    }
  }

  const exceededLimits: Array<{ resource: string; current: number; limit: number }> = [];
  if (targetPlan.max_tables !== -1 && usage.tables_count > targetPlan.max_tables) {
    exceededLimits.push({ resource: 'tables', current: usage.tables_count, limit: targetPlan.max_tables });
  }
  if (targetPlan.max_menu_items !== -1 && usage.menu_items_count > targetPlan.max_menu_items) {
    exceededLimits.push({ resource: 'menuItems', current: usage.menu_items_count, limit: targetPlan.max_menu_items });
  }
  if (targetPlan.max_staff !== -1 && usage.staff_count > targetPlan.max_staff) {
    exceededLimits.push({ resource: 'staff', current: usage.staff_count, limit: targetPlan.max_staff });
  }

  const featuresGained: string[] = [];
  const featuresLost: string[] = [];
  const featureChecks: Array<[string, number, number]> = [
    ['Wait & Play Customer Games', Number(restaurant.p_games_enabled ?? 0), Number(targetPlan.games_enabled)],
    ['Advanced Analytics & Reports', Number(restaurant.p_analytics_enabled ?? 0), Number(targetPlan.analytics_enabled)],
    ['Recipe Inventory Management', Number(restaurant.p_inventory_enabled ?? 0), Number(targetPlan.inventory_enabled)],
  ];
  for (const [label, curVal, nextVal] of featureChecks) {
    if (curVal === 0 && nextVal === 1) featuresGained.push(label);
    if (curVal === 1 && nextVal === 0) featuresLost.push(label);
  }

  const payload: SignedQuotePayload = {
    restaurantId: params.restaurantId,
    actionType,
    currentPlanId: restaurant.subscription_plan_id ?? null,
    targetPlanId: targetPlan.id,
    billingCycle,
    amountPaise,
    taxPaise,
    totalPaise,
    effectiveAt,
    expiresAt,
    quoteExpiresAtMs: nowMs + 15 * 60_000,
  };

  return {
    payload,
    quoteSignature: signSubscriptionQuote(payload),
    summary: {
      currentPlanName: restaurant.p_name || 'None',
      currentBillingCycle,
      currentPlanPrice: currentActualCyclePrice,
      targetPlanName: targetPlan.name,
      targetPlanCode: targetPlan.code,
      requestedBillingCycle: billingCycle,
      requestedDurationMonths: months,
      newPlanPrice: targetCyclePrice,
      requestedStandardPrice: requestedStandardPaise / 100,
      requestedStandardPaise,
      unusedCreditAmount: unusedCreditPaise / 100,
      unusedCreditPaise,
      remainingDays: computed.remainingDays,
      proratedAmount: amountPaise / 100,
      taxAmount: taxPaise / 100,
      totalPayable: totalPaise / 100,
      nextRenewalAmount: targetCyclePrice,
      effectiveAt,
      expiresAt,
      featuresGained,
      featuresLost,
      exceededLimits,
      limitChanges: {
        tables: { from: Number(restaurant.p_max_tables ?? 0), to: targetPlan.max_tables },
        menuItems: { from: Number(restaurant.p_max_menu_items ?? 0), to: targetPlan.max_menu_items },
        staff: { from: Number(restaurant.p_max_staff ?? 0), to: targetPlan.max_staff },
      },
    },
  };
}

export async function createSubscriptionOrder(params: {
  restaurantId: string;
  userId: string;
  quotePayload: SignedQuotePayload;
  quoteSignature: string;
  idempotencyKey: string;
}) {
  if (!isSubscriptionPaymentConfigured()) {
    throw new Error('Subscription online payments are not configured on this server.');
  }
  if (params.quotePayload.restaurantId !== params.restaurantId) {
    throw new Error('Quote does not match this restaurant.');
  }
  if (!verifySubscriptionQuote(params.quotePayload, params.quoteSignature)) {
    throw new Error('Pricing quote is invalid or expired. Please refresh and try again.');
  }
  if (params.quotePayload.totalPaise <= 0) {
    throw new Error('Payable amount must be greater than zero.');
  }

  const db = getDb();
  const existing = (await db
    .prepare('SELECT * FROM subscription_transactions WHERE idempotency_key = ? AND restaurant_id = ?')
    .get(params.idempotencyKey, params.restaurantId)) as Record<string, any> | undefined;
  if (existing && existing.razorpay_order_id) {
    return {
      transactionId: existing.id,
      razorpayOrderId: existing.razorpay_order_id,
      razorpayKeyId: process.env.RAZORPAY_KEY_ID!.trim(),
      amountPaise: Number(existing.total_paise),
      currency: existing.currency,
    };
  }

  const keyId = process.env.RAZORPAY_KEY_ID!.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET!.trim();
  const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const receipt = `sdsub_${crypto.randomBytes(8).toString('hex')}`;

  const rzpResponse = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: params.quotePayload.totalPaise,
      currency: 'INR',
      receipt,
      notes: {
        restaurant_id: params.restaurantId,
        plan_id: params.quotePayload.targetPlanId,
        action_type: params.quotePayload.actionType,
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!rzpResponse.ok) {
    throw new Error('Unable to initiate Razorpay order. Please try again.');
  }
  const rzpOrder = (await rzpResponse.json()) as { id: string; amount: number; currency: string };
  if (!rzpOrder?.id || Number(rzpOrder.amount) !== params.quotePayload.totalPaise) {
    throw new Error('Payment provider returned an inconsistent order.');
  }

  const txId = id('stx');
  await withDatabaseTenant(params.restaurantId, async () => {
    setDatabaseSystemAccess(true);
    await db
      .prepare(
        `INSERT INTO subscription_transactions
         (id, restaurant_id, plan_id, previous_plan_id, payment_type, billing_cycle,
          amount_paise, tax_paise, total_paise, currency, payment_method, payment_status,
          razorpay_order_id, idempotency_key, quote_signature, validity_start, validity_end, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', 'RAZORPAY', 'PENDING', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        txId,
        params.restaurantId,
        params.quotePayload.targetPlanId,
        params.quotePayload.currentPlanId,
        params.quotePayload.actionType,
        params.quotePayload.billingCycle,
        params.quotePayload.amountPaise,
        params.quotePayload.taxPaise,
        params.quotePayload.totalPaise,
        rzpOrder.id,
        params.idempotencyKey,
        params.quoteSignature,
        params.quotePayload.effectiveAt,
        params.quotePayload.expiresAt,
        params.userId
      );
  });

  return {
    transactionId: txId,
    razorpayOrderId: rzpOrder.id,
    razorpayKeyId: keyId,
    amountPaise: params.quotePayload.totalPaise,
    currency: 'INR',
  };
}

export function verifyRazorpaySignature(orderId: string, paymentId: string, signature: string): boolean {
  const secret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (!secret || !orderId || !paymentId || !signature || !/^[0-9a-f]{64}$/i.test(signature)) {
    return false;
  }
  const expected = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
}

export async function applyVerifiedSubscriptionTransaction(params: {
  restaurantId: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature?: string;
  source: 'CALLBACK' | 'WEBHOOK' | 'RECONCILE';
}) {
  const result = await withTransaction(async (tx) => {
    let appliedRestaurantId = params.restaurantId;
    return withDatabaseTenant(params.restaurantId, async () => {
      setDatabaseSystemAccess(true);
      const subTx = (await tx
        .prepare(
          `SELECT * FROM subscription_transactions
           WHERE razorpay_order_id = ? AND restaurant_id = ? FOR UPDATE`
        )
        .get(params.razorpayOrderId, params.restaurantId)) as Record<string, any> | undefined;

      if (!subTx) {
        throw new Error('Subscription transaction not found');
      }
      if (subTx.payment_status === 'PAID') {
        return { alreadyProcessed: true, transaction: subTx };
      }

      const restaurant = (await tx
        .prepare('SELECT * FROM restaurants WHERE id = ? FOR UPDATE')
        .get(params.restaurantId)) as Record<string, any> | undefined;
      if (!restaurant) throw new Error('Restaurant not found');

      const now = new Date();
      const nowIso = now.toISOString();
      const months = subTx.billing_cycle === 'YEARLY' ? 12 : 1;
      const computed = computeSubscriptionState(restaurant, now.getTime());

      // Check for scheduled downgrade if this is a renewal.
      let effectiveTargetPlanId = subTx.plan_id as string;
      const scheduled = (await tx
        .prepare(
          `SELECT * FROM scheduled_plan_changes
           WHERE restaurant_id = ? AND status = 'SCHEDULED'
           ORDER BY created_at DESC LIMIT 1 FOR UPDATE`
        )
        .get(params.restaurantId)) as Record<string, any> | undefined;

      if (subTx.payment_type === 'RENEWAL' && scheduled) {
        effectiveTargetPlanId = scheduled.target_plan_id;
        await tx
          .prepare(`UPDATE scheduled_plan_changes SET status = 'APPLIED', applied_at = ? WHERE id = ?`)
          .run(nowIso, scheduled.id);
      }

      let newPeriodStart = nowIso;
      let newExpiresAt: string;

      if (subTx.payment_type === 'UPGRADE') {
        // Upgrades preserve current expiry date.
        newPeriodStart = computed.periodStartIso ?? nowIso;
        newExpiresAt = computed.expiresAtIso ?? addCalendarMonths(now, months).toISOString();
      } else if (
        subTx.payment_type === 'RENEWAL' &&
        computed.status === 'ACTIVE' &&
        computed.expiresAtMs &&
        computed.expiresAtMs > now.getTime()
      ) {
        // Early renewal extends from existing expiry date.
        newPeriodStart = computed.periodStartIso ?? nowIso;
        newExpiresAt = addCalendarMonths(new Date(computed.expiresAtMs), months).toISOString();
      } else {
        newPeriodStart = nowIso;
        newExpiresAt = addCalendarMonths(now, months).toISOString();
      }

      const invoiceNumber = subTx.invoice_number || generateSubscriptionInvoiceNumber(now);
      const subId = id('sub');
      const periodId = id('sper');

      await tx
        .prepare(
          `INSERT INTO subscriptions
           (id, restaurant_id, plan_id, billing_cycle, status, amount, started_at, expires_at,
            razorpay_order_id, razorpay_payment_id, razorpay_signature)
           VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          subId,
          params.restaurantId,
          effectiveTargetPlanId,
          subTx.billing_cycle,
          Number(subTx.total_paise) / 100,
          newPeriodStart,
          newExpiresAt,
          params.razorpayOrderId,
          params.razorpayPaymentId,
          params.razorpaySignature ?? ''
        );

      await tx
        .prepare(
          `INSERT INTO subscription_periods
           (id, restaurant_id, plan_id, billing_cycle, status, started_at, ends_at, amount_paise, is_trial, source)
           VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?, 0, ?)`
        )
        .run(
          periodId,
          params.restaurantId,
          effectiveTargetPlanId,
          subTx.billing_cycle,
          newPeriodStart,
          newExpiresAt,
          Number(subTx.total_paise),
          subTx.payment_type
        );

      const updatedTx = (await tx
        .prepare(
          `UPDATE subscription_transactions
           SET payment_status = 'PAID',
               razorpay_payment_id = ?,
               razorpay_signature = COALESCE(NULLIF(?, ''), razorpay_signature),
               subscription_id = ?,
               period_id = ?,
               invoice_number = ?,
               validity_start = ?,
               validity_end = ?,
               verified_at = ?
           WHERE id = ?
           RETURNING *`
        )
        .get(
          params.razorpayPaymentId,
          params.razorpaySignature ?? '',
          subId,
          periodId,
          invoiceNumber,
          newPeriodStart,
          newExpiresAt,
          nowIso,
          subTx.id
        )) as Record<string, any>;

      await tx
        .prepare(
          `UPDATE restaurants
           SET subscription_plan_id = ?,
               subscription_status = 'ACTIVE',
               billing_cycle = ?,
               subscription_activated_at = COALESCE(subscription_activated_at, ?),
               current_period_start = ?,
               subscription_ends_at = ?,
               cancel_at_period_end = 0,
               scheduled_plan_id = CASE WHEN ? THEN NULL ELSE scheduled_plan_id END,
               scheduled_change_at = CASE WHEN ? THEN NULL ELSE scheduled_change_at END,
               scheduled_change_reason = CASE WHEN ? THEN '' ELSE scheduled_change_reason END
           WHERE id = ?`
        )
        .run(
          effectiveTargetPlanId,
          subTx.billing_cycle,
          nowIso,
          newPeriodStart,
          newExpiresAt,
          subTx.payment_type === 'RENEWAL' && scheduled ? 1 : 0,
          subTx.payment_type === 'RENEWAL' && scheduled ? 1 : 0,
          subTx.payment_type === 'RENEWAL' && scheduled ? 1 : 0,
          params.restaurantId
        );

      await tx
        .prepare(
          `INSERT INTO subscription_events
           (id, restaurant_id, event_type, previous_status, new_status, previous_plan_id, new_plan_id, actor_type, actor_id, metadata_json)
           VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?)`
        )
        .run(
          id('sev'),
          params.restaurantId,
          subTx.payment_type === 'UPGRADE' ? 'PLAN_UPGRADED' : subTx.payment_type === 'RENEWAL' ? 'SUBSCRIPTION_RENEWED' : 'SUBSCRIPTION_ACTIVATED',
          computed.status,
          restaurant.subscription_plan_id ?? '',
          effectiveTargetPlanId,
          params.source,
          params.razorpayPaymentId,
          JSON.stringify({ invoiceNumber, totalPaise: subTx.total_paise, expiresAt: newExpiresAt })
        );

      appliedRestaurantId = params.restaurantId;
      return { alreadyProcessed: false, transaction: updatedTx, restaurantId: appliedRestaurantId };
    });
  });

  await invalidateSubscriptionCache(params.restaurantId);
  if (!result.alreadyProcessed) {
    const txRow = result.transaction;
    await notifySubscriptionEvent(params.restaurantId, `PAID_${txRow.id}`, txRow.id, {
      title: 'SoftDine subscription payment confirmed',
      message: `Payment of ₹${(Number(txRow.total_paise) / 100).toFixed(2)} confirmed (Invoice ${txRow.invoice_number}).`,
    });
  }
  return result;
}

export async function scheduleDowngrade(params: {
  restaurantId: string;
  userId: string;
  targetPlanId: string;
  keepTableIds?: string[];
  keepStaffIds?: string[];
  reason?: string;
}) {
  const quote = await buildPlanChangeQuote({
    restaurantId: params.restaurantId,
    targetPlanIdOrCode: params.targetPlanId,
    actionType: 'DOWNGRADE',
  });

  const record = await withTransaction(async (tx) => {
    return withDatabaseTenant(params.restaurantId, async () => {
      setDatabaseSystemAccess(true);
      await tx
        .prepare(
          `UPDATE scheduled_plan_changes
           SET status = 'CANCELLED', cancelled_at = ?
           WHERE restaurant_id = ? AND status = 'SCHEDULED'`
        )
        .run(new Date().toISOString(), params.restaurantId);

      const changeId = id('sch');
      const created = await tx
        .prepare(
          `INSERT INTO scheduled_plan_changes
           (id, restaurant_id, current_plan_id, target_plan_id, change_type, status,
            effective_at, keep_table_ids_json, keep_staff_ids_json, reason, created_by_user_id)
           VALUES (?, ?, ?, ?, 'DOWNGRADE', 'SCHEDULED', ?, ?, ?, ?, ?)
           RETURNING *`
        )
        .get(
          changeId,
          params.restaurantId,
          quote.payload.currentPlanId,
          quote.payload.targetPlanId,
          quote.payload.effectiveAt,
          JSON.stringify(params.keepTableIds ?? []),
          JSON.stringify(params.keepStaffIds ?? []),
          params.reason ?? 'Owner scheduled downgrade',
          params.userId
        );

      await tx
        .prepare(
          `UPDATE restaurants
           SET scheduled_plan_id = ?, scheduled_change_at = ?, scheduled_change_reason = ?
           WHERE id = ?`
        )
        .run(
          quote.payload.targetPlanId,
          quote.payload.effectiveAt,
          params.reason ?? 'Owner scheduled downgrade',
          params.restaurantId
        );

      await tx
        .prepare(
          `INSERT INTO subscription_events
           (id, restaurant_id, event_type, previous_status, new_status, previous_plan_id, new_plan_id, actor_type, actor_id, metadata_json)
           VALUES (?, ?, 'DOWNGRADE_SCHEDULED', 'ACTIVE', 'ACTIVE', ?, ?, 'OWNER', ?, ?)`
        )
        .run(
          id('sev'),
          params.restaurantId,
          quote.payload.currentPlanId ?? '',
          quote.payload.targetPlanId,
          params.userId,
          JSON.stringify({ effectiveAt: quote.payload.effectiveAt })
        );

      return created;
    });
  });

  await invalidateSubscriptionCache(params.restaurantId);
  await notifySubscriptionEvent(params.restaurantId, 'DOWNGRADE_SCHEDULED', String((record as any).id), {
    title: 'Plan downgrade scheduled',
    message: `Your plan will change to ${quote.summary.targetPlanName} on ${formatInTimezone(quote.payload.effectiveAt)}.`,
  });

  return { scheduledChange: record, quote };
}

export async function cancelScheduledDowngrade(restaurantId: string, userId: string) {
  const cancelled = await withTransaction(async (tx) => {
    return withDatabaseTenant(restaurantId, async () => {
      setDatabaseSystemAccess(true);
      const updated = await tx
        .prepare(
          `UPDATE scheduled_plan_changes
           SET status = 'CANCELLED', cancelled_at = ?
           WHERE restaurant_id = ? AND status = 'SCHEDULED'
           RETURNING *`
        )
        .get(new Date().toISOString(), restaurantId);

      await tx
        .prepare(
          `UPDATE restaurants
           SET scheduled_plan_id = NULL, scheduled_change_at = NULL, scheduled_change_reason = ''
           WHERE id = ?`
        )
        .run(restaurantId);

      if (updated) {
        await tx
          .prepare(
            `INSERT INTO subscription_events
             (id, restaurant_id, event_type, previous_status, new_status, previous_plan_id, new_plan_id, actor_type, actor_id, metadata_json)
             VALUES (?, ?, 'DOWNGRADE_CANCELLED', 'ACTIVE', 'ACTIVE', ?, ?, 'OWNER', ?, '{}')`
          )
          .run(id('sev'), restaurantId, (updated as any).current_plan_id, (updated as any).target_plan_id, userId);
      }
      return updated;
    });
  });

  await invalidateSubscriptionCache(restaurantId);
  return cancelled;
}

export async function handleRazorpaySubscriptionWebhook(rawBody: Buffer, signature: string) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!secret) throw new Error('Razorpay webhook secret not configured');
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) {
    throw new Error('Invalid webhook signature');
  }
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'))) {
    throw new Error('Webhook signature verification failed');
  }

  const event = JSON.parse(rawBody.toString('utf8')) as {
    id?: string;
    event?: string;
    payload?: {
      payment?: { entity?: { id?: string; order_id?: string; amount?: number; status?: string; notes?: Record<string, string> } };
      order?: { entity?: { id?: string; notes?: Record<string, string> } };
      refund?: { entity?: { id?: string; payment_id?: string; amount?: number } };
    };
  };

  const eventId = event.id || crypto.createHash('sha256').update(rawBody).digest('hex');
  const eventType = event.event || 'unknown';
  const paymentEntity = event.payload?.payment?.entity;
  const orderId = paymentEntity?.order_id || event.payload?.order?.entity?.id || '';
  const paymentId = paymentEntity?.id || event.payload?.refund?.entity?.payment_id || '';
  const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');

  const db = getDb();
  let inserted = false;
  await withDatabaseTenant('system', async () => {
    setDatabaseSystemAccess(true);
    const res = await db
      .prepare(
        `INSERT INTO subscription_webhook_events
         (id, provider, event_id, event_type, razorpay_order_id, razorpay_payment_id, payload_hash, status, processed_at)
         VALUES (?, 'RAZORPAY', ?, ?, ?, ?, ?, 'PROCESSED', CURRENT_TIMESTAMP::text)
         ON CONFLICT (provider, event_id) DO NOTHING`
      )
      .run(id('swb'), eventId, eventType, orderId, paymentId, payloadHash);
    inserted = res.changes === 1;
  });

  if (!inserted) {
    return { duplicate: true, eventId, eventType };
  }

  if (orderId) {
    const txRow = (await db
      .prepare('SELECT id, restaurant_id, total_paise FROM subscription_transactions WHERE razorpay_order_id = ?')
      .get(orderId)) as { id: string; restaurant_id: string; total_paise: number } | undefined;

    if (txRow) {
      if ((eventType === 'payment.captured' || eventType === 'order.paid') && paymentId) {
        if (!paymentEntity?.amount || Number(paymentEntity.amount) === Number(txRow.total_paise)) {
          await applyVerifiedSubscriptionTransaction({
            restaurantId: txRow.restaurant_id,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
            source: 'WEBHOOK',
          });
        }
      } else if (eventType === 'payment.failed') {
        await withDatabaseTenant(txRow.restaurant_id, async () => {
          setDatabaseSystemAccess(true);
          await db
            .prepare(
              `UPDATE subscription_transactions SET payment_status = 'FAILED'
               WHERE id = ? AND payment_status = 'PENDING'`
            )
            .run(txRow.id);
        });
        await notifySubscriptionEvent(txRow.restaurant_id, `FAILED_${txRow.id}`, txRow.id, {
          title: 'SoftDine subscription payment failed',
          message: 'Your recent subscription payment failed. Your existing active validity remains unchanged until expiry.',
        });
      }
    }
  }

  if (eventType.startsWith('refund.') && paymentId) {
    const txRow = (await db
      .prepare('SELECT id, restaurant_id FROM subscription_transactions WHERE razorpay_payment_id = ?')
      .get(paymentId)) as { id: string; restaurant_id: string } | undefined;
    if (txRow) {
      await withDatabaseTenant(txRow.restaurant_id, async () => {
        setDatabaseSystemAccess(true);
        await db
          .prepare(
            `UPDATE subscription_transactions
             SET payment_status = 'REFUNDED', razorpay_refund_id = ?
             WHERE id = ?`
          )
          .run(event.payload?.refund?.entity?.id ?? '', txRow.id);
      });
    }
  }

  return { duplicate: false, eventId, eventType };
}

export async function runSubscriptionLifecycleSweep(): Promise<{ expiredCount: number; remindersSent: number }> {
  const db = getDb();
  let expiredCount = 0;
  let remindersSent = 0;

  const candidates = (await db
    .prepare(
      `SELECT r.id, r.name, r.subscription_plan_id, r.subscription_status, r.subscription_ends_at,
              r.trial_ends_at, r.timezone, p.name AS plan_name
       FROM restaurants r
       LEFT JOIN plans p ON p.id = r.subscription_plan_id
       WHERE r.subscription_status IN ('TRIAL', 'ACTIVE', 'EXPIRED')`
    )
    .all()) as Array<Record<string, any>>;

  const nowMs = Date.now();
  for (const row of candidates) {
    const computed = computeSubscriptionState(row, nowMs);
    if (computed.isExpired && ['TRIAL', 'ACTIVE'].includes(String(row.subscription_status).toUpperCase())) {
      await markRestaurantExpiredInDb(row.id, String(row.subscription_status), row.subscription_plan_id ?? null);
      await invalidateSubscriptionCache(row.id);
      expiredCount += 1;
    }

    if (computed.expiresAtMs) {
      const cycleKey = String(computed.expiresAtIso || '').slice(0, 10);
      const daysLeft = computed.remainingDays;
      let reminderType: string | null = null;
      let title = '';
      let message = '';

      if (computed.isOperational) {
        if (daysLeft === 7) {
          reminderType = 'EXPIRY_7D';
          title = 'Subscription expires in 7 days';
          message = `Your ${row.plan_name || 'SoftDine'} subscription expires in 7 days. Renew early to keep full validity.`;
        } else if (daysLeft === 3) {
          reminderType = 'EXPIRY_3D';
          title = 'Subscription expires in 3 days';
          message = `Your ${row.plan_name || 'SoftDine'} subscription expires in 3 days. Renew now to avoid interruption.`;
        } else if (daysLeft === 1) {
          reminderType = 'EXPIRY_1D';
          title = 'Subscription expires tomorrow';
          message = `Your ${row.plan_name || 'SoftDine'} subscription expires in 1 day. Renew now to avoid interruption.`;
        } else if (daysLeft === 0) {
          reminderType = 'EXPIRY_0D';
          title = 'Subscription expires today';
          message = `Your ${row.plan_name || 'SoftDine'} subscription expires today.`;
        }
      } else if (computed.isExpired && nowMs - computed.expiresAtMs > 86_400_000) {
        reminderType = 'POST_EXPIRY';
        title = 'Subscription expired';
        message = 'Your SoftDine subscription has expired. Renew your subscription to resume restaurant operations.';
      }

      if (reminderType && cycleKey) {
        await notifySubscriptionEvent(row.id, reminderType, cycleKey, { title, message });
        remindersSent += 1;
      }
    }
  }

  return { expiredCount, remindersSent };
}

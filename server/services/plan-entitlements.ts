import type { RequestHandler } from 'express';
import { type Database } from '../db/database.ts';
import { resolveTenantRestaurantId, type AuthedRequest } from '../middleware/auth.ts';
import { getRestaurantEntitlement } from './subscription-lifecycle.ts';

export type PlanCapacity = 'tables' | 'menuItems' | 'staff';
export type PlanFeature = 'games_enabled' | 'analytics_enabled' | 'inventory_enabled';

const PLAN_FEATURE_METADATA: Record<PlanFeature, { key: string; name: string }> = {
  games_enabled: { key: 'CUSTOMER_GAMES', name: 'Customer Games' },
  analytics_enabled: { key: 'ADVANCED_ANALYTICS', name: 'Advanced Analytics & Reports' },
  inventory_enabled: { key: 'INVENTORY_MANAGEMENT', name: 'Inventory & Recipe Management' },
};

const capacitySql: Record<PlanCapacity, { maximum: string; count: string }> = {
  tables: {
    maximum: 'max_tables',
    count: '(SELECT COUNT(*)::int FROM tables t WHERE t.restaurant_id = r.id)',
  },
  menuItems: {
    maximum: 'max_menu_items',
    count: '(SELECT COUNT(*)::int FROM menu_items m WHERE m.restaurant_id = r.id)',
  },
  staff: {
    maximum: 'max_staff',
    count: `((SELECT COUNT(*)::int FROM users u
              WHERE u.restaurant_id = r.id AND u.role IN ('MANAGER','WAITER','CASHIER','KITCHEN_STAFF') AND u.is_active = 1)
             + (SELECT COUNT(*)::int FROM staff_invitations i
                WHERE i.restaurant_id = r.id AND i.status = 'PENDING' AND i.expires_at::timestamptz > CURRENT_TIMESTAMP
                  AND (?::text IS NULL OR i.id <> ?::text)))`,
  },
};

export function hasPlanCapacity(current: number, maximum: number): boolean {
  return Number.isSafeInteger(current) && current >= 0 &&
    Number.isSafeInteger(maximum) && maximum >= 0 && current < maximum;
}

export async function lockPlanCapacity(
  txDb: Database,
  restaurantId: string,
  capacity: PlanCapacity,
  acceptingInvitationId: string | null = null
): Promise<{ configured: boolean; available: boolean }> {
  const selected = capacitySql[capacity];
  // Count after acquiring the lock so concurrent creators see committed changes.
  const locked = await txDb.prepare('SELECT id FROM restaurants WHERE id = ? FOR UPDATE').get(restaurantId);
  if (!locked) return { configured: false, available: false };
  const row = await txDb.prepare(`
    SELECT p.${selected.maximum} AS maximum, ${selected.count} AS current
    FROM restaurants r JOIN plans p ON p.id = r.subscription_plan_id
    WHERE r.id = ?
  `).get(...(capacity === 'staff' ? [acceptingInvitationId, acceptingInvitationId, restaurantId] : [restaurantId])) as { maximum: number; current: number } | undefined;
  if (!row) return { configured: false, available: false };
  return { configured: true, available: Number(row.maximum) === -1 || hasPlanCapacity(Number(row.current), Number(row.maximum)) };
}

export function requirePlanFeature(feature: PlanFeature): RequestHandler {
  return async (req, res, next) => {
    const restaurantId = resolveTenantRestaurantId(req as AuthedRequest, res);
    if (!restaurantId) return;
    const ent = await getRestaurantEntitlement(restaurantId);
    if (!ent) {
      res.status(404).json({ error: 'Restaurant not found' });
      return;
    }
    if (!ent.isOperational) {
      res.status(403).json({
        error: ent.isSuspended
          ? 'Your SoftDine subscription is currently suspended. Contact SoftDine support for assistance.'
          : 'Your SoftDine subscription has expired. Renew your subscription to resume restaurant operations.',
        code: ent.isSuspended ? 'SUBSCRIPTION_SUSPENDED' : 'SUBSCRIPTION_EXPIRED',
      });
      return;
    }
    const enabled =
      feature === 'games_enabled'
        ? ent.gamesEnabled
        : feature === 'analytics_enabled'
          ? ent.analyticsEnabled
          : ent.inventoryEnabled;
    if (!enabled) {
      const featureMeta = PLAN_FEATURE_METADATA[feature];
      res.status(403).json({
        error: `${featureMeta.name} is not included in your current subscription plan. Upgrade your plan to unlock this feature and enjoy more with SoftDine.`,
        code: 'PLAN_FEATURE_LOCKED',
        feature: featureMeta.key,
        featureName: featureMeta.name,
      });
      return;
    }
    next();
  };
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasPlanCapacity, lockPlanCapacity, requirePlanFeature } from '../server/services/plan-entitlements.ts';
import type { Database } from '../server/db/database.ts';
import * as lifecycle from '../server/services/subscription-lifecycle.ts';

describe('plan capacity', () => {
  it('rejects full, invalid and zero limits', () => {
    expect(hasPlanCapacity(9, 10)).toBe(true);
    expect(hasPlanCapacity(10, 10)).toBe(false);
    expect(hasPlanCapacity(0, 0)).toBe(false);
    expect(hasPlanCapacity(0, -1)).toBe(false);
    expect(hasPlanCapacity(NaN, 10)).toBe(false);
  });

  it('locks before counting and excludes the invitation being accepted', async () => {
    const calls: { sql: string; args: unknown[] }[] = [];
    const db = {
      prepare(sql: string) {
        return { async get(...args: unknown[]) {
          calls.push({ sql, args });
          return calls.length === 1 ? { id: 'r' } : { current: 9, maximum: 10 };
        } };
      },
    } as unknown as Database;
    expect(await lockPlanCapacity(db, 'r', 'staff', 'inv')).toEqual({ configured: true, available: true });
    expect(calls[0].sql).toContain('FOR UPDATE');
    expect(calls[1].args).toEqual(['inv', 'inv', 'r']);
  });
});

describe('requirePlanFeature entitlement enforcement', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockEntitlement(overrides: Partial<lifecycle.RestaurantEntitlement>) {
    vi.spyOn(lifecycle, 'getRestaurantEntitlement').mockResolvedValue({
      restaurantId: 'rest_1',
      status: 'ACTIVE',
      isOperational: true,
      isExpired: false,
      isTrial: false,
      isSuspended: false,
      planId: 'plan_starter',
      planCode: 'STARTER',
      planName: 'Starter Bistro',
      maxTables: 10,
      maxMenuItems: 40,
      maxStaff: 8,
      gamesEnabled: false,
      analyticsEnabled: false,
      inventoryEnabled: false,
      expiresAtIso: null,
      expiresAtMs: null,
      timezone: 'Asia/Kolkata',
      cachedAtMs: Date.now(),
      ...overrides,
    });
  }

  function createMockRes() {
    const res: any = { statusCode: 200, body: null };
    res.status = (code: number) => { res.statusCode = code; return res; };
    res.json = (payload: unknown) => { res.body = payload; return res; };
    return res;
  }

  it('returns standardized PLAN_FEATURE_LOCKED payload when feature is not included', async () => {
    mockEntitlement({ gamesEnabled: false, analyticsEnabled: false, inventoryEnabled: false });

    for (const [feature, expectedName] of [
      ['games_enabled', 'Customer Games'],
      ['analytics_enabled', 'Advanced Analytics & Reports'],
      ['inventory_enabled', 'Inventory & Recipe Management'],
    ] as const) {
      const req: any = { user: { role: 'OWNER', restaurantId: 'rest_1' }, params: {}, query: {}, body: {} };
      const res = createMockRes();
      const next = vi.fn();
      await requirePlanFeature(feature)(req, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
      expect(res.body).toMatchObject({
        code: 'PLAN_FEATURE_LOCKED',
        featureName: expectedName,
      });
      expect(res.body.error).toContain(`${expectedName} is not included in your current subscription plan.`);
      expect(res.body.error).not.toMatch(/SoftDine admin/i);
    }
  });

  it('allows access when the entitlement is enabled and operational', async () => {
    mockEntitlement({ gamesEnabled: true, analyticsEnabled: true, inventoryEnabled: true });
    const req: any = { user: { role: 'OWNER', restaurantId: 'rest_1' }, params: {}, query: {}, body: {} };
    const res = createMockRes();
    const next = vi.fn();
    await requirePlanFeature('inventory_enabled')(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(200);
  });

  it('distinguishes expired and suspended subscriptions from feature locks', async () => {
    mockEntitlement({ isOperational: false, isExpired: true, status: 'EXPIRED' });
    const req: any = { user: { role: 'OWNER', restaurantId: 'rest_1' }, params: {}, query: {}, body: {} };
    const res = createMockRes();
    const next = vi.fn();
    await requirePlanFeature('games_enabled')(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('SUBSCRIPTION_EXPIRED');
  });
});

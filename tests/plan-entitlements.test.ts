import { describe, expect, it } from 'vitest';
import { hasPlanCapacity, lockPlanCapacity } from '../server/services/plan-entitlements.ts';
import type { Database } from '../server/db/database.ts';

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

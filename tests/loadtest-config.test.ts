import { describe, expect, it } from 'vitest';
import { customersPerRestaurant, restaurantCount, staffRoles, targetHash, totalVUs, usersPerRestaurant } from '../scripts/loadtest/config.ts';

describe('load-test fixture configuration', () => {
  it('allocates 290 VUs across five independent restaurants', () => {
    expect(restaurantCount).toBe(5);
    expect(usersPerRestaurant).toBe(58);
    expect(totalVUs).toBe(290);
    expect(customersPerRestaurant).toBe(49);
    expect(staffRoles.filter(role => role === 'WAITER')).toHaveLength(5);
    for (const role of ['OWNER', 'MANAGER', 'KITCHEN_STAFF', 'CASHIER']) {
      expect(staffRoles.filter(value => value === role)).toHaveLength(1);
    }
  });
  it('matches pooled and direct URLs without including credentials', () => {
    const direct = 'postgresql://app:placeholder@ep-test.example/db_loadtest';
    const pooled = 'postgresql://migration:placeholder@ep-test-pooler.example/db_loadtest';
    expect(targetHash(direct)).toBe(targetHash(pooled));
    expect(targetHash(direct)).not.toBe(targetHash('postgresql://app:placeholder@ep-test.example/other_loadtest'));
  });
});

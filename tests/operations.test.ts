import { describe, expect, it } from 'vitest';
import { canTransitionOrder, isRestaurantTakingOrders, splitBillAmounts } from '../server/lib/operations.ts';
import { hasEnoughStock } from '../server/services/order-inventory.ts';

describe('restaurant operations rules', () => {
  it('uses the configured timezone and closes an overnight slot exactly at its end', () => {
    const hours = [{ day: 5, start: '22:00', end: '02:00' }];
    expect(isRestaurantTakingOrders('SCHEDULE', 'Asia/Kolkata', hours, new Date('2026-12-04T16:30:00Z'))).toBe(true);
    expect(isRestaurantTakingOrders('SCHEDULE', 'Asia/Kolkata', hours, new Date('2026-12-04T20:29:59Z'))).toBe(true);
    expect(isRestaurantTakingOrders('SCHEDULE', 'Asia/Kolkata', hours, new Date('2026-12-04T20:30:00Z'))).toBe(false);
    expect(isRestaurantTakingOrders('SCHEDULE', 'UTC', hours, new Date('2026-12-04T16:30:00Z'))).toBe(false);
    expect(isRestaurantTakingOrders('CLOSING', 'Asia/Kolkata', hours)).toBe(false);
    expect(isRestaurantTakingOrders('OPEN', 'Asia/Kolkata', [])).toBe(true);
  });

  it('requires the appropriate predecessor and protects fulfilled or terminal orders', () => {
    expect(canTransitionOrder('PENDING', 'ACCEPTED')).toBe(true);
    expect(canTransitionOrder('ACCEPTED', 'PREPARING')).toBe(true);
    expect(canTransitionOrder('PREPARING', 'READY')).toBe(true);
    expect(canTransitionOrder('READY', 'SERVED')).toBe(true);
    expect(canTransitionOrder('CANCELLED', 'READY')).toBe(false);
    expect(canTransitionOrder('COMPLETED', 'ACCEPTED')).toBe(false);
    expect(canTransitionOrder('PARTIALLY_READY', 'SERVED')).toBe(false);
    expect(canTransitionOrder('PREPARING', 'REJECTED')).toBe(false);
  });

  it('preserves all paise and avoids negative split parts', () => {
    expect(splitBillAmounts(100, 3)).toEqual([33.34, 33.33, 33.33]);
    const split = splitBillAmounts(0.06, 12);
    expect(split).toEqual([...Array(6).fill(0.01), ...Array(6).fill(0)]);
    expect(() => splitBillAmounts(-1, 2)).toThrow();
  });

  it('checks stock inclusive of reservations at the recipe precision', () => {
    expect(hasEnoughStock(0.3, 0.1, 0.2)).toBe(true);
    expect(hasEnoughStock(0.299, 0.1, 0.2)).toBe(false);
    expect(hasEnoughStock(1, 1, 0.001)).toBe(false);
  });
});

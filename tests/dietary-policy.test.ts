import { describe, expect, it } from 'vitest';
import {
  isMenuItemAllowedForRestaurant,
  isSupportedRestaurantType,
  isVegetarianOnlyRestaurant,
  normalizeVegetarianTags,
} from '../server/lib/vegetarian.ts';

describe('restaurant-specific dietary policy', () => {
  it('keeps vegetarian restaurant types under vegetarian-only enforcement', () => {
    expect(isVegetarianOnlyRestaurant('PURE_VEG', false)).toBe(true);
    expect(isMenuItemAllowedForRestaurant({ restaurant_type: 'PURE_VEG' }, { is_veg: 0, dietary_type: 'NON_VEG' })).toBe(false);
    expect(isMenuItemAllowedForRestaurant({ restaurant_type: 'PURE_VEG' }, { is_veg: 1, dietary_type: 'VEGETARIAN' })).toBe(true);
  });

  it.each(['MIXED', 'BOTH', 'NON_VEG', 'PURE_NON_VEG'])('%s restaurants can serve either dietary type', (restaurantType) => {
    expect(isSupportedRestaurantType(restaurantType)).toBe(true);
    expect(isVegetarianOnlyRestaurant(restaurantType, false)).toBe(false);
    expect(isMenuItemAllowedForRestaurant({ restaurant_type: restaurantType }, { is_veg: 0, dietary_type: 'NON_VEG' })).toBe(true);
    expect(isMenuItemAllowedForRestaurant({ restaurant_type: restaurantType }, { is_veg: 1, dietary_type: 'VEGETARIAN' })).toBe(true);
  });

  it('keeps explicit vegetarian confirmation for legacy rows without an explicit mixed type', () => {
    expect(isVegetarianOnlyRestaurant(null, true)).toBe(true);
    expect(isVegetarianOnlyRestaurant('BOTH', true)).toBe(false);
  });

  it('normalizes both vegetarian and non-vegetarian item classifications', () => {
    expect(normalizeVegetarianTags({ dietaryType: 'NON_VEG' })).toEqual(['NON_VEG']);
    expect(normalizeVegetarianTags({ dietaryTags: ['VEGETARIAN', 'JAIN'] })).toEqual(['VEGETARIAN', 'JAIN']);
    expect(normalizeVegetarianTags({ dietaryType: 'INVALID' })).toBeNull();
  });
});

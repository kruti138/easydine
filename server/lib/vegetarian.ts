export const VEGETARIAN_RESTAURANT_TYPES = [
  { code: 'PURE_VEG', label: 'Pure Veg Restaurant', desc: '100% Vegetarian dine-in kitchen & menu' },
  { code: 'VEG_CAFE', label: 'Vegetarian Cafe', desc: 'Specialty coffee, snacks & vegetarian bistro' },
  { code: 'VEG_BAKERY', label: 'Vegetarian Bakery', desc: 'Eggless artisanal breads, cakes & patisserie' },
  { code: 'GUJARATI_THALI', label: 'Gujarati Thali Restaurant', desc: 'Traditional unlimited vegetarian thalis' },
  { code: 'JAIN', label: 'Jain Restaurant', desc: 'Pure Jain kitchen (no root vegetables)' },
  { code: 'VEGAN', label: 'Vegan Restaurant', desc: '100% plant-based & dairy-free menu' },
  { code: 'VEG_FAST_FOOD', label: 'Vegetarian Fast Food', desc: 'Quick-service vegetarian burgers, pizzas & snacks' },
  { code: 'VEG_FINE_DINING', label: 'Vegetarian Fine Dining', desc: 'Upscale curated vegetarian tasting & dining' },
  { code: 'VEG_STREET_FOOD', label: 'Vegetarian Street Food', desc: 'Chaats, pav bhaji, dosas & regional street classics' },
  { code: 'VEG_SWEET_SHOP', label: 'Vegetarian Sweet Shop', desc: 'Pure ghee mithai, farsan & festive sweets' },
  { code: 'VEG_FOOD_COURT', label: 'Vegetarian Food Court', desc: 'Multi-counter vegetarian food hall' },
  { code: 'OTHER_VEG', label: 'Other Vegetarian Food Business', desc: 'Other 100% vegetarian hospitality venue' },
] as const;

export const ELIGIBLE_RESTAURANT_TYPE_CODES = new Set<string>([
  ...VEGETARIAN_RESTAURANT_TYPES.map((t) => t.code),
  'CAFE',
  'BAKERY',
  'FAST_FOOD',
]);

export const SUPPORTED_RESTAURANT_TYPE_CODES = new Set<string>([
  ...ELIGIBLE_RESTAURANT_TYPE_CODES,
  'PURE_NON_VEG',
  'NON_VEG',
  'BOTH',
  'MIXED',
]);

export const VEGETARIAN_CUISINES = [
  'Gujarati',
  'Punjabi',
  'South Indian',
  'North Indian',
  'Chinese',
  'Italian',
  'Mexican',
  'Continental',
  'Rajasthani',
  'Multi-Cuisine',
  'Other',
] as const;

export const VEGETARIAN_DIETARY_TAGS = [
  { code: 'VEGETARIAN', label: 'Vegetarian' },
  { code: 'NON_VEG', label: 'Non-vegetarian' },
  { code: 'JAIN', label: 'Jain' },
  { code: 'VEGAN', label: 'Vegan' },
  { code: 'SWAMINARAYAN', label: 'Swaminarayan' },
  { code: 'NO_ONION_NO_GARLIC', label: 'No Onion No Garlic' },
] as const;

export type VegetarianDietaryTag = (typeof VEGETARIAN_DIETARY_TAGS)[number]['code'];

export const ALLOWED_DIETARY_TAG_CODES = new Set<string>(VEGETARIAN_DIETARY_TAGS.map((t) => t.code));

export function isEligibleVegetarianRestaurantType(type?: string | null): boolean {
  if (!type) return false;
  return ELIGIBLE_RESTAURANT_TYPE_CODES.has(String(type).trim().toUpperCase());
}

export function isSupportedRestaurantType(type?: string | null): boolean {
  return Boolean(type && SUPPORTED_RESTAURANT_TYPE_CODES.has(String(type).trim().toUpperCase()));
}

export function isVegetarianOnlyRestaurant(type?: string | null, vegetarianConfirmed?: number | boolean | null): boolean {
  const normalized = String(type || '').trim().toUpperCase();
  if (['MIXED', 'BOTH', 'NON_VEG', 'PURE_NON_VEG'].includes(normalized)) return false;
  return Boolean(vegetarianConfirmed === 1 || vegetarianConfirmed === true || isEligibleVegetarianRestaurantType(type));
}

export function normalizeVegetarianTags(input: {
  dietaryTags?: unknown;
  dietaryType?: unknown;
}): VegetarianDietaryTag[] | null {
  const tags = new Set<VegetarianDietaryTag>();

  if (Array.isArray(input.dietaryTags)) {
    for (const raw of input.dietaryTags) {
      const code = String(raw ?? '').trim().toUpperCase();
      if (code === 'VEG') {
        tags.add('VEGETARIAN');
      } else if (ALLOWED_DIETARY_TAG_CODES.has(code)) {
        tags.add(code as VegetarianDietaryTag);
      } else {
        return null; // Reject unsupported / non-veg tags
      }
    }
  }

  if (input.dietaryType !== undefined && input.dietaryType !== null && String(input.dietaryType).trim() !== '') {
    const dt = String(input.dietaryType).trim().toUpperCase();
    if (dt === 'VEG' || dt === 'VEGETARIAN') {
      tags.add('VEGETARIAN');
    } else if (dt === 'NON_VEG') {
      tags.add('NON_VEG');
    } else if (ALLOWED_DIETARY_TAG_CODES.has(dt)) {
      tags.add(dt as VegetarianDietaryTag);
    } else {
      return null; // Reject NON_VEG, BOTH, etc.
    }
  }

  if (tags.size === 0) {
    tags.add('VEGETARIAN');
  }

  return Array.from(tags);
}

export function isMenuItemVegetarianEligible(item: { is_veg?: number; dietary_type?: string; dietary_tags_json?: string }): boolean {
  if (item.is_veg !== 1) return false;
  if (item.dietary_type && String(item.dietary_type).toUpperCase() === 'NON_VEG') return false;
  return true;
}

export function isMenuItemAllowedForRestaurant(
  restaurant: { restaurant_type?: string | null; vegetarian_confirmed?: number | boolean | null },
  item: { is_veg?: number; dietary_type?: string; dietary_tags_json?: string }
): boolean {
  return !isVegetarianOnlyRestaurant(restaurant.restaurant_type, restaurant.vegetarian_confirmed) ||
    isMenuItemVegetarianEligible(item);
}

export function generateTablePin(): string {
  return String(crypto.randomInt(1000, 10_000));
}
import crypto from 'node:crypto';


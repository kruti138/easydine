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

export const RESTAURANT_TYPE_OPTIONS = [
  ...VEGETARIAN_RESTAURANT_TYPES,
  { code: 'MIXED', label: 'Mixed Menu Restaurant', desc: 'Vegetarian and non-vegetarian menu items' },
  { code: 'NON_VEG', label: 'Non-Vegetarian Restaurant', desc: 'Restaurant with non-vegetarian menu items' },
  { code: 'BOTH', label: 'Mixed Menu Restaurant', desc: 'Vegetarian and non-vegetarian menu items' },
  { code: 'PURE_NON_VEG', label: 'Non-Vegetarian Restaurant', desc: 'Restaurant with non-vegetarian menu items' },
] as const;

export const VEGETARIAN_CUISINES = [
  'Multi-Cuisine',
  'Gujarati',
  'Punjabi',
  'South Indian',
  'North Indian',
  'Rajasthani',
  'Chinese',
  'Italian',
  'Mexican',
  'Continental',
  'Other',
] as const;

export const VEGETARIAN_DIETARY_TAGS = [
  { code: 'VEGETARIAN', label: 'Vegetarian', shortLabel: 'Veg' },
  { code: 'NON_VEG', label: 'Non-vegetarian', shortLabel: 'Non-veg' },
  { code: 'JAIN', label: 'Jain', shortLabel: 'Jain' },
  { code: 'VEGAN', label: 'Vegan', shortLabel: 'Vegan' },
  { code: 'SWAMINARAYAN', label: 'Swaminarayan', shortLabel: 'Swaminarayan' },
  { code: 'NO_ONION_NO_GARLIC', label: 'No Onion No Garlic', shortLabel: 'No Onion/Garlic' },
] as const;

export type VegetarianDietaryTag = (typeof VEGETARIAN_DIETARY_TAGS)[number]['code'];

export function isVegetarianOnlyRestaurant(type?: string | null, vegetarianConfirmed?: boolean | number | null): boolean {
  const normalized = String(type || '').trim().toUpperCase();
  if (['MIXED', 'BOTH', 'NON_VEG', 'PURE_NON_VEG'].includes(normalized)) return false;
  return vegetarianConfirmed === true || vegetarianConfirmed === 1 ||
    VEGETARIAN_RESTAURANT_TYPES.some((restaurantType) => restaurantType.code === normalized) ||
    ['CAFE', 'BAKERY', 'FAST_FOOD'].includes(normalized);
}

export function formatRestaurantTypeLabel(code?: string | null): string {
  const upper = String(code || '').toUpperCase();
  const matched = VEGETARIAN_RESTAURANT_TYPES.find((t) => t.code === upper);
  if (matched) return matched.label;
  if (upper === 'CAFE') return 'Vegetarian Cafe';
  if (upper === 'BAKERY') return 'Vegetarian Bakery';
  if (upper === 'FAST_FOOD') return 'Vegetarian Fast Food';
  if (upper === 'MIXED' || upper === 'BOTH') return 'Mixed Menu Restaurant';
  if (upper === 'NON_VEG' || upper === 'PURE_NON_VEG') return 'Non-Vegetarian Restaurant';
  return 'Restaurant';
}

export function formatDietaryTagLabel(code: string): string {
  const upper = String(code || '').toUpperCase();
  const matched = VEGETARIAN_DIETARY_TAGS.find((t) => t.code === upper);
  return matched ? matched.label : 'Vegetarian';
}

export function extractItemDietaryTags(item: {
  dietaryTags?: unknown;
  dietary_tags_json?: string;
  dietary_type?: string;
}): string[] {
  if (Array.isArray(item.dietaryTags) && item.dietaryTags.length > 0) {
    return item.dietaryTags.map((t) => String(t).toUpperCase());
  }
  if (item.dietary_tags_json) {
    try {
      const parsed = JSON.parse(item.dietary_tags_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((t) => String(t).toUpperCase());
      }
    } catch {
      // ignore
    }
  }
  const dt = String(item.dietary_type || 'VEGETARIAN').toUpperCase();
  if (dt === 'NON_VEG') return ['NON_VEG'];
  if (dt === 'VEGAN') return ['VEGAN'];
  if (dt === 'JAIN') return ['JAIN'];
  if (dt === 'SWAMINARAYAN') return ['SWAMINARAYAN'];
  if (dt === 'NO_ONION_NO_GARLIC') return ['NO_ONION_NO_GARLIC'];
  return ['VEGETARIAN'];
}

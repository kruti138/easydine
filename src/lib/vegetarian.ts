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
  { code: 'JAIN', label: 'Jain', shortLabel: 'Jain' },
  { code: 'VEGAN', label: 'Vegan', shortLabel: 'Vegan' },
  { code: 'SWAMINARAYAN', label: 'Swaminarayan', shortLabel: 'Swaminarayan' },
  { code: 'NO_ONION_NO_GARLIC', label: 'No Onion No Garlic', shortLabel: 'No Onion/Garlic' },
] as const;

export type VegetarianDietaryTag = (typeof VEGETARIAN_DIETARY_TAGS)[number]['code'];

export function formatRestaurantTypeLabel(code?: string | null): string {
  const upper = String(code || 'PURE_VEG').toUpperCase();
  const matched = VEGETARIAN_RESTAURANT_TYPES.find((t) => t.code === upper);
  if (matched) return matched.label;
  if (upper === 'CAFE') return 'Vegetarian Cafe';
  if (upper === 'BAKERY') return 'Vegetarian Bakery';
  if (upper === 'FAST_FOOD') return 'Vegetarian Fast Food';
  return 'Pure Veg Restaurant';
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
    return item.dietaryTags.map((t) => String(t).toUpperCase()).filter((t) => t !== 'NON_VEG');
  }
  if (item.dietary_tags_json) {
    try {
      const parsed = JSON.parse(item.dietary_tags_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((t) => String(t).toUpperCase()).filter((t) => t !== 'NON_VEG');
      }
    } catch {
      // ignore
    }
  }
  const dt = String(item.dietary_type || 'VEGETARIAN').toUpperCase();
  if (dt === 'VEGAN') return ['VEGAN'];
  if (dt === 'JAIN') return ['JAIN'];
  if (dt === 'SWAMINARAYAN') return ['SWAMINARAYAN'];
  if (dt === 'NO_ONION_NO_GARLIC') return ['NO_ONION_NO_GARLIC'];
  return ['VEGETARIAN'];
}

-- RestaurantOS Migration 004: Pure Vegetarian Enforcement, Multi-Tag Dietary Support & Table Dining PINs

ALTER TABLE restaurants ADD COLUMN vegetarian_confirmed INTEGER NOT NULL DEFAULT 0;
UPDATE restaurants
SET vegetarian_confirmed = 1
WHERE upper(restaurant_type) IN (
  'PURE_VEG', 'VEG_CAFE', 'CAFE', 'VEG_BAKERY', 'BAKERY',
  'GUJARATI_THALI', 'JAIN', 'VEGAN', 'VEG_FAST_FOOD', 'FAST_FOOD',
  'VEG_FINE_DINING', 'VEG_STREET_FOOD', 'VEG_SWEET_SHOP', 'VEG_FOOD_COURT', 'OTHER_VEG'
);

ALTER TABLE menu_items ADD COLUMN dietary_tags_json TEXT NOT NULL DEFAULT '["VEGETARIAN"]';
UPDATE menu_items
SET dietary_tags_json = CASE
  WHEN upper(dietary_type) = 'VEGAN' THEN '["VEGETARIAN","VEGAN"]'
  WHEN upper(dietary_type) = 'NON_VEG' OR is_veg = 0 THEN '[]'
  ELSE '["VEGETARIAN"]'
END;

ALTER TABLE tables ADD COLUMN dining_pin TEXT NOT NULL DEFAULT '';
UPDATE tables SET dining_pin = LPAD((1000 + (abs(hashtext(id)::bigint) % 9000))::text, 4, '0') WHERE dining_pin = '';

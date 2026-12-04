-- RestaurantOS Migration 003: Customer Order Isolation, Vegan Dietary Type & Per-User Personal Preferences

ALTER TABLE orders ADD COLUMN customer_key TEXT NOT NULL DEFAULT '';
ALTER TABLE service_requests ADD COLUMN customer_key TEXT NOT NULL DEFAULT '';
ALTER TABLE menu_items ADD COLUMN dietary_type TEXT NOT NULL DEFAULT 'VEG';
UPDATE menu_items SET dietary_type = CASE WHEN is_veg = 1 THEN 'VEG' ELSE 'NON_VEG' END;
ALTER TABLE users ADD COLUMN preferences_json TEXT NOT NULL DEFAULT '{}';

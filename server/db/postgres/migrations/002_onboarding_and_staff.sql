-- RestaurantOS Migration 002: Onboarding Settings, Restaurant Type, Custom Staff Sections & Invitations

ALTER TABLE restaurants ADD COLUMN restaurant_type TEXT NOT NULL DEFAULT 'BOTH';
ALTER TABLE restaurants ADD COLUMN food_category TEXT NOT NULL DEFAULT 'Multi-Cuisine';
ALTER TABLE restaurants ADD COLUMN gst_registered INTEGER NOT NULL DEFAULT 1;
ALTER TABLE restaurants ADD COLUMN tax_inclusive INTEGER NOT NULL DEFAULT 0;
ALTER TABLE restaurants ADD COLUMN billing_prefs_json TEXT NOT NULL DEFAULT '{"autoGenerateBill":false,"printHeader":"","showGstBreakdown":true}';
ALTER TABLE restaurants ADD COLUMN secondary_color TEXT NOT NULL DEFAULT '#f59e0b';
ALTER TABLE restaurants ADD COLUMN show_food_images INTEGER NOT NULL DEFAULT 1;
ALTER TABLE restaurants ADD COLUMN upi_id TEXT NOT NULL DEFAULT '';
ALTER TABLE restaurants ADD COLUMN razorpay_key_id TEXT NOT NULL DEFAULT '';
ALTER TABLE restaurants ADD COLUMN wifi_visible INTEGER NOT NULL DEFAULT 1;
ALTER TABLE restaurants ADD COLUMN onboarding_completed INTEGER NOT NULL DEFAULT 1;
ALTER TABLE restaurants ADD COLUMN onboarding_step INTEGER NOT NULL DEFAULT 1;

ALTER TABLE categories ADD COLUMN dietary_type TEXT NOT NULL DEFAULT 'BOTH';

CREATE TABLE IF NOT EXISTS staff_sections (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mapped_role TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_staff_sections_restaurant ON staff_sections(restaurant_id);

ALTER TABLE users ADD COLUMN section_id TEXT REFERENCES staff_sections(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN department_name TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN permissions_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS staff_invitations (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  section_id TEXT REFERENCES staff_sections(id) ON DELETE SET NULL,
  department_name TEXT NOT NULL DEFAULT '',
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING',
  invited_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  accepted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_staff_invitations_restaurant ON staff_invitations(restaurant_id, status);
CREATE INDEX IF NOT EXISTS idx_staff_invitations_token ON staff_invitations(token);

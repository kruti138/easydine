ALTER TABLE plans ADD COLUMN IF NOT EXISTS target_category TEXT NOT NULL DEFAULT '';
ALTER TABLE plans ADD COLUMN IF NOT EXISTS display_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS is_recommended INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS is_public INTEGER NOT NULL DEFAULT 1;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR';
ALTER TABLE plans ADD COLUMN IF NOT EXISTS max_categories INTEGER;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS billing_intervals_json TEXT NOT NULL DEFAULT '["MONTHLY","YEARLY"]';
ALTER TABLE plans ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS published_at TEXT;

CREATE TABLE IF NOT EXISTS plan_versions (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','ARCHIVED')),
  config_json TEXT NOT NULL,
  effective_at TEXT,
  apply_to_existing TEXT NOT NULL DEFAULT 'NEW_ONLY' CHECK (apply_to_existing IN ('NEW_ONLY','RENEWAL')),
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(plan_id, version)
);
CREATE INDEX IF NOT EXISTS idx_plan_versions_plan ON plan_versions(plan_id, version DESC);

CREATE TABLE IF NOT EXISTS subscription_offers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  coupon_code TEXT UNIQUE,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('PERCENTAGE','FIXED')),
  discount_value DOUBLE PRECISION NOT NULL CHECK (discount_value >= 0),
  applicable_plan_ids_json TEXT NOT NULL DEFAULT '[]',
  billing_intervals_json TEXT NOT NULL DEFAULT '["MONTHLY","YEARLY"]',
  starts_at TEXT NOT NULL,
  expires_at TEXT,
  max_redemptions INTEGER,
  max_redemptions_per_restaurant INTEGER,
  redemption_count INTEGER NOT NULL DEFAULT 0,
  first_time_only INTEGER NOT NULL DEFAULT 0,
  combinable INTEGER NOT NULL DEFAULT 0,
  restaurant_id TEXT REFERENCES restaurants(id) ON DELETE CASCADE,
  is_active INTEGER NOT NULL DEFAULT 0,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  CHECK (discount_type <> 'PERCENTAGE' OR discount_value <= 100),
  CHECK (expires_at IS NULL OR expires_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS idx_subscription_offers_active ON subscription_offers(is_active, starts_at, expires_at);
CREATE TABLE IF NOT EXISTS subscription_offer_redemptions (
  id TEXT PRIMARY KEY,
  offer_id TEXT NOT NULL REFERENCES subscription_offers(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  subscription_id TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
  discount_amount DOUBLE PRECISION NOT NULL CHECK (discount_amount >= 0),
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(offer_id, restaurant_id, subscription_id)
);
CREATE INDEX IF NOT EXISTS idx_offer_redemptions_offer ON subscription_offer_redemptions(offer_id, created_at);

UPDATE plans SET name = CASE code WHEN 'STARTER' THEN 'Starter' WHEN 'PROFESSIONAL' THEN 'Professional' WHEN 'ENTERPRISE' THEN 'Business' ELSE name END,
  monthly_price = CASE code WHEN 'STARTER' THEN 499 WHEN 'PROFESSIONAL' THEN 999 WHEN 'ENTERPRISE' THEN 1499 ELSE monthly_price END,
  annual_price = CASE code WHEN 'STARTER' THEN 4999 WHEN 'PROFESSIONAL' THEN 9999 WHEN 'ENTERPRISE' THEN 14999 ELSE annual_price END,
  max_tables = CASE code WHEN 'STARTER' THEN 10 WHEN 'PROFESSIONAL' THEN 30 ELSE -1 END,
  max_staff = CASE code WHEN 'STARTER' THEN 5 WHEN 'PROFESSIONAL' THEN 15 ELSE -1 END,
  is_recommended = CASE WHEN code = 'PROFESSIONAL' THEN 1 ELSE 0 END,
  display_order = CASE code WHEN 'STARTER' THEN 1 WHEN 'PROFESSIONAL' THEN 2 WHEN 'ENTERPRISE' THEN 3 ELSE display_order END,
  published_at = COALESCE(published_at, CURRENT_TIMESTAMP::text);

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email_verified INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until TEXT,
  ADD COLUMN IF NOT EXISTS password_changed_at TEXT;

ALTER TABLE staff_invitations ADD COLUMN IF NOT EXISTS token_hash TEXT;
UPDATE staff_invitations
SET token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex')
WHERE token_hash IS NULL;
ALTER TABLE staff_invitations ALTER COLUMN token DROP NOT NULL;
UPDATE staff_invitations SET token = NULL WHERE token_hash IS NOT NULL;
ALTER TABLE staff_invitations ALTER COLUMN token_hash SET NOT NULL;
ALTER TABLE staff_invitations DROP CONSTRAINT IF EXISTS staff_invitations_token_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_invitations_token_hash ON staff_invitations(token_hash);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id TEXT NOT NULL,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  replaced_by_session_id TEXT REFERENCES auth_sessions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revoke_reason TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_active
  ON auth_sessions(user_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_auth_sessions_family ON auth_sessions(family_id);

CREATE TABLE IF NOT EXISTS auth_one_time_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('EMAIL_VERIFICATION', 'PASSWORD_RESET')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_auth_one_time_tokens_user
  ON auth_one_time_tokens(user_id, purpose, expires_at);

CREATE TABLE IF NOT EXISTS auth_login_attempts (
  identifier_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  failed_count INTEGER NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(identifier_hash, ip_hash)
);

CREATE TABLE IF NOT EXISTS table_pin_attempts (
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  ip_hash TEXT NOT NULL,
  failed_count INTEGER NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(table_id, ip_hash)
);

CREATE TABLE IF NOT EXISTS user_mfa (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_encrypted TEXT NOT NULL,
  enabled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_user_mfa_recovery_codes_user
  ON user_mfa_recovery_codes(user_id) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS auth_mfa_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('LOGIN', 'ENROLL')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_auth_mfa_challenges_user
  ON auth_mfa_challenges(user_id, expires_at);

CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT REFERENCES restaurants(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  outcome TEXT NOT NULL,
  request_id TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_security_events_created_at ON security_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_events_user ON security_events(user_id, created_at DESC);

ALTER TABLE tables
  ADD COLUMN IF NOT EXISTS dining_pin_hash TEXT,
  ADD COLUMN IF NOT EXISTS previous_qr_token TEXT,
  ADD COLUMN IF NOT EXISTS previous_qr_token_expires_at TIMESTAMPTZ;

UPDATE tables
SET dining_pin_hash = encode(
      hmac(convert_to(dining_pin, 'UTF8'), decode(current_setting('app.pin_pepper'), 'base64'), 'sha256'),
      'hex'
    ),
    dining_pin = '',
    previous_qr_token = qr_token,
    previous_qr_token_expires_at = CURRENT_TIMESTAMP + make_interval(
      days => current_setting('app.legacy_qr_grace_days')::integer
    ),
    qr_token = 'qr_' || replace(gen_random_uuid()::text, '-', '')
WHERE dining_pin_hash IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tables_qr_token ON tables(qr_token);

ALTER TABLE table_sessions
  ADD COLUMN IF NOT EXISTS session_token_hash TEXT,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;

UPDATE table_sessions
SET session_token_hash = encode(sha256(convert_to(session_token, 'UTF8')), 'hex'),
    expires_at = COALESCE(expires_at, started_at::timestamptz + INTERVAL '4 hours'),
    last_activity_at = COALESCE(last_activity_at, started_at::timestamptz)
WHERE session_token_hash IS NULL;

ALTER TABLE table_sessions ALTER COLUMN session_token_hash SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_table_sessions_token_hash ON table_sessions(session_token_hash);
ALTER TABLE table_sessions DROP COLUMN IF EXISTS session_token;

CREATE TABLE IF NOT EXISTS customer_sessions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_session_id TEXT NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_customer_sessions_table_active
  ON customer_sessions(table_session_id, expires_at) WHERE revoked_at IS NULL;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE SET NULL;
ALTER TABLE service_requests
  ADD COLUMN IF NOT EXISTS customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE SET NULL;
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE SET NULL;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS verification_source TEXT NOT NULL DEFAULT 'LEGACY';
ALTER TABLE game_sessions
  ADD COLUMN IF NOT EXISTS customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_razorpay_payment_id
  ON payments(razorpay_payment_id) WHERE razorpay_payment_id <> '';

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_restaurant_id_pair ON users(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_floors_restaurant_id_pair ON floors(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tables_restaurant_id_pair ON tables(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_restaurant_id_pair ON categories(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_kitchen_stations_restaurant_id_pair ON kitchen_stations(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_sections_restaurant_id_pair ON staff_sections(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_table_sessions_restaurant_id_pair ON table_sessions(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_sessions_restaurant_id_pair ON customer_sessions(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_sessions_scope_pair
  ON customer_sessions(restaurant_id, table_session_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_restaurant_id_pair ON orders(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bills_restaurant_id_pair ON bills(restaurant_id, id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tables_restaurant_floor_fk') THEN
    ALTER TABLE tables ADD CONSTRAINT tables_restaurant_floor_fk
      FOREIGN KEY (restaurant_id, floor_id) REFERENCES floors(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tables_restaurant_waiter_fk') THEN
    ALTER TABLE tables ADD CONSTRAINT tables_restaurant_waiter_fk
      FOREIGN KEY (restaurant_id, assigned_waiter_id) REFERENCES users(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'menu_items_restaurant_category_fk') THEN
    ALTER TABLE menu_items ADD CONSTRAINT menu_items_restaurant_category_fk
      FOREIGN KEY (restaurant_id, category_id) REFERENCES categories(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'menu_items_restaurant_station_fk') THEN
    ALTER TABLE menu_items ADD CONSTRAINT menu_items_restaurant_station_fk
      FOREIGN KEY (restaurant_id, kitchen_station_id) REFERENCES kitchen_stations(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_restaurant_section_fk') THEN
    ALTER TABLE users ADD CONSTRAINT users_restaurant_section_fk
      FOREIGN KEY (restaurant_id, section_id) REFERENCES staff_sections(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_sessions_restaurant_session_fk') THEN
    ALTER TABLE customer_sessions ADD CONSTRAINT customer_sessions_restaurant_session_fk
      FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_restaurant_table_fk') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_restaurant_table_fk
      FOREIGN KEY (restaurant_id, table_id) REFERENCES tables(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_restaurant_session_fk') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_restaurant_session_fk
      FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_customer_session_scope_fk') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_customer_session_scope_fk
      FOREIGN KEY (restaurant_id, table_session_id, customer_session_id)
      REFERENCES customer_sessions(restaurant_id, table_session_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'service_requests_customer_session_scope_fk') THEN
    ALTER TABLE service_requests ADD CONSTRAINT service_requests_customer_session_scope_fk
      FOREIGN KEY (restaurant_id, table_session_id, customer_session_id)
      REFERENCES customer_sessions(restaurant_id, table_session_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_restaurant_table_fk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_restaurant_table_fk
      FOREIGN KEY (restaurant_id, table_id) REFERENCES tables(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_restaurant_session_fk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_restaurant_session_fk
      FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_restaurant_bill_fk') THEN
    ALTER TABLE payments ADD CONSTRAINT payments_restaurant_bill_fk
      FOREIGN KEY (restaurant_id, bill_id) REFERENCES bills(restaurant_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'game_sessions_customer_session_scope_fk') THEN
    ALTER TABLE game_sessions ADD CONSTRAINT game_sessions_customer_session_scope_fk
      FOREIGN KEY (restaurant_id, table_session_id, customer_session_id)
      REFERENCES customer_sessions(restaurant_id, table_session_id, id) NOT VALID;
  END IF;
END
$$;

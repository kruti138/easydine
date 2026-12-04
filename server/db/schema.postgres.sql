-- Complete PostgreSQL schema, generated from the versioned migration history.
-- Apply migrations in order with the database migration runner.

-- PostgreSQL migration: 001_initial_schema.sql
-- RestaurantOS Complete Relational Schema (SQLite)
-- Developed by NIRVAAN TECH

CREATE TABLE IF NOT EXISTS schema_migrations (
  id BIGSERIAL PRIMARY KEY,
  filename TEXT NOT NULL UNIQUE,
  applied_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  monthly_price DOUBLE PRECISION NOT NULL,
  annual_price DOUBLE PRECISION NOT NULL,
  trial_days INTEGER NOT NULL DEFAULT 14,
  max_tables INTEGER NOT NULL,
  max_menu_items INTEGER NOT NULL,
  max_staff INTEGER NOT NULL,
  games_enabled INTEGER NOT NULL DEFAULT 1,
  analytics_enabled INTEGER NOT NULL DEFAULT 1,
  inventory_enabled INTEGER NOT NULL DEFAULT 1,
  features_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  cover_image_url TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  opening_hours TEXT NOT NULL DEFAULT '11:00 AM - 11:00 PM',
  currency TEXT NOT NULL DEFAULT 'INR',
  currency_symbol TEXT NOT NULL DEFAULT '₹',
  gst_number TEXT NOT NULL DEFAULT '',
  tax_rate DOUBLE PRECISION NOT NULL DEFAULT 5.0,
  service_charge_rate DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  primary_color TEXT NOT NULL DEFAULT '#f97316',
  theme_mode TEXT NOT NULL DEFAULT 'dark',
  menu_appearance TEXT NOT NULL DEFAULT 'cards',
  wifi_ssid TEXT NOT NULL DEFAULT '',
  wifi_password TEXT NOT NULL DEFAULT '',
  rating DOUBLE PRECISION NOT NULL DEFAULT 4.8,
  is_active INTEGER NOT NULL DEFAULT 1,
  subscription_plan_id TEXT REFERENCES plans(id),
  subscription_status TEXT NOT NULL DEFAULT 'ACTIVE',
  billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY',
  trial_ends_at TEXT,
  subscription_ends_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS restaurant_settings (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL UNIQUE REFERENCES restaurants(id) ON DELETE CASCADE,
  enabled_languages_json TEXT NOT NULL DEFAULT '["en","gu","hi"]',
  payment_methods_json TEXT NOT NULL DEFAULT '["CASH","UPI","CARD","RAZORPAY"]',
  notification_prefs_json TEXT NOT NULL DEFAULT '{"inApp":true,"whatsapp":false,"browserPush":true}',
  auto_accept_orders INTEGER NOT NULL DEFAULT 0,
  whatsapp_enabled INTEGER NOT NULL DEFAULT 0,
  push_enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES plans(id),
  billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  amount DOUBLE PRECISION NOT NULL,
  started_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS permissions (
  id TEXT PRIMARY KEY,
  role_code TEXT NOT NULL,
  resource TEXT NOT NULL,
  action TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kitchen_stations (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(restaurant_id, code)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  kitchen_station_id TEXT REFERENCES kitchen_stations(id) ON DELETE SET NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_users_restaurant ON users(restaurant_id);

CREATE TABLE IF NOT EXISTS floors (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tables (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  floor_id TEXT REFERENCES floors(id) ON DELETE SET NULL,
  table_number TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  capacity INTEGER NOT NULL DEFAULT 4,
  status TEXT NOT NULL DEFAULT 'AVAILABLE',
  assigned_waiter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  pos_x INTEGER NOT NULL DEFAULT 0,
  pos_y INTEGER NOT NULL DEFAULT 0,
  qr_token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(restaurant_id, table_number)
);
CREATE INDEX IF NOT EXISTS idx_tables_restaurant ON tables(restaurant_id);

CREATE TABLE IF NOT EXISTS table_sessions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  session_token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  guest_count INTEGER NOT NULL DEFAULT 2,
  started_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_table_sessions_table ON table_sessions(restaurant_id, table_id, status);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_categories_restaurant ON categories(restaurant_id);

CREATE TABLE IF NOT EXISTS menu_items (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  kitchen_station_id TEXT REFERENCES kitchen_stations(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price DOUBLE PRECISION NOT NULL,
  discount_percent DOUBLE PRECISION NOT NULL DEFAULT 0,
  image_url TEXT NOT NULL DEFAULT '',
  svg_icon TEXT NOT NULL DEFAULT 'utensils',
  is_veg INTEGER NOT NULL DEFAULT 1,
  prep_time_mins INTEGER NOT NULL DEFAULT 15,
  spice_level TEXT NOT NULL DEFAULT 'MEDIUM',
  allergens TEXT NOT NULL DEFAULT '',
  is_bestseller INTEGER NOT NULL DEFAULT 0,
  is_todays_special INTEGER NOT NULL DEFAULT 0,
  is_recommended INTEGER NOT NULL DEFAULT 0,
  is_available INTEGER NOT NULL DEFAULT 1,
  available_from TEXT NOT NULL DEFAULT '',
  available_to TEXT NOT NULL DEFAULT '',
  variants_json TEXT NOT NULL DEFAULT '[]',
  addons_json TEXT NOT NULL DEFAULT '[]',
  customizations_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_menu_items_restaurant ON menu_items(restaurant_id, category_id);

CREATE TABLE IF NOT EXISTS food_variants (
  id TEXT PRIMARY KEY,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price_delta DOUBLE PRECISION NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS add_ons (
  id TEXT PRIMARY KEY,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price DOUBLE PRECISION NOT NULL DEFAULT 0,
  is_veg INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL DEFAULT '',
  preferences_json TEXT NOT NULL DEFAULT '{}',
  visit_count INTEGER NOT NULL DEFAULT 1,
  total_spent DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_customers_restaurant ON customers(restaurant_id);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  table_session_id TEXT NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  order_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  rejection_reason TEXT NOT NULL DEFAULT '',
  subtotal DOUBLE PRECISION NOT NULL,
  tax_amount DOUBLE PRECISION NOT NULL,
  service_charge DOUBLE PRECISION NOT NULL DEFAULT 0,
  discount_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_amount DOUBLE PRECISION NOT NULL,
  coupon_code TEXT NOT NULL DEFAULT '',
  special_instructions TEXT NOT NULL DEFAULT '',
  estimated_prep_mins INTEGER NOT NULL DEFAULT 20,
  idempotency_key TEXT,
  inventory_deducted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  accepted_at TEXT,
  preparing_at TEXT,
  ready_at TEXT,
  served_at TEXT,
  completed_at TEXT,
  UNIQUE(restaurant_id, order_number),
  UNIQUE(restaurant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_orders_restaurant_status ON orders(restaurant_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_session ON orders(table_session_id);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  item_name TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  unit_price DOUBLE PRECISION NOT NULL,
  total_price DOUBLE PRECISION NOT NULL,
  variant_name TEXT NOT NULL DEFAULT '',
  addons_json TEXT NOT NULL DEFAULT '[]',
  spice_level TEXT NOT NULL DEFAULT 'MEDIUM',
  special_instructions TEXT NOT NULL DEFAULT '',
  kitchen_station_id TEXT REFERENCES kitchen_stations(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  prepared_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

CREATE TABLE IF NOT EXISTS order_status_history (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL,
  changed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS kitchen_tickets (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  kitchen_station_id TEXT REFERENCES kitchen_stations(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  started_at TEXT,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS staff_assignments (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  staff_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS service_requests (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  table_session_id TEXT NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING',
  assigned_waiter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  accepted_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  completed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  accepted_at TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_service_requests_restaurant ON service_requests(restaurant_id, status);

CREATE TABLE IF NOT EXISTS bills (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  table_session_id TEXT NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
  bill_number TEXT NOT NULL,
  subtotal DOUBLE PRECISION NOT NULL,
  gst_amount DOUBLE PRECISION NOT NULL,
  service_charge DOUBLE PRECISION NOT NULL DEFAULT 0,
  discount_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  tip_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_amount DOUBLE PRECISION NOT NULL,
  split_count INTEGER NOT NULL DEFAULT 1,
  splits_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'UNPAID',
  generated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  paid_at TEXT,
  UNIQUE(restaurant_id, bill_number)
);
CREATE INDEX IF NOT EXISTS idx_bills_restaurant ON bills(restaurant_id, status);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL,
  method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PAID',
  razorpay_order_id TEXT NOT NULL DEFAULT '',
  razorpay_payment_id TEXT NOT NULL DEFAULT '',
  razorpay_signature TEXT NOT NULL DEFAULT '',
  receipt_number TEXT NOT NULL,
  collected_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_payments_restaurant ON payments(restaurant_id, created_at);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS ingredients (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  unit TEXT NOT NULL,
  stock_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  min_threshold DOUBLE PRECISION NOT NULL DEFAULT 5,
  cost_per_unit DOUBLE PRECISION NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_ingredients_restaurant ON ingredients(restaurant_id);

CREATE TABLE IF NOT EXISTS recipes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  qty_required DOUBLE PRECISION NOT NULL,
  UNIQUE(menu_item_id, ingredient_id)
);

CREATE TABLE IF NOT EXISTS inventory_transactions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  qty_delta DOUBLE PRECISION NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS loyalty_accounts (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  guest_key TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'Guest Foodie',
  points INTEGER NOT NULL DEFAULT 0,
  lifetime_points INTEGER NOT NULL DEFAULT 0,
  level TEXT NOT NULL DEFAULT 'Bronze Diner',
  daily_streak INTEGER NOT NULL DEFAULT 1,
  last_played_date TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(restaurant_id, guest_key)
);

CREATE TABLE IF NOT EXISTS loyalty_transactions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  loyalty_account_id TEXT NOT NULL REFERENCES loyalty_accounts(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  points_delta INTEGER NOT NULL,
  source TEXT NOT NULL,
  reference_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS achievements (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  icon TEXT NOT NULL,
  points_bonus INTEGER NOT NULL DEFAULT 25,
  threshold INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS customer_achievements (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  loyalty_account_id TEXT NOT NULL REFERENCES loyalty_accounts(id) ON DELETE CASCADE,
  achievement_id TEXT NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
  unlocked_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(loyalty_account_id, achievement_id)
);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  table_session_id TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL DEFAULT 'Guest',
  food_rating INTEGER NOT NULL,
  service_rating INTEGER NOT NULL,
  cleanliness_rating INTEGER NOT NULL,
  overall_rating INTEGER NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  owner_reply TEXT NOT NULL DEFAULT '',
  replied_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_reviews_restaurant ON reviews(restaurant_id);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  target_role TEXT NOT NULL DEFAULT 'ALL',
  target_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  table_session_id TEXT REFERENCES table_sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  is_read INTEGER NOT NULL DEFAULT 0,
  channel TEXT NOT NULL DEFAULT 'IN_APP',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_notifications_restaurant ON notifications(restaurant_id, target_role, is_read);

CREATE TABLE IF NOT EXISTS security_email_outbox (
  id TEXT PRIMARY KEY,
  dedup_key TEXT NOT NULL UNIQUE,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  text_body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_security_email_outbox_pending
  ON security_email_outbox(status, next_attempt_at, created_at);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'ARCADE',
  description TEXT NOT NULL DEFAULT '',
  is_enabled INTEGER NOT NULL DEFAULT 1,
  duration_secs INTEGER NOT NULL DEFAULT 60,
  daily_limit INTEGER NOT NULL DEFAULT 10,
  base_points INTEGER NOT NULL DEFAULT 25,
  difficulty TEXT NOT NULL DEFAULT 'MEDIUM',
  config_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE(restaurant_id, code)
);

CREATE TABLE IF NOT EXISTS game_questions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  game_code TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  difficulty TEXT NOT NULL DEFAULT 'MEDIUM',
  prompt TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  correct_index INTEGER NOT NULL DEFAULT 0,
  explanation TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  hint TEXT NOT NULL DEFAULT '',
  is_daily_challenge INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_game_questions_lookup ON game_questions(restaurant_id, game_code);

CREATE TABLE IF NOT EXISTS game_sessions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_session_id TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
  loyalty_account_id TEXT REFERENCES loyalty_accounts(id) ON DELETE SET NULL,
  game_code TEXT NOT NULL,
  player_name TEXT NOT NULL DEFAULT 'Guest',
  difficulty TEXT NOT NULL DEFAULT 'MEDIUM',
  nonce TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'STARTED',
  started_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS game_scores (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  game_session_id TEXT NOT NULL UNIQUE REFERENCES game_sessions(id) ON DELETE CASCADE,
  loyalty_account_id TEXT REFERENCES loyalty_accounts(id) ON DELETE SET NULL,
  table_session_id TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
  game_code TEXT NOT NULL,
  player_name TEXT NOT NULL,
  score INTEGER NOT NULL,
  points_awarded INTEGER NOT NULL DEFAULT 0,
  duration_secs INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_game_scores_leaderboard ON game_scores(restaurant_id, game_code, score DESC);

CREATE TABLE IF NOT EXISTS game_rooms (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  table_session_id TEXT NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
  room_code TEXT NOT NULL UNIQUE,
  game_code TEXT NOT NULL DEFAULT 'TABLE_CHALLENGE',
  host_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'LOBBY',
  current_question_idx INTEGER NOT NULL DEFAULT 0,
  question_ids_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS game_room_players (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES game_rooms(id) ON DELETE CASCADE,
  player_name TEXT NOT NULL,
  socket_id TEXT NOT NULL DEFAULT '',
  score INTEGER NOT NULL DEFAULT 0,
  is_ready INTEGER NOT NULL DEFAULT 0,
  last_answer_idx INTEGER,
  answered_at TEXT,
  joined_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(room_id, player_name)
);

CREATE TABLE IF NOT EXISTS rewards (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  reward_type TEXT NOT NULL,
  value DOUBLE PRECISION NOT NULL DEFAULT 0,
  points_cost INTEGER NOT NULL DEFAULT 100,
  min_order_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  expiry_days INTEGER NOT NULL DEFAULT 7,
  max_redemptions INTEGER NOT NULL DEFAULT 100,
  redeemed_count INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS spin_wheel_slices (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  reward_type TEXT NOT NULL,
  value DOUBLE PRECISION NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#f97316',
  weight INTEGER NOT NULL DEFAULT 10,
  daily_cap INTEGER NOT NULL DEFAULT 50,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS coupons (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  reward_type TEXT NOT NULL,
  value DOUBLE PRECISION NOT NULL DEFAULT 0,
  min_order_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  loyalty_account_id TEXT REFERENCES loyalty_accounts(id) ON DELETE SET NULL,
  table_session_id TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL,
  is_used INTEGER NOT NULL DEFAULT 0,
  used_at TEXT,
  source TEXT NOT NULL DEFAULT 'REWARD',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(restaurant_id, code)
);
CREATE INDEX IF NOT EXISTS idx_coupons_lookup ON coupons(restaurant_id, code);

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  coupon_id TEXT NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  bill_id TEXT REFERENCES bills(id) ON DELETE SET NULL,
  discount_applied DOUBLE PRECISION NOT NULL DEFAULT 0,
  redeemed_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE TABLE IF NOT EXISTS game_campaigns (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  target_game_code TEXT NOT NULL DEFAULT 'ALL',
  reward_text TEXT NOT NULL DEFAULT '',
  promo_code TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  starts_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  ends_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT REFERENCES restaurants(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  resource_id TEXT NOT NULL DEFAULT '',
  details_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  status TEXT NOT NULL DEFAULT 'OPEN',
  admin_reply TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);


-- PostgreSQL migration: 002_onboarding_and_staff.sql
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


-- PostgreSQL migration: 003_personal_settings_and_menu.sql
-- RestaurantOS Migration 003: Customer Order Isolation, Vegan Dietary Type & Per-User Personal Preferences

ALTER TABLE orders ADD COLUMN customer_key TEXT NOT NULL DEFAULT '';
ALTER TABLE service_requests ADD COLUMN customer_key TEXT NOT NULL DEFAULT '';
ALTER TABLE menu_items ADD COLUMN dietary_type TEXT NOT NULL DEFAULT 'VEG';
UPDATE menu_items SET dietary_type = CASE WHEN is_veg = 1 THEN 'VEG' ELSE 'NON_VEG' END;
ALTER TABLE users ADD COLUMN preferences_json TEXT NOT NULL DEFAULT '{}';


-- PostgreSQL migration: 004_vegetarian_and_table_pin.sql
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

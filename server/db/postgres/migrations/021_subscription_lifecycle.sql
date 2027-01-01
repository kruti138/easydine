-- SoftDine Complete Subscription Lifecycle Management Schema
-- Developed by NIRVAAN TECH

ALTER TABLE plans ALTER COLUMN trial_days SET DEFAULT 7;

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN IF NOT EXISTS subscription_activated_at TEXT,
  ADD COLUMN IF NOT EXISTS current_period_start TEXT,
  ADD COLUMN IF NOT EXISTS auto_renew INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scheduled_plan_id TEXT REFERENCES plans(id),
  ADD COLUMN IF NOT EXISTS scheduled_change_at TEXT,
  ADD COLUMN IF NOT EXISTS scheduled_change_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS trial_used INTEGER NOT NULL DEFAULT 0;

-- Safe backfill for existing restaurants without altering active validity or trials.
UPDATE restaurants
SET trial_used = 1
WHERE trial_used = 0
  AND (subscription_status = 'TRIAL' OR trial_ends_at IS NOT NULL);

UPDATE restaurants
SET subscription_activated_at = COALESCE(subscription_activated_at, created_at),
    current_period_start = COALESCE(current_period_start, created_at)
WHERE subscription_plan_id IS NOT NULL
  AND (subscription_activated_at IS NULL OR current_period_start IS NULL);

CREATE TABLE IF NOT EXISTS subscription_periods (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES plans(id),
  billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('TRIAL','ACTIVE','EXPIRED','CANCELLED','SUPERSEDED')),
  started_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (amount_paise >= 0),
  is_trial INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'SYSTEM',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_subscription_periods_rest ON subscription_periods(restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_subscription_periods_active ON subscription_periods(restaurant_id, status, ends_at);

CREATE TABLE IF NOT EXISTS subscription_transactions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  subscription_id TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
  period_id TEXT REFERENCES subscription_periods(id) ON DELETE SET NULL,
  plan_id TEXT NOT NULL REFERENCES plans(id),
  previous_plan_id TEXT REFERENCES plans(id),
  payment_type TEXT NOT NULL CHECK (payment_type IN ('NEW_SUBSCRIPTION','TRIAL_CONVERSION','RENEWAL','UPGRADE','MANUAL_ACTIVATION','REFUND')),
  billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY',
  amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (amount_paise >= 0),
  tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  total_paise INTEGER NOT NULL DEFAULT 0 CHECK (total_paise >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  payment_method TEXT NOT NULL DEFAULT 'RAZORPAY',
  payment_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (payment_status IN ('PENDING','PAID','FAILED','CANCELLED','REFUNDED')),
  razorpay_order_id TEXT NOT NULL DEFAULT '',
  razorpay_payment_id TEXT NOT NULL DEFAULT '',
  razorpay_signature TEXT NOT NULL DEFAULT '',
  razorpay_refund_id TEXT NOT NULL DEFAULT '',
  invoice_number TEXT UNIQUE,
  idempotency_key TEXT UNIQUE,
  quote_signature TEXT NOT NULL DEFAULT '',
  validity_start TEXT,
  validity_end TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_sub_tx_rest ON subscription_transactions(restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_tx_status ON subscription_transactions(payment_status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_tx_rzp_order ON subscription_transactions(razorpay_order_id) WHERE razorpay_order_id <> '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_tx_rzp_payment ON subscription_transactions(razorpay_payment_id) WHERE razorpay_payment_id <> '';

CREATE TABLE IF NOT EXISTS scheduled_plan_changes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  current_plan_id TEXT NOT NULL REFERENCES plans(id),
  target_plan_id TEXT NOT NULL REFERENCES plans(id),
  change_type TEXT NOT NULL DEFAULT 'DOWNGRADE' CHECK (change_type IN ('DOWNGRADE','PLAN_CHANGE')),
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','APPLIED','CANCELLED')),
  effective_at TEXT NOT NULL,
  keep_table_ids_json TEXT NOT NULL DEFAULT '[]',
  keep_staff_ids_json TEXT NOT NULL DEFAULT '[]',
  reason TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at TEXT,
  applied_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_scheduled_changes_rest ON scheduled_plan_changes(restaurant_id, status, effective_at);

CREATE TABLE IF NOT EXISTS subscription_events (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  previous_status TEXT NOT NULL DEFAULT '',
  new_status TEXT NOT NULL DEFAULT '',
  previous_plan_id TEXT NOT NULL DEFAULT '',
  new_plan_id TEXT NOT NULL DEFAULT '',
  actor_type TEXT NOT NULL DEFAULT 'SYSTEM',
  actor_id TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_subscription_events_rest ON subscription_events(restaurant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subscription_reminders (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reminder_type TEXT NOT NULL,
  cycle_key TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'ALL',
  status TEXT NOT NULL DEFAULT 'SENT',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(restaurant_id, reminder_type, cycle_key)
);
CREATE INDEX IF NOT EXISTS idx_subscription_reminders_rest ON subscription_reminders(restaurant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subscription_webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'RAZORPAY',
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  razorpay_order_id TEXT NOT NULL DEFAULT '',
  razorpay_payment_id TEXT NOT NULL DEFAULT '',
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PROCESSED',
  processed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(provider, event_id)
);

CREATE TABLE IF NOT EXISTS subscription_audit_logs (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  admin_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  admin_email TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  previous_values_json TEXT NOT NULL DEFAULT '{}',
  new_values_json TEXT NOT NULL DEFAULT '{}',
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_sub_audit_rest ON subscription_audit_logs(restaurant_id, created_at DESC);

-- Enable Row-Level Security on all new tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'subscription_periods',
    'subscription_transactions',
    'scheduled_plan_changes',
    'subscription_events',
    'subscription_reminders',
    'subscription_audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl AND policyname = 'easydine_tenant_scope'
    ) THEN
      EXECUTE format(
        'CREATE POLICY easydine_tenant_scope ON public.%I FOR ALL USING (easydine_private.context_valid() AND (restaurant_id::text = NULLIF(current_setting(''app.tenant_id'', true), '''') OR current_setting(''app.system_access'', true) = ''true'')) WITH CHECK (easydine_private.context_valid() AND (restaurant_id::text = NULLIF(current_setting(''app.tenant_id'', true), '''') OR current_setting(''app.system_access'', true) = ''true''))',
        tbl
      );
    END IF;
  END LOOP;

  ALTER TABLE public.subscription_webhook_events ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.subscription_webhook_events FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'subscription_webhook_events' AND policyname = 'easydine_system_only'
  ) THEN
    CREATE POLICY easydine_system_only ON public.subscription_webhook_events
      FOR ALL
      USING (easydine_private.context_valid() AND current_setting('app.system_access', true) = 'true')
      WITH CHECK (easydine_private.context_valid() AND current_setting('app.system_access', true) = 'true');
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'easydine_app') THEN
    GRANT SELECT, INSERT, UPDATE ON
      public.subscription_periods,
      public.subscription_transactions,
      public.scheduled_plan_changes,
      public.subscription_events,
      public.subscription_reminders,
      public.subscription_webhook_events,
      public.subscription_audit_logs
    TO easydine_app;
  END IF;
END $$;

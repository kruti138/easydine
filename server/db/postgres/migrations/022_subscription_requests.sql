-- SoftDine Manual Subscription Request & Super Admin Management Schema
-- Developed by NIRVAAN TECH

CREATE TABLE IF NOT EXISTS subscription_requests (
  id TEXT PRIMARY KEY,
  request_ref TEXT NOT NULL UNIQUE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  request_type TEXT NOT NULL CHECK (request_type IN (
    'NEW_SUBSCRIPTION', 'TRIAL_CONVERSION', 'RENEWAL', 'UPGRADE', 'DOWNGRADE', 'REACTIVATION'
  )),
  current_plan_id TEXT REFERENCES plans(id),
  requested_plan_id TEXT NOT NULL REFERENCES plans(id),
  billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY' CHECK (billing_cycle IN ('MONTHLY', 'YEARLY')),
  current_status_snapshot TEXT NOT NULL DEFAULT '',
  current_expiry_snapshot TEXT,
  estimated_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (estimated_amount_paise >= 0),
  estimated_tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (estimated_tax_paise >= 0),
  estimated_total_paise INTEGER NOT NULL DEFAULT 0 CHECK (estimated_total_paise >= 0),
  approved_amount_paise INTEGER CHECK (approved_amount_paise IS NULL OR approved_amount_paise >= 0),
  discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  final_amount_paise INTEGER CHECK (final_amount_paise IS NULL OR final_amount_paise >= 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN (
    'PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT', 'APPROVED', 'SCHEDULED', 'COMPLETED', 'REJECTED', 'CANCELLED'
  )),
  payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN (
    'UNPAID', 'RECORDED_UNVERIFIED', 'VERIFIED', 'COMPLIMENTARY', 'REFUNDED'
  )),
  owner_note TEXT NOT NULL DEFAULT '',
  admin_response TEXT NOT NULL DEFAULT '',
  internal_notes TEXT NOT NULL DEFAULT '',
  rejection_reason TEXT NOT NULL DEFAULT '',
  proposed_effective_at TEXT,
  confirmed_effective_at TEXT,
  confirmed_expires_at TEXT,
  keep_table_ids_json TEXT NOT NULL DEFAULT '[]',
  keep_staff_ids_json TEXT NOT NULL DEFAULT '[]',
  quote_signature TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT UNIQUE,
  reviewed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  approved_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE INDEX IF NOT EXISTS idx_sub_requests_rest ON subscription_requests(restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_requests_status ON subscription_requests(status, created_at DESC);
-- Prevent duplicate active pending requests for the same restaurant & request_type & target plan
CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_requests_active_dedup
  ON subscription_requests(restaurant_id, request_type, requested_plan_id)
  WHERE status IN ('PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT');

CREATE TABLE IF NOT EXISTS subscription_request_history (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES subscription_requests(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL,
  actor_type TEXT NOT NULL DEFAULT 'SYSTEM',
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);
CREATE INDEX IF NOT EXISTS idx_sub_req_history_req ON subscription_request_history(request_id, created_at ASC);

-- Extend subscription_transactions for offline / manual payments & proof & request link
ALTER TABLE subscription_transactions
  ADD COLUMN IF NOT EXISTS request_id TEXT REFERENCES subscription_requests(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS transaction_reference TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS payment_date TEXT,
  ADD COLUMN IF NOT EXISTS payment_verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (payment_verification_status IN ('UNVERIFIED', 'VERIFIED', 'REJECTED', 'COMPLIMENTARY')),
  ADD COLUMN IF NOT EXISTS internal_notes TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS payment_proof_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS verified_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_complimentary INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_tx_ref_unique
  ON subscription_transactions(transaction_reference)
  WHERE transaction_reference <> '';

-- Extend subscription_transactions payment_method & payment_type check constraints if needed
ALTER TABLE subscription_transactions DROP CONSTRAINT IF EXISTS subscription_transactions_payment_type_check;
ALTER TABLE subscription_transactions
  ADD CONSTRAINT subscription_transactions_payment_type_check
  CHECK (payment_type IN (
    'NEW_SUBSCRIPTION', 'TRIAL_CONVERSION', 'RENEWAL', 'UPGRADE', 'DOWNGRADE', 'REACTIVATION', 'MANUAL_ACTIVATION', 'COMPLIMENTARY', 'REFUND'
  ));

-- Extend subscription_audit_logs with request_ref & structured before/after fields
ALTER TABLE subscription_audit_logs
  ADD COLUMN IF NOT EXISTS request_id TEXT REFERENCES subscription_requests(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS request_ref TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS payment_reference TEXT NOT NULL DEFAULT '';

-- Enable Row-Level Security on new tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['subscription_requests', 'subscription_request_history']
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

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'easydine_app') THEN
    GRANT SELECT, INSERT, UPDATE ON
      public.subscription_requests,
      public.subscription_request_history
    TO easydine_app;
  END IF;
END $$;

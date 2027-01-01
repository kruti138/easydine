-- Subscription Credit Balance, Credit Ledger, and Safe Yearly Validity Reconciliation
-- Developed by NIRVAAN TECH

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS subscription_credit_paise INTEGER NOT NULL DEFAULT 0 CHECK (subscription_credit_paise >= 0);

CREATE TABLE IF NOT EXISTS subscription_credit_transactions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  request_id TEXT REFERENCES subscription_requests(id) ON DELETE SET NULL,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('CREDIT_EARNED', 'CREDIT_APPLIED', 'CREDIT_ADJUSTMENT')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0),
  balance_after_paise INTEGER NOT NULL CHECK (balance_after_paise >= 0),
  description TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
);

CREATE INDEX IF NOT EXISTS idx_sub_credit_tx_rest ON subscription_credit_transactions(restaurant_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_credit_tx_req_dedup
  ON subscription_credit_transactions(request_id, tx_type)
  WHERE request_id IS NOT NULL;

-- Safe reconciliation for existing YEARLY subscriptions whose expiry was erroneously
-- truncated to ~1 month (< 60 days from current_period_start) despite a verified/approved YEARLY record.
UPDATE restaurants r
SET subscription_ends_at = (r.current_period_start::timestamptz + INTERVAL '1 year')::text
WHERE r.billing_cycle = 'YEARLY'
  AND r.subscription_status = 'ACTIVE'
  AND r.current_period_start IS NOT NULL
  AND r.subscription_ends_at IS NOT NULL
  AND (r.subscription_ends_at::timestamptz - r.current_period_start::timestamptz) < INTERVAL '60 days'
  AND EXISTS (
    SELECT 1 FROM subscription_periods sp
    WHERE sp.restaurant_id = r.id AND sp.billing_cycle = 'YEARLY' AND sp.status = 'ACTIVE'
  );

UPDATE subscription_periods sp
SET ends_at = (sp.started_at::timestamptz + INTERVAL '1 year')::text
WHERE sp.billing_cycle = 'YEARLY'
  AND sp.status = 'ACTIVE'
  AND (sp.ends_at::timestamptz - sp.started_at::timestamptz) < INTERVAL '60 days';

DO $$
BEGIN
  ALTER TABLE public.subscription_credit_transactions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.subscription_credit_transactions FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'subscription_credit_transactions' AND policyname = 'easydine_tenant_scope'
  ) THEN
    CREATE POLICY easydine_tenant_scope ON public.subscription_credit_transactions
      FOR ALL
      USING (easydine_private.context_valid() AND (restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '') OR current_setting('app.system_access', true) = 'true'))
      WITH CHECK (easydine_private.context_valid() AND (restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '') OR current_setting('app.system_access', true) = 'true'));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'easydine_app') THEN
    GRANT SELECT, INSERT ON public.subscription_credit_transactions TO easydine_app;
  END IF;
END $$;

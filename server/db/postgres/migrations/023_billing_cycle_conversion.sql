-- Support billing cycle conversions and unused credit tracking on subscription requests
-- Developed by NIRVAAN TECH

ALTER TABLE subscription_requests
  ADD COLUMN IF NOT EXISTS current_billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY',
  ADD COLUMN IF NOT EXISTS unused_credit_paise INTEGER NOT NULL DEFAULT 0 CHECK (unused_credit_paise >= 0),
  ADD COLUMN IF NOT EXISTS requested_standard_paise INTEGER NOT NULL DEFAULT 0 CHECK (requested_standard_paise >= 0);

ALTER TABLE subscription_requests DROP CONSTRAINT IF EXISTS subscription_requests_request_type_check;
ALTER TABLE subscription_requests
  ADD CONSTRAINT subscription_requests_request_type_check
  CHECK (request_type IN (
    'NEW_SUBSCRIPTION', 'TRIAL_CONVERSION', 'RENEWAL', 'UPGRADE', 'DOWNGRADE', 'REACTIVATION', 'BILLING_CYCLE_CHANGE'
  ));

ALTER TABLE subscription_transactions DROP CONSTRAINT IF EXISTS subscription_transactions_payment_type_check;
ALTER TABLE subscription_transactions
  ADD CONSTRAINT subscription_transactions_payment_type_check
  CHECK (payment_type IN (
    'NEW_SUBSCRIPTION', 'TRIAL_CONVERSION', 'RENEWAL', 'UPGRADE', 'DOWNGRADE', 'REACTIVATION', 'BILLING_CYCLE_CHANGE', 'MANUAL_ACTIVATION', 'COMPLIMENTARY', 'REFUND'
  ));

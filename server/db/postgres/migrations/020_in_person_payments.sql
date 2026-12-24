-- Keep historical ledger entries and any unresolved collection locks intact.
ALTER TABLE restaurant_settings ALTER COLUMN payment_methods_json
  SET DEFAULT '["CASH","UPI","CARD"]';
DROP FUNCTION IF EXISTS easydine_payment_tenant(text, boolean);

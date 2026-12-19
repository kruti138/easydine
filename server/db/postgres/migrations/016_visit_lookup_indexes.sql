-- Additive lookup indexes. Schedule during a quiet period on large deployments.
CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));
CREATE INDEX IF NOT EXISTS idx_bills_visit_recent ON bills (table_session_id, restaurant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_payments_bill_status ON payments (bill_id, status);
CREATE INDEX IF NOT EXISTS idx_requests_visit_open ON service_requests (table_session_id, restaurant_id)
  WHERE status IN ('PENDING','ACCEPTED','IN_PROGRESS');
CREATE INDEX IF NOT EXISTS idx_payments_checkout_pending ON payments (razorpay_order_id)
  WHERE status='PENDING_ONLINE';

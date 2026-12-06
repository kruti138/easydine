ALTER TABLE security_email_outbox DROP CONSTRAINT security_email_outbox_status_check;
ALTER TABLE security_email_outbox ADD CONSTRAINT security_email_outbox_status_check
  CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED'));
ALTER TABLE security_email_outbox
  ADD COLUMN restaurant_id TEXT REFERENCES restaurants(id) ON DELETE CASCADE,
  ADD COLUMN category TEXT NOT NULL DEFAULT 'security',
  ADD COLUMN action_url TEXT,
  ADD COLUMN reference_id TEXT,
  ADD COLUMN expires_at TIMESTAMPTZ,
  ADD COLUMN lease_token TEXT,
  ADD COLUMN lease_until TIMESTAMPTZ,
  ADD COLUMN first_attempt_at TIMESTAMPTZ,
  ADD COLUMN provider_message_id TEXT UNIQUE,
  ADD COLUMN delivery_status TEXT,
  ADD COLUMN delivery_event_at TIMESTAMPTZ;

UPDATE security_email_outbox SET expires_at = created_at + INTERVAL '30 minutes'
  WHERE status = 'PENDING';
CREATE INDEX idx_email_outbox_reference ON security_email_outbox(restaurant_id, reference_id, created_at DESC)
  WHERE reference_id IS NOT NULL;

CREATE INDEX idx_email_outbox_expired_lease ON security_email_outbox(lease_until)
  WHERE status = 'PROCESSING';

CREATE TABLE email_delivery_events (
  id TEXT PRIMARY KEY,
  outbox_id TEXT NOT NULL REFERENCES security_email_outbox(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  event_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE email_recipient_suppressions (
  recipient_hash TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX idx_notifications_tenant_id ON notifications(restaurant_id, id);
CREATE INDEX idx_notifications_recipient_history ON notifications(restaurant_id, created_at DESC, id DESC);

CREATE TABLE notification_reads (
  restaurant_id TEXT NOT NULL,
  notification_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  read_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (notification_id, user_id),
  FOREIGN KEY (restaurant_id, notification_id) REFERENCES notifications(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, user_id) REFERENCES users(restaurant_id, id) ON DELETE CASCADE
);
ALTER TABLE notification_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY easydine_notification_reader ON notification_reads
  USING (easydine_private.context_valid() AND restaurant_id = current_setting('app.tenant_id', true)
    AND user_id = current_setting('app.user_id', true))
  WITH CHECK (easydine_private.context_valid() AND restaurant_id = current_setting('app.tenant_id', true)
    AND user_id = current_setting('app.user_id', true));

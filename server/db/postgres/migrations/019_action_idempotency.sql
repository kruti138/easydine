CREATE TABLE IF NOT EXISTS action_idempotency (
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (restaurant_id, user_id, operation, request_key)
);
ALTER TABLE action_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE action_idempotency FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS action_idempotency_scope ON action_idempotency;
CREATE POLICY action_idempotency_scope ON action_idempotency
  USING (
    easydine_private.context_valid()
    AND
    restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')
    AND user_id = NULLIF(current_setting('app.user_id', true), '')
  )
  WITH CHECK (
    easydine_private.context_valid()
    AND
    restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')
    AND user_id = NULLIF(current_setting('app.user_id', true), '')
  );

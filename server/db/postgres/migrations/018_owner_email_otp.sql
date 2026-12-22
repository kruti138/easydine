ALTER TABLE users ADD COLUMN IF NOT EXISTS email_otp_enabled_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS owner_consent_at TIMESTAMPTZ;
ALTER TABLE auth_mfa_challenges ADD COLUMN IF NOT EXISTS verification_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE auth_mfa_challenges ADD COLUMN IF NOT EXISTS owner_credential_hash TEXT;
ALTER TABLE auth_one_time_tokens DROP CONSTRAINT IF EXISTS auth_one_time_tokens_purpose_check;
ALTER TABLE auth_one_time_tokens ADD CONSTRAINT auth_one_time_tokens_purpose_check
  CHECK (purpose IN ('EMAIL_VERIFICATION','PASSWORD_RESET','OTP_PASSWORD_RESET'));

CREATE TABLE owner_email_otp_challenges (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('REGISTER','LOGIN','MIGRATE','RESET')),
  payload JSONB,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_owner_otp_user ON owner_email_otp_challenges(user_id, purpose);
CREATE INDEX idx_owner_otp_expiry ON owner_email_otp_challenges(expires_at);
CREATE INDEX idx_owner_otp_created ON owner_email_otp_challenges(created_at);
CREATE TABLE owner_email_otp_sends (
  id TEXT PRIMARY KEY,
  account_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_owner_otp_send_account ON owner_email_otp_sends(account_hash, created_at DESC);
CREATE INDEX idx_owner_otp_send_ip ON owner_email_otp_sends(ip_hash, created_at DESC);
CREATE INDEX idx_owner_otp_send_created ON owner_email_otp_sends(created_at);
ALTER TABLE owner_email_otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE owner_email_otp_challenges FORCE ROW LEVEL SECURITY;
ALTER TABLE owner_email_otp_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE owner_email_otp_sends FORCE ROW LEVEL SECURITY;
CREATE POLICY easydine_owner_otp ON owner_email_otp_challenges
  USING (easydine_private.context_valid() AND current_setting('app.auth_lookup', true) = 'true')
  WITH CHECK (easydine_private.context_valid() AND current_setting('app.auth_lookup', true) = 'true');
CREATE POLICY easydine_owner_otp_sends ON owner_email_otp_sends
  USING (easydine_private.context_valid() AND current_setting('app.auth_lookup', true) = 'true')
  WITH CHECK (easydine_private.context_valid() AND current_setting('app.auth_lookup', true) = 'true');

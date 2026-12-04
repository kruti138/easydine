CREATE SCHEMA IF NOT EXISTS easydine_private;
REVOKE ALL ON SCHEMA easydine_private FROM PUBLIC;
GRANT USAGE ON SCHEMA easydine_private TO PUBLIC;

CREATE TABLE IF NOT EXISTS easydine_private.rls_context_secret (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  secret BYTEA NOT NULL CHECK (octet_length(secret) >= 32)
);
REVOKE ALL ON TABLE easydine_private.rls_context_secret FROM PUBLIC;

DO $$
DECLARE
  configured_secret BYTEA;
  existing_secret BYTEA;
  policy_row RECORD;
  using_expression TEXT;
  check_expression TEXT;
BEGIN
  configured_secret := decode(current_setting('app.rls_context_secret', true), 'base64');
  IF octet_length(configured_secret) < 32 THEN
    RAISE EXCEPTION 'RLS context secret must be at least 32 bytes';
  END IF;

  SELECT secret INTO existing_secret
  FROM easydine_private.rls_context_secret
  WHERE id = TRUE;
  IF existing_secret IS NULL THEN
    INSERT INTO easydine_private.rls_context_secret (id, secret)
    VALUES (TRUE, configured_secret);
  ELSIF existing_secret <> configured_secret THEN
    RAISE EXCEPTION 'Configured RLS context secret does not match the database secret';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION easydine_private.context_valid()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, easydine_private
AS $$
  SELECT CASE
    WHEN pg_catalog.current_setting('app.context_signature', TRUE) ~ '^[0-9a-f]{64}$'
    THEN EXISTS (
      SELECT 1
      FROM easydine_private.rls_context_secret secret_row
      WHERE secret_row.id = TRUE
        AND public.hmac(
          pg_catalog.convert_to(
            pg_catalog.concat_ws(
              E'\n',
              pg_catalog.current_setting('app.tenant_id', TRUE),
              pg_catalog.current_setting('app.user_id', TRUE),
              pg_catalog.current_setting('app.table_id', TRUE),
              pg_catalog.current_setting('app.table_session_id', TRUE),
              pg_catalog.current_setting('app.customer_session_id', TRUE),
              pg_catalog.current_setting('app.customer_token_hash', TRUE),
              pg_catalog.current_setting('app.system_access', TRUE),
              pg_catalog.current_setting('app.auth_lookup', TRUE),
              pg_catalog.current_setting('app.public_lookup', TRUE),
              pg_catalog.current_setting('app.webhook_access', TRUE)
            ),
            'UTF8'
          ),
          secret_row.secret,
          'sha256'
        ) = pg_catalog.decode(
          pg_catalog.current_setting('app.context_signature', TRUE),
          'hex'
        )
    )
    ELSE FALSE
  END
$$;

REVOKE ALL ON FUNCTION easydine_private.context_valid() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION easydine_private.context_valid() TO PUBLIC;

DO $$
DECLARE
  policy_row RECORD;
  using_expression TEXT;
  check_expression TEXT;
BEGIN
  FOR policy_row IN
    SELECT p.polname, p.polrelid, n.nspname, c.relname,
           pg_get_expr(p.polqual, p.polrelid) AS using_expression,
           pg_get_expr(p.polwithcheck, p.polrelid) AS check_expression
    FROM pg_policy p
    JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND p.polname LIKE 'easydine\_%' ESCAPE '\'
  LOOP
    using_expression := CASE
      WHEN policy_row.using_expression IS NULL THEN NULL
      ELSE format(
        'easydine_private.context_valid() AND (%s)',
        policy_row.using_expression
      )
    END;
    check_expression := CASE
      WHEN policy_row.check_expression IS NULL THEN NULL
      ELSE format(
        'easydine_private.context_valid() AND (%s)',
        policy_row.check_expression
      )
    END;

    IF using_expression IS NOT NULL THEN
      EXECUTE format(
        'ALTER POLICY %I ON %I.%I USING (%s)',
        policy_row.polname,
        policy_row.nspname,
        policy_row.relname,
        using_expression
      );
    END IF;
    IF check_expression IS NOT NULL THEN
      EXECUTE format(
        'ALTER POLICY %I ON %I.%I WITH CHECK (%s)',
        policy_row.polname,
        policy_row.nspname,
        policy_row.relname,
        check_expression
      );
    END IF;
  END LOOP;
END
$$;

DO $$
DECLARE
  migration_role_bypasses_rls BOOLEAN;
  app_schema TEXT := current_schema();
  table_session_predicate TEXT;
  customer_session_predicate TEXT;
BEGIN
  SELECT r.rolsuper OR r.rolbypassrls
  INTO migration_role_bypasses_rls
  FROM pg_roles r
  WHERE r.rolname = current_user;
  IF NOT COALESCE(migration_role_bypasses_rls, FALSE) THEN
    RAISE EXCEPTION 'The migration role must bypass RLS to own the session RLS helper functions';
  END IF;

  EXECUTE format($function$
    CREATE OR REPLACE FUNCTION %I.easydine_customer_matches_table_session(
      p_table_session_id TEXT,
      p_require_token_hash_only BOOLEAN DEFAULT FALSE
    )
    RETURNS BOOLEAN
    LANGUAGE PLPGSQL
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, %I, easydine_private
    AS $body$
    DECLARE
      v_token_hash TEXT := NULLIF(current_setting('app.customer_token_hash', true), '');
      v_customer_session_id TEXT := NULLIF(current_setting('app.customer_session_id', true), '');
    BEGIN
      IF NOT easydine_private.context_valid() THEN
        RETURN FALSE;
      END IF;
      IF p_require_token_hash_only THEN
        RETURN v_token_hash IS NOT NULL AND EXISTS (
          SELECT 1
          FROM customer_sessions cs
          WHERE cs.table_session_id = p_table_session_id
            AND cs.token_hash = v_token_hash
        );
      END IF;
      RETURN (
        v_token_hash IS NOT NULL AND EXISTS (
          SELECT 1
          FROM customer_sessions cs
          WHERE cs.table_session_id = p_table_session_id
            AND cs.token_hash = v_token_hash
        )
      ) OR (
        v_customer_session_id IS NOT NULL AND EXISTS (
          SELECT 1
          FROM customer_sessions cs
          WHERE cs.table_session_id = p_table_session_id
            AND cs.id::text = v_customer_session_id
        )
      );
    END
    $body$;
  $function$, app_schema, app_schema);

  EXECUTE format($function$
    CREATE OR REPLACE FUNCTION %I.easydine_table_session_expired_for_table(
      p_table_session_id TEXT
    )
    RETURNS BOOLEAN
    LANGUAGE PLPGSQL
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, %I, easydine_private
    AS $body$
    DECLARE
      v_table_id TEXT := NULLIF(current_setting('app.table_id', true), '');
    BEGIN
      IF NOT easydine_private.context_valid() OR v_table_id IS NULL THEN
        RETURN FALSE;
      END IF;
      RETURN EXISTS (
        SELECT 1
        FROM table_sessions ts
        WHERE ts.id = p_table_session_id
          AND ts.table_id::text = v_table_id
          AND ts.status = 'EXPIRED'
      );
    END
    $body$;
  $function$, app_schema, app_schema);

  EXECUTE format('REVOKE ALL ON FUNCTION %I.easydine_customer_matches_table_session(TEXT, BOOLEAN) FROM PUBLIC', app_schema);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.easydine_customer_matches_table_session(TEXT, BOOLEAN) TO PUBLIC', app_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.easydine_table_session_expired_for_table(TEXT) FROM PUBLIC', app_schema);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.easydine_table_session_expired_for_table(TEXT) TO PUBLIC', app_schema);

  table_session_predicate := format($policy$
    easydine_private.context_valid() AND (
      current_setting('app.system_access', true) = 'true'
      OR (
        restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
        AND (
          NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
          OR table_id::text = NULLIF(current_setting('app.table_id', true), '')
          OR %I.easydine_customer_matches_table_session(id, FALSE)
        )
      )
      OR (
        id::text = NULLIF(current_setting('app.table_session_id', true), '')
        AND %I.easydine_customer_matches_table_session(id, TRUE)
      )
    )
  $policy$, app_schema, app_schema);

  customer_session_predicate := format($policy$
    easydine_private.context_valid() AND (
      current_setting('app.system_access', true) = 'true'
      OR (
        restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
        AND (
          NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
          OR token_hash = NULLIF(current_setting('app.customer_token_hash', true), '')
          OR id::text = NULLIF(current_setting('app.customer_session_id', true), '')
        )
      )
      OR (
        table_session_id::text = NULLIF(current_setting('app.table_session_id', true), '')
        AND token_hash = NULLIF(current_setting('app.customer_token_hash', true), '')
      )
      OR %I.easydine_table_session_expired_for_table(table_session_id)
    )
  $policy$, app_schema);

  EXECUTE format('DROP POLICY IF EXISTS easydine_table_session_scope ON %I.table_sessions', app_schema);
  EXECUTE format(
    'CREATE POLICY easydine_table_session_scope ON %I.table_sessions FOR ALL USING (%s) WITH CHECK (%s)',
    app_schema, table_session_predicate, table_session_predicate
  );

  EXECUTE format('DROP POLICY IF EXISTS easydine_customer_session_scope ON %I.customer_sessions', app_schema);
  EXECUTE format(
    'CREATE POLICY easydine_customer_session_scope ON %I.customer_sessions FOR ALL USING (%s) WITH CHECK (%s)',
    app_schema, customer_session_predicate, customer_session_predicate
  );
END
$$;

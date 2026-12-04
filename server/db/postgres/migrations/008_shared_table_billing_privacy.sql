DO $$
DECLARE
  migration_role_bypasses_rls BOOLEAN;
  app_schema TEXT := current_schema();
BEGIN
  SELECT r.rolsuper OR r.rolbypassrls
  INTO migration_role_bypasses_rls
  FROM pg_roles r
  WHERE r.rolname = current_user;
  IF NOT COALESCE(migration_role_bypasses_rls, FALSE) THEN
    RAISE EXCEPTION 'The migration role must bypass RLS to own the restricted billing-privacy check';
  END IF;

  EXECUTE format($function$
    CREATE OR REPLACE FUNCTION %I.easydine_customer_sole_order_owner(
      p_restaurant_id TEXT,
      p_table_session_id TEXT,
      p_customer_session_id TEXT
    )
    RETURNS BOOLEAN
    LANGUAGE PLPGSQL
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, %I, easydine_private
    AS $body$
    BEGIN
      IF NOT easydine_private.context_valid()
        OR p_restaurant_id IS DISTINCT FROM current_setting('app.tenant_id', true)
        OR p_customer_session_id IS DISTINCT FROM current_setting('app.customer_session_id', true)
      THEN
        RETURN FALSE;
      END IF;

      RETURN EXISTS (
        SELECT 1
        FROM orders own_order
        WHERE own_order.restaurant_id = p_restaurant_id
          AND own_order.table_session_id = p_table_session_id
          AND own_order.customer_session_id = p_customer_session_id
          AND own_order.status NOT IN ('REJECTED', 'CANCELLED')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM orders other_order
        WHERE other_order.restaurant_id = p_restaurant_id
          AND other_order.table_session_id = p_table_session_id
          AND other_order.status NOT IN ('REJECTED', 'CANCELLED')
          AND other_order.customer_session_id IS DISTINCT FROM p_customer_session_id
      );
    END
    $body$
  $function$, app_schema, app_schema);
  EXECUTE format(
    'REVOKE ALL ON FUNCTION %I.easydine_customer_sole_order_owner(TEXT, TEXT, TEXT) FROM PUBLIC',
    app_schema
  );
  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION %I.easydine_customer_sole_order_owner(TEXT, TEXT, TEXT) TO PUBLIC',
    app_schema
  );
END
$$;

DROP POLICY IF EXISTS easydine_bill_scope ON bills;
CREATE POLICY easydine_bill_scope ON bills
FOR ALL
USING (
  easydine_private.context_valid()
  AND (
    current_setting('app.system_access', true) = 'true'
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    )
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND NULLIF(current_setting('app.customer_session_id', true), '') IS NOT NULL
      AND easydine_customer_sole_order_owner(
        bills.restaurant_id,
        bills.table_session_id,
        NULLIF(current_setting('app.customer_session_id', true), '')
      )
    )
  )
)
WITH CHECK (
  easydine_private.context_valid()
  AND (
    current_setting('app.system_access', true) = 'true'
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    )
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND NULLIF(current_setting('app.customer_session_id', true), '') IS NOT NULL
      AND easydine_customer_sole_order_owner(
        bills.restaurant_id,
        bills.table_session_id,
        NULLIF(current_setting('app.customer_session_id', true), '')
      )
    )
  )
);

DROP POLICY IF EXISTS easydine_customer_order_scope ON payments;
CREATE POLICY easydine_customer_order_scope ON payments
FOR ALL
USING (
  easydine_private.context_valid()
  AND (
    current_setting('app.system_access', true) = 'true'
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    )
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND customer_session_id::text = NULLIF(current_setting('app.customer_session_id', true), '')
    )
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND customer_session_id IS NULL
      AND NULLIF(current_setting('app.customer_session_id', true), '') IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM bills bill
        WHERE bill.id = payments.bill_id
          AND bill.restaurant_id = payments.restaurant_id
          AND easydine_customer_sole_order_owner(
            bill.restaurant_id,
            bill.table_session_id,
            NULLIF(current_setting('app.customer_session_id', true), '')
          )
      )
    )
  )
)
WITH CHECK (
  easydine_private.context_valid()
  AND (
    current_setting('app.system_access', true) = 'true'
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    )
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND customer_session_id::text = NULLIF(current_setting('app.customer_session_id', true), '')
    )
  )
);

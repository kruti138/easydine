DO $$
DECLARE
  tenant_table TEXT;
  predicate TEXT;
  tenant_tables TEXT[] := ARRAY[
    'add_ons', 'audit_logs', 'categories', 'coupon_redemptions', 'coupons',
    'customer_achievements', 'customers', 'floors', 'food_variants',
    'game_campaigns', 'game_questions', 'game_scores',
    'games', 'ingredients', 'inventory_transactions',
    'kitchen_stations', 'kitchen_tickets', 'loyalty_accounts',
    'loyalty_transactions', 'menu_items', 'notifications', 'recipes',
    'restaurant_settings', 'reviews', 'rewards', 'spin_wheel_slices',
    'staff_assignments', 'staff_sections', 'subscriptions', 'suppliers', 'support_tickets'
  ];
BEGIN
  FOREACH tenant_table IN ARRAY tenant_tables LOOP
    predicate := $policy$
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.system_access', true) = 'true'
    $policy$;
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), tenant_table);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', current_schema(), tenant_table);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema()
        AND tablename = tenant_table
        AND policyname = 'easydine_tenant_scope'
    ) THEN
      EXECUTE format(
        'CREATE POLICY easydine_tenant_scope ON %I.%I FOR ALL USING (%s) WITH CHECK (%s)',
        current_schema(), tenant_table, predicate, predicate
      );
    END IF;
  END LOOP;

  FOREACH tenant_table IN ARRAY ARRAY['users', 'staff_invitations', 'security_events'] LOOP
    predicate := $policy$
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.system_access', true) = 'true'
      OR current_setting('app.auth_lookup', true) = 'true'
    $policy$;
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), tenant_table);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', current_schema(), tenant_table);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema()
        AND tablename = tenant_table
        AND policyname = 'easydine_auth_tenant_scope'
    ) THEN
      EXECUTE format(
        'CREATE POLICY easydine_auth_tenant_scope ON %I.%I FOR ALL USING (%s) WITH CHECK (%s)',
        current_schema(), tenant_table, predicate, predicate
      );
    END IF;
  END LOOP;

  predicate := $policy$
    current_setting('app.system_access', true) = 'true'
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND (
        NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
        OR customer_session_id::text = NULLIF(current_setting('app.customer_session_id', true), '')
      )
    )
  $policy$;
  FOREACH tenant_table IN ARRAY ARRAY['orders', 'payments', 'service_requests', 'game_sessions'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), tenant_table);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', current_schema(), tenant_table);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema()
        AND tablename = tenant_table
        AND policyname = 'easydine_customer_order_scope'
    ) THEN
      EXECUTE format(
        'CREATE POLICY easydine_customer_order_scope ON %I.%I FOR ALL USING (%s) WITH CHECK (%s)',
        current_schema(), tenant_table, predicate, predicate
      );
    END IF;
  END LOOP;

  predicate := $policy$
    current_setting('app.system_access', true) = 'true'
    OR (
      restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
      AND (
        NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
        OR table_id::text = NULLIF(current_setting('app.table_id', true), '')
        OR EXISTS (
          SELECT 1 FROM customer_sessions cs
          WHERE cs.table_session_id = table_sessions.id
            AND cs.token_hash = NULLIF(current_setting('app.customer_token_hash', true), '')
        )
        OR EXISTS (
          SELECT 1 FROM customer_sessions cs
          WHERE cs.table_session_id = table_sessions.id
            AND cs.id::text = NULLIF(current_setting('app.customer_session_id', true), '')
        )
      )
    )
    OR (
      id::text = NULLIF(current_setting('app.table_session_id', true), '')
      AND EXISTS (
        SELECT 1 FROM customer_sessions cs
        WHERE cs.table_session_id = table_sessions.id
          AND cs.token_hash = NULLIF(current_setting('app.customer_token_hash', true), '')
      )
    )
  $policy$;
  EXECUTE format('ALTER TABLE %I.table_sessions ENABLE ROW LEVEL SECURITY', current_schema());
  EXECUTE format('ALTER TABLE %I.table_sessions FORCE ROW LEVEL SECURITY', current_schema());
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'table_sessions'
      AND policyname = 'easydine_table_session_scope'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_table_session_scope ON %I.table_sessions FOR ALL USING (%s) WITH CHECK (%s)',
      current_schema(), predicate, predicate
    );
  END IF;

  predicate := $policy$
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
    OR EXISTS (
      SELECT 1 FROM table_sessions ts
      WHERE ts.id = customer_sessions.table_session_id
        AND ts.table_id::text = NULLIF(current_setting('app.table_id', true), '')
        AND ts.status = 'EXPIRED'
    )
  $policy$;
  EXECUTE format('ALTER TABLE %I.customer_sessions ENABLE ROW LEVEL SECURITY', current_schema());
  EXECUTE format('ALTER TABLE %I.customer_sessions FORCE ROW LEVEL SECURITY', current_schema());
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'customer_sessions'
      AND policyname = 'easydine_customer_session_scope'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_customer_session_scope ON %I.customer_sessions FOR ALL USING (%s) WITH CHECK (%s)',
      current_schema(), predicate, predicate
    );
  END IF;

  predicate := $policy$
    restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
    AND (
      current_setting('app.system_access', true) = 'true'
      OR NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
      OR id::text = NULLIF(current_setting('app.table_id', true), '')
    )
  $policy$;
  EXECUTE format('ALTER TABLE %I.tables ENABLE ROW LEVEL SECURITY', current_schema());
  EXECUTE format('ALTER TABLE %I.tables FORCE ROW LEVEL SECURITY', current_schema());
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'tables'
      AND policyname = 'easydine_table_scope'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_table_scope ON %I.tables FOR ALL USING (%s) WITH CHECK (%s)',
      current_schema(), predicate, predicate
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'tables'
      AND policyname = 'easydine_public_table_lookup'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_public_table_lookup ON %I.tables FOR SELECT USING (restaurant_id::text = NULLIF(current_setting(''app.tenant_id'', true), '''') AND current_setting(''app.public_lookup'', true) = ''true'')',
      current_schema()
    );
  END IF;

  predicate := $policy$
    restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
    AND (
      current_setting('app.system_access', true) = 'true'
      OR NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
      OR EXISTS (
        SELECT 1 FROM orders o
        WHERE o.restaurant_id = bills.restaurant_id
          AND o.table_session_id = bills.table_session_id
          AND o.customer_session_id::text = NULLIF(current_setting('app.customer_session_id', true), '')
      )
    )
  $policy$;
  FOREACH tenant_table IN ARRAY ARRAY['bills'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), tenant_table);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', current_schema(), tenant_table);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema()
        AND tablename = tenant_table
        AND policyname = 'easydine_bill_scope'
    ) THEN
      EXECUTE format(
        'CREATE POLICY easydine_bill_scope ON %I.%I FOR ALL USING (%s) WITH CHECK (%s)',
        current_schema(), tenant_table, predicate, predicate
      );
    END IF;
  END LOOP;

  FOREACH tenant_table IN ARRAY ARRAY['order_items', 'order_status_history'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), tenant_table);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', current_schema(), tenant_table);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema()
        AND tablename = tenant_table
        AND policyname = 'easydine_order_child_scope'
    ) THEN
        predicate := CASE tenant_table
          WHEN 'order_items' THEN $policy$
            restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
            AND (
              current_setting('app.system_access', true) = 'true'
              OR NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
              OR EXISTS (
                SELECT 1 FROM orders o
                WHERE o.id = order_items.order_id
                  AND o.restaurant_id = order_items.restaurant_id
                  AND o.customer_session_id::text = NULLIF(current_setting('app.customer_session_id', true), '')
              )
            )
          $policy$
          ELSE $policy$
            restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
            AND (
              current_setting('app.system_access', true) = 'true'
              OR NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
              OR EXISTS (
                SELECT 1 FROM orders o
                WHERE o.id = order_status_history.order_id
                  AND o.restaurant_id = order_status_history.restaurant_id
                  AND o.customer_session_id::text = NULLIF(current_setting('app.customer_session_id', true), '')
              )
            )
          $policy$
        END;
      EXECUTE format(
        'CREATE POLICY easydine_order_child_scope ON %I.%I FOR ALL USING (%s) WITH CHECK (%s)',
        current_schema(), tenant_table, predicate, predicate
      );
    END IF;
  END LOOP;

  predicate := $policy$
    restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
    AND (
      current_setting('app.system_access', true) = 'true'
      OR NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
      OR table_session_id::text = NULLIF(current_setting('app.table_session_id', true), '')
    )
  $policy$;
  EXECUTE format('ALTER TABLE %I.game_rooms ENABLE ROW LEVEL SECURITY', current_schema());
  EXECUTE format('ALTER TABLE %I.game_rooms FORCE ROW LEVEL SECURITY', current_schema());
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'game_rooms'
      AND policyname = 'easydine_game_room_scope'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_game_room_scope ON %I.game_rooms FOR ALL USING (%s) WITH CHECK (%s)',
      current_schema(), predicate, predicate
    );
  END IF;

  predicate := $policy$
    current_setting('app.system_access', true) = 'true'
    OR (
      EXISTS (
        SELECT 1 FROM game_rooms gr
        WHERE gr.id = game_room_players.room_id
          AND gr.restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
          AND (
            NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
            OR gr.table_session_id::text = NULLIF(current_setting('app.table_session_id', true), '')
          )
      )
    )
  $policy$;
  EXECUTE format('ALTER TABLE %I.game_room_players ENABLE ROW LEVEL SECURITY', current_schema());
  EXECUTE format('ALTER TABLE %I.game_room_players FORCE ROW LEVEL SECURITY', current_schema());
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'game_room_players'
      AND policyname = 'easydine_game_room_player_scope'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_game_room_player_scope ON %I.game_room_players FOR ALL USING (%s) WITH CHECK (%s)',
      current_schema(), predicate, predicate
    );
  END IF;

  predicate := $policy$
    current_setting('app.system_access', true) = 'true'
    OR current_setting('app.auth_lookup', true) = 'true'
    OR user_id::text = NULLIF(current_setting('app.user_id', true), '')
  $policy$;
  FOREACH tenant_table IN ARRAY ARRAY[
    'auth_sessions', 'auth_one_time_tokens', 'user_mfa',
    'user_mfa_recovery_codes', 'auth_mfa_challenges'
  ] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), tenant_table);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', current_schema(), tenant_table);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema()
        AND tablename = tenant_table
        AND policyname = 'easydine_user_auth_scope'
    ) THEN
      EXECUTE format(
        'CREATE POLICY easydine_user_auth_scope ON %I.%I FOR ALL USING (%s) WITH CHECK (%s)',
        current_schema(), tenant_table, predicate, predicate
      );
    END IF;
  END LOOP;

  FOREACH tenant_table IN ARRAY ARRAY['auth_login_attempts'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), tenant_table);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', current_schema(), tenant_table);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema()
        AND tablename = tenant_table
        AND policyname = 'easydine_auth_lookup_scope'
    ) THEN
      EXECUTE format(
        'CREATE POLICY easydine_auth_lookup_scope ON %I.%I FOR ALL USING (current_setting(''app.auth_lookup'', true) = ''true'' OR current_setting(''app.system_access'', true) = ''true'') WITH CHECK (current_setting(''app.auth_lookup'', true) = ''true'' OR current_setting(''app.system_access'', true) = ''true'')',
        current_schema(), tenant_table
      );
    END IF;
  END LOOP;

  predicate := $policy$
    current_setting('app.system_access', true) = 'true'
    OR EXISTS (
      SELECT 1 FROM tables t
      WHERE t.id = table_pin_attempts.table_id
        AND t.restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
    )
  $policy$;
  EXECUTE format('ALTER TABLE %I.table_pin_attempts ENABLE ROW LEVEL SECURITY', current_schema());
  EXECUTE format('ALTER TABLE %I.table_pin_attempts FORCE ROW LEVEL SECURITY', current_schema());
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'table_pin_attempts'
      AND policyname = 'easydine_table_pin_attempt_scope'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_table_pin_attempt_scope ON %I.table_pin_attempts FOR ALL USING (%s) WITH CHECK (%s)',
      current_schema(), predicate, predicate
    );
  END IF;

  EXECUTE format('ALTER TABLE %I.restaurants ENABLE ROW LEVEL SECURITY', current_schema());
  EXECUTE format('ALTER TABLE %I.restaurants FORCE ROW LEVEL SECURITY', current_schema());
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'restaurants'
      AND policyname = 'easydine_restaurant_scope'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_restaurant_scope ON %I.restaurants FOR ALL USING (id::text = NULLIF(current_setting(''app.tenant_id'', true), '''') OR current_setting(''app.system_access'', true) = ''true'' OR current_setting(''app.auth_lookup'', true) = ''true'') WITH CHECK (id::text = NULLIF(current_setting(''app.tenant_id'', true), '''') OR current_setting(''app.system_access'', true) = ''true'' OR current_setting(''app.auth_lookup'', true) = ''true'')',
      current_schema()
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'restaurants'
      AND policyname = 'easydine_public_restaurant_directory'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_public_restaurant_directory ON %I.restaurants FOR SELECT USING (current_setting(''app.public_lookup'', true) = ''true'' AND is_active = 1)',
      current_schema()
    );
  END IF;

  predicate := $policy$
    current_setting('app.webhook_access', true) = 'true'
    OR current_setting('app.system_access', true) = 'true'
  $policy$;
  EXECUTE format('ALTER TABLE %I.payment_webhook_events ENABLE ROW LEVEL SECURITY', current_schema());
  EXECUTE format('ALTER TABLE %I.payment_webhook_events FORCE ROW LEVEL SECURITY', current_schema());
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'payment_webhook_events'
      AND policyname = 'easydine_payment_webhook_scope'
  ) THEN
    EXECUTE format(
      'CREATE POLICY easydine_payment_webhook_scope ON %I.payment_webhook_events FOR ALL USING (%s) WITH CHECK (%s)',
      current_schema(), predicate, predicate
    );
  END IF;

  EXECUTE format('REVOKE ALL ON TABLE %I.schema_migrations FROM PUBLIC', current_schema());
END
$$;

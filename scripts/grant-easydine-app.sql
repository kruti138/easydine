-- Run as the migration owner after 020_in_person_payments.sql.
-- For the existing EasyDine public schema only. No default grants to future tables.
BEGIN;
DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'easydine_app' AND rolcanlogin
      AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
  ) OR pg_has_role('easydine_app', current_user, 'MEMBER') THEN
    RAISE EXCEPTION 'Expected an independent restricted easydine_app login';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename = '020_in_person_payments.sql') THEN
    RAISE EXCEPTION 'Missing EasyDine migration 020';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity
      AND c.relname NOT IN ('achievements','plans','permissions','roles','schema_migrations',
        'email_delivery_events','email_recipient_suppressions','security_email_outbox')
  ) THEN
    RAISE EXCEPTION 'Review unexpected public tables without RLS before granting access';
  END IF;
END
$guard$;

GRANT USAGE ON SCHEMA public TO easydine_app;
GRANT SELECT ON public.achievements, public.recipes, public.suppliers, public.plans TO easydine_app;
-- Only fields changed by the Super Admin plan endpoint.
GRANT UPDATE (monthly_price, annual_price, max_tables, max_menu_items,
  games_enabled, analytics_enabled, inventory_enabled) ON public.plans TO easydine_app;
GRANT SELECT, UPDATE ON public.spin_wheel_slices, public.support_tickets TO easydine_app;

GRANT INSERT ON public.order_status_history, public.email_delivery_events TO easydine_app;
GRANT SELECT (id) ON public.email_delivery_events TO easydine_app;
GRANT SELECT, INSERT ON
  public.action_idempotency, public.audit_logs, public.coupon_redemptions,
  public.customer_achievements, public.email_recipient_suppressions, public.floors,
  public.game_campaigns, public.game_questions, public.game_scores,
  public.inventory_transactions, public.kitchen_stations, public.loyalty_transactions,
  public.notification_reads, public.notifications, public.security_events, public.subscriptions
TO easydine_app;

GRANT SELECT, INSERT, UPDATE ON
  public.auth_login_attempts, public.auth_mfa_challenges, public.auth_one_time_tokens,
  public.auth_sessions, public.bills, public.categories, public.coupons,
  public.customer_sessions, public.customers, public.game_room_players, public.game_rooms,
  public.game_sessions, public.games, public.image_assets, public.ingredients,
  public.kitchen_tickets, public.loyalty_accounts, public.menu_items,
  public.order_inventory_reservations, public.order_items, public.orders,
  public.owner_email_otp_challenges, public.payments, public.restaurant_settings,
  public.restaurants, public.reviews, public.rewards, public.security_email_outbox,
  public.service_requests, public.staff_invitations, public.table_pin_attempts,
  public.table_sessions, public.tables, public.user_mfa, public.user_mfa_recovery_codes,
  public.users
TO easydine_app;

GRANT SELECT, INSERT ON public.owner_email_otp_sends, public.staff_sections TO easydine_app;
GRANT DELETE ON
  public.auth_login_attempts, public.categories, public.game_room_players,
  public.image_assets, public.menu_items, public.owner_email_otp_challenges,
  public.owner_email_otp_sends, public.staff_sections, public.table_pin_attempts,
  public.user_mfa, public.user_mfa_recovery_codes, public.users
TO easydine_app;

DO $verify$
BEGIN
  IF has_table_privilege('easydine_app','public.schema_migrations','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('easydine_app','easydine_private.rls_context_secret','SELECT,INSERT,UPDATE,DELETE')
    OR NOT has_function_privilege('easydine_app','easydine_private.context_valid()','EXECUTE')
    OR NOT has_schema_privilege('easydine_app','easydine_private','USAGE') THEN
    RAISE EXCEPTION 'Unexpected migration or signed context privileges';
  END IF;
END
$verify$;
COMMIT;

SELECT count(*) FILTER (WHERE has_table_privilege('easydine_app',c.oid,'SELECT')) AS readable,
       count(*) FILTER (WHERE has_table_privilege('easydine_app',c.oid,'INSERT')) AS insertable,
       count(*) FILTER (WHERE has_table_privilege('easydine_app',c.oid,'UPDATE')) AS updatable,
       count(*) FILTER (WHERE has_table_privilege('easydine_app',c.oid,'DELETE')) AS deletable
FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind='r';

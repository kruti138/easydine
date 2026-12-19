-- Resolve only the tenant of one signed provider reference. No payment data is returned.
DO $migration$
BEGIN
  EXECUTE format($definition$
    CREATE FUNCTION %1$I.easydine_payment_tenant(reference text, capture boolean)
      RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $body$
    BEGIN
      IF easydine_private.context_valid() IS NOT TRUE
         OR current_setting('app.webhook_access', true) IS DISTINCT FROM 'true'
         OR NULLIF(reference,'') IS NULL THEN
        RETURN NULL;
      END IF;
      IF capture THEN
        RETURN (SELECT p.restaurant_id FROM %1$I.payments p
          WHERE p.razorpay_order_id=reference AND p.status='PENDING_ONLINE');
      END IF;
      RETURN (SELECT p.restaurant_id FROM %1$I.payments p WHERE p.razorpay_payment_id=reference);
    END
    $body$
  $definition$, current_schema());
END
$migration$;

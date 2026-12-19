# PostgreSQL changes and deployment

## Changes

* 016_visit_lookup_indexes.sql adds nonunique indexes for lower(email), bills by visit/restaurant/newest, payments by bill/status, open service requests by visit/restaurant, and pending provider order lookup. Existing order visit, restaurant/status, QR lookup, customer and table session indexes remain. No row rewrites or history cleanup.
* 017_signed_payment_tenant.sql defines a stable provider-reference lookup. The migration role owns it, with a fixed catalog search path, schema-qualified relation and signed context check. Only authenticated webhook handling enables that context. It returns a single matching tenant for a provider reference, never payment data. The transaction then uses the tenant-scoped provider principal. Multiple matching payments fail closed. The event ledger rolls back with processing errors.
* No change to credentials, URLs, TLS, hosting, session TTL, RLS enforcement or subscription policy. No live DDL. The migration runner requires the existing privileged migration role and pgcrypto in public.

## Evidence

Local PostgreSQL 17 EXPLAIN (ANALYZE, BUFFERS) on synthetic rows. Bill lookup changed from idx_bills_restaurant_id_pair to an index-only scan of idx_bills_visit_recent. Payment and open request scans changed from sequential to idx_payments_bill_status and idx_requests_visit_open. The first post-change sample took 0.288, 0.106 and 0.100 ms vs 0.041, 0.028 and 0.020 ms before. These tiny fixtures establish access paths only. Check plans after ANALYZE at expected cardinalities before claiming lower SQL latency. Email and pending-checkout indexes require representative plan verification.

The table lock remains a separate statement before reading mutable work, to obtain a fresh READ COMMITTED snapshot after waiting. QR admission, orders, bill generation, service creation, serving, cashier settlement, provider confirmation and release share this lock. Checkout creation also locks the bill. Outstanding invoices or pending payments block release. No retry of ambiguous writes outside existing idempotency rules.

## Deployment and rollback

Back up, rehearse migrations on staging using the deployment role, and verify the restricted app role with two tenants. The migration runner uses a transaction. Ordinary CREATE INDEX can block writes. Schedule a quiet window and check lock waits. Review the function owner, schema privileges and execution privileges before deploying. Revert app code first. Prefer leaving additive objects in place until all replicas have rolled back. For full removal use a reviewed reverse migration in the correct app schema dropping easydine_payment_tenant(text,boolean) and the five indexes named in 016. Keep the migration ledger consistent. Do not replay old webhooks or reopen closed sessions as a rollback.

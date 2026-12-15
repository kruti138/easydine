# EasyDine Production Security Checklist

## Task 11 Final Closure — 2026-12-15

- **Status**: **Task 11 Completed** (`PAYMENT_MODE=disabled`, `SUBSCRIPTION_PAYMENT_ENABLED=false`, `SEED_DEMO_DATA=false`, production `DATABASE_URL` untouched).
- **Security Middleware & Razorpay Timeout Checks**:
  - Verified `createSecurityHeaders()` in `server/middleware/security.ts` (`Cross-Origin-Opener-Policy: same-origin-allow-popups` + strict CSP directives) via `tests/security-foundations.test.ts` (`7/7` passed).
  - Verified `razorpayRequest()` in `server/services/razorpay.ts` (`AbortSignal.timeout(12_000)` on `fetch`; `family: 4` and `timeout: 12_000` on `https.request`) via `tests/razorpay.test.ts` (`6/6` passed).
- **Post-Final-Edit Regression Suite** (disposable local PostgreSQL 17 on `127.0.0.1:55439/easydine_test`, stopped and removed after run):
  - **89 passed, 0 failed, 4 skipped** (`93` tests across `17` files: `16` passed, `1` skipped `tests/redis-live.test.ts` with `RUN_REDIS_LIVE_TESTS` unset; prior `4/4` live Upstash Redis tests completed earlier in Task 11).
- **Validation, Audit & Secret Scan**:
  - `npm run lint` (`tsc --noEmit`): **0 errors**.
  - `npm run build` (`vite build`): **2,554** modules.
  - `npm audit --omit=dev`: **0 vulnerabilities**.
  - Gitleaks `8.30.1`: `0` leaks in git history (`3` commits) and `0` leaks in source/tests/scripts/dist (`12` `--no-git` findings confined to gitignored `.env` and `.task9-postgres/pg_wal/`).
- **Cleanup & Pending Deployment Gate**:
  - All temporary test servers stopped and scratch data cleaned up.
  - **External Razorpay webhook delivery** over a public HTTPS domain is explicitly deferred to **Task 13 deployment** and remains **pending before production payments**.

## Task 11 Live Neon Restricted-Role RLS Verification — 2026-12-09

- Verified `TEST_DATABASE_URL` (`neondb_owner`) and `TEST_APP_DATABASE_URL` (`easydine_test_app`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, `NOCREATEDB`, `NOCREATEROLE`) on `ep-cold-wind-biwgpq0e-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb`.
- Discovered and fixed two P0 RLS issues under live `NOBYPASSRLS`: missing tenant/system context in `POST /api/auth/register-restaurant` (`server/routes/auth.routes.ts`) and mutual `42P17` RLS recursion between `table_sessions` and `customer_sessions` (`015_fix_session_rls_recursion.sql`, applied to `easydine-test` only).
- Verified missing context (`0` rows), forged signature rejection (`context_valid() = false`), cross-tenant isolation, pool reuse isolation (`0` rows), privilege-escalation denial (`42501`), `SECURITY DEFINER` `search_path` (`pg_catalog` first), registration `systemAccess` reset, and a full synthetic restaurant lifecycle running as `easydine_test_app`.
- Live Upstash Redis (`tests/redis-live.test.ts`, `4/4` passed): TLS, Pub/Sub, Socket.IO Redis adapter cross-instance broadcast, distributed rate limiting (`429`), and tenant cache isolation verified.
- Live Resend Email Delivery (`EasyDine <easydine@nirvaantech.in>` → `nand13112004@gmail.com`, `4/4` confirmed `delivered`): Email verification, password reset, staff invitation, and eligible paid receipt processed via transactional outbox with payload scrubbing.
- `npm audit --omit=dev`: `0` vulnerabilities. `gitleaks`: `0` leaks in source/tests/dist.

## Deployment-only requirements

- Apply PostgreSQL migrations 005–015 only after a restorable backup is verified.
- Configure a separate non-superuser PostgreSQL application role with `NOBYPASSRLS`.
- Remove ownership of protected application tables and all unnecessary privileges from the application role.
- Do not grant the application role `SUPERUSER`, `BYPASSRLS`, role-assumption rights, or migration ownership.
- Configure `TEST_APP_DATABASE_URL` and verify restricted-role RLS in the disposable test database.
- Configure a separate privileged migration role and `MIGRATION_DATABASE_URL`.
- Configure exact HTTPS `CORS_ALLOWED_ORIGINS`.
- Enable production HTTPS and HSTS at the reverse proxy/load balancer.
- Store `JWT_SECRET`, `RLS_CONTEXT_SECRET`, `TABLE_PIN_PEPPER`, `TOTP_ENCRYPTION_KEY`, database URLs, Resend credentials and Cloudinary credentials in a production secret manager.
- Keep `SEED_DEMO_DATA=false`.
- Keep `PAYMENT_MODE=test` and retain only Razorpay Test keys for this environment.
- Restrict Cloudinary account/API-key permissions to the required upload, delivery and managed deletion operations.
- Schedule PostgreSQL backups, define retention, and perform periodic restore drills.
- Review the forward-only migration and rollback procedure before each production migration.
- Keep the Redis endpoint TLS-enabled (`rediss://`) and stored in the production secret manager; live provider compatibility is verified below.
- Run the minimal browser smoke suite and complete browser privacy/RBAC regression testing.
- Run Gitleaks against the repository and Git history where available.
- Complete a final production security audit and retain the evidence.

## Task 5 Redis runtime verification — 2026-12-04

- Reloaded `.env` directly from disk. Changed only the `REDIS_URL` scheme from `redis://` to `rediss://`; verified the existing endpoint components were unchanged and did not print the URL or credentials.
- TLS connection to the configured endpoint on port 6379 succeeded with certificate validation enabled. `PING`, `SET`/`GET`, TTL reporting, explicit deletion, 2-second TTL expiration, atomic Lua `INCR`/`EXPIRE`, and isolated Pub/Sub round-trip passed.
- The Socket.IO Redis Adapter passed a cross-instance broadcast test using two Socket.IO servers. Existing authenticated socket setup remains unchanged.
- Redis-backed distributed rate limiting (`rate-limit-redis` 6.0.2) passed across two independent Express app instances: first request returned 204 and the shared-limit request returned 429. API, login, recovery, MFA, table PIN, game, enrollment, and owner image-upload limiters use separate namespaced stores. Store errors fail closed (`passOnStoreError=false`); a mocked outage test returned 500 rather than bypassing limits.
- Live cache tests passed for hit, miss, invalidation, and tenant key isolation. Mocked Redis read/write failures fall back to the authoritative loader; live outage recovery was not simulated.
- Focused validation: `tests/redis-live.test.ts` and `tests/redis-cache.test.ts` passed (**10 tests**); TypeScript validation passed. No database or unrelated tests were run.
- Redis latency sample: 20 sequential `PING`s, mean 58.91 ms, p50 59.89 ms, p95 74.50 ms; 10 sequential `SET`+`GET` pairs, mean 158.56 ms, p50 146.88 ms, p95 226.63 ms. These are Redis round-trip measurements only, not application loading improvements.
- Temporary keys were deleted or expired, rate-limit test keys were reset, and Pub/Sub channels were unsubscribed. No production business keys were scanned or deleted.

## Restricted test application role — manual Neon setup

Create a dedicated test role from a Neon SQL editor or privileged migration connection. Replace `<strong-random-password>` locally and do not place it in source control or logs.

```sql
CREATE ROLE easydine_test_app
  LOGIN NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD '<strong-random-password>';

REVOKE ALL ON SCHEMA public FROM easydine_test_app;
GRANT USAGE ON SCHEMA public TO easydine_test_app;

DO $$
DECLARE table_record record;
BEGIN
  FOR table_record IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename <> 'schema_migrations'
  LOOP
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO easydine_test_app',
      table_record.tablename
    );
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA easydine_private TO easydine_test_app;
GRANT EXECUTE ON FUNCTION easydine_private.context_valid() TO easydine_test_app;
GRANT EXECUTE ON FUNCTION public.easydine_customer_sole_order_owner(TEXT, TEXT, TEXT)
  TO easydine_test_app;

ALTER ROLE easydine_test_app SET search_path = public, easydine_private;
```

Verify attributes and memberships before using the role:

```sql
SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolbypassrls
FROM pg_catalog.pg_roles
WHERE rolname = 'easydine_test_app';

SELECT r.rolname, m.rolname AS inherited_role
FROM pg_catalog.pg_roles r
JOIN pg_catalog.pg_auth_members am ON am.member = r.oid
JOIN pg_catalog.pg_roles m ON m.oid = am.roleid
WHERE r.rolname = 'easydine_test_app';

SELECT count(*) AS protected_table_owner_count
FROM pg_tables t
JOIN pg_roles r ON r.oid = t.tableowner
WHERE t.schemaname = 'public'
  AND r.rolname = 'easydine_test_app';
```

Do not grant `SUPERUSER`, `BYPASSRLS`, `CREATEDB`, `CREATEROLE`, role membership, schema ownership, or migration privileges. After creating the role, build a test URL for the disposable test database and set:

```text
TEST_APP_DATABASE_URL=postgresql://easydine_test_app:<password>@<test-host>/<database>?sslmode=require
```

Keep `TEST_DATABASE_URL` as a separate setup connection with migration/schema privileges. It must point to the same disposable database but must not be used as the restricted application connection. The hostname may use the pooler or direct endpoint consistently.

If authentication fails for `easydine_test_app`, set or reset the role password using an already privileged test-setup connection:

```sql
ALTER ROLE easydine_test_app
  PASSWORD '<strong-random-password>';
```

Do not put the password in SQL files or logs. Add the matching credential only to the local `.env` as `TEST_APP_DATABASE_URL`, then restart the test process.

Correct live configuration:

```text
TEST_DATABASE_URL=<test setup connection with schema/migration privileges>
TEST_APP_DATABASE_URL=postgresql://easydine_test_app:<password>@<same-test-host>/<same-database>?sslmode=require
```

Run only the focused RLS workflow test with `TEST_APP_DATABASE_URL` configured. It must prove NOBYPASSRLS, missing tenant context denial, cross-tenant denial, and pool isolation.

## Already verified locally

- Security primitive tests pass.
- Workflow Test 10 passes with a 120-second Neon setup timeout.
- Workflow Test 11 passes with a 120-second Neon setup timeout.
- Resend basic live delivery was previously verified.
- Cloudinary live upload, transformation, delivery and deletion were previously verified.
- Restricted test-role inspection completed. `neondb_owner` is not restricted: it inherits `neon_superuser`, has `CREATEROLE`, `CREATEDB`, and `BYPASSRLS`.
- Test backup `easydine-test-pre-005-2026-12-03T19-08-05-080Z.dump` restored successfully into a separate disposable database. The restore contained 50 tables and 50 expected base tables with the core restaurants, orders and users tables present. No main or active test database was restored over.
- Gitleaks 8.30.1 worktree scan completed redacted. Five findings are generic-key detections in `.env` only.
- `.env` and `.env.*` are ignored by Git; no `import.meta.env` or `VITE_*` frontend secret references were found.
- Final lint and production build pass after the last validation patch.
- Live restricted-role attempt found the local `.env` does not contain `TEST_APP_DATABASE_URL`.
- The live probe found no valid `TEST_APP_DATABASE_URL` and the current test-role credential was rejected by PostgreSQL authentication (`28P01`). Restore a privileged setup connection for `TEST_DATABASE_URL` and add a separate valid `TEST_APP_DATABASE_URL`.
- Customer ownership function is implemented in `public.easydine_customer_sole_order_owner(TEXT, TEXT, TEXT)`; it is not in `easydine_private`.

## Deferred verification

- 2026-12-04 disk reload: `TEST_DATABASE_URL` is incorrectly still assigned to `easydine_test_app`; it must use `neondb_owner`.
- 2026-12-04 disk reload: `TEST_APP_DATABASE_URL` is missing from the backend `.env`.
- Independent `TEST_DATABASE_URL` authentication failed with PostgreSQL code `28P01` and was not retried.
- Restricted RLS verification remains blocked because the two test connections do not both succeed.
- `TEST_DATABASE_URL` must use `neondb_owner` on the disposable `easydine-test` Neon branch/database.
- `TEST_APP_DATABASE_URL` must use `easydine_test_app` on the same disposable branch/database.
- Backend and test runner load `C:\Users\DC\Desktop\EasyDine\easydine-main\.env`; no duplicate `DATABASE_URL`, `TEST_DATABASE_URL`, or `TEST_APP_DATABASE_URL` entries were found.
- The independent live test of `TEST_DATABASE_URL` failed with PostgreSQL authentication code `28P01`; no restricted-role tests were run.
- `TEST_APP_DATABASE_URL` is currently absent.
- Restricted application role attributes and live RLS enforcement.
- Main database migration status evidence.
- Production backup restoration.
- Live restricted-role RLS enforcement until `TEST_APP_DATABASE_URL` is configured.
- Gitleaks Git-history scan because this workspace is not a Git checkout.
- Full browser regression suite.

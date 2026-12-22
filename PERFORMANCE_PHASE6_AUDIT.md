# EasyDine Phase 6 live integration, performance and reliability audit

## Executive status

Phase 6 is **not complete and the application is not production-ready**. The local checkout has no `DATABASE_URL`, `TEST_DATABASE_URL`, `TEST_APP_DATABASE_URL`, `MIGRATION_DATABASE_URL`, or `REDIS_URL`; names and values were checked without printing secret data. Therefore no Neon/Redis connectivity, live RLS, payment, lifecycle, query-plan, concurrency, browser-on-live-API, cold/warm connection, or API timing test could be performed in this environment. Historical timings below are explicitly attributed to previously supplied evidence, not measured again here.

Source work in this pass removes the obsolete platform-wide vegetarian-only assumption and makes dietary enforcement conditional on restaurant type. It also makes the MFA workflow fixture repeatable with an upsert. Local helper and non-live regression tests pass. The edited live workflow test and the database, cache, auth and payment paths still require the isolated live checks listed at the end.

## Safe environment status

| Area | Current evidence | Status |
|---|---|---|
| Neon PostgreSQL | All database URL variables listed above are unset in this process. No connection or TLS handshake was attempted. | Blocked: isolated credentials unavailable |
| Redis / Upstash | `REDIS_URL` unset. No PING, TLS, TTL, invalidation, rate-limit, or pub/sub request was made. | Blocked |
| Role separation / RLS | Cannot inspect live roles or policies without isolated database access. Existing signed transaction-local context and RLS code were retained. | Requires live verification |
| Razorpay | No sandbox credentials/configuration were supplied for this process. | Not tested |
| Email / Cloudinary | Provider config was not supplied or exercised. | Not tested |
| Production data | No production URL or data operation was used. | No production mutation |

The test suites were not repeatedly run after environment discovery because the required connection variables are absent. Prior reported Neon DNS failures and `user_mfa` RLS/fixture errors remain historical evidence; the current environment state is missing configuration, so those failures cannot be reproduced or closed here.

## Implemented correctness work

- Restaurant registration accepts supported vegetarian, mixed, and non-vegetarian type codes. Vegetarian confirmation applies only to vegetarian-only types. Mixed/non-vegetarian codes override legacy confirmation flags so an old flag cannot silently impose vegetarian-only behavior on those types.
- Public restaurant discovery and customer menus no longer exclude mixed/non-vegetarian restaurants. Public menu and order validation apply vegetarian-only filtering only when the restaurant's configuration requires it.
- Owner menu/category create and edit routes allow non-vegetarian content in mixed/non-vegetarian restaurants and retain rejection for vegetarian-only restaurants. Settings persist supported type changes and clear vegetarian confirmation when switching to a non-vegetarian or mixed type.
- Signup, owner settings, onboarding, menu management and customer menu presentation now expose the supported restaurant/item choices without CSS or layout changes.
- The workflow MFA fixture now upserts by user ID, making repeated setup deterministic while retaining the signed per-user security context. The former platform-enforcement integration test now asserts both sides: vegetarian-only rejection and mixed-menu public/order support. This rewrite needs live execution before its route assertions count as verified.
- Added unit tests for supported types, restaurant-scoped policy, legacy explicit confirmation, and dietary tag normalization.

No RLS policy, database role grant, transaction boundary, payment/order authority, UI stylesheet, or production data was changed in this pass.

## Test and build results

| Check | Result |
|---|---|
| Focused dietary and DB TLS config tests | 2 files passed, 9 tests passed |
| Available local regression set | 17 files passed, 80 tests passed. Excluded the three Neon-dependent integration files and `redis-live.test.ts`. |
| `npm run lint` | Passed (`tsc --noEmit`) |
| `npm run build` | Passed (Vite production build, 2.46 seconds reported by Vite) |
| `git diff --check` | Passed after removing trailing blank lines. |
| `tests/workflows.test.ts` | Not run in this environment; live database config absent. Includes new mixed-menu assertions and MFA upsert. |
| `tests/task10-api-security.test.ts` | Not run; isolated Neon config absent. |
| `tests/task10-lifecycle-billing.test.ts` | Not run; isolated Neon/provider config absent. |
| `tests/redis-live.test.ts` | Not run; Redis URL absent. |
| Complete `npm test` | Not run because mandatory live-dependent suites cannot initialize. It is not represented as a passing full suite. |

The local regression command was:

```powershell
npx vitest run --exclude tests/workflows.test.ts --exclude tests/task10-api-security.test.ts --exclude tests/task10-lifecycle-billing.test.ts --exclude tests/redis-live.test.ts
```

## API and role verification matrix

`PERFORMANCE_PHASE3_AUDIT.md` contains the explicit inventory of all 117 endpoints (115 route declarations plus health and the Resend webhook), with method, path, module, role scope and operation. **Every endpoint remains not live-verified in Phase 6** because there is no API runtime backed by isolated Neon/Redis here. The full inventory is the matrix; no endpoint gets a pass from static inspection alone.

| Workflow family | Read | Create | Update | Delete / transition | Phase 6 status |
|---|---|---|---|---|---|
| Owner / manager: signup, onboarding, menu, tables, staff, inventory, settings, reports, subscriptions, games | Not live tested | Not live tested | Not live tested | Not live tested | Blocked by DB config |
| Customer: QR, menu, session, order, coupon, assistance, bill, payment | Not live tested | Not live tested | Not live tested | Not live tested | Blocked by DB/Redis/provider config |
| Kitchen | Not live tested | Not live tested | Not live tested | Not live tested | Blocked by DB/Redis config |
| Waiter | Not live tested | Not live tested | Not live tested | Not live tested | Blocked by DB/Redis config |
| Cashier / billing / payments | Not live tested | Not live tested | Not live tested | Not live tested | Blocked by DB/provider config |
| Super admin | Not live tested | Not live tested | Not live tested | Not live tested | Blocked by DB config |
| Authentication / MFA / sessions | Not live tested | Not live tested | Not live tested | Not live tested | Blocked by DB config |

## Performance evidence and limits

No Phase 6 endpoint samples were collected, so this report has no new min, p50, p95, max, error rate, requests/second, SQL/command count, Redis hit ratio, payload-size, event-loop, pool counter, or provider-duration values. The historical user-supplied figures in earlier audits (for example dashboard and `/me` before/after) have no new equivalent Phase 6 measurement and are not used to claim current target compliance.

Pool acquisition cannot be attributed to contention versus new TCP/TLS, DNS, Neon wake-up, or network RTT without a working Neon configuration and correlated pool counters. There was no safe database for `EXPLAIN (ANALYZE, BUFFERS)` or realistic synthetic data. No index changes were made. Redis cache hit/miss, TTL expiration, invalidation, tenant keys, rate limits, pub/sub and outage fallback were not exercised. Payment webhook signatures, duplicate delivery and provider recovery were not tested.

No browser session or local live API was configured for FCP/LCP/CLS/interaction or mobile-network measurements. `scripts/phase6-read-load.mjs` is a safe local-only GET harness for 10/25/50/100 concurrency and 30 samples by default. It rejects non-local targets, supports configured read paths and an optional bearer token, treats HTTP 429 as expected throttling, and stops when error-rate or p95 thresholds are exceeded. It is not a mixed-workload or write stress test; no load run is claimed.

## Security, concurrency and payment status

The unit tests verify only pure dietary helper behavior. They do not prove RLS, cross-tenant isolation, RBAC, MFA, session revocation, customer-session privacy, socket authorization, rollback, cleanup, duplicate-payment protection or inventory/order consistency. None of the specified concurrent race scenarios or synthetic end-to-end lifecycle was run. No payment was initiated. Live two-tenant and failure-path checks remain mandatory.

## Modified source and test files

- `server/lib/vegetarian.ts`, `server/routes/auth.routes.ts`, `server/routes/owner.routes.ts`, `server/routes/public.routes.ts`
- `src/lib/vegetarian.ts`, `src/components/ui/VegIndicator.tsx`, `src/pages/CustomerApp.tsx`, `src/pages/LandingHub.tsx`, `src/pages/OwnerDashboard.tsx`, `src/pages/OwnerOnboardingWizard.tsx`
- `tests/workflows.test.ts`, `tests/dietary-policy.test.ts`
- `scripts/phase6-read-load.mjs`
- Prior Phase 5 working changes remain in `server.ts`, `server/db/database.ts`, `tests/database-connection-config.test.ts`, and `PERFORMANCE_PHASE5_AUDIT.md`.

## Required follow-up and exact PowerShell commands

Supply **disposable isolated** Neon application and migration URLs with working DNS, a distinct restricted application role, isolated Redis URL, and Razorpay sandbox configuration through the approved local secret manager or process environment. Do not put values into logs or the audit file. Then run from the repository root:

```powershell
npm run lint
npx vitest run tests/workflows.test.ts --reporter=verbose
npx vitest run tests/task10-api-security.test.ts --reporter=verbose
npx vitest run tests/task10-lifecycle-billing.test.ts --reporter=verbose
npx vitest run tests/redis-live.test.ts --reporter=verbose
npm test
npm run build
```

For a locally hosted server backed only by the isolated test services, use:

```powershell
$env:PHASE6_BASE_URL = 'http://127.0.0.1:3000'
$env:PHASE6_GET_PATHS = '/api/health,/api/public/restaurants'
node scripts/phase6-read-load.mjs
```

Then run read-only authenticated endpoint samples and separately designed idempotent synthetic write workflows in the isolated environment. Collect at least 30 warm requests per selected endpoint and separate cold conditions, including p50/p95 and per-stage telemetry. Run the two-tenant RLS suite, all rollback/connection-cleanup checks, cache invalidation checks, payment sandbox cases, Socket.IO delivery tests and realistic low-to-high concurrency steps with stop limits. Capture plans only in the isolated database. Update this audit with raw counts and actual results before declaring closure.

## Phase 7 readiness

**Not ready.** Required Neon/Redis integration tests, RLS and tenant isolation checks, payment sandbox paths, multi-role lifecycle, concurrency, load/stress, browser/mobile measurements, query plans, and real before/after endpoint distributions remain outstanding. No supported capacity or target compliance is claimed.

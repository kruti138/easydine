# EasyDine Phase 5 infrastructure and network audit

## Scope and evidence

This pass reviewed the PostgreSQL pool and transaction wrapper, production/test URL handling, migration startup, Redis cache/rate limit/pub-sub clients, Express middleware and static delivery, Socket.IO initialization and adapter, Cloudinary upload/delivery, Razorpay and Resend provider calls, shutdown handling, existing request telemetry, schema indexes, and deployment/environment configuration. No live database, Redis, Cloudinary, Razorpay, Resend, hosting-region, or load measurements were collected. The configured Neon host has previously failed DNS resolution in this environment. All runtime expectations below are explicitly unverified.

## Implemented changes

- Production PostgreSQL connection and migration URLs are normalized to `sslmode=verify-full`. Production URLs explicitly set to `disable` or `no-verify` are rejected. Non-production URLs are left unchanged for local/test compatibility. A unit test covers normalization of both app and migration URLs and rejection of an unverified mode. This removes the ambiguous production `sslmode=require` setting without disabling certificate validation.
- Development's existing one-minute resource sample now includes event-loop p95 delay and process memory usage, alongside database query delta, public-menu cache counters, and socket connection count. The histogram is development-only and is disabled during shutdown. Existing request timing already reports pool acquisition, transaction/context/SQL time, Redis operations/time, auth/password, and Razorpay gateway duration.
- No pool sizes, query indexes, Redis TTLs, timeouts, payment transaction boundaries, or provider behavior were changed without measurements or failure-path evidence.

## Neon PostgreSQL and connection pool

- Source configuration: one process-level `pg.Pool`; `DB_POOL_MAX` defaults to 10, idle timeout is 30 seconds, connection timeout defaults to 30 seconds, and TCP keepalive is enabled. Application transactions pin a checked-out client, install signed transaction-local RLS context, and release clients in `finally`; the migration pool is closed before the application pool is created. Pool total/idle/waiting counters are recorded at checkout.
- The local environment's configured app and test URLs reported `sslmode=require`; the migration URL was unset. URL hosts and credentials were not printed. In production, the new normalization explicitly changes the mode to `verify-full`. That configuration path has unit coverage but no live Neon TLS handshake in this environment.
- Historical supplied measurements include a roughly 638–664 ms acquisition sample and warm acquisition below 1 ms. `Pool.connect()` duration includes both waiting for a client and establishing a new TCP/TLS connection; the counters at checkout alone cannot separate those costs. There is no paired current cold/warm sample here, so Neon compute wake, connection setup, region RTT, and pool contention cannot be distinguished. No blind pool growth or minimum connection was applied.
- Application and migration roles remain separate in production, and the production application role is checked for superuser/BYPASSRLS. All transaction-local signed context and tenant isolation behavior remains intact.

## Indexes and query plans

- The mirrored initial PostgreSQL migration definitions include tenant/status or tenant/foreign-key indexes for users, tables, table sessions, categories, menu items, orders, order items, service requests, bills, payments, ingredients, reviews, notifications, game questions/scores, coupons, and audit logs. Later migrations and constraints remain the authoritative schema definition.
- No production or isolated-test `EXPLAIN (ANALYZE, BUFFERS)` output was available. No index was added or dropped. Candidate composite or partial indexes must be checked against the exact high-volume SQL, row counts, selectivity, and write cost in an authorized disposable database before a migration is proposed. The 638–664 ms acquisition samples do not by themselves justify an index.

## Upstash Redis

- One process-level ioredis client is initialized lazily during server startup, uses TLS-only `rediss://`, has certificate verification enabled, a 10-second connect timeout, 8-second command timeout, one retry per request, no offline command queue, and bounded reconnect attempts. Initialization pings once. Shutdown quits the client.
- The same client backs a tenant/environment-namespaced public-menu JSON cache and distributed rate-limit stores. Cache TTL is 180 seconds, per-process concurrent loads for one key share a promise, and route invalidation is tenant-keyed. Cache read/write failures fall back to PostgreSQL; rate limiting uses `passOnStoreError: false` and therefore retains fail-closed behavior. Orders, payments, inventory, and authentication decisions are not cached as authoritative state.
- Socket.IO's Redis adapter duplicates pub/sub clients as required by the adapter. The startup pub/sub verification uses and closes a short-lived subscriber. These extra clients serve distinct protocols; no redundant duplicate client was removed.
- Existing request telemetry counts Redis operations and duration, and development sampling reports menu-cache hits, misses, and failures. No live Redis operation, hit ratio, memory, or cross-instance pub/sub result was captured. A distributed cache stampede lock was not added without evidence that multi-instance menu misses are causing load.

## Express, HTTP, and static delivery

- Middleware order applies request IDs, timing, strict CORS, Helmet, bounded JSON/raw webhook parsers, route-specific and distributed rate limits, private/no-store API headers, then tenant context and routes. API responses are not cached. Webhook raw-body parsing remains before JSON parsing.
- Production JS/CSS is precompressed at build time and served only when gzip is accepted; versioned assets receive one-year immutable caching, while HTML remains `no-cache`. ETags remain enabled by Express static middleware. There is no separate dynamic JSON compression middleware. No additional compression package or custom response compressor was introduced.
- The server closes Socket.IO, the email worker, adapter clients, Redis and the database on SIGINT/SIGTERM. No proxy-specific HTTP timeout or keepalive values were configured in the repository, so server timeout changes were deferred until the hosting/reverse-proxy contract is known.
- Request and response parsers have explicit limits (5 MB JSON, 256 KB Resend raw body, 1 MB Razorpay raw body). Security headers, CORS and rate limiting were not relaxed.

## Socket.IO

- One Socket.IO server is bound to the HTTP server. Socket origin checks and auth/session validation remain in place; room names are restaurant-, role-, customer-session-, table-session-, or game-room-scoped. The Redis adapter is optional for multi-instance delivery and logs/falls back to single-instance sockets when adapter startup fails.
- Socket client refresh bursts were coalesced in Phase 4 for owner/manager/kitchen UI. Backend broadcasts retain authoritative payloads and authorization; no heartbeat, room, retry, or broadcast scope was changed. Cross-instance event delivery and reconnect reconciliation need live multi-instance verification.

## Cloudinary and external providers

- Cloudinary upload uses a 5 MB bound, unique IDs, secure URLs, managed tenant folders, automatic format/quality transformations, and a 30-second default timeout. Delivery helpers apply responsive transformation URLs; deletion validates managed public IDs and requests CDN invalidation. No repeated provider transformation or remote call was changed without live evidence.
- Razorpay requests have a 12-second timeout and are recorded under the gateway timing stage. Reconciliation runs independent provider order/payment lookups concurrently and validates exact IDs, INR currency, amounts, capture state, and refund state. Checkout still contacts Razorpay while holding a database transaction; moving it requires durable idempotent attempt state and tested retry recovery, so it was left unchanged.
- Email writes use the durable transactional outbox, idempotency keys, a 10-second provider timeout, leases, bounded worker batches, and retry/failure state. Provider delivery is not reported as complete before provider acceptance. No provider latency sample was available.

## Deployment and regional latency

- Deployment manifests and explicit app/Neon/Upstash region settings were not found in the repository. The current runtime cannot resolve the configured database host, and the hosting region is not available as safe repository metadata. Region alignment cannot be asserted.
- After connectivity is available, compare application, Neon, and Upstash regions and measure TCP/TLS setup separately from warm request RTT. Prefer aligning the application with the existing Neon region and keeping Redis nearby, using current service resources. Do not migrate regions, change plans, or alter production settings based on this static pass.
- No keepalive traffic was introduced. A `Pool.min` setting was not added because it could consume connections without proving that it prevents the observed delay.

## Verification and measurements

- `npm run lint` — passed (`tsc --noEmit`).
- `npm run build` — passed (Vite production build).
- Focused tests — 7 files passed, 1 file skipped; 31 tests passed, 4 skipped. Coverage included connection TLS config, transaction context, Redis cache, Redis live integration test module (skipped without live service configuration), Razorpay, Cloudinary, API deduplication, and refresh.
- `git diff --check` — passed.
- No fresh Neon or Redis latency samples, cold/warm distributions, median/p95/error-rate figures, pool saturation samples, event-loop samples, provider timings, query plans, or regional RTTs were available. Unit/config tests do not establish live TLS, RLS, pool, cache, payment, or cross-instance correctness.

## Modified files

- `server/db/database.ts` — production TLS normalization and validation.
- `server.ts` — development event-loop and memory metrics with shutdown cleanup.
- `tests/database-connection-config.test.ts` — production URL TLS behavior tests.
- `PERFORMANCE_PHASE5_AUDIT.md` — this inventory and report.

## Exact local verification commands

Run from the repository root:

```powershell
npm run lint
npm run build
npx vitest run tests/database-connection-config.test.ts tests/database-transaction.test.ts tests/redis-cache.test.ts tests/redis-live.test.ts tests/razorpay.test.ts tests/cloudinary.test.ts tests/api-dedup.test.ts tests/api-refresh.test.ts --reporter=dot
git diff --check
```

For isolated live verification, first run the redacted DNS diagnostic in `PERFORMANCE_PHASE3_AUDIT.md`, then run `npx vitest run tests/workflows.test.ts tests/task10-api-security.test.ts tests/task10-lifecycle-billing.test.ts tests/redis-live.test.ts --reporter=verbose`. Only use disposable Neon schemas/credentials and payment-provider sandbox credentials. For authorized SQL analysis, capture `EXPLAIN (ANALYZE, BUFFERS)` against the isolated test database only. For cold/warm samples, report at least 30 comparable requests per condition with p50/p95, errors, pool total/idle/waiting state, SQL/transaction/context stages, Redis stages, and host resource metrics; do not include URLs, credentials, tokens, or customer data.

## Phase 6 blockers

Live Neon DNS/TLS, signed RLS/MFA and transaction-isolation suites; live Redis TLS/cache/rate-limit/pub-sub behavior; real cold-versus-warm connection cause; host/database/cache region and proxy contract; production query plans and justified index review; representative concurrency and p50/p95/error benchmarks; Cloudinary and email provider timings; and Razorpay sandbox failure/retry/payment atomicity verification remain open. Phase 3 and Phase 4 verification gaps remain documented in their audit files. This infrastructure pass is not a production-readiness claim.

## Phase 6 verification addendum

The current Phase 6 process has no database or Redis URL variables configured; this pass therefore could not resolve historical Neon DNS/RLS fixture reports or perform live TLS, Redis, pool, query-plan or provider checks. It passed the local non-live regression command (17 files, 80 tests), focused dietary/TLS configuration tests (2 files, 9 tests), TypeScript check and production build. The changed live workflow suite remains unexecuted. See `PERFORMANCE_PHASE6_AUDIT.md` for exact test boundaries and required isolated runs.

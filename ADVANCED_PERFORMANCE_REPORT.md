# EasyDine 11.1 performance investigation

16 December 2026 · Base 51c842f · **Incomplete. Hold deployment.**

## Live Neon results and DNS diagnosis

**Connectivity restored for the benchmark. Deployment remains on hold.** The endpoint and runtime role matched the recorded easydine-test configuration. The sandbox blocked DNS even for controls. Outside it, the Windows private resolver returned RCODE_REFUSED for both pooled and direct test names while resolving neon.tech, console.neon.tech and npm. Google and Cloudflare DNS over HTTPS both returned records for both test names. The test process selected a common IPv4 result only for the exact test pooler name, retaining the original hostname, certificate verification and verify-full TLS. PostgreSQL connected and verified the expected database and non-superuser NOBYPASSRLS role. This identifies a refusal on the configured DNS path. It does not distinguish router filtering from an upstream resolver policy. The test service was reachable. No system DNS, hosts file, password or database URL was changed. Do not pin a Neon IP. Have the network administrator check domain filtering and DNS forwarding, then verify normal name resolution from application hosting.

### Live method

A Windows client in the development environment reached the Singapore-region pooler and Upstash over TLS. Original code came from Git 51c842f. A first revision and a final revision ran sequentially, single-client, using the same synthetic fixture definitions. Setup through TEST_DATABASE_URL ran migrations 001–015 and seeded only generated schemas, including a separate signing-helper schema to avoid replacing existing secrets or functions. The harness qualified pgcrypto HMAC and renamed private schema references for isolation. It added SET LOCAL search_path to BEGIN in the same client call. Counts below are pg client commands, including transaction control and context setup. This extra isolation statement is not counted separately. Runtime exclusively used TEST_APP_DATABASE_URL with max five clients, signed context and forced RLS. Redis keys had separate random prefixes per version. Both runs confirmed schema cleanup. No existing application schema was migrated. No application deployment.

Initial TLS and role probe connection 2,163 ms. Subsequent runtime pool connections 832, 702 and 846 ms. Across 24 warm SELECT 1 calls the range was 84–120 ms with median about 103 ms. Compute sleep was not forced or proven. These measurements include the client network and pooler. A warm round trip alone costs about 100 times as much as several of the sampled server-side queries. The cause of multi-second outliers was not isolated.

### Live API comparison

Milliseconds. First revision means the batched preview, joined session and waiter item aggregate. Final also batches menu items with categories, groups the waiter overview into one projection, combines post-password state checks and reuses transaction-local context while unchanged. Cached preview hits bypass the changed menu loader. Their before/after pair is original versus first revision. No request failed in these samples. Warm cache p95 is nearest-rank and unstable at n=20. No p99 estimate.

| Path | n per version | Original min / median / max | Updated min / median / max | Commands before → after | Response bytes |
|---|---:|---|---|---|---:|
| Cached preview |20|1845 / 2353 / 9411|1022 / 1178 / 12943|16 → 8|28628|
| Uncached preview |1|3161|2180|24 → 12|28628|
| Waiter login |4|5635 / 7212 / 14963|3363 / 4385 / 16679|41 → 21 average|1145|
| Waiter overview |5|3174 / 6376 / 10428|1009 / 3284 / 8188|28 → 8|8095|

Cached preview p95 fell from 8,735 to 2,464 ms, with a worse maximum. Serial throughput was 0.29 → 0.53 requests/s. Each cache comparison recorded one miss and 20 hits, zero Redis failures, a deliberately warm 95.2% hit rate. The signed setup command alone took 13,107 ms across 80 calls versus 7,438 ms across 40 calls. An intermediate login series shared an already-rehashed fixture and used 32 commands per login. The final comparison includes the first rehash in both versions. Do not extrapolate small-sample medians to capacity. Neither the preview, login nor overview met the hosted targets. Even eight sequential client calls at the typical RTT imply about 820 ms before Redis and other work.

### Live workflow checks

Each row below has one successful synthetic request per revision. The comparison starts at the first revision, before transaction reuse. Timing differences are observations only. Price validation, inventory and billing transactions stayed on the server. No payment was created.

| Operation | First → final ms | Client commands | Context installations | Final bytes |
|---|---|---|---|---:|
| Authorized QR |4702 → 3793|40 → 34|13 → 7|29615|
| Order |7372 → 5423|66 → 49|25 → 8|1157|
| Waiter assistance |4507 → 3779|38 → 35|11 → 8|487|
| Kitchen accept |3484 → 2865|30 → 27|9 → 6|1237|
| Start preparation |3784 → 3278|34 → 29|11 → 6|1267|
| Ready |4404 → 3173|34 → 29|11 → 6|1313|
| Serve |3587 → 2930|32 → 28|10 → 6|1290|
| Generate bill |2456 → 1838|22 → 17|8 → 3|449|

Order context time was 2,953 → 836 ms. The final runtime checked overlapping reads for tenant A, an absent tenant and tenant A again, then zero visible restaurants with no scope. The local regression also checks two distinct tenant IDs, signature validity, explicit setting invalidation and rejection after transaction close. Transaction wrappers serialize context and SQL together, compare all ten signed fields, and do not reuse settings across transactions. No policy or SECURITY DEFINER changes.

### Live query plans and limits

One EXPLAIN (ANALYZE, BUFFERS) per sampled SELECT with captured signed parameters, each rolled back. Execution ms / shared hits. Original restaurant detail index scan 0.174 / 4 and review limit 0.272 / 6 became one restaurant projection 0.533 / 32 including seating. Original menu sort 1.765 / 205 became the menu plus category result 1.903 / 217. User lookup sequential scan 0.398 / 17 became 0.325 / 19 including lock lookup. Ready orders sort 0.411 / 16 became the full waiter overview result 2.053 / 144. Broader projections do more server work per statement. Their benefit is fewer remote calls. No plan justified a new index on this fixture.

The single-client run already had 9–17 second outliers. Higher live concurrency was withheld under the requested latency stop condition. The local concurrency and browser data below are separate earlier measurements. They are not live Neon results or final SQL counts. The app host should be close to the database and Redis. Measure from that location before increasing pool limits or considering paid infrastructure. Keep rate limiting and RLS in place.


## Earlier local investigation

The initial application timings below use a disposable PostgreSQL 17.6 cluster on loopback, 15 migrations and synthetic fixtures for two restaurants, their staff, menus, tables, orders and billing. Setup used a local administrator. API and browser benchmarks switched to a non-superuser NOBYPASSRLS login, checked by assertRestrictedApplicationRole. The existing regression suites use their own local setup and role tests. Payment processing, subscriptions and automatic demo seeding stayed disabled. No provider purchase, deployment or external payment, mail or upload test.

## Findings and changes

* Each standalone statement cost four client commands including BEGIN, signed context installation and COMMIT. The preview previously ran six sequential statements even without network delay. The restaurant projection now fetches the ten latest reviews and public seating fields in one snapshot. Live seating and reviews stay outside the shared menu cache. QR entry resolves the table and restaurant together, retains distinct error cases and still validates the current token before session locking.
* Waiter overview fetched items separately for every ready order. A tenant-constrained JSON aggregate uses the order ID index inside the ready order statement. One ready order in the benchmark. The SQL command count is now independent of ready order count, though server work still scales with items.
* Protected requests join the live user and session on both identities, enforcing expiry, revocation and active status. Login reads the per-IP lock in the user query and clears successful-login counters atomically. Password verification, rehashing, MFA, audit and token handling remain in place. Login time did not reliably improve. Password cost and the remaining sequential writes need separate timings.
* Redis cache metrics count only successfully parsed hits. A pending local loader detached by invalidation cannot subsequently start a stale cache write. This does not coordinate across instances or cancel a write already sent. The 180-second TTL, namespacing, cache fallback and fail-closed distributed limiter remain unchanged.
* The original browser waterfall showed an immediate session GET followed by another on socket connect. The client now refreshes on the matching authenticated room acknowledgement with a 500 ms HTTP fallback and listener cleanup. A slow acknowledgement can still require a second read to reconcile missed updates. The first snapshot may arrive later. Customer sessions and authorization decisions remain uncached.

## Local API measurements before the final batching pass

Sequential original and changed processes, Supertest over loopback, real Express handlers, Redis off, one client, warm database pool, separate seeded schemas. First request per route reported separately. Times in milliseconds. Each sample is one HTTP request. Values use the upper middle observation and nearest-rank p95. No errors. No p99 estimate. The five warm logins support only a range and median. Sizes are approximate response text lengths in thousands of characters, not compressed wire sizes.

| Route | Warm n each | First before / after | Before min / median / p95 / max | After min / median / p95 / max | SQL commands before / after | Size |
|---|---:|---:|---|---|---|---:|
| Public preview, cache off |30|102.61 / 95.11|12.10 / 25.44 / 32.07 / 40.99|10.16 / 14.19 / 21.66 / 24.45|24 / 16|28.7|
| Waiter login |5|481.80 / 485.23|298.21 / 302.72 / — / 328.41|292.72 / 322.49 / — / 332.98|40.67 / 32.67 mean including first|1.14|
| Waiter overview |20|50.11 / 60.71|14.53 / 19.17 / 25.53 / 26.49|12.43 / 15.24 / 18.23 / 18.95|28 / 20|8.14|

The local preview and overview p95 decreased 32% and 29% in this comparison. Variation was substantial. In the initial baseline and first follow-up with competing checks, preview p95 was 46.42 / 46.70 and overview 32.70 / 43.44. Login medians were 447.93 / 508.15. Only the command reductions were consistent. No claim of hosted speedup. First requests include process warmup and are not Neon cold starts.

## SQL plans, RLS and indexes

Single local EXPLAIN (ANALYZE, BUFFERS) replays of captured parameterized SELECTs under their original signed runtime context. Each cell shows execution ms and shared block hits. Selected nodes only. Small fixtures and warm pages limit interpretation.

| Operation | Before | After |
|---|---|---|
| Restaurant detail | index 0.206 / 4 plus reviews index 0.329 / 6 and separate seating | restaurant, reviews and tables indexes 0.673 / 32 |
| Menu items with category and station | indexes 3.116 / 205 | same plan 1.388 / 205 |
| User by lower(email) | sequential 0.379 / 17 | sequential plus lock key index 0.300 / 19 |
| Ready orders | indexes 0.452 / 16 plus item query 0.216 / 6 | orders, tables and items indexes 0.711 / 22 |

The unchanged menu join was the slowest sampled SELECT. Local mean context command duration per call before / after was 0.50 / 0.38 ms for preview, 0.47 / 0.52 for login and 0.32 / 0.29 for overview. These include transport and exclude policy evaluation inside the business query. Context calls decreased from 6 to 4 and 7 to 5 for preview and overview. At this stage context was installed for each statement. Transaction-local settings still expire at transaction end. Policy-by-policy costs and lock waits remain open.

The migration inventory contained 57 explicit index declarations. Existing menu restaurant/category, order item order ID, review restaurant/time, table number expression and customer-history indexes cover key access paths. The older review restaurant-only index overlaps the time composite. Check usage and write overhead before considering removal. Composite unique tenant keys may back foreign keys. The small user scan alone does not justify a lower(email) expression index. Recheck at realistic cardinality along with notification recipient/read filters, expiry, status and time sorting. No migration or additional index write cost. Roll back by reverting the application changes together. No SQL rollback.

## Network and cache

One shared pool defaults to 10 clients, 30 s acquisition timeout and 30 s idle timeout. No new pool per request. No new query or transaction deadline, TLS change or sleep prevention. Measure acquisition versus execution and pool saturation at the actual app host before sizing or introducing timeouts. Prefer colocating the app and pooled runtime endpoint after confirming region. Keep migration credentials separate.

Upstash initialize including ping took 690 and 583 ms. Five sequential operations per command per run using isolated 16,000-character values with short expirations. Min / median / max ms respectively.

| Command | Initial | Repeat |
|---|---|---|
| SET |55 / 103 / 202|81 / 103 / 199|
| GET |82 / 103 / 193|68 / 107 / 227|
| DEL |52 / 101 / 143|55 / 96 / 156|

All commands completed. A single remote GET took a substantial fraction of the 200 ms cached-menu target. These are standalone command samples, not cache-hit API measurements. No meaningful hit ratio, memory or serialization estimate. The live suite separately verified cache isolation, invalidation, distributed limiting, TTL, Lua, Pub/Sub and cross-instance socket delivery.

## Local concurrency

One burst per level, public menu only, same restaurant, fresh HTTP requests and shared in-process miss coalescing. Values are min / upper median / max ms and observed completions per second. Zero errors across 91 requests per version. Short bursts do not estimate sustained capacity or mixed user traffic.

| Clients | Before | After | Requests/s before / after |
|---:|---|---|---|
|1|16 / 16 / 16|12 / 12 / 12|62 / 82|
|5|45 / 127 / 214|36 / 119 / 288|23 / 17|
|10|93 / 173 / 196|81 / 155 / 157|51 / 64|
|25|108 / 146 / 164|108 / 122 / 129|152 / 192|
|50|370 / 431 / 489|161 / 172 / 183|102 / 272|

## Browser and Socket.IO

Production Vite assets, local Express, isolated headless Chrome profiles, external hosts blocked. One navigation per width per build, narrow first on an available table, desktop second on an active table. Each used one socket, zero staff auth calls, zero observed long tasks and no horizontal overflow. A CSS width of 504 is not a small-phone check. The preview benchmark above is a separate endpoint.

| CSS width | QR duration before / after | Session durations before / after | Logical SQL calls across page and socket | LCP before / after | CLS both | Search before / after | Add action before / after |
|---:|---|---|---|---|---|---|---|
|504|230 / 198|125 + 95 / 73|34 / 26|1932 / 1836|0.053|28.6 / 29.6|34.2 / 37.2|
|1342|89 / 70|42 + 71 / 78|32 / 24|1868 / 1828|0.016|18.3 / 17.5|29.6 / 38.2|

Times in ms. HTTP 200 throughout. Final waterfall starts were 779 and 1330 ms at 504 px, 825 and 1197 ms at 1342 px. The QR response was about 29.7 KB, session response 48 bytes. The initial session read now waits for the room acknowledgement, so fewer requests need not mean earlier session data. Search and add were scripted DOM interactions timed through two animation frames. The add control changed or opened customization. No field INP, completed checkout latency or Lighthouse score inferred. No React memoization, layout, image or route splitting changes. The original entry bundle measured 265.27 kB before gzip and 82.92 kB after compression.

## Verification and change inventory

The normal local suite passed 91 tests with four opt-in Redis tests skipped. Those four passed separately against live Redis. Coverage includes auth, MFA, revocation, tenant and customer isolation, restaurant workflows, billing, cache failures and concurrency. Added public seating projection and pending-load invalidation checks. The suite does not certify the live Neon role. TypeScript passed via npm run lint (tsc --noEmit). Production build passed. npm audit reported zero vulnerabilities. Gitleaks 8.30.1 reported no leaks in four commits or the scanned diff.

Changed server/db/database.ts, server/middleware/auth.ts, server/routes/{auth,public,waiter}.routes.ts, server/services/redis.ts, src/pages/CustomerApp.tsx, tests/{redis-cache,workflows}.test.ts and the three performance/readiness reports. No schema, dependency, environment or CSS edits.

## Remaining work and release decision

1. Resolve the Windows DNS refusal for ordinary application processes. Recheck from a colocated host with full TLS and the restricted role. Do not apply benchmark schema rewrites to deployed code.
2. After latency stabilizes, measure hosted browser interactions, connection checkout, actual compute wake, lock waits, resource usage, Redis serialization and memory, and mixed traffic within quota. Recheck tail latency before increasing concurrency. The developer workstation results cannot establish hosting capacity.
3. Complete the remaining route and policy audit. Registration, onboarding, owner menu management, other dashboards, games, analytics, subscriptions, staff, inventory updates, notifications and billing lack comprehensive before/after plans or timings. Separate bcrypt, MFA, token generation and audit timing. Verify customer privacy and revocation on the hosted test role, full device coverage, field INP, Lighthouse and socket event latency. Recheck all hosted targets. Keep production access blocked pending review.
4. No new recurring service cost introduced. Fewer client commands may reduce network traffic. No measured compute or billing savings. Retain autosuspend and avoid keep-alive queries. Require explicit approval, monitoring of login failures, stale sessions and latency, and the prior application build for rollback.

**Recommendation: keep Task 11.1 open and deployment blocked.** No Task 12 or 13 work, commit or push.

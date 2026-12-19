# Table lifecycle verification

The final full regression run used Vitest with --no-file-parallelism on a disposable PostgreSQL 17 cluster, pgcrypto in public and synthetic data. TEST_DATABASE_URL pointed at a loopback easydine_test database on port 55439. No hosted restaurant was used for writes or load. The bulk of the suite uses the disposable admin role. One explicit test creates a restricted role, verifies inventory isolation, denies a non-webhook tenant lookup and applies a signed provider refund. This is not full staging-role coverage.

**95 passed, 0 failed, 6 skipped** in 73.75 s. Two opt-in benchmarks passed separately, including the floor fetch after reconnect. Four opt-in live Redis tests remain skipped. Chrome ran separately at 390 and 1366 CSS px using the actual waiter component and API wrapper with synthetic HTTP responses. Both passed with zero uncaught rejections and no horizontal overflow. The fixture was bundled using esbuild and production CSS. It does not measure initial mobile load.

## Coverage by requested scenario

| IDs | Evidence | Result and limits |
|---|---|---|
| 1, 16, 17, 18, 19 | T89 open, two waiter accounts, duplicate release, kitchen role, foreign restaurant | Two 200s and one durable transition expected. Unauthorized and cross-tenant requests rejected. No separate audit count assertion |
| 2–5, 10, 12, 26 | T88 cash collection to settlement, T91 completed order, paid split fixture, reuse with cancelled order | Release passed and historical bill status and payment sum retained. Split rows synthesized, existing suite also exercises cashier split |
| 6–9 | Pending kitchen, served but unbilled, unpaid, partial and pending checkout fixtures | 409 with relevant count. Seed T08 changed from generic 409 to “Settle the unpaid bill.” |
| 11, 13, 14, 28 | HMAC-signed synthetic capture raced with release. Wrong amount failed then corrected retry succeeded. Duplicate receipt ignored | Only the bill request completed. WATER stayed open and prevented release until waiter completion. No real funds moved |
| 15 | Reuse after completed WATER, open visits only in SQL | Historical completed request covered. A malformed pending request on a CLOSED visit was not independently injected |
| 20, 34 | Cache mock outage, stalled read, invalidation and rate limiter tests | Release uses PostgreSQL with Redis off. Live outage, cross-instance invalidation and distributed rate-limit tests pending |
| 21 | Temporary constraint on synthetic audit fixture rejected insert | Expected HTTP 500 and visit remained EXPIRED. Successful retry after removing test constraint |
| 22, 35 | Real Socket.IO staff listener, release notification, reconnect then floor GET | Verified same-process waiters. Not every dashboard or a network partition during commit |
| 23–25, 27, 31 | Old cookie and new guest denied old session, new visit has no prior requests, orders or payments, permanent QR reused | Passed across multiple visits. No physical QR scanner test |
| 29 | Concurrent QR order vs release and WATER vs release | Test accepts either serialized winner. It does not deterministically force both schedules |
| 30 | API error test and scripts/waiter-browser.mjs | Chrome verified conflict text, immediate duplicate click suppression, retry and success |
| 32 | Paid cash fixture checked floor before release | CLEANING retained until waiter action |
| 33 | Existing operating-day test reconciles GST/revenue/CSV before release. T91 queries history after release | No complete before/after analytics snapshot comparison |

The suite also covers signup, verification, MFA, login, password recovery, refresh rotation, role checks, invitation, stock, games, customer isolation, mock checkout and refunds. No claim of a live subscription charge, fully automated hosted deployment or exhaustive failure scheduling. Cashier-versus-release and Redis loss at the exact commit boundary still need deterministic fault injection.

## Reproduction notes

Use a fresh empty loopback cluster and test-only signing secrets. In the disposable database install pgcrypto in public before running the test schemas. Never point these tests at a restaurant database. The restricted read test opts in to the known local address above. After a build run node scripts/waiter-browser.mjs with a current Chrome executable, setting CHROME_PATH if necessary. The fixture uses disposable profiles and refuses external page connections. See BEFORE_AFTER_BENCHMARKS.md for separate benchmark invocations.

Earlier runs exposed duplicate synthetic table numbering, a changed Redis failure counter, a TypeScript nullability error, test placement errors and a missing browser build flag. These were corrected and the affected checks passed. The rollback case intentionally logs a request failure.

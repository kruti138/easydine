# EasyDine isolated 290-VU load test

## Workload

The target is five restaurants with 58 virtual users each. The requested role
breakdown adds up to 59 per restaurant, so this setup uses the following
allocation to preserve the 290-VU target.

| Role | Per restaurant | Total |
| --- | ---: | ---: |
| Owner | 1 | 5 |
| Manager | 1 | 5 |
| Waiter | 5 | 25 |
| Kitchen staff | 1 | 5 |
| Cashier | 1 | 5 |
| Customer | 49 | 245 |
| **Total** | **58** | **290** |

Keeping 50 customers and all nine staff would require 295 VUs. The app models
customers as anonymous table sessions with cookies, so setup creates 45 staff
accounts and 245 independent customer sessions. Each customer has a separate
table and visit. The fixture uses real application session issuance and
password hashing, with random synthetic credentials. Owner fixtures represent
already verified accounts. No email is sent and login/OTP enrollment is not
load tested.

The k6 scenario ramps from zero to 290 VUs over two minutes, holds for five
minutes, then ramps down over two minutes. Customers browse menus, place up to
three orders, request water and request a bill when their orders are served.
Kitchen staff accept, prepare and mark orders ready; waiters serve orders,
handle service requests and release cleared tables; cashiers record synthetic
offline cash receipts.
Owner and manager VUs read their respective dashboards. The workload uses
actual HTTP endpoints, authorization, cookies, idempotency keys and database
transactions. It does not call a payment gateway. No real funds are collected.

## Prerequisites and isolation

- Node.js 22.12 or newer, project dependencies, and the Grafana k6 CLI available
  on PATH. k6 is a separate executable. See https://grafana.com/docs/k6/latest/set-up/install-k6/
- A **fresh, empty, disposable PostgreSQL database** whose name ends in
  `_loadtest`. Use a separate instance or Neon branch/database dedicated to
  this run. Never use production or a shared application database.
- Two distinct roles on that database. The migration role must satisfy the
  existing migrations' privileges, including the migration requirement for
  BYPASSRLS or superuser and permission to create schemas and pgcrypto. The
  application role must be non-superuser, NOBYPASSRLS and must not be a member
  of the migration role. The app uses only this restricted role.
- A **dedicated disposable TLS Redis instance**, separate from application
  Redis. The server uses the existing Redis-backed limiters and socket adapter.
  The test environment uses the existing `easydine:test` namespace, so do not
  share this instance with other tests.
- Remote PostgreSQL URLs must explicitly specify `sslmode=verify-full`.
  Redis must use `rediss://`. Restrict access to the credentials and database.

Setup checks the database name, target identity, role privileges, application
URL conflicts and database emptiness. It creates a random schema and a local
nonce marker before running the project's migrations. Migrations also create a
database-wide `easydine_private` security schema and may install pgcrypto.
Cleanup verifies the marker and drops only the generated load-test schema.
It deliberately leaves database-wide security infrastructure and Redis keys
alone. Dispose of the entire dedicated database/branch and Redis instance
separately when finished. A fresh database is required for the next run.
The checks are safeguards and do not establish that a database is disposable.

## Configure

Copy the example, then edit `.env.loadtest` locally.

```powershell
Copy-Item .env.loadtest.example .env.loadtest
```

Set these values in that file. Replace placeholders with your dedicated values.

```dotenv
LOADTEST_CONFIRM=DISPOSABLE_DATABASE_ONLY
LOADTEST_APP_DATABASE_URL=postgresql://APP_ROLE:PASSWORD@HOST:5432/easydine_loadtest?sslmode=verify-full
LOADTEST_MIGRATION_DATABASE_URL=postgresql://MIGRATION_ROLE:PASSWORD@HOST:5432/easydine_loadtest?sslmode=verify-full
LOADTEST_REDIS_URL=rediss://USER:PASSWORD@DEDICATED_REDIS_HOST:6379
JWT_SECRET=REPLACE_WITH_RANDOM_SECRET
RLS_CONTEXT_SECRET=REPLACE_WITH_DIFFERENT_RANDOM_SECRET
TABLE_PIN_PEPPER=REPLACE_WITH_BASE64_32_RANDOM_BYTES
TOTP_ENCRYPTION_KEY=REPLACE_WITH_DIFFERENT_BASE64_32_RANDOM_BYTES
```

Use unique random JWT and RLS secrets of at least 32 bytes each. The PIN and
TOTP keys must each encode exactly 32 random bytes in base64. Generate them
with a trusted password manager or secret generator. URL-encode special
characters in URL credentials. Keep the same file throughout setup, server
and cleanup. Do not reuse production secrets. The example is tracked, while
`.env.loadtest` and `.loadtest/` are ignored by Git. Protect the generated
fixture file like a password, including Windows filesystem permissions.

## Run later

From the project root, after configuring the dedicated services and file:

```powershell
npm ci
npm run check:buttons
npm run lint
npm test -- tests/loadtest-config.test.ts
npm run loadtest:setup
```

Setup runs migrations only on the checked disposable database. It writes
`.loadtest/run.json` and `.loadtest/fixtures.json`. If setup fails after
creating the marker, run cleanup before trying again. Use a fresh database
after cleanup. Avoid printing or sharing the fixture file.

In terminal A, start the persistent server and leave it running.

```powershell
npm run loadtest:server
```

In terminal B, from the same project directory, run k6.

```powershell
npm run loadtest:run
```

The listener binds to `127.0.0.1:3100`. The generated access tokens last one
hour and the customer sessions last four hours. Start the run shortly after
setup. Do not reuse fixtures after expiry.

After k6 completes, stop the server with Ctrl+C in terminal A. Then clean up.

```powershell
npm run loadtest:cleanup
```

The summary remains in `.loadtest/summary.json` for review. Cleanup removes
the local token and marker files after verifying the database marker. Dispose
of the dedicated database and Redis separately using your provider's controls.
If cleanup refuses, retain the marker and investigate the target and nonce.
Do not manually drop an unrelated schema.

## Metrics and interpretation

The console reports requests, requests per second, p50/p95/p99, HTTP failure
rate, 429, 5xx, timeouts, network errors and successful mutation count. The
JSON summary also includes per-role duration submetrics and action counters.
Thresholds flag a p95 of 2 seconds or more and a failure rate of 5% or more.
These are initial test thresholds, not measured results. A failed threshold
causes k6 to exit unsuccessfully.

All traffic defaults to one loopback source IP. EasyDine's normal API limiter
allows 300 requests per minute per IP, so a single-source run will likely
produce substantial 429s and will not establish full application throughput.
No rate limiter is disabled. If your operating system already has multiple
loopback addresses assigned, you can optionally give k6 a comma-separated
list of actual local IPv4 addresses in `LOADTEST_LOCAL_IPS`. k6 assigns
connections to these addresses; the application still enforces its limits.
For example, only when those addresses are assigned locally.

```powershell
$env:LOADTEST_LOCAL_IPS = "127.0.0.1,127.0.0.2"
npm run loadtest:run
Remove-Item Env:LOADTEST_LOCAL_IPS
```

Two addresses are unlikely to support 290 users without throttling. Use
appropriately provisioned, authorized load-generator addresses and inspect
429 counts. The script accepts loopback IPv4 addresses only and never forges
forwarded headers. This local test does not measure internet, CDN, TLS
termination, real phone scanning, browser rendering or distributed deployment
latency.

The scenario has finite orders and a single visit per customer. After
settlement, customers continue read traffic. It does not recycle tables,
perform real login/OTP, exercise WebSocket clients, or guarantee that all
orders reach settlement before ramp-down. Check successful action counts and
errors alongside latency. Server and load generator share a machine, so CPU,
database/Redis latency and throttling can dominate results. No performance
numbers are claimed until you run it.

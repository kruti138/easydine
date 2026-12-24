# EasyDine deployment guide

This is a preparation guide only. No hosting provider, domain, DNS, secret store or production database was configured in this workspace, and no deployment was performed.

## 1. Hosting prerequisites

- Node.js `>=22.12.0` and npm `>=10`.
- A persistent Node process with graceful `SIGTERM` delivery and WebSocket upgrade support for Socket.IO.
- A trusted HTTPS reverse proxy or hosting TLS edge. Forward the original host/protocol and configure `TRUST_PROXY_HOPS` to the exact trusted proxy count. Do not trust arbitrary client-supplied forwarded headers.
- A writable process stdout/stderr log stream, plus an application port provided by `PORT`.
- Existing Neon PostgreSQL and Upstash Redis resources, plus configured Cloudinary and Resend accounts. Plan limits and payment provider requirements remain blockers; do not substitute new services.

## 2. Configure production secrets

Provision values through the host’s secret manager. Do not commit `.env`, include credentials in build arguments, or paste them into tickets/logs. Use `.env.example` as the variable inventory.

Required values include:

- `APP_URL=https://<public-app-host>` and `CORS_ALLOWED_ORIGINS` as comma-separated exact HTTPS origins including the `APP_URL` origin.
- `DATABASE_URL` for a restricted PostgreSQL app role and `MIGRATION_DATABASE_URL` for a separate privileged migration role. Production code sets `sslmode=verify-full`.
- `JWT_SECRET`, `RLS_CONTEXT_SECRET`, `TABLE_PIN_PEPPER`, `TOTP_ENCRYPTION_KEY`; generate independent secrets using a cryptographic secret manager and preserve current secrets during rolling deployments to avoid invalidating signed contexts/tokens unexpectedly.
- `REDIS_ENABLED=true`, authenticated TLS `REDIS_URL=rediss://...`.
- `RESEND_API_KEY`, `EMAIL_FROM`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`.
- `PAYMENT_MODE=disabled`, `SEED_DEMO_DATA=false`, a measured `DB_POOL_MAX`, and `TRUST_PROXY_HOPS` set from the actual edge topology.

Do not set `PAYMENT_MODE=test` or `SUBSCRIPTION_PAYMENT_ENABLED=true` in production. Online checkout is removed. Reconcile any legacy pending payments with the provider before cutover. Do not expose `DATABASE_URL`, migration URL, or API keys through `VITE_*` variables.

## 3. Build and start

From a clean release checkout:

```powershell
npm ci
npm run check:buttons
npm run lint
# Use the disposable PostgreSQL and Redis setup in .github/workflows/ci.yml.
npm test -- --no-file-parallelism
npm run build
# Requires Chrome. Uses local test data and the compiled dist directory.
npm run test:responsive
```

Install development dependencies for the build. Publish the whole generated `dist` directory, including `.gzip` and the responsive image variants. A separate runtime stage can use `npm ci --omit=dev`. Keep the server source, package files and PostgreSQL migrations in that stage. Never run integration tests against a production database.

The package start command uses the runtime `tsx` dependency and sets `NODE_ENV=production` before importing the server:

```powershell
npm start
```

Production startup runs the versioned PostgreSQL migrations using `MIGRATION_DATABASE_URL`, then initializes the restricted app pool, checks the app role, verifies Redis/Pub/Sub and starts HTTP. The migration runner takes a PostgreSQL advisory lock, which serializes concurrent migration attempts. Keep the migration role limited to deployment/migration use and never provide it as `DATABASE_URL`.

Do not deploy until the tests and critical checklist items pass. For multi-replica rollout, ensure only the approved release version is accepting traffic during schema changes and validate every replica’s readiness before increasing traffic. Because there are no down migrations, use a tested backup and a compatible rollback plan.

## 4. Reverse proxy and probes

- Terminate public TLS at the trusted host/edge and redirect/deny public plaintext HTTP there. Keep `APP_URL` and all CORS origins HTTPS.
- Forward Socket.IO WebSocket upgrade headers and sticky routing if required by the selected host; the Redis adapter is required for cross-instance events.
- Use `GET /api/health` for process liveness.
- Use `GET /api/ready` for readiness. It queries PostgreSQL and pings production Redis; it returns only generic status and does not disclose dependency details.
- Keep the service out of rotation while readiness returns 503. Confirm the load balancer can reach the route without weakening API authorization elsewhere.

## 5. Post-deploy checks

1. Confirm startup completed migrations and restricted-role validation without copying raw logs containing infrastructure details.
2. Confirm `/api/health` and `/api/ready` return 200 from the deployed path.
3. Confirm browser preflight from each approved origin and rejection from an unapproved origin.
4. Confirm production cookies are Secure, HttpOnly where appropriate, and SameSite Strict.
5. Verify safe login/MFA, restaurant-scoped read and a synthetic non-financial workflow in an approved isolated tenant.
6. Verify a customer cash request stays unpaid until cashier confirmation. Check partial collection, final receipt and duplicate rejection. Online checkout and subscription purchases must be unavailable.
7. Monitor `X-Request-ID`, error rates, database pool counters, Redis status, CPU/memory and event-loop metrics. `API_TIMING_ENABLED=true` enables detailed per-request timing logs; leave it off unless the log volume and data retention are approved.
8. Run the remaining Phase 6 live tests, browser checks and load tests only against isolated/authorized targets.

## 6. Rollback

Rollback means stop traffic, deploy the last known compatible application release, and preserve the database state. Migrations are forward-only; do not run an improvised destructive reverse SQL script. If a migration must be reversed, restore a verified backup into a separate recovery target, validate it, reconcile writes after the backup, then perform an approved cutover. See [BACKUP_AND_RECOVERY_GUIDE.md](BACKUP_AND_RECOVERY_GUIDE.md).


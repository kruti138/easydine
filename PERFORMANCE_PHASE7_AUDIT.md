# EasyDine Phase 7 production preparation audit

**Status: prepared in source, not production-ready.** Phase 7 adds stricter production startup validation, dependency readiness, local structured telemetry, CI checks and operational documentation. It does not close the live Neon, Redis, payment, browser, concurrency or load-test blockers from Phase 6.

## Work implemented

- Production startup now requires HTTPS `APP_URL`, exact public HTTPS CORS origins including the app origin, distinct database role usernames, strong independent JWT/RLS secrets, verified production PostgreSQL TLS, `REDIS_ENABLED=true` with authenticated `rediss://`, Resend configuration, full Cloudinary configuration, and demo seeding disabled.
- Production requires `PAYMENT_MODE=disabled` and refuses `SUBSCRIPTION_PAYMENT_ENABLED=true`. The current Razorpay code only supports test credentials; production cannot start with Test Mode, and live checkout/subscription activation is unavailable until live provider support is implemented and verified.
- Production startup now aborts if Redis cannot connect or the Socket.IO Redis adapter Pub/Sub check fails. This avoids silently running per-process rate limits or single-instance socket behavior in a declared production deployment.
- Added `/api/ready` for a database and production Redis check. `/api/health` remains a liveness check and does not imply dependencies are ready.
- Added optional `API_TIMING_ENABLED=true` structured request timing with request ID. The one-minute runtime sample reports query delta, pool counters, menu-cache counters, socket count, CPU time, memory and event-loop p95 through local process logs; no monitoring vendor was added.
- Moved `tsx` into runtime dependencies because `npm start` invokes it, declared Node `>=22.12.0`, and added GitHub Actions CI for lint, non-live tests, production dependency audit and build.
- Added plan checks for table and menu creation, staff creation/reactivation and invitations. Capacity checks lock the restaurant before counting in the same transaction. Staff capacity counts active staff and unexpired pending invitations, excluding the invitation being accepted. Inventory, reports and game API routes check their plan flags.
- Multiplayer game socket events check the games feature flag. Authenticated API requests now reject users belonging to suspended restaurants.
- Replaced the Cloudinary placeholders in `.env.example` with blank values and documented local versus production Redis/payment settings. `.env` remains ignored and was not read or changed.
- Created deployment, production-readiness and backup/recovery documents. These are procedures and gates, not evidence that infrastructure or backups are configured.

## Configuration and service status

| Component | Source configuration | Live/deployment evidence |
|---|---|---|
| Neon | Production URLs are normalized to `sslmode=verify-full`; app and migration role names must differ; app role is checked for restricted RLS capabilities. | No database URLs are configured here; TLS, role grants, RLS and migrations remain unverified live. |
| Upstash Redis | Production requires authenticated TLS and startup PING/Pub/Sub readiness; rate limit stores are shared. | No Redis URL; no live readiness check. |
| Razorpay | Only test-mode provider code exists. Production is explicitly required to disable payments. | No real or sandbox transaction performed. |
| Resend | API key and sender are mandatory in production; existing durable outbox remains. | No provider credentials or delivery check. |
| Cloudinary | All three credentials are mandatory in production. | No credentials or upload check. |
| CORS / proxy / cookies | Exact HTTPS origins, configured proxy hops and secure production cookies. | No deployed reverse proxy/TLS/WebSocket path to verify. |
| Startup/readiness | `/api/health` liveness and `/api/ready` database/Redis readiness. | Typecheck/build verified; no production process started. |

## Static workflow and business readiness

The existing `CONTROL_INVENTORY.md` and `FUNCTIONAL_AUDIT.md` document source-level control mapping and prior fixture-based/browser evidence. They do not establish that every role and control is live-ready against the latest source. The dietary source changes from Phase 6 are retained; their mixed/non-vegetarian live registration, menu and order paths still need integration execution.

| Role / area | Static status | Production verification |
|---|---|---|
| Owner / manager | Routes and controls exist for setup, menu, tables, staff, inventory, reports, games and settings. Plan checks were added to the relevant API paths. | Latest full lifecycle, plan SQL, concurrent capacity enforcement and socket game paths remain unverified live. **Critical.** |
| Kitchen | Order queue and transitions are wired in source. | Live order state, tenant and Socket.IO delivery not verified. |
| Waiter | Table and service operations are wired in source. | Live unresolved-work checks, table release and customer session reset not verified. |
| Cashier | Bill, split and collection paths exist; settled-state logic is server-authoritative. | Neon lifecycle and payment provider paths not verified. |
| Customer | QR, menu, session, ordering, help and billing paths exist. | Cross-customer session and mixed-menu lifecycle not re-run. |
| Super admin | Administrative routes exist. | RLS/RBAC and suspension enforcement not live-verified. |
| Authentication / MFA | JWT/session, rate limits, MFA and signed RLS context remain in source. | Deferred `user_mfa`, revoked session, cross-tenant and restricted-role suites remain unresolved live. |
| Online and subscription payments | Test-only provider implementation, no live mode. | Disabled in production; real payment readiness is incomplete. |

## Security and privacy findings

- No application RLS policy, RBAC rule, MFA gate, tenant context or application database privilege was weakened in this phase.
- Production secrets must be provisioned through the hosting secret manager. The configuration tests use synthetic values and do not establish that real secrets, TLS, roles or network restrictions are correct.
- No Privacy Policy, Terms, Cookie Policy, Refund/Cancellation Policy or Subscription Terms document was found in the repository. No complete account deletion, data-access/correction or retention workflow was found in the routes reviewed. Legal identity, controller/processor roles, grievance contact and retention purposes are not supplied. These must be resolved with the business owner and Indian privacy counsel before commercial onboarding.
- MeitY’s 13 November 2025 commencement notification phases the DPDP Act provisions; the main provisions listed in clause (c) are scheduled 18 months after publication (13 May 2027), and the one-year provisions in clause (b) are scheduled 13 November 2026. The notified DPDP Rules, 2025 use a phased commencement as well. MeitY lists a 16 December 2025 corrigendum, which counsel must review alongside the Gazette text before launch. Sources: [Act commencement notification G.S.R. 843(E)](https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf), [DPDP Rules, 2025 G.S.R. 846(E)](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf), [MeitY DPDP rules and corrigendum listing](https://www.meity.gov.in/documents/act-and-policies/digital-personal-data-protection-rules-2025-gDOxUjMtQWa). This is a project-readiness summary, not legal advice or a compliance claim.

## Verification performed

- `npm run lint` — passed after the Phase 7 source edits.
- Focused production configuration, DB TLS configuration, Razorpay mock and security primitive tests — 4 files, 20 tests passed.
- Available non-live suite — 20 files, 88 tests passed. Excluded the three Neon-dependent suites and Redis live suite.
- `npm run build` — passed. `git diff --check` passed.
- `npm audit --omit=dev` — attempted; blocked because this environment could not resolve `registry.npmjs.org` (`ENOTFOUND`). No dependency-advisory result is claimed.
- `git diff --check` — must be rerun after final edits.
- No live database/Redis, full test suite, real provider, browser, RLS, two-tenant, concurrency, load/stress, backup/restore or deployment test was run.

Exact local checks:

```powershell
npm run lint
npx vitest run tests/production-config.test.ts tests/database-connection-config.test.ts tests/razorpay.test.ts tests/security-foundations.test.ts --reporter=verbose
npx vitest run --exclude tests/workflows.test.ts --exclude tests/task10-api-security.test.ts --exclude tests/task10-lifecycle-billing.test.ts --exclude tests/redis-live.test.ts
npm audit --omit=dev
npm run build
git diff --check
```

## Launch blockers

Critical blockers and specific owners/actions are listed in [PRODUCTION_READINESS_REPORT.md](PRODUCTION_READINESS_REPORT.md) and [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md). In short: live security/lifecycle verification, documented and verified restore capability, backend plan enforcement, live payment/subscription design or an explicit product launch without online payments, legal/privacy documents and rights workflows, configured hosting services, and a successful dependency audit remain outstanding.

### Modified files

- `server/config/security.ts`, `server.ts`, `server/middleware/security.ts`, `server/services/socket.ts`, `server/db/database.ts`
- `.env.example`, `README.md`, `package.json`, `package-lock.json`, `.github/workflows/ci.yml`
- `server/services/plan-entitlements.ts`, `server/routes/games.routes.ts`, `server/middleware/auth.ts`, `tests/production-config.test.ts`, `tests/server-readiness.test.ts`, `tests/plan-entitlements.test.ts`
- `PERFORMANCE_PHASE7_AUDIT.md`, `PRODUCTION_READINESS_REPORT.md`, `DEPLOYMENT_GUIDE.md`, `PRODUCTION_CHECKLIST.md`, `BACKUP_AND_RECOVERY_GUIDE.md`


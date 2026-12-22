# EasyDine production readiness report

**Decision: do not launch for commercial onboarding.** This report records source checks and outstanding evidence as of the Phase 7 preparation pass. It does not represent a security certification, legal opinion, completed Phase 6 test cycle, or approval to deploy.

## Overall status

| Area | Status | Evidence / blocker |
|---|---|---|
| Source and build | Local checks passed | Production startup validation, readiness endpoint, CI workflow, Node/runtime dependency changes and plan checks added. |
| Production environment | Not provisioned | No Neon/Redis/provider environment variables in the current process and no hosting target identified. |
| Database/RLS | Not verified live | Historical Neon setup/RLS fixture failures remain unresolved. App/migration roles, migrations and tenant isolation need isolated execution. |
| Redis and real-time | Not verified live | Production is now fail-closed at startup if Redis/Pub/Sub is unavailable; no live service was configured. |
| Payments | Not production-capable | Razorpay integration is test-only; production now requires payments disabled. Subscription checkout is also not launchable. |
| Plans and entitlements | Source checks added | Capacity checks and feature gates added. Live concurrency, RLS and lifecycle verification remain outstanding. |
| Backup/restore | Procedure documented, not operationally verified | No backup job, retention setting, recent successful backup or restore evidence was available. |
| Privacy/legal | Incomplete | Required policy documents and user data rights/retention flows are absent or not established in this repository. Counsel/business facts are needed. |
| Deployment/rollback | Prepared only | No host, TLS proxy, persistent WebSocket path, secrets, DNS or rollback execution was available to verify. |

## Issue severity and required action

### Critical — blocks production launch

1. **Deferred live correctness and security tests.** Run `workflows.test.ts`, API security, lifecycle/billing and Redis live tests against isolated services, then run the full suite. Verify signed RLS context, MFA, cross-tenant boundaries, rollback and connection cleanup. Historical failure: `user_mfa` insertion was rejected by RLS; a fixture upsert was added but not run live. Also resolve the previously reported restricted role cleanup failure without granting application `BYPASSRLS`.
2. **Production online payments and subscriptions.** Current Razorpay source explicitly supports test credentials only. Production is forced to `PAYMENT_MODE=disabled`, and subscription checkout cannot be enabled. Build a live provider mode only after review and sandbox tests for capture, failure, duplicate webhook, refund, reconciliation and retry, and ensure paid state remains backed by provider verification.
3. **Verify plan policy on the backend.** Added tenant-scoped capacity checks and API feature gates. Counts include all tables and menu items, active staff and unexpired pending invitations. Verify these semantics with product owners and run live concurrent creation, invitation acceptance, plan changes and socket tests before commercial use.
4. **No verified disaster recovery.** Configure a backup cadence/retention within existing Neon capabilities or another already-authorized facility, take a protected backup, restore it to an isolated target, and record duration and integrity checks. Do not claim provider point-in-time recovery until the current plan/settings are checked.
5. **Privacy and legal launch material.** Obtain approved Privacy Policy, Terms, Cookie Policy, Refund/Cancellation and Subscription Terms; identify the legal entity, contact/grievance details and data roles. Implement consent/notice, account/data access/correction, deletion and retention handling as counsel directs. Do not publish invented contact or company details.
6. **No completed live deployment or service configuration.** Set real production secrets via hosting secret manager, validate Neon roles/TLS, Redis TLS, Cloudinary, Resend, public CORS, HTTPS proxy and Socket.IO WebSocket upgrades, then run readiness and smoke checks. None was done here.

### High — resolve before commercial onboarding

1. **Dependency advisory status unknown.** `npm audit --omit=dev` could not reach `registry.npmjs.org` (`ENOTFOUND`). Re-run in connected CI and remediate or explicitly accept documented advisories.
2. **Feature and lifecycle verification absent.** Test role operations, both dietary restaurant types, duplicate/race cases, customer session isolation, payment failures, and table state transitions against disposable services.
3. **Subscription lifecycle incomplete.** Renewal, failed-payment, expiry, cancellation, downgrade/upgrade and suspension effects are not established as operationally complete. Subscription payment route is gated by `SUBSCRIPTION_PAYMENT_ENABLED` and remains disabled for production.
4. **Email/media provider operations unverified.** Verify Resend delivery/webhook and Cloudinary upload, delete and recovery with safe test credentials.
5. **Legal retention/rights behavior unknown.** Establish retention periods for user, customer session, invoice, payment, security and outbox data; confirm financial record retention exceptions with counsel.

### Medium — recommended before wider rollout

1. Run 30+ sample endpoint p50/p95 and low-to-high load tests against an isolated production-like deployment; retain database/pool/Redis/provider stages and error rates.
2. Run browser/mobile checks with production assets and verify WebSocket reconnect, route loading, request duplication and accessibility.
3. Add log retention/alert routing using current hosting facilities; current monitoring uses structured process logs but has no verified durable retention/alerts.

### Low — optional follow-up

1. Track longer-term per-tenant capacity and cost metrics after a controlled pilot. No capacity claim is made.

## Role and workflow status

| Role | Implemented source paths | Release evidence still required |
|---|---|---|
| Owner | Onboarding, settings, menu/category, table, staff, inventory, games, subscription and report handlers | Role/RLS tests, plan limits, mixed/veg lifecycle, real provider and subscription behavior |
| Manager | Overview and delegated operations | RBAC boundaries and live role transitions |
| Kitchen | Queue, accept/prepare/ready transitions | Concurrent updates and socket delivery |
| Waiter | Table/service actions and guarded release | Invalid release, cleanup and session reset lifecycle |
| Cashier | Bill generation, split, discounts and payment state | Full live payment/reconciliation/refund suite; production online payment is disabled |
| Customer | QR/PIN, session, menu, order, help, bill and receipt paths | Two-customer/two-tenant isolation and complete live order lifecycle |
| Super admin | Restaurant, plan, user, ticket and overview handlers | Cross-tenant/system-context review and live authorization tests |

`CONTROL_INVENTORY.md` maps UI control source locations and API hints. It is not a pass/fail end-to-end test of every dynamic button, modal or browser path.

## Security and privacy position

The code retains signed transaction-local RLS context, a restricted application database role check, MFA requirements for owners and super admins, secure production cookie attributes, strict CORS and webhook signature paths. Phase 7 adds deployment checks and does not change access policy. Live validation is still mandatory.

No policy pages or clear account data-rights lifecycle were found. MeitY’s 13 November 2025 G.S.R. 843(E) phases commencement: clause (c) schedules the listed main DPDP Act provisions 18 months after publication, while clause (b) schedules its specified provisions after one year. The notified Rules’ commencement is also phased; MeitY lists a 16 December 2025 corrigendum. Counsel should verify the applicable provisions and launch obligations against the [commencement notification](https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf), [notified Rules](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf) and [MeitY document listing](https://www.meity.gov.in/documents/act-and-policies/digital-personal-data-protection-rules-2025-gDOxUjMtQWa). No legal compliance guarantee is made.

## Test evidence

- `npm run lint` — passed after Phase 7 code changes.
- `tests/production-config.test.ts`, database TLS config, Razorpay mock and security foundations — 4 files, 20 tests passed.
- Available non-live suite passed 20 files and 88 tests. Production build and diff check passed.
- Dependency audit: blocked by registry DNS; no advisory result.
- Phase 6 Neon/RLS, Redis live, payment provider, browser, concurrency and load tests remain deferred and unpassed.

Exact commands are in [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md). Deployment steps and recovery procedures are in [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md) and [BACKUP_AND_RECOVERY_GUIDE.md](BACKUP_AND_RECOVERY_GUIDE.md).

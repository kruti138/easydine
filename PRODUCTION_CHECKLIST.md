# EasyDine production checklist

**Current gate: HOLD.** A checked box below means verified in the target environment, not merely present in source. No deployment occurred in this pass.

## Critical — must pass before launch

- [ ] Select host/region and confirm persistent Node, trusted HTTPS proxy, Socket.IO WebSocket upgrade and graceful shutdown support.
- [ ] Provision production secrets in the host secret manager. Confirm independent JWT/RLS secrets, a restricted `NOBYPASSRLS` application role and a separate migration role. Do not expose secrets to the frontend.
- [ ] Configure Neon and run migrations on an isolated branch first. Verify TLS, policies, FORCE RLS, signed context and application grants.
- [ ] Configure authenticated TLS Redis. Confirm production startup PING and Socket.IO Pub/Sub; verify `/api/ready` and shared rate limiting.
- [ ] Run, resolve and retain evidence for `tests/workflows.test.ts`, `tests/task10-api-security.test.ts`, `tests/task10-lifecycle-billing.test.ts`, and `tests/redis-live.test.ts` against isolated services. Include rollback, cleanup, MFA fixture and restricted migration role.
- [ ] Run the complete regression suite after live tests. Do not exclude or skip failures to obtain a green result.
- [ ] Verify the newly added backend plan checks against live concurrent creation, invitation acceptance, feature access and plan changes. Confirm count and trial/grace semantics with product owners.
- [ ] Decide launch payment scope. Until live Razorpay mode is implemented and sandbox recovery tests pass, keep production `PAYMENT_MODE=disabled` and `SUBSCRIPTION_PAYMENT_ENABLED` unset/false. Confirm product onboarding does not promise checkout/subscription payment availability.
- [ ] Have a successful protected backup and isolated restore drill; confirm retention and provider recovery capability against current Neon plan/settings.
- [ ] Obtain counsel-approved Privacy Policy, Terms, Cookie Policy, refund/cancellation and subscription terms; provide real legal entity/contact/grievance data; approve retention and account/data rights implementation.
- [ ] Run tenant-isolation, customer-session isolation and at least the specified full restaurant lifecycle for vegetarian and mixed/non-vegetarian test restaurants. Verify live events and no stale bill/order/session access.
- [ ] Verify the actual production environment values pass startup checks and no startup logs reveal secrets. Keep `.env` out of Git and images.
- [ ] Run a connected `npm audit` and resolve or formally accept advisories.

## High — resolve before commercial onboarding

- [ ] Complete role and operation checks: owner, manager, kitchen, waiter, cashier, customer and super admin.
- [ ] Exercise payments only in sandbox/mocks: capture/failure/timeout, invalid signatures, duplicate webhook, refund, reconciliation and concurrent checkout.
- [ ] Verify Resend verification/recovery/outbox/webhook and Cloudinary uploads/deletion using safe test credentials.
- [ ] Verify provider/host logs retain request IDs and operational metrics with approved retention; set alerts and on-call ownership using existing resources.
- [ ] Verify subscription activation, renewal, expiry, failed-payment, cancel and plan transitions if subscription monetization is in launch scope. Do not enable test checkout in production.
- [ ] Review privacy notice content and consent/withdrawal behavior against the final legal review and currently effective DPDP provisions.

## Medium — recommended before wider rollout

- [ ] Run at least 30 equivalent warm samples per representative read/write API and record min/p50/p95/max, error rate, SQL/round trips, Redis and provider timing.
- [ ] Run browser/mobile checks against production build, including FCP/LCP/CLS lab proxies, route requests, duplicate submission prevention, slower network and socket reconnect.
- [ ] Run gradual isolated 10/25/50/100 concurrency scenarios with documented stop conditions and resource metrics. Make no capacity claim without results.
- [ ] Verify backup cadence, retention and recovery-time objective in a second restore drill.

## Low — optional

- [ ] Review capacity and cost metrics after a controlled pilot; tune pool size only from pool wait/connection evidence.

## Available local verification commands

Run in PowerShell from the repository root:

```powershell
npm run lint
npx vitest run tests/production-config.test.ts tests/database-connection-config.test.ts tests/razorpay.test.ts tests/security-foundations.test.ts --reporter=verbose
npx vitest run --exclude tests/workflows.test.ts --exclude tests/task10-api-security.test.ts --exclude tests/task10-lifecycle-billing.test.ts --exclude tests/redis-live.test.ts
npm audit --omit=dev
npm run build
git diff --check
```

The three Neon suites and Redis live test must be run once isolated credentials/services are provisioned. `npm audit` requires registry connectivity. No full-suite or live test pass is claimed by these commands alone.


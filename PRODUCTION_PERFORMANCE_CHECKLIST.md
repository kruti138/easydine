# Production gate · Hold rollout

## Completed locally

- [x] Reproduce release denial and capture real blocker categories without personal data.
- [x] Verify release rollback, history, stale visit, QR reuse, financial and service guards.
- [x] Exercise migrations on disposable PostgreSQL and check one restricted role.
- [x] Test browser conflict and retry at 390 and 1366 px.
- [x] Run TypeScript, production build, targeted pattern scan, Vitest and local client bursts.
- [x] Measure actual development-host database and Redis network latency.

## Required before release

- [ ] Reconcile the existing expired paid visit with a separate pending gateway order and pending legacy collection. Confirm provider and cashier records using approved reconciliation procedures. Do not edit production payment flags to clear the floor.
- [ ] Finish the existing pending kitchen order through authorized service. Confirm UI refresh and release after the guest leaves.
- [ ] Review migrations 016 and 017 under the actual production role and search path. Check pgcrypto installation, schema ownership, signed context, privileges, index size, maintenance window and rollback.
- [ ] Run restricted-role QR, waiter, cashier, signed capture, webhook replay and refund smoke tests on staging. Verify provider event ID and signature configuration. Do not enable real charges for this check.
- [ ] With a dedicated isolated Redis endpoint, run the four live adapter, TTL, limiter and isolation tests. The existing live test file loads .env with override, so isolate its environment before enabling it.
- [ ] Approve external npm advisory lookup or run an approved internal dependency scanner. Automatic approval review denied sending dependency metadata to registry.npmjs.org. No vulnerability count is available. Run full secret and history scanning in CI. The limited tracked-file pattern scan matched placeholder database URLs in two existing reports.
- [ ] Recheck the p95 regressions with a longer controlled run, real network throttling and multiple authenticated accounts. Test sustained memory growth, per-pool wait and saturation, cross-instance delivery, disconnect during commit and 500 users from independent origins under normal limits.
- [ ] Validate app/Neon/Redis region alignment, hosting CPU and memory limits, external service timeouts, TLS verification, CDN versioned cache headers and compression, alert thresholds and restore drills.
- [ ] Enable ED_TIMINGS=1 in staging for bounded measurement and inspect logs for safe route labels. Disable when finished. Watch unresolved-item counts, webhook errors and duplicate captures, queue age, Redis failures and SQL p95.
- [ ] Canary one instance with compatible migrations. Revert code on increases in failed releases, unauthorized access, settlement mismatches or material latency regression.

No permanent environment edits, hosting changes, live migrations, paid services or deployment were performed.

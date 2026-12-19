# Before and after

Local API elapsed time in ms, nearest-rank p95. Positive change means faster. Change = 100 × (before − final) / before. First post-change run included for variability. Final run includes the signed webhook migration and inventory read batching. Pass applies only to a local sample, with no production SLA inference.

| Process | Before | First after | Final | Change | Target | Local sample |
|---|---:|---:|---:|---:|---:|---|
| Waiter login | 330.15 | 328.58 | 457.4 | -38.5% | <800 | Pass |
| Signup | 471.84 | 361.91 | 423.63 | 10.2% | <1500 | Pass |
| Public menu (Redis off) | 12.54 | 17.13 | 23.43 | -86.8% | <800 | Pass |
| Waiter overview | 10.7 | 17.54 | 20.04 | -87.3% | <800 | Pass |
| Order | 194.24 | 147.57 | 166.29 | 14.4% | <1000 | Pass |
| Release | 45.86 | 71.57 | 47.29 | -3.1% | <800 | Pass |
| Water request | 38.19 | 38.49 | 42.28 | -10.7% | <500 | Pass |
| Bill generation | 35.03 | 36.04 | 31.29 | 10.7% | <1000 | Pass |
| Overview burst of 100 | 603.2 | 604.81 | 512.9 | 15.0% | <800 | Pass |
| Release request to Socket.IO receipt | Missing event | — | 77.87 | — | <300 after commit | Upper bound only |
| Cached QR, kitchen update, non-release status, mobile load | — | — | — | — | 300 / 500 / 500 / 2000 | Untested |

## Protocol

Windows, Node 22, Express in process via Supertest, local PostgreSQL 17 with pgcrypto, synthetic seed, Redis off, no email provider. Same request generators on both sides. Overview and menu warmed once then 20 sequential requests. Release opens T04 via permanent QR before each timed POST, discards the first pair, measures 20. Login uses five valid waiter logins after initial authentication. Warm application, fresh records. The five signup/order/service/bill cycles include first use of each path, so those numbers mix first-use and warm behavior. That secondary baseline was taken **after lifecycle corrections and before performance batching**. With five samples p95 is the maximum. No p95 confidence interval is implied.

The menu test is the public catalog endpoint, not full device QR validation or image rendering. Eight release measurements ran with a connected staff socket. The clock started before POST and stopped in the event listener. This includes server work and bounds post-commit time from above. The baseline had no such event. No percentage is calculable.

Login, sequential overview, menu, service and release regressed in the final sample. Login still performs cost-12 verification. Floor reads include a visit lookup. Release now checks all categories and audits changes. Sampling variability and scheduling were substantial, and no single cause for the deltas was isolated. Do not advertise a system-wide speedup. Fresh connection results appear separately in PERFORMANCE_AUDIT.md.

To reproduce, use a fresh disposable loopback cluster with pgcrypto installed in public, a unique test schema through the existing test harness, REDIS_ENABLED=false and ED_BENCH=1. Run node node_modules/vitest/vitest.mjs run --reporter=verbose tests/workflows.test.ts -t "local performance sample" and then a separate invocation with -t "local workflow sample". Keep the test database distinct from DATABASE_URL. Avoid parallel schema migration suites sharing the same database.

# EasyDine audit · 19 December 2026

## Scope and evidence

Reviewed Express routing, the PostgreSQL wrapper and migrations, tenant context, authentication, service and payment paths, React workspaces, Vite assets, Redis, Socket.IO and automated tests. This was a code and isolated execution review. Hosted telemetry, live provider dashboards, deployment quotas and exhaustive interactive testing of every screen were unavailable.

| Area | Finding before the changes | Decision |
|---|---|---|
| Authentication | bcryptjs cost 12 and post-password account checks. Two independent login log writes in series, no lower(email) expression index | Preserve all checks and cost. Await both logs concurrently and index email |
| Registration | Four sections, four tables and ten games inserted serially | Three bound batches inside the registration transaction |
| Directory | Each restaurant needed a separately signed tenant context in series | Up to three in flight. The query count still scales with restaurants |
| Menu | Live reviews and seating kept separate from 180 s catalog cache. A failed Redis read could be followed by a second timeout | Bound read and skip write on read outage |
| Orders | One write per line and kitchen station, two readbacks | Batch both and return inserted rows |
| Kitchen, service | Transition validation and ownership are important. Correlated status checks can scan old requests | Partial open-request index. Keep service ownership |
| Settlement | Repeated ingredient reads, serialized dashboard reads, missing visit and bill indexes | Read locked stock as a group. Group independent overview reads. Index visit, payment and checkout |
| Waiter | Whole table rows included QR and PIN fields, no notification on release, no stale visit protection | Project floor fields. Refresh only the floor on table events |
| Customer | Revoked clients could continue displaying old state | Clear state on closure and forbidden refresh |
| Owner, manager, admin | Existing lazy dashboard sections and route components. Some real-time handlers reload unrelated data | Keep existing access checks. Narrow future invalidation by active section |
| Assets | Existing versioned precompression, Cloudinary responsive cover sizes, lazy receipt and chart chunks | Retain branding. Verify CDN cache policy and mobile decode times on deployment |
| Payments | Capture event could be persisted before downstream transaction succeeded. Restricted role could see event ledger but lacked initial tenant context | Atomic receipt and application with a signed provider lookup |

## Infrastructure samples

Read-only probes from the Windows development machine to the configured TLS services. Neon pooler in ap-southeast-1. DNS 35 ms, connection including authentication 623 ms, six SELECT 1 round trips 78, 85, 79, 90, 90, 87 ms. Redis DNS 85 ms, connect 146 ms, PING 33, 33, 30, 40, 27, 30 ms. DNS cache state and TLS time alone were not measured. A fresh connection is not evidence of a suspended compute wake-up.

The pg pool reuses connections with keepalive, a configurable maximum, 30 s idle timeout and configurable connection timeout. A standalone query also pays for BEGIN, signed context installation and COMMIT. At measured remote RTT these boundaries can dominate. Do not remove the transaction-local context. Check hosted app and Redis regions, scale-to-zero behavior, max connections per replica, TLS negotiation and pool waits from the actual runtime. No free-tier cause established.

## Evidence gaps

No representative production traces, sustained memory profile, independent deployment region, CPU quota, live Cloudinary delivery timing, live email latency, or hosted Redis hit-rate history. Avoid extrapolating local timings to production. See the benchmark and load reports for sampling limits.

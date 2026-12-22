# EasyDine Phase 3 performance audit

## Scope and evidence

Static inventory covers all 115 registered `router` API declarations across the eight route modules, plus `/api/health` and the Resend webhook in `server.ts`, for 117 endpoints total. The two middleware-only route declarations (`router.use`) are not endpoints. Live per-endpoint timing, SQL/command counts, Redis counts, query plans and cache hit ratios require reachable Neon and Redis; those measurements were unavailable during this pass. The endpoint table is intentionally explicit about that gap.

User supplied runtime comparisons (not recollected in this pass): dashboard 7,236 → 1,459 ms, 15 → 5 SQL statements, 75 → 12 PostgreSQL commands; `/me` 2,294 → 494 ms, 4 → 1 statement, 20 → 5 commands; refresh approximately 1,500 ms; Redis observed 52–91 ms. No median/p95 accompanies those numbers.

## Registered endpoint inventory

| Method | Endpoint | Module | Allowed role scope | Operation | Runtime timing / DB / Redis evidence | Phase 3 source status |
|---|---|---|---|---|---|
| GET | /api/admin/overview | admin.routes | SUPER_ADMIN | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| PATCH | /api/admin/restaurants/:id/status | admin.routes | SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| PATCH | /api/admin/plans/:planId | admin.routes | SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/admin/tickets/:ticketId/reply | admin.routes | SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| PATCH | /api/admin/users/:userId/status | admin.routes | SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/auth/login | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/auth/email/verify | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/auth/email/verification/resend | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/auth/password/forgot | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/auth/password/reset | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/auth/mfa/setup | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/auth/mfa/confirm | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/auth/mfa/verify | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/auth/register-restaurant | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Optimized; awaiting live verification |
| GET | /api/auth/me | auth.routes | Public or authenticated by route | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/auth/refresh | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/auth/logout | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/auth/logout-all | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/auth/sessions | auth.routes | Public or authenticated by route | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| DELETE | /api/auth/sessions/:sessionId | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| PUT | /api/auth/profile | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Optimized; awaiting live verification |
| PUT | /api/auth/password | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| PUT | /api/auth/preferences | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/auth/invitation/:token | auth.routes | Public or authenticated by route | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/auth/accept-invitation | auth.routes | Public or authenticated by route | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/cashier/overview | cashier.routes | CASHIER, OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/cashier/bills/generate | cashier.routes | CASHIER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/cashier/bills/:billId/split | cashier.routes | CASHIER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/cashier/bills/:billId/discount | cashier.routes | CASHIER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/cashier/bills/:billId/checkout | cashier.routes | CASHIER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/cashier/bills/:billId/reconcile | cashier.routes | CASHIER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/cashier/bills/:billId/pay | cashier.routes | CASHIER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/cashier/bills/:billId/refund | cashier.routes | CASHIER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/games/:slug/hub | games.routes | Customer/public | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/games/:slug/start | games.routes | Customer/public | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/games/:slug/check-answer | games.routes | Customer/public | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/games/:slug/complete | games.routes | Customer/public | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/games/:slug/spin | games.routes | Customer/public | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/games/:slug/redeem | games.routes | Customer/public | Write | Not captured per endpoint | Optimized; awaiting live verification |
| GET | /api/games/:slug/rooms | games.routes | Customer/public | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/games/:slug/rooms | games.routes | Customer/public | Write | Not captured per endpoint | Optimized; awaiting live verification |
| GET | /api/kitchen/queue | kitchen.routes | KITCHEN_STAFF, OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/kitchen/orders/:orderId/accept | kitchen.routes | KITCHEN_STAFF, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/kitchen/orders/:orderId/reject | kitchen.routes | KITCHEN_STAFF, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/kitchen/orders/:orderId/start-prep | kitchen.routes | KITCHEN_STAFF, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/kitchen/items/:itemId/ready | kitchen.routes | KITCHEN_STAFF, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/kitchen/orders/:orderId/ready | kitchen.routes | KITCHEN_STAFF, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/images/upload | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| DELETE | /api/owner/images/:kind/:ownerId | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/owner/notifications | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/owner/notifications/read | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| PUT | /api/owner/operating-status | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/owner/overview | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Optimized; awaiting live verification |
| GET | /api/owner/menu | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/categories | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| PATCH | /api/owner/categories/:categoryId | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/categories/reorder | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| DELETE | /api/owner/categories/:categoryId | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/menu-items | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| PATCH | /api/owner/menu-items/:itemId | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| DELETE | /api/owner/menu-items/:itemId | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| GET | /api/owner/tables | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/tables | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/tables/:tableId/regenerate-pin | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/tables/:tableId/regenerate-qr | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| PATCH | /api/owner/tables/:tableId | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| DELETE | /api/owner/tables/:tableId | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/owner/tables/:tableId/qr | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Optimized; awaiting live verification |
| GET | /api/owner/staff | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/staff-sections | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| DELETE | /api/owner/staff-sections/:sectionId | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/staff | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| PATCH | /api/owner/staff/:staffId | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| DELETE | /api/owner/staff/:staffId | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/staff/invite | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/staff/invitations/:inviteId/resend | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| DELETE | /api/owner/staff/invitations/:inviteId | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/owner/inventory | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/ingredients | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/ingredients/:ingredientId/adjust | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| GET | /api/owner/crm | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/coupons | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/reviews/:reviewId/reply | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| GET | /api/owner/games | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Optimized; awaiting live verification |
| PATCH | /api/owner/games/:gameId | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/games/questions | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/games/rewards | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| PATCH | /api/owner/games/spin-slices/:sliceId | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/owner/games/campaigns | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| PUT | /api/owner/settings | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| GET | /api/owner/subscription | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/owner/subscription/change | owner.routes | OWNER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/owner/reports/csv | owner.routes | OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/public/restaurants | public.routes | Customer/public | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/public/r/:slug/menu | public.routes | Customer/public | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/public/r/:slug/verify-table | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/public/r/:slug/table/:tableNumber | public.routes | Customer/public | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/public/r/:slug/validate-coupon | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/public/r/:slug/orders | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/public/r/:slug/orders/:orderId/cancel | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/public/r/:slug/session/:tableSessionId | public.routes | Customer/public | Read | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/public/r/:slug/service-requests | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/public/r/:slug/bill/receipt-email | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/public/r/:slug/bill/request | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/public/r/:slug/bill/pay | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/public/r/:slug/reviews | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/public/webhooks/razorpay | public.routes | Customer/public | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/waiter/tables | waiter.routes | WAITER, OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/waiter/overview | waiter.routes | WAITER, OWNER, MANAGER, SUPER_ADMIN | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/waiter/orders/:orderId/serve | waiter.routes | WAITER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/waiter/requests/:requestId/accept | waiter.routes | WAITER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/waiter/requests/:requestId/in-progress | waiter.routes | WAITER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/waiter/requests/:requestId/complete | waiter.routes | WAITER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/waiter/requests/:requestId/status | waiter.routes | WAITER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Optimized; awaiting live verification |
| POST | /api/waiter/tables/:tableId/status | waiter.routes | WAITER, OWNER, MANAGER, SUPER_ADMIN | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| GET | /api/health | server | Public | Read | Not captured per endpoint | Reviewed; no further safe source optimization identified |
| POST | /api/webhooks/resend | server | Provider webhook signature | Write | Not captured per endpoint | Reviewed; no further safe source optimization identified |

## Current source-level optimizations

- Dashboard summary reads are consolidated into base, stats, notifications and operational SQL statements, under one short transaction and one signed RLS context. Full dashboard adds coupons and payment data. These are code-level statement counts; live counts were not collected here.
- The summary handler has four SQL statements; the staff authentication query makes five SQL statements for the complete request. The checked-in wrapper predicts 11 PostgreSQL commands (four for standalone auth, seven in the summary transaction), versus 12 observed. The one-command discrepancy is still unexplained and is why command-level instrumentation remains in place.
- `/me` uses a profile-aware authentication query and avoids a follow-up profile query.
- Public QR routes now resolve the active restaurant once per request and reuse that projection in the route handler. This removes duplicate restaurant-by-slug reads for table verification, coupon validation, order placement/cancellation, customer session, service requests, receipt/bill routes, and reviews. The `/menu` and `/table/:tableNumber` routes retain their route-specific combined reads. Live command counts and response equivalence are pending because Neon is unreachable here.
- Existing customer-session token validation and activity timestamp update are now one conditional `UPDATE ... FROM ... RETURNING` statement. It still checks tenant, table session, token hash, revocation, expiration, and active table state in the same statement. Live PostgreSQL/RLS compatibility remains unverified in this environment.
- Refresh now joins session, user and restaurant status in the locked session lookup. Normal rotation removes the separate user read, while retaining the session row lock, status checks, insert and revoke/update in one transaction. The expected successful path drops from four SQL statements to three; this has not been measured against Neon.
- Restaurant signup now performs slug lookup, pending-owner lookup, duplicate-email detection, and plan lookup in one read statement rather than up to four sequential reads. The branch order and verification response behavior are retained. Live RLS and registration regression verification are pending.
- Staff create combines email and optional section validation in one statement; staff create and update use `RETURNING` instead of a follow-up read. Menu category and item create/update also return the written row directly. These changes remove one successful-path database statement from each create/update handler where a prior re-read existed. No before/after live timing is available.
- Waiter service-request state transitions still use a conditional atomic UPDATE with the existing role/assignment predicates. The updated row is now hydrated from tables/users in the same CTE statement, removing a separate post-update read on successful transitions. Live role, tenant and real-time event verification is pending.
- Kitchen queue now aggregates each order's items/station labels in the order query and applies station filtering in SQL, removing the separate item-list query. Kitchen order broadcasts and waiter serve response hydration likewise combine order/table/item reads into one statement each. These paths need live Neon payload, tenant and event regression checks.
- Customer order placement now carries the validated coupon ID through the transaction and uses it directly for the redemption insert, eliminating a redundant coupon lookup after the coupon was already selected and marked used. The coupon update and redemption remain inside the order transaction.
- Cashier bill split/discount flows now return the updated bill from the guarded transactional UPDATE instead of reading it again after commit. Offline cash collection similarly returns the inserted payment and updated bill directly, removing two post-write reads while keeping payment creation and bill settlement atomic.
- Owner table create/update and PIN/QR rotation use write `RETURNING` results rather than post-write reads; table create validates optional floor/waiter assignments in one query. Ingredient creation, staff-section creation and coupon creation return inserted rows directly. Inventory adjustment reads stock and reserved quantity in one locked query and returns the updated ingredient from its atomic update. Restaurant settings load restaurant/settings together and return the transaction's updated rows, removing multiple post-write reads.
- Game routes now reuse one restaurant projection from router middleware instead of querying the slug again in each handler. The game hub's catalogue, wallet history/coupons/achievement/spin data and leaderboard were consolidated from 13 sequential reads to 3 grouped reads executed concurrently. Existing active-restaurant checks are retained for handlers that previously required them. Live query shape, payload and anti-cheat verification remain pending.
- Email verification now consumes the valid one-time token and marks the user verified in one conditional statement; password reset consumes the token, updates the password and revokes sessions in one statement. MFA confirmation batches all ten recovery-code inserts into one statement. Profile update returns the new profile row directly. These retain token predicates, password hashing, session revocation and MFA transaction semantics; live RLS/MFA testing is pending.
- Owner QR retrieval now joins table and restaurant in one read. Staff listing starts its three independent scoped reads concurrently. These reduce one request read round trip and sequential waiting respectively; live role/tenant checks are pending.
- Owner menu loading and table listing now issue their independent scoped reads concurrently. Category reordering replaces one UPDATE per category with one `jsonb_to_recordset` UPDATE inside the same transaction; invalid/foreign IDs remain ignored as before and response ordering still comes from the follow-up ordered read.
- Customer session retrieval now returns orders with nested items, service requests, authorized bill and allowed payment history in one JSON-aggregated database read after session validation. This replaces up to five sequential reads with one; its sole-order-owner RLS/helper predicate is preserved. Live payload parity and query-plan verification are pending.
- Owner inventory, CRM and game-management dashboards now run independent scoped reads concurrently. Category, menu-item, staff-section and staff deletion use guarded `DELETE ... RETURNING` on the success path and retain error-only reads for historical-order/default-section/owner/not-found responses. Review replies return the updated review directly. Logout now combines its session revocation and user context read in one `UPDATE ... FROM users ... RETURNING` statement.
- Per-request telemetry records SQL durations, transaction/context time, pool counters at checkout, auth time, Redis command count and Redis duration. Stage times can overlap (authentication includes its database work).

## Source-level completion and verification limits

- Endpoint inventory: 117 of 117 registered endpoints received source-level review. Status counts: 68 source-optimized and awaiting live verification; 49 reviewed with no further safe source optimization identified. Zero endpoints remain pending source review or an identified unjustifiably incomplete optimization. These counts describe source review only; no endpoint is live-verified here.
- “No further safe source optimization identified” means the current path already uses the appropriate atomic/guarded operation, parallelizes independent reads where safe, has a necessary validation or locking dependency, or needs infrastructure/data evidence before changing its SQL. It does not mean the endpoint has passed runtime benchmarks.
- Expected reductions are limited to code paths with a concrete statement removed: owner category reorder changes N category UPDATE statements to one UPDATE (plus its existing ordered read); customer session snapshot changes up to five reads after session validation to one aggregate read; game hub data fetch changes 13 sequential reads to three grouped reads; MFA recovery inserts change ten INSERT statements to one; signup preflight changes up to four serial reads to one; successful email verification and password reset combine their token/user mutations; successful staff invitation, staff/menu/category/item writes and multiple bill/table/inventory writes return their result instead of issuing a post-write read; kitchen and waiter response hydration and customer coupon redemption remove redundant reads. These are source-derived expected statement reductions, not measured PostgreSQL round trips or latency results. In particular, command counts also include RLS/transaction setup and have not been re-measured live.
- A safe provider-call redesign was not made for Razorpay checkout: provider order creation currently occurs while the bill/table-session consistency transaction is held. Moving it outside needs a durable idempotent attempt state and retry/reconciliation proof; speculative changes could permit duplicate charges or race with bill changes. Subscription checkout has a similar provider/order persistence sequence. These flows are explicitly live and failure-path verification blockers, not silently counted as proven optimizations.
- Other reviewed no-change decisions: admin log sources are fetched concurrently and merged in memory; admin paged restaurant results bound row payload and use deterministic offset ordering; waiter table release must lock and validate unresolved operational work before closing sessions; cashier reconciliation/refund verify provider state outside settlement transactions and then conditionally mutate locked records; MFA confirmation and verification retain sequential cryptographic and one-time-use checks; invitation resend retains a locked invitation, cooldown check, token rotation and transactional email outbox write; public menu/table/session routes retain restaurant, availability and session-state predicates. Index, pagination-cursor, cache or query-plan changes were not inferred without production-like data and EXPLAIN evidence.
- Last complete regression-suite result from the prior run: 15 files passed, 1 skipped, 3 database-dependent suites failed before tests started because Neon DNS returned ENOTFOUND; 71 passed and 39 skipped. The deferred `user_mfa` setup failure is documented as a missing signed per-user fixture context, not an RLS policy defect; tests were updated to set that context and were not removed or weakened. The vegetarian-only expectation remains obsolete and unresolved: restaurant-specific dietary configuration and meaningful vegetarian/non-vegetarian test coverage must be fixed before deployment.
- Redis connectivity and live cache hit/miss rates could not be verified. No live endpoint median/p95, SQL execution timings, transaction-control timing breakdown, pool-cold/warm comparison, Redis timing comparison, concurrent tenant test, or EXPLAIN ANALYZE was collected in this pass. No index migration was added and no production data was touched.
- Test initialization instrumentation records connection/schema/migration/fixture/MFA/cleanup intervals where execution reaches those phases. The previously observed Neon DNS errors occur before migrations and fixture creation, so those timings remain unavailable. Local transaction tests cover rollback, release and request-context separation but do not replace Neon RLS checks.
- Current additional source changes: owner subscription page starts its independent plan, restaurant subscription and subscription history reads concurrently (same response fields and tenant-scoped queries; no statement-count reduction). Staff invitation creation now returns the inserted invitation within the existing transaction, removing its successful-path post-commit SELECT while retaining transactional email-outbox insertion.
- Verification on this source snapshot: `npm run lint` passed (`tsc --noEmit`); `npm run build` passed; focused tests passed (4 files, 15 tests): `tests/database-transaction.test.ts`, `tests/notification-history.test.ts`, `tests/api-refresh.test.ts`, and `tests/redis-cache.test.ts`; `git diff --check` passed (only Git line-ending conversion warnings). These checks do not execute the changed SQL against Neon.

### Production blockers

Phase 3 is not production-ready. Resolve the following before deployment: reachable isolated Neon and Redis test configuration; successful workflow, API security, lifecycle/billing, live RLS/MFA and rollback/cleanup suites; corrected restaurant-specific dietary implementation and tests; representative endpoint benchmarks with median/p95 and SQL/command/Redis counters; live query plans and index review; and validation of checkout/payment/reconciliation/refund and tenant isolation under concurrency. Do not treat a source-level review status as a live verification result.
## Local connectivity diagnostics (PowerShell)

Run from the repository root. This prints only configured variable names, URI schemes, and DNS outcome codes; it does not print credentials or hostnames:

```powershell
node --input-type=module -e "import dotenv from 'dotenv'; import { lookup } from 'node:dns/promises'; dotenv.config({ quiet: true }); for (const k of ['DATABASE_URL','TEST_DATABASE_URL','TEST_APP_DATABASE_URL','REDIS_URL']) { const raw=process.env[k]; if (!raw) { console.log(k + ': unset'); continue; } let u; try { u=new URL(raw); } catch { console.log(k + ': configured, URL parse failed'); continue; } try { await lookup(u.hostname); console.log(k + ': scheme=' + u.protocol + ' DNS=ok'); } catch (e) { console.log(k + ': scheme=' + u.protocol + ' DNS=failed code=' + e.code); } }"
```

If DNS resolves locally, run the blocked integration suites individually, then the full regression suite and static checks: `npx vitest run tests/workflows.test.ts --reporter=verbose`; `npx vitest run tests/task10-api-security.test.ts --reporter=verbose`; `npx vitest run tests/task10-lifecycle-billing.test.ts --reporter=verbose`; `npm test`; `npm run lint`; `npm run build`; `git diff --check`. Preserve complete outputs and distinguish setup failures from test failures. For live API measurements, start the server in one PowerShell window with `npm run dev`, then in another replay equivalent authenticated requests for at least 30 warm samples per endpoint and retain the emitted `api.timing` logs. Include `/api/owner/overview?view=summary`, `/api/auth/me`, `/api/auth/refresh`, customer menu/table verification/order placement, and bill/payment flows. Do not paste `.env`, request cookies, JWTs, refresh tokens, or payment credentials. Share only redacted timing lines and test summaries.
## Phase 6 verification addendum

The current Phase 6 process has no `DATABASE_URL`, `TEST_DATABASE_URL`, `TEST_APP_DATABASE_URL`, `MIGRATION_DATABASE_URL`, or `REDIS_URL` configured. The historical Neon `user_mfa` fixture/RLS failure and restricted migration-role cleanup issue could not be reproduced or marked resolved. The workflow fixture now uses an idempotent `ON CONFLICT (user_id) DO UPDATE` while retaining its signed per-user context, and the old platform-enforcement integration assertion now covers mixed-menu support; both still need live isolated execution. Phase 6's non-live regression run passed 17 files and 80 tests, excluding the three Neon-dependent suites and Redis live suite. See `PERFORMANCE_PHASE6_AUDIT.md`. This addendum does not claim live endpoint verification.

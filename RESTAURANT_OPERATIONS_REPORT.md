# EasyDine Task 8 Restaurant Operations Report

## Executive summary

EasyDine now enforces the order, inventory, billing, and table boundaries that matter during service. Kitchen and waiter updates can no longer reopen terminal orders. Two guests competing for the last mapped ingredient cannot both reserve it. A table reset checks for unresolved fulfillment, bills, incoming payments, and service requests before closing sessions and revoking customer access. Restaurants can stop taking new orders while existing orders and bills continue through service.

Migration 014 was exercised in a fresh local PostgreSQL database. The main database and the disposable Neon branch were outside the test runs. Razorpay provider requests used fixtures, and existing email delivery stayed in test mode.

## Focused assessment

| Area | Before Task 8 | Task 8 result |
| --- | --- | --- |
| Registration, onboarding and settings | Existing vegetarian registration, settings, image uploads and resumable onboarding. No structured timezone or operating schedule. | Completion requires a name, address, phone and vegetarian confirmation. Order acceptance requires completed setup and an active restaurant. Operations controls provide timezone, scheduled hours and manual state. |
| Staff and role permissions | Existing invitations, owner/manager permissions and distinct kitchen/waiter/cashier APIs. Some mutations only checked tenant membership. | Existing authentication remains. Relevant kitchen, waiter, and cashier mutations use explicit state guards. Waiter claims prefer an active assigned waiter. |
| Tables and QR | Existing unique QR and PIN flow with customer-session isolation. Reset and deletion were unsafe when work remained. | Table resets check open work and financial state, and revoke previous sessions. Table deletion now deactivates a resolved table and preserves history. PIN checks stay on the rate-limited verification path. |
| Menu and cart | Categories, variants, add-ons, images and multilingual cart already worked. Order validation silently ignored unknown variants/add-ons. | Orders validate current availability, category eligibility, vegetarian policy, variants, unique add-ons and authoritative PostgreSQL prices. The catalog omits manually unavailable and ineligible items. Recipe availability is checked when ordering. |
| Orders, tickets and serving | Order creation already stored items and kitchen tickets for assigned stations. Lifecycle mutations were disconnected from prior state. | Order submissions reuse browser attempt IDs across uncertain results. Unassigned items receive a general ticket. Kitchen transitions and ticket changes share a transaction. Waiters may mark a fully ready order served. |
| Waiter help | Service events and acceptance existed. Alternate endpoints could overwrite request state. | One live request of a given type per guest. Claims and progress use atomic predecessor and recipient guards. |
| Inventory | Recipe stock was deducted at settlement. No last-stock reservation. Legacy deductions could record more than they removed. | Mapped ingredients reserve on order placement and consume once at settlement. Eligible cancellation releases reservations. Manual reductions cannot undercut reserved stock. The ledger records actual deductions. |
| Billing and settlement | Separate cashier and customer bill creation paths could race. Rounding placed all residual paise in the final split. | Shared locked bill creation, minor-unit splits, guards on adjustments once payment starts, and serialized online checkout. |
| Payments and receipts | Cash collection, Test Mode Razorpay, PDF and optional email receipts already existed. Refund handling needed stronger duplicate and amount controls. | Cash requests remain pending until cashier collection. Payment settlement preserves preparation state. Refund claims block competing calls and ambiguous outcomes require review. PDF and verified paid email receipt paths remain. |
| Analytics and real time | Owner charts, payment summaries, Redis-backed Socket.IO and Task 7 notifications already existed. | Owner net collection figures use verified payment times where present and the configured timezone. Existing event paths publish after commits and reconcile via server state. |

## Implemented and locally verified

### Opening, closing and onboarding

Owners and managers use the existing overview to set Open, Closed, Temporarily unavailable, Finish existing orders, or Follow weekly schedule. Weekly slots use IANA timezones and can run overnight. Manual changes are audited. Closing affects the new-order gate and keeps kitchen, service, and bill actions available. Existing restaurants start with Open and Asia/Kolkata, with their existing active and onboarding checks still applied. The older text opening-hours field stays available for display. Customers receive an English, Gujarati, or Hindi message when the QR response reports a closed restaurant.

### Order and kitchen state model

The normal sequence is PENDING → ACCEPTED → PREPARING → PARTIALLY_READY or READY → SERVED. Settlement completes served orders. A bill paid before service does not mark pending food prepared or served. Kitchen rejection is allowed before preparation, subject to billing state. A customer can cancel only their own pending order before billing begins, and cancellation releases held ingredients. Terminal orders cannot reenter preparation through these actions. Kitchen tickets reference persisted order items, including quantities, variants, add-ons and instructions. All ticket status and order history updates share the order transition transaction.

KOT creation retains existing ticket identifiers. Existing operational rooms, queue reload on reconnect, notification deduplication and sounds remain. Partial item readiness is supported. The waiter screen shows serving confirmation only for fully ready orders.

### Table sessions, help and workflow automation

QR reads recheck the table under the same advisory lock used for order placement, billing and reset. A previously occupied table with no active session needs an authorized reset before accepting new guests. On reset, unresolved kitchen work, unpaid bills, pending collections, and unresolved help requests block closure. Paid orders still need fulfillment before reset. Successful reset closes the relevant session, revokes guest access, and retains history. Reopening a deactivated table requires the same guard.

Waiter help requests deduplicate while a request of the same type remains live for the same customer. The database claims against the actual predecessor and assignee. Active named waiters have priority. Manager oversight and fallback for unassigned/inactive waiters remain within existing roles. Settling a bill through cashier collection or the verified customer checkout path closes the associated BILL service requests. Customer-specific Socket.IO updates retain their recipient scope.

### Inventory lifecycle

Recipe-backed items reserve the quantities calculated from their mapped units. Ingredient rows lock in a deterministic order before checking competing reservations, so a concurrent customer cannot oversell the last ingredient. Reservation quantities are stored at placement and survive later recipe edits. Orders without recipes reserve nothing. Rejection and eligible cancellation release the reservation. Settlement consumes the snapshot once through the existing settlement deduction path.

Legacy orders without a reservation use their recorded menu item and the existing recipe mapping. A stock discrepancy clamps the legacy deduction to actual free stock and records what moved. New automatic low-stock and out-of-stock alerts are persisted for owners and managers on threshold crossings when the existing preferences allow them. Refunds do not restore ingredients. No ingredient classifier, automatic unit conversion, or invented add-on recipe mapping was used.

### Billing, settlement, refunds and receipts

Customer, cashier and eligible Help bill requests reuse the same transaction-scoped bill creation path. Once a bill is created, the dining session stops receiving additional orders. Existing stored order lines, GST, discounts and service charges initialize the bill. Split parts preserve total paise and cannot go negative due to allocation. Financial edits are blocked after payment begins. Partial cash collection remains supported through existing cashier settlement. Pending customer collection requests are closed after the bill is fully settled.

Online checkout locks the bill while initializing or reusing the pending Test Mode order. A pending online attempt prevents competing offline collection, and an already pending offline collection prevents starting an online checkout. The existing signature and captured-amount checks remain in force. Mocked provider coverage includes concurrent checkout, local offline conflict, and verified payment without premature fulfillment.

Refunds reject amounts over the remaining balance. A single claim prevents parallel provider calls, and requested refunds record an audit reason. A provider result must confirm the amount, original payment and processed status to advance the API’s financial state. Unknown or asynchronous outcomes require reconciliation. The webhook’s cumulative refund update does not treat an individual event amount as the total refunded. Lazy client PDFs and authorized email receipts remain available for eligible settled bills.

### Reports and data scope

Owner collection summaries distinguish gross collected, confirmed refunds, and net collected. Collection timing uses verified timestamps for new payments when available and the original creation timestamp as a fallback. Date windows are evaluated in the restaurant timezone. A historic timestamp without an offset uses the database timezone for interpretation. The legacy cumulative refund amount is attributed to its latest recorded refund time for period net reporting. That approximation can shift period totals after multiple partial refunds. Lifetime totals use the verified cumulative balance.

No new analytics or frontend dependency was installed. Existing tenant RLS, customer isolation, Cloudinary, Redis adapters and caches, games, email outbox, and payment test-mode restrictions remain in place. The additional reservation table uses signed tenant RLS and composite foreign keys.

## Verification

### Database and workflow checks

Migration 014 and all earlier migrations ran against a new disposable local PostgreSQL 19 database. The suite exercised registration and onboarding, staff roles, QR and PIN access, order and customer isolation, kitchen and waiter transitions, inventory, GST and split billing, cash settlement, game regressions and paid receipt authorization.

The new operational scenario used a seeded restaurant and a fresh table. It verified two separate guests competing for the last mapped ingredient, concurrent kitchen acceptance, fulfillment after closing, concurrent bill generation, validated cash collection, receipt queuing, safe reset, and denial of access to the old session afterward. A separate restricted-role check verified reservation visibility with signed tenant context, including rejection of missing or unrelated tenant context. Another test used stubbed Razorpay responses for concurrent checkout and refund claims. Existing registration and onboarding tests exercise fresh account setup separately from that seeded restaurant scenario.

The initial local attempt exposed a process lifetime issue, followed by a pgcrypto fixture setup issue. Starting and stopping the isolated cluster in one invocation and installing pgcrypto in public resolved those. A subsequent suite exposed five mismatches between the old fixtures and the new behavior around waiter assignment, post-bill ordering, onboarding fields, and response codes. The fixtures and compatible API behavior were updated before rerunning.

### Browser smoke check

A mocked production QR route ran in headless Chrome at 390 × 844. The English closed message and Hindi translation rendered, a newly opened route restored normal menu/cart behavior, and there were no browser exceptions. Startup made two fixture API requests and loaded seven JavaScript resources. Staff workspaces, operating controls, games, charts and PDF generation did not load with the QR route.

### Performance comparison

| Measure | Task 7 | Task 8 |
| --- | ---: | ---: |
| Lazy customer chunk, Vite gzip estimate | 14.09 kB | 14.71 kB |
| Main entry, Vite gzip estimate | 82.75 kB | 82.76 kB |
| QR startup requests observed in the mock | 2 | 2 |
| QR initial JavaScript resources | 7 | 7 |
| Encoded startup JavaScript, response bodies only | 110,032 B | 110,670 B |

Operating controls are loaded with staff pages. Recipe reads and stock checks run at order placement and settlement rather than during menu startup. No new LCP or live performance measurement was made.

### Build, tests and audit

- TypeScript and npm run lint passed.
- The production build passed without warnings.
- npm audit reported zero vulnerabilities.
- The final run passed 73 tests across 13 files, including 19 local PostgreSQL workflow tests. It covered state transitions, overnight hours, exact splits, stock reservation precision, prior email and security behavior, and the operational scenarios above. Zero tests failed in that run.
- Live Neon, Razorpay provider, Resend email, and live cross-instance Redis verification were outside these runs. No payment, refund, email, or migration was sent to a real service by the tests.

## Migration and configuration

Migration 014 adds constrained operating settings, reservations with tenant-specific references and an active-reservation index, an order reservation marker, and a verified payment timestamp. Migrations 012, 013 and 014 remain unapplied to Neon. Local disposable migration execution verified the SQL, not the target Neon role grants or deployment sequence. Pending Neon verification still requires approved isolated setup and restricted-role credentials, pgcrypto availability, and the established schema grants.

Review each restaurant’s timezone and configure weekly slots before choosing scheduled operations. Existing free-text opening hours are retained without being interpreted as machine-readable schedules. SUBSCRIPTION_PAYMENT_ENABLED remains false and live Razorpay remains disabled.

## Remaining decisions and verification

- Decide how a restaurant may reopen an unpaid billed session for additional items. The current cutoff preserves the original bill. Additional orders before billing receive new tickets in the existing session.
- Define partial serving and policy-approved cancellation after preparation, including staff approval and waste logging. The current rule permits pre-acceptance customer cancellation and pre-preparation staff rejection. No consumed stock is automatically restored.
- Confirm recipe mappings, including optional variant and add-on substitutions, before enabling broader availability predictions. The customer catalog does not imply live availability for every recipe and final order validation remains authoritative.
- Reconcile ambiguous or pending refunds with the provider before retrying. Cash refunds, staff override of unresolved sessions, and provider-driven expiration or recovery of abandoned online attempts require a defined and audited workflow. Signed Razorpay webhook reconciliation under the restricted Neon role remains unverified.
- Decide which additional analytics to expose for waiter response time, table turnover, and detailed refund histories. Existing reports keep their layout. A per-refund ledger would improve historical period attribution.
- Rehearse the single continuous new-restaurant scenario with approved Neon credentials and authorized Test Mode provider callbacks. Local tests established component workflows and one operations scenario, with mocked providers and seeded fixtures.

## Files and dependencies

- Data and business rules — server/db/postgres/migrations/014_restaurant_operations.sql, server/lib/operations.ts, server/services/order-inventory.ts, server/services/session-billing.ts, and server/services/table-operations.ts.
- Operations routes — public, owner, kitchen, waiter, and cashier route files, plus the existing Razorpay service timeout.
- Existing screens — CustomerApp, OwnerDashboard, ManagerDashboard, WaiterWorkspace, and the new staff-only OperatingControls component.
- Tests — tests/operations.test.ts and tests/workflows.test.ts.
- No dependencies were added or removed for Task 8.

## Task 8 status

Core operating, order, inventory, billing, and closure changes passed local PostgreSQL and browser verification as described above. Live Neon migration and provider integration remain pending. The application has not been deployed.

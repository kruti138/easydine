# Table release investigation

## Implemented behavior

1. The waiter's floor query returns a visit identifier and display fields. A table can be checked without a food order. Staff input includes visitId. The backend keeps the existing waiter, manager, owner and super-admin role gate and tenant resolution. An unknown table returns 404. A stale visit or invalid state returns 409. A repeat request for an available table with no open visit succeeds without repeating the audit or event.
2. The transaction takes the existing restaurant/table advisory lock and a tenant-filtered row lock. It counts active orders, unbilled visits, unpaid and partial bills, pending verifications, pending collections and open service requests. Counts can overlap. All ACTIVE and EXPIRED unclosed sessions are checked so financial obligations cannot disappear when QR access expires. CLOSED history is excluded. A pending provider order is never inferred to be cancelled from its age.
3. The floor update, session closure, token revocations and audit commit together. Closing targets customer sessions belonging to the visits updated by that statement. No historical order, payment, invoice, GST amount, QR token or configured PIN is deleted or replaced. QR admission and customer session issuance now share the same lock. An old authenticated session cannot add orders to a closed visit.
4. Cash and online settlement keep the table unavailable for new guests. If service remains active the table stays BILL_REQUESTED until service completes. After service the floor moves to CLEANING. A signed capture resolves only the matching REQUEST_BILL. Webhook deduplication and processing commit together so a failed reconciliation can retry. No background repair was performed.
5. WaiterWorkspace uses per-table click guards, loading state, safe errors and a refresh on conflict. The API retains structured details. Session changes use restaurant-specific staff rooms after commit. Revoked customers receive session:closed in their own rooms. A forbidden session refresh also clears the client. Waiters coalesce floor changes into a floor-only GET. Owner, manager and cashier listeners refresh relevant views. Kitchen tickets are not changed by release.
6. No Redis key stores live floor state. Invalidating catalog data would add work without changing the authoritative floor. Menu invalidation on catalog changes remains in place. The Redis adapter is used when configured. If rate limiting fails closed, release is not authorized to bypass it.

For example, a real unpaid bill returns HTTP 409 with success=false, code=TABLE_HAS_UNRESOLVED_ITEMS, error="Settle the unpaid bill." and details.unpaidBills=1. The API never returns tenant-wide order records to explain a denial.

## Verification and remaining limitations

See TABLE_LIFECYCLE_TEST_REPORT.md for the 95 passing full-suite checks, additional benchmarks and Chrome fixtures. Existing legacy clients omitting visitId cannot detect a delayed click on an otherwise empty new visit. Deploy the frontend and backend together. A permanent authorized QR can still open a fresh visit after release. No live gateway reconciliation or staff action was performed. The two observed blockers require legitimate resolution before a release can succeed.

## Files, database and rollback

Waiter, cashier, owner and public routes, table-operations, session-billing, authentication audit, socket service and the API/dashboard clients are listed in PERFORMANCE_OPTIMIZATION_REPORT.md. The database changes are lookup indexes and the signed payment-tenant function. No lifecycle enum or historical row migration. Roll back the client and server together using the prior artifact. Allow in-flight transactions to finish and retain committed audit and billing history. See DATABASE_OPTIMIZATION_REPORT.md for additive database rollback.

## Findings recorded before changes

WaiterWorkspace.updateTableStatus posted AVAILABLE without a catch. api.ts threw on 409. waiter.routes.ts performed a tenant lookup, acquired the transaction advisory lock and collapsed every validation failure into "The table has unresolved orders, payments or service requests, or its state cannot be changed". The original helper already excluded CLOSED visits and cancelled/rejected orders. Redis was outside this decision.

Reproduction on PostgreSQL 17 with the seeded waiter and T08 returned 409 for bill_seed_01 (UNPAID, SERVED order). A read-only inspection of the configured database found two CLEANING cases. No table ID accompanied the reported stack, so attribution to one of these is uncertain.

* EXPIRED visit with COMPLETED order, PAID bill, verified Razorpay payment, a legacy PENDING_COLLECTION and a PENDING_ONLINE checkout with a **different provider order**. Its capture status needs provider reconciliation. Elapsed time or another payment cannot prove it safe to ignore.
* ACTIVE visit with a PAID UPI bill and a PENDING kitchen order. Billing sums all non-rejected, non-cancelled orders. Settlement changed the floor to CLEANING while only SERVED orders became COMPLETED. The waiter was prompted to release before fulfilment. The kitchen must process the order and the waiter must serve it.

Neither had open service requests. Additionally the webhook omitted REQUEST_BILL completion performed by other settlement paths. The waiter could only release CLEANING, had no payment listener and received no release event. The previous close ran before the conditional table update, so a failed state transition could commit revoked access. There was no stale-visit guard or release audit. No live records were modified.

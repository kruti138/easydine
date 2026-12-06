# EasyDine Task 7 Email and Notification Report

## Executive summary

EasyDine now uses the official Resend SDK and the existing PostgreSQL outbox for account emails, staff invitations, onboarding, and optional paid receipts. The worker claims jobs atomically and sends outside the initiating request. A signed webhook can reconcile provider delivery outcomes and suppress repeatedly rejected addresses. The existing notifications table and Redis-backed Socket.IO adapter support scoped alerts, and the owner’s existing panel now has per-user read state and history paging.

The implementation passed TypeScript, the production build, dependency audit, and 50 focused tests. Live verification remains pending. The disposable PostgreSQL environment lacks the restricted application credential, and a live Resend signing secret is absent. No outbound email or deployment was initiated during this task.

## Existing implementation and gaps addressed

- Task 2 already had a single email service, verification and recovery tokens, invitation emails, password and MFA notices, and migration 010. Those paths wrote to the outbox and attempted delivery synchronously. The claim update did not change status before delivery, and retries depended on startup or later requests.
- Existing operational routes stored alerts in the notifications table and emitted order, service, and bill events through Socket.IO. The notification service ignored explicit user targeting when broadcasting and still tried a legacy table room. The owner panel had a fixed unscoped list and no per-user read state.
- Billing already generated PDFs in the browser and tracked settlement in PostgreSQL. There was no optional email receipt. The cashier’s customer event could contain another guest’s payment data from the same table, even though the receiving browser only needed to refresh its authorized state.

## Implemented and verified locally

### Email service and templates

- Provider calls use Resend 6.41.0 on the server. The worker supplies a bounded request timeout and a stable job ID as the provider idempotency key. The configured sender remains EasyDine on nirvaantech.in.
- Recipient addresses are validated and normalized. Subjects strip control characters. Templates produce escaped, responsive HTML and plain text, with the EasyDine wordmark, existing orange styling, and the Nirvaan Tech website. Trusted action URLs come from APP_URL. Existing verification and invitation links appear in plain text for compatibility.
- Categories distinguish security, invitations, onboarding, receipts, and account notices. Failure diagnostics contain status codes, job IDs, and operation names. The worker does not log recipients, provider message bodies or tokens.
- Tests cover HTML and header injection, normalization, action-origin validation, duplicate inserts, Unicode template content and Hindi receipt content, stable provider idempotency, retry scheduling, permanent failures, exhaustion, suppression, and worker shutdown. Gujarati receipt strings are present in the same template path.

### Worker and outbox

- Migration 013 extends the existing outbox. PENDING jobs are claimed with an atomic SQL statement using FOR UPDATE SKIP LOCKED. PROCESSING records have 90-second leases with unique ownership tokens. Completion and retry writes require the claimed token.
- The worker handles up to eight serial jobs per cycle, then waits 15 seconds before polling again. Shutdown stops scheduling and drains the in-progress work. Expired leases are recoverable. Jobs use their configured attempt limit, three by default, and exponential backoff with up to 25% jitter.
- Successful provider acceptance records the Resend message ID and SENT state. The webhook advances delivery status separately. Accepted jobs are not treated as delivered until receipt of a verified delivery event. Terminal failures remain visible to operators. Pending payloads are scrubbed when accepted, cancelled, or moved to terminal failure. Deduplication keys and provider metadata remain available for reconciliation.
- A job cannot retry beyond 23 hours after the first attempt. This stays inside Resend’s documented 24-hour idempotency window. External delivery remains subject to provider behavior and ambiguous network failures. [Resend idempotency documentation](https://resend.com/changelog/idempotency-keys)

### Signed webhooks, bounce and complaint handling

- The SDK verifies the original request bytes, signing secret and Svix headers. The callback is inactive without RESEND_WEBHOOK_SECRET. Signed event IDs are recorded atomically with updates. Timestamp checks reject stale signatures, and status ordering rejects stale state and delayed regressions after delivery.
- The installed SDK defines email.sent, email.delivered, email.delivery_delayed, email.bounced, email.complained, email.failed, and email.suppressed. Permanent bounce, complaint, and provider suppression events add a locally hashed recipient suppression. Temporary bounces do not create a permanent local suppression. Provider rejection and rate-limit responses follow the worker’s permanent or retry rules.
- Tests exercised real SDK signature verification with locally signed fixtures, including invalid and stale signatures, duplicate delivery, and permanent-bounce suppression. An event that arrives before its provider ID is recorded receives a retryable response. A dedicated EasyDine webhook avoids unrelated account traffic. [Resend raw-body verification](https://resend.com/changelog/managing-webhooks-via-api)

### Notification and receipt tests

- Tests exercised restaurant and authenticated-recipient filtering, per-user mark-read and mark-all commands, pagination, duplicate event handling, exact user/customer rooms, and removal of internal payload fields from notification broadcasts.
- Mocked receipt API tests covered current session ownership, denial for shared bills, verified paid state, matching payment totals, the restaurant’s email receipt preference, Hindi rendering, canonical GST totals, and one queued email per bill. No live Resend or Razorpay call was made.

## Implemented, pending live verification

### Authentication, onboarding, and staff invitations

- Account verification and password reset jobs are enqueued in the same transaction as issuance of their hashed, expiring token. Existing request limits, single-use redemption, password reset behavior, MFA, and session revocation rules remain in place. Resend and forgotten-password responses continue to use generic copy.
- An owner welcome and registration confirmation goes to the verified owner and describes the existing owner dashboard, menu management, QR tables, staff, kitchen, waiter, and billing features. Onboarding completion queues a separate confirmation. An existing Super Admin suspension or activation action can queue a status email to a verified owner.
- MFA enrollment, password reset and password changes retain their existing alerts. Successful recovery-code use and explicit session revocation now queue notices. Email change, MFA deactivation, and suspicious-login alerts require a corresponding verified application event. No new account recovery or approval workflow was added.
- New staff invitations reject concurrent duplicates for the same restaurant and email. Creation and outbox insertion share a transaction. A 15-minute resend cooldown applies to active invitations and resend rotates the token without extending its expiry. Revoking the invitation cancels pending email and still invalidates any link already sent or in flight. Owner and manager receive an in-app acceptance alert. Invitations contain the restaurant, role, acceptance instructions, and expiry.

### Customer, kitchen, waiter, and cashier notifications

- QR customers still use the existing authorized order, service, and billing events. Their checkout requires no email address. Customer billing events now act as refresh signals rather than carrying raw billing or payment rows.
- Kitchen events retain existing rooms, sounds, and reconnect recovery. Persisted new-order and kitchen status alerts use stable references to prevent duplicate rows where available. Waiter help requests and cashier bill requests emit to their relevant operational roles. Existing atomic waiter acceptance and customer-session-specific service updates remain in place.
- Cashier bill requests, split changes, collections, verified Razorpay settlements, and refund activity are surfaced through existing billing events and in-app alerts. Payment collection requests use pending copy. The refund alert distinguishes a provider report of processed from a submission. Checkout calculations, provider signature checks, and settlement transactions retain their existing logic.
- The optional receipt form appears after a paid bill. Its labeled field and receipt language follow English, Gujarati, and Hindi preferences. The endpoint verifies the active customer session, sole bill ownership, a fully paid bill, and matching staff-confirmed or provider-verified settled amounts. It rejects refunded amounts and queues mail without rendering a PDF or sending during checkout. The receipt uses stored line prices and bill amounts, including subtotal, discount, GST, service charge, tip, payment method, time, and available restaurant contact details.

### Owner, manager and Super Admin

- The owner’s existing overview alert panel supports unread totals, individual and bulk read marking, timestamps, and paged history. Fresh notifications refresh the alert data. Manager notices reuse the existing toast. Manual inventory adjustments crossing the low-stock threshold can alert owners and managers. The restaurant in-app and inventory preferences govern these optional stock alerts.
- The paid receipt setting lives in the existing restaurant preference document and is enforced server-side. The supplied preferences do not disable security mail or essential real-time workflows.
- Super Admin’s existing Logs tab includes registration/security event categories and terminal email failures, with job categories rather than recipient addresses or email bodies. Existing support records and account-status audit events stay in their existing workflows.
- Socket joins for generic notifications now distinguish exact roles, authenticated users, and tenant-wide staff alerts. Customer targeting uses the already-authorized session rooms. Persistent owner history is scoped by tenant and recipient, with read markers tied to the authenticated user under signed PostgreSQL RLS.

### Migration and operational security

Migration 013 adds lease, provider ID, delivery and reference fields to migration 010’s outbox, plus webhook event deduplication, recipient suppression, and per-user notification read markers. The reads table uses tenant-specific foreign keys, RLS, and history indexes. Existing queued legacy mail receives a bounded expiration. Existing records and previous migrations remain in place.

Migrations 012 and 013 are **unapplied and unverified**. Read authorization and scope were tested with mocks. Real RLS enforcement, concurrent worker claims, and case-by-case checkout workflows require the authorized isolated database. Fiscal rules, subscriptions, payment mode, and production credentials were left unchanged.

## Skipped or remaining

- The isolated restricted application credential is absent. SECURITY_PENDING.md records the earlier disposable setup credential rejection. Main PostgreSQL was outside testing. Registration, token redemption, invitation acceptance, receipt settlement, notification joins, cross-instance Redis delivery, and migration rehearsal need the working restricted test role.
- Live provider delivery and callback reconciliation were outside verification. The configured account already had basic delivery verification. No additional live test recipient or permission was requested.
- Daily business summaries are deferred. The existing application has no configured restaurant timezone or daily summary scheduling preference. System-level failures remain in existing application logging, with email job failures visible in the admin Logs view. Low-stock notices cover manual threshold transitions. A durable alert for every automatic inventory change, historical refund notices, and restaurant support response workflows are outside the current implementation.
- Delivery records retain recipient metadata for reconciliation. Content and action URLs are scrubbed automatically on terminal outcomes. A retention window for recipient metadata and a reviewed suppression-removal process still require an operational decision. Suppressed contacts can use the supported address-correction path appropriate to their workflow.
- The owner panel’s realtime updates, and optional receipt form in actual mobile email clients, still need browser and provider-side visual verification. No new real business timing, server memory, or load-testing result is claimed.

## Required manual configuration

| Setting | Purpose |
| --- | --- |
| APP_URL | Trusted application origin for links. |
| RESEND_API_KEY | Existing server-only delivery credential. |
| EMAIL_FROM | Existing verified EasyDine sender on nirvaantech.in. |
| RESEND_WEBHOOK_SECRET | Separate signing secret for POST /api/webhooks/resend. The example file contains a blank placeholder. |
| TEST_DATABASE_URL and TEST_APP_DATABASE_URL | Dedicated setup and restricted-role connections to the same disposable test database for migration and live workflow tests. |

Configure the callback in Resend with the implemented event types after rehearsing migration 013 in isolation. Keep the callback signing secret separate from the API key. No public tunnel was opened.

## Performance and usage

The entry’s Vite gzip estimate changed from 82.74 to 82.75 kB. The lazy customer chunk changed from 13.67 to 14.09 kB gzip, an increase of approximately 0.42 kB. The seven initial QR files total approximately 110 kB of encoded bodies from current production output. Body sizes exclude transfer headers. A static scan found no Resend API code or webhook signature handling in the browser bundles. QR startup gained no staff or email initialization request. Paid receipt submission adds one request only after the guest selects it.

For planning, a restaurant with 100 paid bills per day and a 10% receipt opt-in would queue about 10 receipt emails per day, plus actual security, invitation, and onboarding messages. A new owner who registers, verifies, and completes setup can receive verification, welcome, onboarding completion, and applicable security enrollment notices. Provider retries reuse a deduplication key rather than assuming an additional email. These are examples, independent of current provider pricing and quotas.

## Verification results

- TypeScript validation and npm run lint passed.
- npm run build passed without warnings. Task 7 was built with the npm-lockfile Vite version, 8.4.0. Task 6 reported its local build with 8.4.1.
- Focused Vitest passed 50 tests in 11 files, including 19 new tests. Failed tests in the final focused run were zero.
- Full npm audit reported zero vulnerabilities with the Resend SDK installed.
- Skipped suites include the PostgreSQL workflow suite and opt-in live Redis checks. Live email delivery, callback delivery, and database-backed workflow tests remain outstanding.

## Files and dependencies

- Server and schema — server.ts, migration 013, server/services/email.ts, email-template.ts, notification.ts, socket.ts, and server/routes/resend-webhook.ts.
- Workflows — auth, admin, owner, public, cashier, kitchen, and waiter route files.
- Client — CustomerApp, OwnerDashboard, ManagerDashboard, SuperAdminDashboard, and StaffManagementPanel.
- Configuration, dependencies and tests — .env.example, package.json, package-lock.json, bun.lock, email-notification.test.ts, email-worker.test.ts, email-receipt.test.ts, and notification-history.test.ts.
- Resend 6.41.0 was added as a runtime dependency and both lockfiles were updated. No frontend rendering or queue package was added.

## Task 7 status

Implementation and focused local verification are complete for the paths listed above. **Live Task 7 verification remains pending** for the isolated database, configured Resend callback, and database-backed operational regressions. Subscription payments remain disabled.

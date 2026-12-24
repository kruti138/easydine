# In-person payments

Online checkout, subscription purchases, provider refunds and webhook processing have been removed. Keep PAYMENT_MODE=disabled and SUBSCRIPTION_PAYMENT_ENABLED=false. Historical records are retained. Review outstanding provider transactions before cutover. Never collect again while a previous payment is unresolved.

## Historical verification before removal

# Task 4 Payment Verification Pending

## Task 11 Final Closure — 2026-12-15

- **Status**: **Task 11 Completed** (`PAYMENT_MODE=disabled`, `SUBSCRIPTION_PAYMENT_ENABLED=false`, production `DATABASE_URL` untouched).
- **Security Middleware & Razorpay API Timeout Verification**:
  - Verified `Cross-Origin-Opener-Policy: same-origin-allow-popups` in `server/middleware/security.ts` via `tests/security-foundations.test.ts` (`7/7` passed).
  - Verified `AbortSignal.timeout(12_000)` (`fetch` path) and IPv4 `family: 4` + `timeout: 12_000` (`https.request` path) in `server/services/razorpay.ts` via `tests/razorpay.test.ts` (`6/6` passed).
- **Post-Final-Edit Regression Suite** (against disposable local PostgreSQL 17 on `127.0.0.1:55439/easydine_test`, then stopped and cleaned up):
  - **89 passed, 0 failed, 4 skipped** (`93` total across `17` files: `16` passed, `1` skipped `tests/redis-live.test.ts` because `RUN_REDIS_LIVE_TESTS` is unset after prior `4/4` live Upstash verification).
- **Build, Lint, Audit & Secret Scan**:
  - `npm run lint` (`tsc --noEmit`): **0 errors**.
  - `npm run build` (`vite build`): **2,554** modules built cleanly.
  - `npm audit --omit=dev`: **0 vulnerabilities**.
  - Gitleaks `8.30.1`: **0** leaks in git history (`3` commits) and **0** leaks in source/tests/scripts/dist (`12` `--no-git` findings confined to gitignored `.env` and `.task9-postgres/pg_wal/`).
- **Pending Before Production Payments (Deferred to Task 13 Deployment)**:
  - External Razorpay webhook delivery over a public HTTPS endpoint (`POST /api/public/webhooks/razorpay` + Razorpay Dashboard `RAZORPAY_WEBHOOK_SECRET` configuration) is intentionally deferred to **Task 13 deployment** (local raw-body HMAC verification and `payment_webhook_events` replay deduplication passed in `tests/task10-api-security.test.ts`).

## Task 11 Final Update — 2026-12-11

- **Completed Live Browser Razorpay Test Checkout & Capture** on isolated `easydine-test` (`TEST_APP_DATABASE_URL`, process-level `PAYMENT_MODE=test`, `SUBSCRIPTION_PAYMENT_ENABLED=false`, `.env` untouched):
  - Order `order_UAnaen14AHr8Bk` (`22000` paise INR) → Payment `pay_UAnz1p4NQFSSqv` (`status: "captured"`, `captured: true`, `method: "card"`).
  - Bill `bill_6a9b5c3aa4c089ca` (`BILL-2026-4867`) settled as `PAID`; Payment `pay_f2c6e1f079db3e95eb7ac7e1` recorded as `PAID` (`RAZORPAY_SIGNATURE`, `MATCHED`); Table `T01` set to `CLEANING`; Inventory `Paneer` deducted `1000 g → 800 g`.
- **Completed Live Partial & Full Refunds + Financial Reconciliation**:
  - Partial refund `₹100.00` (`rfnd_UAp031pIDpVLi0`, `processed`) → DB `PARTIALLY_REFUND_PROCESSED` / `PARTIALLY_REFUNDED`.
  - Full refund `₹120.00` (`rfnd_UAp0BfvyJ5PluV`, `processed`) → DB `REFUND_PROCESSED` / `REFUNDED`.
  - 3rd over-refund attempt rejected (`404 Settled Razorpay payment not found`).
  - Razorpay API confirmed `status: "refunded"`, `amount_refunded: 22000`, `refund_status: "full"`.
- **Fixes Applied**: `Cross-Origin-Opener-Policy: same-origin-allow-popups` in `server/middleware/security.ts` and IPv4-enforced `razorpayRequest` (`family: 4`) in `server/services/razorpay.ts`.
- **Remaining Item**: Public webhook tunnel delivery intentionally skipped locally (to be configured on production HTTPS domain).

## Task 11 Update — 2026-12-09

- Verified live Razorpay Test Order creation (`order_U9dvQwT2Z00aFS`, `100` paise INR, `200 OK` via IPv4) with `rzp_test_` credentials.
- Verified signed Razorpay webhook raw-body HMAC validation, invalid/missing signature rejection (`400`), and `payment_webhook_events` replay deduplication.
- Prepared isolated webhook-only listener (`scripts/razorpay-webhook-only.ts`) for `POST /api/public/webhooks/razorpay` only (tunnel not started pending approval).
- `PAYMENT_MODE=disabled` and `SUBSCRIPTION_PAYMENT_ENABLED=false` verified restored in `.env`.
- Remaining manual items: live browser Razorpay Test card capture, temporary webhook tunnel delivery (awaiting approval), and live Test refund against a captured payment.

## Environment

- Payment mode: `test`
- Live Razorpay credentials are prohibited.
- Customer and SaaS subscription payments use separate routes and database records.
- SaaS subscription checkout is inactive until Task 5 review.
- No main database connection or migration was used for verification.

## Passed

- Migration 011 is structurally complete and includes payment refund/reconciliation columns and subscription payment reference columns.
- Razorpay Test credentials were validated without exposing secret values.
- A real Razorpay Test order was created successfully:
  - Order ID: `order_U7ujQYsDG545rC`
  - Amount: `101` paise
  - Currency: `INR`
  - Status: `created`
- The Razorpay Test-only key guard accepts `rzp_test_` keys and rejects `rzp_live_` keys.
- Checkout signature verification and live-credential rejection were tested with mocks.
- Mocked Razorpay order creation, payment fetch, refund creation, and partial/full refund state calculations passed.
- The customer payment reconciliation implementation includes:
  - Server-side checkout order creation
  - HMAC SHA-256 checkout signature verification
  - Razorpay payment-state fetch and amount/order/currency/status validation
  - Transactional pending-payment to paid settlement
  - Bill, order, table, inventory and notification updates
- Webhook implementation includes raw JSON handling, HMAC signature validation, event ID deduplication and captured/refund event reconciliation.
- Partial refunds and full refunds update distinct reconciliation states and prevent further refund beyond the captured amount.
- `npm audit --omit=dev`: 0 vulnerabilities.
- TypeScript validation passed.
- Mocked Razorpay test suite: 5 tests passed.
- Production build passed.

## Failed

- The disposable test-database migration verification failed:
  - `password authentication failed for user 'easydine_test_app'`
- The workflow suite is not a payment failure; it could not start because the isolated test role authentication failed.

## Skipped

- Workflow suite: 16 tests skipped after `beforeAll` database authentication failure.
- No end-to-end database payment settlement was run.

## Unverified

- Whether migration 011 has been recorded in `schema_migrations` on the isolated test database.
- Whether migration 011 columns exist on the isolated test database.
- Real browser checkout completion.
- Real Razorpay payment capture in the application.
- Real signed webhook delivery through Razorpay or a tunnel.
- Duplicate captured webhook behavior against persistent database state.
- End-to-end full and partial refunds against a real Test payment.
- Customer bill settlement, table cleanup and inventory deduction with a live Test payment.
- SaaS subscription checkout remains intentionally unverified and inactive.

## Webhook Tunnel Instructions

1. Start the application locally:

   ```powershell
   npm run dev
   ```

2. Install ngrok and authenticate it once:

   ```powershell
   ngrok config add-authtoken <YOUR_NGROK_AUTHTOKEN>
   ```

3. Expose only local port 3000:

   ```powershell
   ngrok http 3000
   ```

4. Copy the HTTPS forwarding URL and append only the webhook path:

   ```text
   https://<temporary-ngrok-subdomain>.ngrok-free.app/api/public/webhooks/razorpay
   ```

5. In the Razorpay Dashboard, enable Test Mode.
6. Open Webhooks, add the complete HTTPS URL above and enter `RAZORPAY_WEBHOOK_SECRET` from `.env`.
7. Select:
   - `payment.authorized`
   - `payment.captured`
   - `payment.failed`
   - `refund.processed`
   - `refund.failed`
   - `payment.refunded`
8. Activate the webhook.
9. Send a Razorpay Test webhook or complete a Test payment.
10. Stop ngrok after verification; do not configure or expose the application database, admin routes or the full ngrok dashboard.

## Browser Test Steps

1. Start EasyDine with `npm run dev`.
2. Open `http://localhost:3000`.
3. Open a vegetarian restaurant and scan or enter an available table.
4. Complete the table PIN/QR authorization flow.
5. Add at least one menu item to the cart and place the order.
6. Open **BILL** and generate or refresh the bill.
7. Select **RAZORPAY** as the payment method.
8. Complete the Razorpay Test checkout.
9. Use the Razorpay Test card details:
   - Card: `4111 1111 1111 1111`
   - Future expiry date
   - CVV: `123`
10. Approve any Test OTP or success prompt shown by Razorpay.
11. Confirm the UI shows the bill paid and payment recorded.
12. Verify the payment row is method `RAZORPAY`, status `PAID`, and reconciliation status `MATCHED`.
13. If a webhook tunnel is configured, confirm one `payment.captured` event settles the payment and duplicate delivery does not create a second payment.
14. Do not test Live Mode or use real customer credentials.

## Refund Test Steps

Refund testing requires a real captured Test payment and database access:

1. Record the Razorpay payment ID and captured amount.
2. Call the authenticated cashier refund endpoint with a partial amount:

   ```text
   POST /api/cashier/bills/<billId>/refund
   {"amount": <partial amount in major currency units>}
   ```

3. Confirm the payment status becomes `PARTIALLY_REFUND_PROCESSED` and reconciliation becomes `PARTIALLY_REFUNDED`.
4. Refund the remaining amount without `amount`, or call again with the remaining amount.
5. Confirm the payment status becomes `REFUND_PROCESSED` and reconciliation becomes `REFUNDED`.
6. Confirm a third refund is rejected because no captured amount remains.

## Database Work Remaining

Correct the dedicated `TEST_DATABASE_URL`/`easydine_test_app` credentials or configure `TEST_APP_DATABASE_URL` before rerunning:

```powershell
npm test -- tests/workflows.test.ts
```

Migration 011 must also appear in `schema_migrations` and expose the listed payment/subscription columns in the isolated test schema. Never substitute `DATABASE_URL` or connect migration checks to the main database.

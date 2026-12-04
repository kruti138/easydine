# Task 4 Payment Verification Pending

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

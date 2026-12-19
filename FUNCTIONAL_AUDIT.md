# EasyDine functional audit

## T03 payment

The ₹1,575 bill had no confirmed receipt. A pending Razorpay test order covered the full amount. The provider reported an attempted order, ₹0 paid and ₹1,575 due. The individual attempt was created. The original order may still accept payment. The 409 protected against duplicate collection. The interface previously offered collection without explaining this conflict.

Online checkout is disabled in the configured environment. The manager should check the original order in the matching provider account. Do not take cash or issue a replacement checkout while that order could still succeed. A failed individual attempt does not close the order. No timer or local dismissal releases this block. When the existing test integration is enabled, Check Razorpay status can reconcile a verified capture and Resume original checkout reuses the order. No live provider support was added. The table also had an unfinished kitchen order.

## Workflow checks

| Action | Code path and safeguards | Evidence |
| --- | --- | --- |
| Select, search, refresh | CashierWorkspace selects by ID from GET /api/cashier/overview. The server scopes bills by restaurant and derives balances in paise. Missing settlement data blocks payment. | Chrome fixture and local API tests |
| Open Bill | POST /api/cashier/bills/generate takes the table session. Refresh selects the returned bill. | Chrome fixture and PostgreSQL workflow |
| Split, discount and tip | POST /api/cashier/bills/:billId/split and /discount validate inputs. Outstanding edits block collection until applied. | Chrome dispatch and PostgreSQL workflow |
| Cash, external UPI and card | Confirm receipt before POST /pay. The server checks role, tenant, locked bill, expected outstanding and payment history. A stale amount fails. Actual receipts reduce shares. Completed bills update served orders, inventory and table eligibility. | PostgreSQL workflow and browser fixture |
| Razorpay | POST /checkout and /reconcile use the original pending order. Capture requires provider verification and a locked state recheck. Signed webhook processing handles delayed capture and refunds. Refresh events follow commit. | Local PostgreSQL with mocked provider responses |
| History, invoice and print | History shows method and status. Invoice uses the selected bill. Only a settled payment supplies a receipt. | Print invocation intercepted in Chrome. PDF output and physical printers unverified |
| Waiter and kitchen | A table with unresolved work stays blocked. Action guards prevent duplicate submissions on the same control and expose failures. | Waiter browser fixture and lifecycle tests |
| Registration and recovery | Registration prevents resubmission after acceptance. Slug conflicts and throttling remain distinct. Authentication checks remain enabled. | Source review and local automated tests. External inbox delivery unverified |
| Owner and onboarding | Guarded forms and uploads report errors. If image upload fails after menu creation, the owner can edit the saved item. | Source review, local workflow tests and type checking. External uploads unverified |
| Contact | Opens a draft addressed to the existing support address. The visitor must send the email. | Source review. No message sent |

## Scope and reproduction

[Control inventory](CONTROL_INVENTORY.md) maps JSX controls, handler excerpts, API hints and router declarations. Regenerate with `node scripts/audit-controls.mjs`. The inventory includes dynamic templates. Manual runtime verification of every control, role, cross-device update and third-party integration remains incomplete.

Run `npm run lint` and `npm run build`, then `node scripts/cashier-browser.mjs` and `node scripts/waiter-browser.mjs` with Chrome installed. Browser checks render actual React components against fixture responses at 390 and 1366 pixels. The API suite used disposable loopback PostgreSQL with pgcrypto, Redis disabled and a dedicated TEST_DATABASE_URL. No migration was applied to the configured database. Its running backend predates these changes. A normal server restart would run pending migrations 016 and 017.

# EasyDine Task 6 Performance Report

> **16 December 2026 · Task 11.1.** The [live Neon investigation](ADVANCED_PERFORMANCE_REPORT.md) measured cached menu p95 of 8,735 → 2,464 ms over 20 requests per version. Waiter overview dropped from 28 to 8 database commands. The local browser made two API requests per QR opening instead of three. Latency targets remain unmet.

## Executive summary

EasyDine’s public QR entry loads its own route and skips staff session restoration. Dashboard routes, the camera scanner, waiting games, PDF receipts, charting, and the MFA QR encoder load on demand. Owner and manager workspace initialization is scoped to the current view. Order tracking, checkout validation, kitchen queue loading, and cashier billing issue fewer repeated SQL reads.

On an isolated mobile browser fixture, median cold LCP fell from **8.09 s to 2.16 s** and initial JavaScript transfer fell **75.6%**. Warm LCP rose from **0.96 s to 1.04 s**. These measurements apply to the mocked restaurant, file delivery, and simulated client conditions.

## Bottlenecks and original baseline

| Bottleneck | Evidence before changes |
| --- | --- |
| Eager imports | 1,598.52 kB minified entry included staff routes, PDF generation, games, charting, and scanning. Vite warned about chunks over 500 kB. |
| QR bootstrap | The customer page made a staff refresh request alongside table and customer-session requests. The original fallback cover JPEG was 951,879 bytes. |
| Dashboard fan-out | Owner mount and routine order events triggered eight section requests. Manager mount and routine events triggered six. Both waited for all responses before committing state. |
| Repeated reads | Customer and kitchen responses queried line items per order. The cashier queried items and payments per bill. Checkout looked up the same menu item again when it appeared on multiple lines. |
| Rendering and resources | Code inspection found repeat search normalization, eager dish image loads, full dashboard reloads, and customer snapshots that did not resynchronize on reconnect. |
| Infrastructure | PostgreSQL already uses a reusable pool with a default cap of 10, 30-second idle timeout, and signed transaction-local tenant context. Task 5 reported Redis PING mean 58.91 ms, PING p95 74.50 ms, and SET plus GET mean 158.56 ms. These are historical Redis measurements. |

## Implemented and verified

### Frontend, initial loading, and authentication

- Lazy route boundaries isolate the QR UI and each staff workspace. Suspense displays a loading state. Shared icons are grouped to avoid a separate transfer for each shared icon.
- Waiting games, PDF receipts, the camera scanner, the bestseller chart, and MFA QR generation load only when requested. Razorpay Checkout loads when selected at payment time. The loader shares its in-flight promise and permits a retry after a script error.
- Customer and invite entries skip staff restoration. Protected routes still verify the session and role before mounting. Concurrent staff refreshes share one rotation and discard late results after the in-memory account changes.
- Existing session-scoped GET deduplication remains in use. Customer bootstrap and snapshot requests can be cancelled. Search normalization happens once per filter pass. Memoized dish visuals avoid repeating image rendering during unrelated cart and order updates.

### Cloudinary and mobile

- Managed Cloudinary covers and dish images use responsive candidates that preserve their automatic format, quality and crop. Custom, signed and non-Cloudinary URLs retain their original delivery URL.
- The cover has high fetch priority. The first two visible dish candidates load eagerly and the remaining images use native lazy loading with asynchronous decoding. Image dimensions and existing wrappers reserve their space.
- The fallback cover uses the original artwork at 640 px and 1,280 px in WebP. No Cloudinary assets were replaced or deleted.

### Express and HTTP caching

- Hashed JavaScript and CSS are precompressed from final Vite output. Express negotiates gzip, keeps the MIME type, varies by Accept-Encoding, and sets immutable caching for hashed assets. HTML revalidates. API responses use private, no-store.
- Dynamic API bodies, files under 1 KiB, and compressed images remain outside the gzip path. No service worker was added.
- Unit tests covered gzip and identity delivery, 304 revalidation, SPA HTML caching, and rejection of direct requests to internal gzip files. A build check compared decompressed variants byte for byte with the final assets.

### Production bundle analysis

| Metric | Baseline | Optimized |
| --- | ---: | ---: |
| Main entry minified | 1,598.52 kB | 264.71 kB |
| Main entry Vite gzip estimate | 463.09 kB | 82.74 kB |
| Largest emitted JavaScript chunk | 1,598.52 kB | 406.35 kB, owner chart |
| Total emitted JavaScript across all routes | 1,979,486 B | 1,993,783 B |
| CSS minified | 67.56 kB | 67.90 kB |
| Warning for a chunk over 500 kB | Present | Clear |

The main entry shrank **83.4% minified** and **82.1% by Vite’s gzip estimate**. JavaScript across all routes grew about **0.7%**. The largest deferred features are charting at 406.35 kB and PDF receipts at about 400 kB. The warning threshold stayed at its default.

### Matched production browser benchmark

Windows 11, Intel Core i5-11320H, Node 24.22.1, Vite 8.4.1, headless Chrome 158.0.8127.89. Viewport 390 × 844 CSS px, DPR 1, 4× CPU slowdown, 150 ms simulated network latency, 200 kB/s download, and 93.75 kB/s upload. A loopback Express fixture served a QR menu containing 60 vegetarian items. External fonts were blocked consistently. PostgreSQL, Redis, Cloudinary, Razorpay, and the live Socket.IO service were outside this benchmark.

The original pre-edit build established the exact baseline bundle size. The paired browser baseline used the checked-in frontend plus the pre-existing Task 5 GET deduplication. Its entry measured 1,598.52 kB minified and 463.10 kB by Vite’s gzip estimate. Both builds used the same static gzip policy. Each condition used three runs. Cold runs cleared the browser cache and warm runs reused it. Samples are too few for a useful p95.

| Metric | Baseline cold | Optimized cold | Baseline warm | Optimized warm |
| --- | ---: | ---: | ---: | ---: |
| FCP, median | 2.836 s | 0.960 s | 0.372 s | 0.276 s |
| LCP, median | 8.088 s | 2.160 s | 0.964 s | 1.040 s |
| LCP observed range | 8.052–9.032 s | 1.992–2.428 s | 0.872–1.032 s | 1.024–1.048 s |
| Observed layout shift, median | 0 | 0 | 0 | 0 |
| Post-paint long-task excess, median | 3 ms | 0 ms | 37 ms | 0 ms |
| Initial JavaScript network transfer | 457,194 B | 111,657 B | 0 B | 0 B |
| Initial JavaScript resource entries | 1 | 7 | 1 | 7 |
| Fallback cover file bytes | 951,879 B | 62,238 B | Revalidated | Revalidated |
| Initial API requests | 3 | 2 | 3 | 2 |
| Mock menu API duration, median | 244 ms | 221 ms | 235 ms | 217 ms |
| Mock session API duration, median | 171 ms | 169 ms | 184 ms | 172 ms |

Cold FCP improved **66.1%**, cold LCP **73.3%**, JavaScript transfer **75.6%**, and cover bytes **93.5%**. Warm FCP improved **25.8%** and warm LCP was **7.9% slower**. The removed API call was staff refresh. Mock timings mainly reflect the network simulation. FCP includes the loading UI. Post-paint long-task excess is a local diagnostic separate from Lighthouse TBT and field INP.

### Development browser benchmark

The optimized Vite development server ran three cold and three warm loads with the same viewport, throttle, and fixture. Cold median FCP was 22.076 s and LCP 45.048 s. Warm medians were 0.864 s and 1.928 s. JavaScript transfer was 8,277,734 B cold and 3,900 B warm across 21 resource entries. Development measurements include Vite’s module delivery and dev runtime. Equivalent pre-change development timings are unavailable.

### Lighthouse and interaction metrics

Lighthouse score, Lighthouse TBT, field INP, production API p95, live Redis hit ratio, live socket connection counts, and browser or server memory are unavailable. Browser smoke checks exercised mobile search, cart updates, and changing the menu language. Those interactions were checked functionally and do not establish latency percentiles.

### TypeScript and lint

npm run lint passed. The script runs tsc --noEmit.

### Build

npm run build passed without either original Vite warning. Gzip variants were checked against finalized production bytes.

### Regression tests

Seven focused Vitest files passed **31 tests** covering GET deduplication, concurrent refresh and account changes, Cloudinary URL shape and ownership checks, mocked Razorpay, Redis caching, security foundations, and production asset delivery. The mocked browser confirmed QR rendering with 60 dishes, filtering to one result, updating the cart, and switching between English and Hindi. The final smoke run also placed a mocked order, displayed tracking and the generated bill, and loaded the games module after opening Wait & Play. Staff, PDF, chart, scanner, and game chunks were absent from the startup QR route. The final smoke build transferred 111,720 B of cold JavaScript, with 2.264 s LCP in its single cold run.

### Dependency audit

Full npm audit reported **0 vulnerabilities**. The resolved React, React DOM, Socket.IO client, and Zod versions were checked for duplicate copies. Source search found no direct imports of @google/genai, autoprefixer, or direct esbuild. Dependency removal was deferred. No Task 6 additions or removals were made to the existing npm and Bun manifests or lockfiles.

## Implemented, pending live verification

### Dashboard and API request counts

| Path | Before | After by code inspection |
| --- | --- | --- |
| Owner mount or routine order event | Eight concurrent section requests | Summary on mount. Relevant operational section on events when displayed. Detailed orders, payments, tables, menu, inventory, staff, CRM, games, and settings data load with their sections. |
| Manager mount | Six full endpoint responses | Three operational requests. Uses a projected summary plus active kitchen and waiter data. |
| Kitchen | Entire queue and history on order events | Active queue first on creation and active status changes. Completed history refreshes when it can change and on reconnect. |
| Waiter | Assigned waiter overview | Existing assigned view with authoritative reload on reconnect. |
| Cashier | Overview with repeated per-bill SQL reads | Same billing view with batched items and payments. Background updates preserve the current bill selection. |
| Super Admin | All restaurants and supporting sections at once | Up to 24 restaurants per request, SQL-wide totals, and plans, users, and logs on demand. Platform Users reflects the actual count. |

The Super Admin list adds a Load more control in the existing visual style. Owner inventory and settings still share their route’s code chunk. Cashier recent payment history stays in its overview response.

### PostgreSQL query counts

These counts cover application SELECT statements at the changed sites. They exclude transaction setup, authorization, SQL internals, and writes. They were derived from the code and require live confirmation.

| Path | Before | After |
| --- | --- | --- |
| QR bootstrap table list | One list SELECT | Zero for the new QR request. Legacy callers can still receive the list. |
| Customer order items for N visible orders | N item reads | One indexed batch for nonempty results. |
| Price, availability, and vegetarian checks for N cart lines | N menu reads | One transaction-scoped PostgreSQL read. |
| Kitchen queue for N orders | N item reads plus three base reads | One item batch plus three base reads when completed history is included. Active-only requests omit one history read. |
| Cashier overview for B bills | Five base reads plus 2B reads | Five base reads plus two batches when bills exist. Active-session totals share one lateral aggregate. |
| Owner overview with at least one recent order | 16 reads | 11 for the summary. Manager projections use four. |

QR bootstrap overlaps independent settings, menu, campaign, and review reads under the established tenant context. Checkout reads current PostgreSQL prices and availability inside the existing order transaction and preserves vegetarian eligibility checks.

### Database indexes and migration status

Migration 012 adds indexes for restaurant and uppercase table number, tenant/table/customer session and descending order creation, and restaurant and descending review creation. These match the observed predicates and sort orders. It is **unapplied and unverified**. No EXPLAIN, database writes, credential changes, or production migrations were performed.

### Redis

The existing 180-second tenant menu cache, process-local in-flight deduplication, invalidation, shared connections, distributed rate limiting, and Socket.IO adapter remain in use. The QR path overlaps its existing menu cache read with independent queries. Live cache hit ratio and direct PostgreSQL versus Redis timings are unavailable.

### Socket.IO and customer privacy

Customer socket credentials take precedence on the QR route. Exiting removes customer listeners and clears the customer socket context. Reconnection rejoins the authorized customer room and resynchronizes the session snapshot. Bill events share an in-flight read with one trailing refresh when needed. Order and service events patch the affected records with identity checks. Staff workspaces reload authoritative data on reconnect. Live room isolation and payment notification regression coverage remain pending.

## Skipped due to existing blockers

SECURITY_PENDING.md records PostgreSQL rejection code 28P01 for disposable setup credentials and a missing restricted-role test connection. PAYMENT_PENDING.md covers outstanding database-dependent payment tests. Database workflow tests and provider-dependent workflows were excluded. The main database was not used. Subscription payments were verified disabled in local configuration, and live Razorpay was never enabled.

Pending coverage includes registration, onboarding, invitations and role enforcement, restaurant settings, persisted vegetarian checks, menus and customizations, live Cloudinary operations, customer privacy, persisted QR checkout, kitchen and waiter operations, GST and split bills, real Razorpay test-mode settlement, cross-instance notifications, full game workflows, logout, and account switching.

## Remaining bottlenecks and recommendations

- Apply and measure migration 012 on the disposable Neon branch once both roles work. Compare plans, query counts, pool wait times, and cache hit ratios under realistic restaurant data. Inspect payment date casts and lifetime aggregates before further schema changes.
- Measure live-like mobile timings, including external fonts and Cloudinary delivery. Investigate the warm LCP regression and collect enough runs for p95, Lighthouse metrics, and interaction timings.
- Profile staff workspaces during service. Kitchen still reloads the active queue and waiter/cashier still reload their overview endpoints. The customer menu renders the complete filtered list. Revisit targeted updates and virtualization when real menu size or event volume justifies them.
- Verify proxy and CDN caching and compression in the target hosting environment, including delivery of the build’s .gzip directory. Consider conditional caching for the unauthenticated directory after measuring its value.

## Files created and modified

- Frontend boot and shared code — src/App.tsx, src/main.tsx, src/lib/api.ts, src/lib/auth-user.ts, src/lib/image-delivery.ts, src/lib/receipt.ts, and vite.config.ts.
- Components and assets — src/components/DishVisual.tsx, src/components/owner/BestsellersChart.tsx, and both customer-cover WebP sizes under src/assets/images.
- Pages — CustomerApp, LandingHub, StaffInvitePage, OwnerDashboard, ManagerDashboard, KitchenWorkspace, WaiterWorkspace, CashierWorkspace, and SuperAdminDashboard under src/pages.
- Backend — server.ts, server/middleware/static-assets.ts, server/db/group-rows.ts, migration 012, and the public, owner, admin, kitchen, and cashier route files.
- Verification — tests/api-refresh.test.ts, tests/static-assets.test.ts, tests/cloudinary.test.ts, and this report.

## Task 6 status

Local production build, unit, and mocked mobile browser verification passed. **Live Task 6 verification remains pending** until the disposable database and restricted-role credentials become available.

# EasyDine Phase 4 frontend performance audit

## Scope and evidence

Static review covered all 49 files under `src/`: application routing and authentication, all 11 page modules, shared API/authentication code, dashboard actions, shared UI and owner/customer/game components, styles, and local image assets. No UI design, CSS, layout, theme, or business workflow was changed. Browser Core Web Vitals and real route-transition timings were not captured in this environment; build sizes and unit-test request counts below are actual, while runtime expectations are identified as such.

## Reviewed role and route inventory

| Surface | Source reviewed | Findings / status |
| --- | --- | --- |
| Shared app/auth | `App.tsx`, `lib/api.ts`, `lib/auth-user.ts` | Customer and role workspaces already use lazy page imports. Session restore runs once per app session and performs refresh before `/me`; in-flight GET deduplication and single-flight refresh already exist and have focused tests. |
| Public discovery and authentication | `LandingHub.tsx` | Restaurant list fetch has one mount-time request with unmount protection. MFA QR and qrcode code load only after MFA setup. Login, signup, email verification, and reset writes are not automatically retried. |
| Customer QR | `CustomerApp.tsx`, `CustomerBillTab.tsx`, customer primitives | Table bootstrap has `AbortController` cleanup; the dashboard is isolated behind a lazy import; games and bill tab are lazy; menu filtering/counts are memoized; session snapshots reconcile socket events; menu images use responsive Cloudinary widths and lazy loading where offscreen. |
| Owner | `OwnerDashboard.tsx`, owner components | Sections load on demand, chart is lazy, socket listeners are cleaned up. Bursts of order/table/bill events now coalesce into one refresh per 80 ms window. |
| Manager | `ManagerDashboard.tsx` | Overview's independent data loads run in parallel, section data loads on demand, and listeners are cleaned up. Duplicate event-driven section/request refreshes now coalesce within 80 ms windows. |
| Waiter | `WaiterWorkspace.tsx` | Table event refreshes already coalesce and obsolete table requests are aborted/revision-checked. Action guard prevents repeated clicks while an operation is pending. |
| Kitchen | `KitchenWorkspace.tsx` | Station-scoped queue loading and listener cleanup were present. Queue reloads now coalesce event bursts over 80 ms and preserve a completed-order refresh if a burst contains one. |
| Cashier | `CashierWorkspace.tsx` | Overview refreshes already coalesce, obsolete snapshots are aborted, and payment operations use a lock and authoritative post-operation refresh. Receipt code and Razorpay SDK are loaded on demand. |
| Super admin | `SuperAdminDashboard.tsx` | Restaurant pagination and tab-specific reads are already used; write actions use the shared pending-control guard. |
| Owner onboarding | `OwnerOnboardingWizard.tsx` | Staff/menu are loaded for onboarding; uploads are compressed before sending and guarded against repeated control submission. |
| Staff invitation | `StaffInvitePage.tsx` | Invitation lookup depends on token and acceptance uses a submitting guard. |
| Games and reports | `components/games/*`, `BestsellersChart.tsx`, `lib/receipt.ts` | Games, chart, PDF receipt, and QR tooling are dynamically loaded from their relevant flows. |

## Implemented changes

- Coalesced owner, manager, and kitchen socket-triggered refreshes over 80 ms. This reduces repeated reads when several related events arrive in a burst, while preserving socket events, manual actions, and authoritative HTTP snapshots. No event is treated as payment/order confirmation before server response.
- Converted five referenced decorative food photos from JPEG to quality-90 WebP at their original pixel dimensions. Replaced their references and removed the obsolete source JPEGs. The six original JPEGs totaled 4,999,898 bytes; the five referenced replacements total 917,246 bytes. After also removing the unused butter-chicken JPEG, the copied image set (including the two existing cover WebPs) falls from 5,230,252 bytes to 1,147,600 bytes, a reduction of 4,082,652 bytes (78.1%). The source images were visually compared with WebP output; subject, crop, and layout are unchanged.
- Existing responsive Cloudinary `srcSet`, browser lazy image loading for menu imagery, `decoding="async"`, and high-priority hero image behavior were retained. No new provider or paid service was added.

## Bundle measurements

Measurements use comparable successful Vite production builds. The “before” build was the production build immediately before the Phase 4 source edits; the “after” build includes the 80 ms event coalescing changes. Sizes below come from Vite's build output (rounded kB); no browser compression/network waterfall was measured.

| Critical startup asset | Before | After | Change |
| --- | ---: | ---: | ---: |
| Entry JS | 265.67 kB raw / 83.09 kB gzip | 265.67 kB raw / 83.11 kB gzip | +0.02 kB gzip |
| Preloaded runtime | 0.77 kB raw / 0.44 kB gzip | 0.78 kB raw / 0.44 kB gzip | rounding only |
| Preloaded icons | 29.93 kB raw / 10.75 kB gzip | 29.94 kB raw / 10.75 kB gzip | rounding only |
| Main CSS | 70.09 kB raw / 12.30 kB gzip | 70.09 kB raw / 12.30 kB gzip | unchanged |
| Preloaded JS total | 296.37 kB raw / about 94.28 kB gzip | 296.39 kB raw / about 94.30 kB gzip | +0.02 kB gzip |

The production build contains 32 JavaScript chunks. The largest deferred chunks remain `BestsellersChart` (416.86 kB raw), `receipt` (400.01 kB), and `QrScannerModal` (136.12 kB); chart, receipt, and QR flows are loaded only by their associated lazy/dynamic imports. No broad chunk restructuring was justified by the current graph. Decorative image savings affect copied/static image payload, not the JS bundle.

## API and rendering evidence

- Existing API unit tests verify that two concurrent identical GET calls in the same session issue one underlying `fetch`, while a different session gets its own request.
- Existing auth tests verify three concurrent expired requests share one refresh request and a late refresh result is discarded after account change.
- Source review found request cancellation/revision checks on customer bootstrap, cashier snapshots, and waiter table snapshots; mount/unmount cleanup for socket listeners and timers on audited dashboards; and memoized customer filtering/counts and landing filtering.
- The new 80 ms socket coalescing is source-level only. No browser/server integration run counted the resulting live API requests. React render counts, FCP, LCP, INP, CLS, route transition time, and mobile network performance were not measured. The targets in the request therefore remain unverified.
- Client-side persistent response caching was not added: order, payment, table, and session data need current authoritative state. Existing in-flight-only GET sharing and generation-scoped auth handling remain in place.

## Verification

- `npm run lint` — passed (`tsc --noEmit`).
- `npm run build` — passed; production output includes the lazy role/page chunks and the current asset set.
- Focused frontend tests — passed: 5 files, 19 tests (`api-dedup`, `api-refresh`, `ui-regressions`, `cloudinary`, and `static-assets`).
- `git diff --check` — passed, with Git line-ending conversion warnings on previously modified files.
- No browser-based test or performance profile was run. Live backend integration remains blocked as documented in `PERFORMANCE_PHASE3_AUDIT.md`; this frontend pass does not clear those Phase 3 blockers.

## Modified files

- `src/pages/OwnerDashboard.tsx` — owner socket refresh coalescing.
- `src/pages/ManagerDashboard.tsx` — manager socket refresh coalescing.
- `src/pages/KitchenWorkspace.tsx` — kitchen queue refresh coalescing.
- `src/pages/LandingHub.tsx` and `src/components/games/FoodPuzzleGame.tsx` — updated decorative image paths.
- `src/assets/images/` — five quality-90 WebP replacements; six obsolete JPEGs and one unused generated WebP removed.
- `PERFORMANCE_PHASE4_AUDIT.md` — this inventory, evidence, and verification report.

## Remaining blockers

Phase 4 is not production-ready based on this source/build pass. Browser Core Web Vitals and representative mobile route/request profiles remain unmeasured. Socket refresh coalescing needs browser workflow verification. Run the documented Phase 3 live Neon/Redis, RLS/MFA, payment/order, and tenant-isolation checks before deployment; Phase 4 does not change or clear those blockers.

## Phase 6 verification addendum

The local Phase 6 process has no Neon or Redis URL variables configured, so no browser-to-live-API, real-time, cache, or backend timing verification was possible. Phase 6 source work adjusts vegetarian/non-vegetarian labels and item presentation without stylesheet or layout changes. `npm run build` succeeded, but no browser/mobile metric is claimed. See `PERFORMANCE_PHASE6_AUDIT.md`; API and visual behavior remain pending live/browser verification.

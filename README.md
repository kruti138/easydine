# RestaurantOS by Nirvaan Tech

**RestaurantOS** is a multi-tenant Restaurant Management, QR Table Ordering, Real-Time Kitchen Display (KDS), Billing POS, and **Wait & Play** Table Gamification SaaS platform built with React, TypeScript, Tailwind CSS, Express, Socket.IO, and PostgreSQL. Neon PostgreSQL is configured through the server-side `DATABASE_URL`; the existing SQLite database is retained as a read-only import source.

---

## Key Modules

1. **Customer QR Ordering Experience (`/r/:slug/table/:tableNumber`)**
   - Zero-login table QR entry with dynamic session tokens (`table_sessions`)
   - Multi-language UI switcher: **English (`en`)**, **Gujarati (`gu`)**, **Hindi (`hi`)**
   - Category filtering, veg/bestseller filters, search, dish variants, add-ons, spice levels, and dietary notes
   - Server-validated cart & coupon discounts with idempotent order placement
   - Live order status tracker (`PENDING -> ACCEPTED -> PREPARING -> READY -> SERVED`)
   - Service Request console (Call Waiter, Water, Cutlery, Extra Plates, Request Bill)
   - Split check preview, Razorpay/UPI/Card/Cash checkout, and client-side **PDF Receipt** export (`jsPDF`)
   - Multi-criteria guest review & rating submission

2. **Real-Time Kitchen Display System (`/kitchen`)**
   - Multi-station filtering (`MAIN`, `BEVERAGES`, `DESSERTS`, `BAKERY`)
   - Live Socket.IO queue updates with audio alerts
   - Elapsed prep timers, Accept / Reject (with reason) / Start Prep / Item-Ready / Full Order Ready transitions

3. **Waiter Mobile Terminal (`/waiter`)**
   - Ready-to-serve pickup queue
   - Live customer service request board (`CALL_WAITER`, `WATER`, `CUTLERY`, `REQUEST_BILL`)
   - Floor table status board (`AVAILABLE`, `OCCUPIED`, `CLEANING`, etc.)

4. **Cashier & Billing Console (`/cashier`)**
   - Generate GST + Service Charge bills from active table sessions
   - Split bill across `1–12` guests, apply discounts & tips, settle via Cash / UPI / Card / Razorpay
   - Automatic recipe-based ingredient stock deduction upon payment settlement
   - Print / download PDF GST receipts

5. **Wait & Play Gaming Engine (10 Playable Games)**
   - **Spice Quiz**, **Guess the Dish**, **Food Trivia** (server-validated answers, difficulty modes)
   - **Spin & Win** (cryptographically weighted server RNG generating single-use coupons)
   - **Memory Match**, **Food Puzzle** (solvable 3x3 sliding puzzle), **Word Scramble**
   - **Quick Tap Challenge**, **Catch the Food** (HTML5 Canvas arcade game)
   - **Table Challenge** (real-time Socket.IO multiplayer trivia rooms locked to active table session)
   - Loyalty Wallet, daily streaks, achievements, reward redemption store, and daily/weekly/monthly leaderboards

6. **Restaurant Owner & Manager SaaS Console (`/dashboard`)**
   - Live revenue KPIs, peak-hour & bestselling Recharts visualizations, CSV sales export
   - Interactive Table & QR Code generator (`qrcode` PNG + printable QR links)
   - Menu CRUD, Inventory & low-stock alerts, Staff RBAC management, CRM & Reviews, Wait & Play Campaign/Slice/Reward tuning, Settings & Subscription Plan switching

7. **Nirvaan Tech Super Admin Console (`/admin`)**
   - Multi-tenant restaurant activation/suspension
   - Dynamic subscription plan pricing & MRR overview
   - Platform user governance & audit logs

---

## Local Development Fixtures

Demo fixtures are opt-in (`SEED_DEMO_DATA=true`) and are refused in production. Do not reuse fixture accounts or passwords in production; create real users through email verification and staff invitations. No production demo credentials are provided.

---

## Setup & Commands

### Prerequisites
- Node.js `v22.12+` (required by the Vite 8 toolchain; Node 24 is also supported)
- npm `v10+`

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment
Copy `.env.example` to `.env` and adjust values as needed:
```bash
cp .env.example .env
```
Important environment variables:
- `PORT=3000`
- `DATABASE_URL` (required PostgreSQL/Neon connection string; server-only and never exposed to Vite)
- `MIGRATION_DATABASE_URL` (privileged migration role; required in production and separate from the restricted application role)
- `TEST_DATABASE_URL` (separate disposable PostgreSQL database for workflow tests; must not match `DATABASE_URL`)
- `TEST_APP_DATABASE_URL` (restricted `NOBYPASSRLS` role used by tests to exercise RLS)
- `DB_POOL_MAX=10` (optional PostgreSQL connection-pool size)
- `REDIS_ENABLED=false` by default for local single-instance development. Production requires `REDIS_ENABLED=true` and an authenticated TLS-only `REDIS_URL=rediss://...`; startup fails if Redis/Pub/Sub readiness fails because shared rate limits and cross-instance Socket.IO delivery depend on it. Public menu reads still fall back to PostgreSQL after a later cache-command failure.
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` are required together in production for managed image uploads.
- `SQLITE_IMPORT_PATH=data/restaurantos.db` (optional SQLite import source path)
- `JWT_SECRET`, `RLS_CONTEXT_SECRET`, `TABLE_PIN_PEPPER`, `TOTP_ENCRYPTION_KEY` (independent cryptographically random secrets; see `.env.example`)
- `RESEND_API_KEY`, `EMAIL_FROM` (required for production verification, recovery, and invitation email)
- `CORS_ALLOWED_ORIGINS` (exact HTTPS browser origins in production)
- `ACCESS_TOKEN_TTL_SECONDS`, `REFRESH_SESSION_TTL_DAYS`, `CUSTOMER_SESSION_TTL_HOURS`, `TRUST_PROXY_HOPS`
- `SEED_DEMO_DATA=true` only for local fixtures; production refuses it
- `PAYMENT_MODE=disabled` in production. Razorpay is currently test-mode-only; configure `PAYMENT_MODE=test` and sandbox credentials only in a non-production environment. Production checkout and subscription payments are intentionally unavailable until live provider behavior and recovery are implemented and verified.
- `API_TIMING_ENABLED=true` opts production into structured API stage timing logs; request IDs are returned in `X-Request-ID` and safe error responses.
- `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` (optional WhatsApp Business Cloud API credentials)

### 3. Migrate and import the database

Take and verify a backup of the existing SQLite file before migration. The importer opens SQLite in read-only mode and does not delete or modify its source. Configure `DATABASE_URL` for a fresh Neon database/schema, then apply the PostgreSQL migrations:
```bash
npm run db:migrate
```

To copy existing SQLite data into that migrated, empty PostgreSQL schema:
```bash
npm run db:import-sqlite
```
The importer defaults to `data/restaurantos.db`; set `SQLITE_IMPORT_PATH` to use another file. It refuses to import if any destination application table already contains rows, imports in dependency order in one transaction, and compares source/destination row counts. Do not run it against a live/populated destination. The source SQLite file remains untouched.

Migration files are versioned in `server/db/postgres/migrations/`; the runner serializes concurrent migration attempts and records applied filenames in `schema_migrations`. Migrations are forward-only; there are no destructive down migrations.

Before applying production migrations, take and verify a restorable PostgreSQL backup. The security migration is additive to preserve existing records, but it does change QR and PIN credentials, removes plaintext table-session and invitation tokens, and adds same-tenant constraints. Do not apply it until a backup and production rollout window are confirmed.

For a clean local development database, set `SEED_DEMO_DATA=true` before running `npm run db:seed`. Do not run demo seeding against a production restaurant database.

### 4. Development Server
```bash
npm run dev
```
Runs Express + Socket.IO + Vite middleware on `http://localhost:3000`.

### 5. Automated Tests & Verification
```bash
npm test
npm run lint
npm run build
```
The workflow tests require `TEST_DATABASE_URL` and create/drop an isolated schema there. They refuse a database target matching `DATABASE_URL`. Use a disposable PostgreSQL/Neon database with permission to create schemas; never point tests at production data.

`npm audit` reviews dependency advisories. Gitleaks runs in the GitHub Actions secret-scan workflow; `.env` files are ignored by Git.

### Security rollout gate

Migrations `005_security_foundations.sql`, `006_row_level_security.sql`, and `007_signed_rls_context.sql` add authentication foundations, PostgreSQL row-level policies, and signed transaction-local tenant context. The API connection must use a non-superuser role with `NOBYPASSRLS`; a separate privileged migration role must apply schema changes. The context-signing key is stored in a restricted schema and must match `RLS_CONTEXT_SECRET` for both the application and migration connection. Do not use the migration/owner role as the production API role. Before applying migrations to a primary database, verify a restorable backup, exercise them on an isolated branch, and obtain explicit approval.

Owners and Super Admins must enroll in MFA. Managers and other staff may enable MFA but are not forced to enroll. This hardening is not a production-security certification; audit route and socket authorization, keep payments disabled in production, and retain an operational rollback plan.

Customer checkout uses Razorpay Test orders, verifies checkout signatures and captured payment state, reconciles signed webhooks, and supports refunds. Live keys are rejected by the integration.

### 6. Production Start
```bash
npm run build
npm start
```

### Rollback and recovery

Keep the original SQLite database and a verified PostgreSQL backup until the migrated deployment has been validated. If rollback is needed before PostgreSQL has accepted live writes, stop the deployment and restore the pre-migration application release and its SQLite database from backup. If PostgreSQL has accepted writes, reconcile those changes before switching back or they will be lost. The PostgreSQL migration runner has no automatic down migrations; do not delete or overwrite the SQLite source during rollout.

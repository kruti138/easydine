import { openVerifiedFixture } from './support/authorized-table.ts';
import crypto from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { closeDatabase, createDatabase, initDatabase, runMigrations, setDbForTest, type Database } from '../server/db/database.ts';
import { seedDatabase } from '../server/db/seed.ts';
import { runWithDatabaseTenantContext, setDatabasePublicLookup, setDatabaseUserId, withDatabaseTenant } from '../server/db/tenant-context.ts';
import { createTotpSecret, encryptTotpSecret, generateTotpCode } from '../server/lib/secure-tokens.ts';
import { initSocketIO } from '../server/services/socket.ts';
import { advanceFixtureSendWindow, disableOwnerOtpFixtures, enableOwnerOtpFixtures, verifyFixtureOtp } from './support/owner-otp-fixtures.ts';
import { provisionRestrictedTestRole } from './support/restricted-test-role.ts';

let app: ReturnType<typeof createApp>;
let socketHttpServer: HttpServer;
let socketServer: ReturnType<typeof initSocketIO>;
let db: Database;
const testSchema = `easydine_t10_${process.pid}_${Date.now()}`;
let schemaCreated = false;
const configuredDatabaseUrl = process.env.DATABASE_URL;
const configuredTestDatabaseUrl = process.env.TEST_DATABASE_URL;
const ownerTotpSecrets = new Map<string, string>();

async function timedSetup<T>(stage: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try { return await work(); }
  finally { console.info(`[task10-setup] ${stage} ${(performance.now() - started).toFixed(1)}ms`); }
}

function directTestConnectionString(connectionString: string): string {
  const url = new URL(connectionString);
  url.hostname = url.hostname.replace(/-pooler(?=\.)/, '');
  return url.toString();
}

function sameDatabaseTarget(first: string, second: string): boolean {
  const firstUrl = new URL(directTestConnectionString(first));
  const secondUrl = new URL(directTestConnectionString(second));
  return firstUrl.hostname === secondUrl.hostname && firstUrl.pathname === secondUrl.pathname;
}

function authCookie(response: any): string {
  const cookies = (response.headers['set-cookie'] || []) as string[];
  return cookies
    .filter((cookie) => /^(easydine_refresh|easydine_csrf)=/.test(cookie))
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ');
}

function cookieValue(cookieHeader: string, name: string): string {
  const cookie = cookieHeader.split('; ').find((part) => part.startsWith(`${name}=`));
  if (!cookie) throw new Error(`Missing ${name} cookie`);
  return decodeURIComponent(cookie.slice(name.length + 1));
}

function customerCookie(response: any): string {
  const cookies = (response.headers['set-cookie'] || []) as string[];
  return cookies.filter((cookie) => cookie.startsWith('easydine_customer_'))
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ');
}

function asCustomer(testRequest: any, response: any): any {
  const cookie = customerCookie(response);
  if (!cookie) throw new Error('Customer session cookie was not set');
  return testRequest.set('Cookie', cookie);
}

async function loginAs(email: string, password: string): Promise<{ token: string; cookies: string }> {
  if (ownerTotpSecrets.has(email)) await advanceFixtureSendWindow(db);
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  if (res.body.mfaRequired) {
    const secret = ownerTotpSecrets.get(email);
    if (!secret) throw new Error(`Missing test MFA secret for ${email}`);
    const verified = await request(app).post('/api/auth/mfa/verify').send({
      challengeToken: res.body.challengeToken,
      code: generateTotpCode(secret),
    });
    expect(verified.status).toBe(200);
    if (verified.body.emailOtpRequired) {
      const session = await verifyFixtureOtp(app, verified.body.challengeToken, email, 'MIGRATE');
      return { token: session.body.token as string, cookies: authCookie(session) };
    }
    return { token: verified.body.token as string, cookies: authCookie(verified) };
  }
  if (res.body.emailOtpRequired) {
    const session = await verifyFixtureOtp(app, res.body.challengeToken, email, 'LOGIN');
    return { token: session.body.token as string, cookies: authCookie(session) };
  }
  return { token: res.body.token as string, cookies: authCookie(res) };
}

async function getTableQr(slug: string, tableNumber: string): Promise<string> {
  const row = await db
    .prepare(
      `SELECT t.qr_token FROM tables t
       JOIN restaurants r ON r.id = t.restaurant_id
       WHERE r.slug = ? AND upper(t.table_number) = upper(?)`
    )
    .get(slug, tableNumber) as { qr_token: string } | undefined;
  return row?.qr_token || '';
}

async function openAuthorizedTable(slug: string, tableNumber: string) {
  return openVerifiedFixture(app, db, slug, tableNumber);
}

describe('Task 10 Comprehensive API, Security, RBAC, Billing & Operations Suite', () => {
  it('does not authorize a new dining session using a printed QR alone', async () => {
    const qr = await getTableQr('saffron-ember', 'T04');
    const response = await request(app).get('/api/public/r/saffron-ember/table/T04')
      .query({ qr }).expect(403);
    expect(response.body.requiresPin).toBe(true);
    expect(response.body.tableSession).toBeUndefined();
  });
  beforeAll(async () => {
    if (!configuredTestDatabaseUrl) {
      throw new Error('TEST_DATABASE_URL must point to a dedicated disposable PostgreSQL database');
    }
    if (configuredDatabaseUrl && sameDatabaseTarget(configuredTestDatabaseUrl, configuredDatabaseUrl)) {
      throw new Error('Refusing to run destructive tests against the DATABASE_URL target');
    }
    process.env.NODE_ENV = 'test';
    process.env.VITEST = 'true';
    process.env.JWT_SECRET = crypto.randomBytes(48).toString('base64url');
    process.env.TABLE_PIN_PEPPER = crypto.randomBytes(32).toString('base64');
    process.env.TOTP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
    process.env.APP_URL = 'http://localhost:3000';
    enableOwnerOtpFixtures();

    const connectionString = directTestConnectionString(configuredTestDatabaseUrl);
    const adminPool = new pg.Pool({ connectionString });
    try {
      await timedSetup('neon-connect-and-create-schema', () => adminPool.query(`CREATE SCHEMA "${testSchema}"`));
      schemaCreated = true;
    } finally {
      await adminPool.end();
    }

    process.env.DATABASE_URL = connectionString;
    process.env.DB_SCHEMA = testSchema;
    db = initDatabase();
    setDbForTest(db);
    await timedSetup('migrations', () => runMigrations(db));
    await timedSetup('seed-fixtures', () => seedDatabase(db));

    for (const email of ['owner@saffronember.com', 'owner@coastalspice.com', 'admin@nirvaantech.com']) {
      const userId = email === 'admin@nirvaantech.com' ? 'usr_superadmin'
        : email === 'owner@saffronember.com' ? 'usr_owner_saffron' : 'usr_owner_coastal';
      const secret = createTotpSecret();
      ownerTotpSecrets.set(email, secret);
      await runWithDatabaseTenantContext(() => {
        setDatabaseUserId(userId);
        return db.prepare(`
        INSERT INTO user_mfa (user_id, secret_encrypted, enabled_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT (user_id) DO UPDATE SET secret_encrypted = EXCLUDED.secret_encrypted, enabled_at = CURRENT_TIMESTAMP
        `).run(userId, encryptTotpSecret(secret));
      });
    }

    app = createApp();
    socketHttpServer = createServer(app);
    socketServer = initSocketIO(socketHttpServer);
  }, 120_000);

  afterAll(async () => {
    disableOwnerOtpFixtures();
    if (socketServer) {
      await new Promise<void>((resolve) => socketServer.close(() => resolve()));
    }
    await closeDatabase();
    if (schemaCreated && configuredTestDatabaseUrl) {
      const adminPool = new pg.Pool({ connectionString: directTestConnectionString(configuredTestDatabaseUrl) });
      try {
        await adminPool.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`);
      } finally {
        await adminPool.end();
      }
    }
    delete process.env.DB_SCHEMA;
    if (configuredDatabaseUrl) process.env.DATABASE_URL = configuredDatabaseUrl;
    else delete process.env.DATABASE_URL;
  });

  it('1. Public discovery returns only active restaurants', async () => {
    const res = await request(app).get('/api/public/restaurants').expect(200);
    expect(Array.isArray(res.body.restaurants)).toBe(true);
    expect(res.body.restaurants.length).toBeGreaterThanOrEqual(2);
    for (const r of res.body.restaurants) {
      expect(r.is_active).toBe(1);
    }
  });

  it('searches published restaurants by partial name without exposing private fields', async () => {
    const res = await request(app).get('/api/public/restaurants/search').query({ q: 'sAfFrOn' }).expect(200);
    expect(res.body.restaurants.length).toBeGreaterThan(0);
    expect(res.body.restaurants.length).toBeLessThanOrEqual(8);
    for (const restaurant of res.body.restaurants) {
      expect(restaurant.name.toLowerCase()).toContain('saffron');
      expect(restaurant).not.toHaveProperty('email');
      expect(restaurant).not.toHaveProperty('phone');
      expect(restaurant).not.toHaveProperty('wifi_password');
    }
    await request(app).get('/api/public/restaurants/search').query({ q: 'a' }).expect(400);
    const slug = res.body.restaurants[0].slug as string;
    await request(app).get('/api/public/r/' + encodeURIComponent(slug) + '/menu').expect(200);
    const fixture = await runWithDatabaseTenantContext(() => {
      setDatabasePublicLookup(true);
      return db.prepare('SELECT id FROM restaurants WHERE slug = ?').get<{ id: string }>(slug);
    });
    expect(fixture).toBeDefined();
    const updateFixture = (sql: string) => withDatabaseTenant(fixture!.id, () =>
      db.prepare(sql).run(fixture!.id));
    try {
      await updateFixture('UPDATE restaurants SET is_active = 0 WHERE id = ?');
      const inactive = await request(app).get('/api/public/restaurants/search').query({ q: 'saffron' }).expect(200);
      expect(inactive.body.restaurants.map((r: { slug: string }) => r.slug)).not.toContain(slug);
      await updateFixture('UPDATE restaurants SET is_active = 1, onboarding_completed = 0 WHERE id = ?');
      const unpublished = await request(app).get('/api/public/restaurants/search').query({ q: 'saffron' }).expect(200);
      expect(unpublished.body.restaurants.map((r: { slug: string }) => r.slug)).not.toContain(slug);
    } finally {
      await updateFixture('UPDATE restaurants SET is_active = 1, onboarding_completed = 1 WHERE id = ?');
    }
  });

  it('2. Registration validation rejects invalid email, weak password, missing veg confirmation, and rolls back cleanly', async () => {
    const badEmail = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Test Veg', ownerName: 'Owner', email: 'not-an-email', password: 'Strong@Password123', vegetarianConfirmed: true,
    });
    expect(badEmail.status).toBe(400);

    const weakPwd = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Test Veg', ownerName: 'Owner', email: 'weak@testveg.in', password: '123', vegetarianConfirmed: true,
    });
    expect(weakPwd.status).toBe(400);

    const noVeg = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Test Veg', slug: 'test-veg', ownerName: 'Owner', email: 'noveg@testveg.in',
      password: 'Strong@Password123', confirmPassword: 'Strong@Password123', consent: true,
      restaurantType: 'PURE_VEG', vegetarianConfirmed: false,
    });
    expect(noVeg.status).toBe(400);

    const dupEmail = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Dup Veg', slug: 'dup-veg-t10', ownerName: 'Owner', email: 'owner@saffronember.com',
      password: 'Strong@Password123', confirmPassword: 'Strong@Password123', consent: true,
      restaurantType: 'PURE_VEG', vegetarianConfirmed: true,
    });
    expect(dupEmail.status).toBe(409);

    expect(await db.prepare('SELECT id FROM users WHERE email = ?').get('weak@testveg.in')).toBeUndefined();
    expect(await db.prepare('SELECT id FROM users WHERE email = ?').get('noveg@testveg.in')).toBeUndefined();
  });

  it('3. RBAC permission matrix enforces strict role boundaries across all operational and admin endpoints', async () => {
    const owner = (await loginAs('owner@saffronember.com', 'Owner@123')).token;
    const manager = (await loginAs('manager@saffronember.com', 'Manager@123')).token;
    const kitchen = (await loginAs('kitchen@saffronember.com', 'Kitchen@123')).token;
    const waiter = (await loginAs('waiter2@saffronember.com', 'Waiter@123')).token;
    const cashier = (await loginAs('cashier@saffronember.com', 'Cashier@123')).token;
    const superAdmin = (await loginAs('admin@nirvaantech.com', 'Admin@123')).token;
    const customerEntry = await openAuthorizedTable('saffron-ember', 'T04');
    expect(customerEntry.status).toBe(200);

    // Unauthenticated
    await request(app).get('/api/owner/overview').expect(401);
    await request(app).get('/api/kitchen/queue').expect(401);
    await request(app).get('/api/waiter/overview').expect(401);
    await request(app).get('/api/cashier/overview').expect(401);
    await request(app).get('/api/admin/overview').expect(401);

    // Customer cookie cannot access staff APIs
    await asCustomer(request(app).get('/api/owner/overview'), customerEntry).expect(401);
    await asCustomer(request(app).get('/api/kitchen/queue'), customerEntry).expect(401);
    await asCustomer(request(app).get('/api/cashier/overview'), customerEntry).expect(401);

    // Kitchen cannot access owner finances, waiter, cashier, or admin
    await request(app).get('/api/owner/overview').set('Authorization', `Bearer ${kitchen}`).expect(403);
    await request(app).get('/api/waiter/overview').set('Authorization', `Bearer ${kitchen}`).expect(403);
    await request(app).get('/api/cashier/overview').set('Authorization', `Bearer ${kitchen}`).expect(403);
    await request(app).get('/api/admin/overview').set('Authorization', `Bearer ${kitchen}`).expect(403);

    // Waiter cannot change menu prices or access cashier/kitchen/admin
    await request(app).patch('/api/owner/menu-items/item_01').set('Authorization', `Bearer ${waiter}`).send({ price: 1 }).expect(403);
    await request(app).get('/api/cashier/overview').set('Authorization', `Bearer ${waiter}`).expect(403);
    await request(app).get('/api/kitchen/queue').set('Authorization', `Bearer ${waiter}`).expect(403);
    await request(app).get('/api/admin/overview').set('Authorization', `Bearer ${waiter}`).expect(403);

    // Cashier cannot access owner settings/staff or admin
    await request(app).put('/api/owner/settings').set('Authorization', `Bearer ${cashier}`).send({ name: 'Hacked' }).expect(403);
    await request(app).get('/api/admin/overview').set('Authorization', `Bearer ${cashier}`).expect(403);

    // Manager cannot perform owner-only actions (settings, staff invite, coupons)
    await request(app).put('/api/owner/settings').set('Authorization', `Bearer ${manager}`).send({ name: 'Hacked' }).expect(403);
    await request(app).post('/api/owner/staff/invite').set('Authorization', `Bearer ${manager}`).send({ name: 'X', email: 'x@x.com', role: 'WAITER' }).expect(403);
    await request(app).post('/api/owner/coupons').set('Authorization', `Bearer ${manager}`).send({ code: 'FREE', title: 'Free', rewardType: 'PERCENT', value: 100 }).expect(403);
    await request(app).get('/api/admin/overview').set('Authorization', `Bearer ${manager}`).expect(403);

    // Owner cannot access Super Admin
    await request(app).get('/api/admin/overview').set('Authorization', `Bearer ${owner}`).expect(403);

    // Super Admin can access admin overview
    await request(app).get('/api/admin/overview').set('Authorization', `Bearer ${superAdmin}`).expect(200);
  });

  it('4. Owner and Admin database mutations properly await persistence and return created/updated records', async () => {
    const owner = (await loginAs('owner@saffronember.com', 'Owner@123')).token;
    const superAdmin = (await loginAs('admin@nirvaantech.com', 'Admin@123')).token;

    // POST /ingredients
    const ingRes = await request(app)
      .post('/api/owner/ingredients')
      .set('Authorization', `Bearer ${owner}`)
      .send({ name: 'T10 Cardamom', unit: 'g', stockQty: 250, minThreshold: 50, costPerUnit: 2.5 });
    expect(ingRes.status).toBe(201);
    expect(ingRes.body.ingredient?.id).toBeTruthy();
    expect(ingRes.body.ingredient?.name).toBe('T10 Cardamom');

    // POST /coupons
    const cpnRes = await request(app)
      .post('/api/owner/coupons')
      .set('Authorization', `Bearer ${owner}`)
      .send({ code: 'T10SAVE', title: '10% Off', rewardType: 'PERCENT', value: 10, minOrderAmount: 100, expiryDays: 7 });
    expect(cpnRes.status).toBe(201);
    expect(cpnRes.body.coupon?.code).toBe('T10SAVE');

    // POST /games/questions
    const qRes = await request(app)
      .post('/api/owner/games/questions')
      .set('Authorization', `Bearer ${owner}`)
      .send({ gameCode: 'FOOD_TRIVIA', prompt: 'Which spice is saffron?', options: ['Kesar', 'Haldi'], correctIndex: 0 });
    expect(qRes.status).toBe(201);
    expect(qRes.body.question?.id).toBeTruthy();

    // POST /games/rewards
    const rewRes = await request(app)
      .post('/api/owner/games/rewards')
      .set('Authorization', `Bearer ${owner}`)
      .send({ title: 'Free Lassi', rewardType: 'FREE_ITEM', value: 120, pointsCost: 50 });
    expect(rewRes.status).toBe(201);
    expect(rewRes.body.reward?.id).toBeTruthy();

    // POST /games/campaigns
    const cmpRes = await request(app)
      .post('/api/owner/games/campaigns')
      .set('Authorization', `Bearer ${owner}`)
      .send({ title: 'T10 Festive', targetGameCode: 'SPIN_WIN', rewardText: '15% off' });
    expect(cmpRes.status).toBe(201);
    expect(cmpRes.body.campaign?.id).toBeTruthy();

    // Admin PATCH /users/:userId/status must await update before responding
    const waiterRow = await db.prepare("SELECT id FROM users WHERE email = 'waiter@saffronember.com'").get() as { id: string };
    await request(app)
      .patch(`/api/admin/users/${waiterRow.id}/status`)
      .set('Authorization', `Bearer ${superAdmin}`)
      .send({ isActive: false })
      .expect(200);
    const afterDisable = await db.prepare('SELECT is_active FROM users WHERE id = ?').get(waiterRow.id) as { is_active: number };
    expect(afterDisable.is_active).toBe(0);

    // Re-enable waiter
    await request(app)
      .patch(`/api/admin/users/${waiterRow.id}/status`)
      .set('Authorization', `Bearer ${superAdmin}`)
      .send({ isActive: true })
      .expect(200);
    const afterEnable = await db.prepare('SELECT is_active FROM users WHERE id = ?').get(waiterRow.id) as { is_active: number };
    expect(afterEnable.is_active).toBe(1);
  });

  it('5. Menu validation rejects negative/invalid prices, discounts, cross-tenant categories, and protects historical orders on delete', async () => {
    const owner = (await loginAs('owner@saffronember.com', 'Owner@123')).token;
    const coastalOwner = (await loginAs('owner@coastalspice.com', 'Coastal@123')).token;

    // Negative price
    await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${owner}`)
      .send({ categoryId: 'cat_starters', name: 'Bad Price', price: -50 })
      .expect(400);

    // Non-numeric price
    await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${owner}`)
      .send({ categoryId: 'cat_starters', name: 'NaN Price', price: 'not-a-number' })
      .expect(400);

    // Invalid discount
    await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${owner}`)
      .send({ categoryId: 'cat_starters', name: 'Bad Discount', price: 100, discountPercent: 150 })
      .expect(400);

    // Cross-tenant category ID
    const coastalCats = await request(app).get('/api/owner/menu').set('Authorization', `Bearer ${coastalOwner}`).expect(200);
    const coastalCatId = coastalCats.body.categories[0].id;
    const crossCatRes = await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${owner}`)
      .send({ categoryId: coastalCatId, name: 'Cross Cat', price: 100 });
    expect(crossCatRes.status).toBe(400);

    // Deleting a menu item with historical orders returns 409 (not 500)
    const entry = await openAuthorizedTable('saffron-ember', 'T04');
    await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({ tableSessionId: entry.body.tableSession.id, idempotencyKey: 't10-del-guard', items: [{ menuItemId: 'item_01', quantity: 1 }] })
      .expect(201);

    const delRes = await request(app)
      .delete('/api/owner/menu-items/item_01')
      .set('Authorization', `Bearer ${owner}`);
    expect(delRes.status).toBe(409);
  });

  it('6. Razorpay webhook rejects invalid/missing/modified signatures and deduplicates replayed events', async () => {
    vi.stubEnv('RAZORPAY_WEBHOOK_SECRET', 'whsec_task10_test_secret');
    try {
      const payload = JSON.stringify({ id: 'evt_t10_unique_1', event: 'payment.captured', payload: { payment: { entity: { id: 'pay_unmatched', order_id: 'ord_unmatched', amount: 10000, currency: 'INR', status: 'captured' } } } });
      const validSig = crypto.createHmac('sha256', 'whsec_task10_test_secret').update(payload).digest('hex');

      // Missing signature
      await request(app).post('/api/public/webhooks/razorpay').set('Content-Type', 'application/json').send(payload).expect(400);
      // Invalid signature
      await request(app).post('/api/public/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', 'bad').send(payload).expect(400);
      // Valid signature, unique event id
      const ok1 = await request(app)
        .post('/api/public/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validSig)
        .set('x-razorpay-event-id', 'evt_t10_unique_1')
        .send(payload);
      expect(ok1.status).toBe(200);

      // Replayed event id is deduplicated
      const ok2 = await request(app)
        .post('/api/public/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validSig)
        .set('x-razorpay-event-id', 'evt_t10_unique_1')
        .send(payload);
      expect(ok2.status).toBe(200);
      expect(ok2.body.duplicate).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('7. Logout-all revokes all active sessions and prevents further protected API access', async () => {
    const login1 = await loginAs('waiter2@saffronember.com', 'Waiter@123');
    const login2 = await loginAs('waiter2@saffronember.com', 'Waiter@123');

    await request(app).get('/api/waiter/overview').set('Authorization', `Bearer ${login1.token}`).expect(200);
    await request(app).get('/api/waiter/overview').set('Authorization', `Bearer ${login2.token}`).expect(200);

    const csrf = cookieValue(login1.cookies, 'easydine_csrf');
    await request(app)
      .post('/api/auth/logout-all')
      .set('Authorization', `Bearer ${login1.token}`)
      .set('Cookie', login1.cookies)
      .set('x-csrf-token', csrf)
      .expect(200);

    await request(app).get('/api/waiter/overview').set('Authorization', `Bearer ${login1.token}`).expect(401);
    await request(app).get('/api/waiter/overview').set('Authorization', `Bearer ${login2.token}`).expect(401);
  });

  it('8. Restricted NOBYPASSRLS role enforces tenant isolation across orders, bills, and menu_items', async () => {
    if (!process.env.TEST_APP_DATABASE_URL) throw new Error('Restricted test application URL required');
    const setupUrl = new URL(directTestConnectionString(process.env.TEST_APP_DATABASE_URL));
    await provisionRestrictedTestRole(testSchema, directTestConnectionString(configuredTestDatabaseUrl!),
      setupUrl.toString(), configuredDatabaseUrl);
    const restricted = createDatabase(setupUrl.toString());
    try {
      const roleCheck = await restricted.prepare('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user').get() as any;
      expect(roleCheck).toMatchObject({ rolsuper: false, rolbypassrls: false });

      // Without tenant context: 0 rows visible
      expect(await restricted.prepare('SELECT id FROM menu_items').all()).toEqual([]);
      expect(await restricted.prepare('SELECT id FROM orders').all()).toEqual([]);

      // With Saffron & Ember context: only Saffron & Ember rows visible
      const saffronItems = await withDatabaseTenant('rest_saffron_ember', () =>
        restricted.prepare('SELECT DISTINCT restaurant_id FROM menu_items').all()
      );
      expect(saffronItems).toEqual([{ restaurant_id: 'rest_saffron_ember' }]);

      // With Coastal Spice context: only Coastal Spice rows visible
      const coastalItems = await withDatabaseTenant('rest_coastal_spice', () =>
        restricted.prepare('SELECT DISTINCT restaurant_id FROM menu_items').all()
      );
      expect(coastalItems).toEqual([{ restaurant_id: 'rest_coastal_spice' }]);
    } finally {
      await restricted.close();
    }
  });

  it('9. Registration systemAccess context is isolated and never leaks after errors or completion', async () => {
    const { getDatabaseTenantContext, runWithDatabaseTenantContext } = await import('../server/db/tenant-context.ts');
    // Failed registration (duplicate slug)
    await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Saffron Dup',
      slug: 'saffron-ember',
      ownerName: 'Attacker',
      email: 'attacker@saffron.in',
      password: 'Strong@Password123',
      confirmPassword: 'Strong@Password123',
      consent: true,
      restaurantType: 'MIXED',
      vegetarianConfirmed: true,
    }).expect(409);

    // Subsequent context outside registration must have systemAccess = false and tenantId = null
    const ctxAfter = runWithDatabaseTenantContext(() => getDatabaseTenantContext());
    expect(ctxAfter.systemAccess).toBe(false);
    expect(ctxAfter.tenantId).toBeNull();
  });

  it('rejects an old table QR after rotation and requires a PIN for the new QR', async () => {
    const owner = await loginAs('owner@saffronember.com', 'Owner@123');
    const table = await db.prepare(`SELECT t.id, t.qr_token FROM tables t
      JOIN restaurants r ON r.id = t.restaurant_id WHERE r.slug = ? AND t.table_number = ?`)
      .get('saffron-ember', 'T04') as { id: string; qr_token: string };
    const rotated = await request(app).post(`/api/owner/tables/${table.id}/regenerate-qr`)
      .set('Authorization', `Bearer ${owner.token}`).expect(200);
    expect(rotated.body.qrToken).not.toBe(table.qr_token);
    const old = await request(app).get('/api/public/r/saffron-ember/table/T04')
      .query({ qr: table.qr_token }).expect(403);
    expect(old.body.requiresPin).toBe(false);
    const current = await request(app).get('/api/public/r/saffron-ember/table/T04')
      .query({ qr: rotated.body.qrToken }).expect(403);
    expect(current.body.requiresPin).toBe(true);
    expect(current.body.tableSession).toBeUndefined();
  });
});

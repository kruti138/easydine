import { withDatabaseTenant } from '../server/db/tenant-context.ts';
import crypto from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import request from 'supertest';
import pg from 'pg';
import { io as createSocketClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { assertRestrictedApplicationRole, closeDatabase, createDatabase, initDatabase, runMigrations, setDbForTest, type Database, withTransaction } from '../server/db/database.ts';
import { seedDatabase } from '../server/db/seed.ts';
import { createTotpSecret, encryptTotpSecret, generateTotpCode, hashTablePin, sha256 } from '../server/lib/secure-tokens.ts';
import { getTestEmailOutbox } from '../server/services/email.ts';
import { initSocketIO } from '../server/services/socket.ts';

let app: ReturnType<typeof createApp>;
let socketHttpServer: HttpServer;
let socketServer: ReturnType<typeof initSocketIO>;
let socketServerPort: number;
let db: Database;
const testSchema = `easydine_test_${process.pid}_${Date.now()}`;
let schemaCreated = false;
const configuredDatabaseUrl = process.env.DATABASE_URL;
const configuredTestDatabaseUrl = process.env.TEST_DATABASE_URL;
const configuredTestAppDatabaseUrl = configuredTestDatabaseUrl?.includes('127.0.0.1')
  ? undefined
  : process.env.TEST_APP_DATABASE_URL;
const ownerTotpSecrets = new Map<string, string>();

function customerCookie(response: any): string {
  const cookies = (response.headers['set-cookie'] || []) as string[];
  return cookies.filter((cookie) => cookie.startsWith('easydine_customer_'))
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ');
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

function asCustomer(testRequest: any, response: any): any {
  const cookie = customerCookie(response);
  if (!cookie) throw new Error('Customer session cookie was not set');
  return testRequest.set('Cookie', cookie);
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

async function loginAs(email: string, password: string): Promise<string> {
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
    return verified.body.token as string;
  }
  expect(res.body.token).toBeTruthy();
  return res.body.token as string;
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
  const qr = await getTableQr(slug, tableNumber);
  return request(app).get(`/api/public/r/${slug}/table/${tableNumber}?qr=${encodeURIComponent(qr)}`);
}

describe('RestaurantOS End-to-End SaaS & Wait & Play Workflows', () => {
  beforeAll(async () => {
    if (!configuredTestDatabaseUrl) {
      throw new Error('TEST_DATABASE_URL must point to a dedicated disposable PostgreSQL database');
    }
    if (configuredDatabaseUrl && sameDatabaseTarget(configuredTestDatabaseUrl, configuredDatabaseUrl)) {
      throw new Error('Refusing to run destructive workflow tests against the DATABASE_URL target');
    }
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Refusing to run workflow tests when NODE_ENV=production');
    }
    process.env.NODE_ENV = 'test';
    process.env.VITEST = 'true';
    process.env.JWT_SECRET = crypto.randomBytes(48).toString('base64url');
    process.env.TABLE_PIN_PEPPER = crypto.randomBytes(32).toString('base64');
    process.env.TOTP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
    process.env.APP_URL = 'http://localhost:3000';

    const connectionString = directTestConnectionString(configuredTestDatabaseUrl);
    const adminPool = new pg.Pool({ connectionString });
    try {
      await adminPool.query(`CREATE SCHEMA "${testSchema}"`);
      schemaCreated = true;
    } finally {
      await adminPool.end();
    }

    process.env.DATABASE_URL = connectionString;
    process.env.DB_SCHEMA = testSchema;
    db = initDatabase();
    setDbForTest(db);
    await runMigrations(db);
    await seedDatabase(db);
    if (configuredTestAppDatabaseUrl) {
      if (!sameDatabaseTarget(configuredTestAppDatabaseUrl, configuredTestDatabaseUrl)) {
        throw new Error('TEST_APP_DATABASE_URL must target the same disposable PostgreSQL database as TEST_DATABASE_URL');
      }
      await closeDatabase();
      db = createDatabase(directTestConnectionString(configuredTestAppDatabaseUrl));
      setDbForTest(db);
      await assertRestrictedApplicationRole(db);
    }
    for (const [email, userId] of [
      ['owner@saffronember.com', 'usr_owner_saffron'],
      ['owner@coastalspice.com', 'usr_owner_coastal'],
    ]) {
      const secret = createTotpSecret();
      ownerTotpSecrets.set(email, secret);
      await db.prepare(`
        INSERT INTO user_mfa (user_id, secret_encrypted, enabled_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
      `).run(userId, encryptTotpSecret(secret));
    }
    app = createApp();
    socketHttpServer = createServer(app);
    socketServer = initSocketIO(socketHttpServer);
    await new Promise<void>((resolve, reject) => {
      socketHttpServer.once('error', reject);
      socketHttpServer.listen(0, '127.0.0.1', () => {
        const address = socketHttpServer.address();
        if (!address || typeof address === 'string') {
          reject(new Error('Socket test server did not bind a TCP port'));
          return;
        }
        socketServerPort = address.port;
        resolve();
      });
    });
  }, 120_000);

  afterAll(async () => {
    if (socketServer) {
      await new Promise<void>((resolve) => socketServer.close(() => resolve()));
    }
    if (socketHttpServer?.listening) {
      await new Promise<void>((resolve, reject) => {
        socketHttpServer.close((error) => error ? reject(error) : resolve());
      });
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

  it('rolls back a PostgreSQL transaction when the callback fails', async () => {
    const slug = `rollback-${Date.now()}`;
    await expect(
      withTransaction(async (txDb) => {
        await txDb
          .prepare('INSERT INTO restaurants (id, slug, name) VALUES (?, ?, ?)')
          .run(`rollback_${Date.now()}`, slug, 'Rollback Test');
        throw new Error('force rollback');
      })
    ).rejects.toThrow('force rollback');

    expect(await db.prepare('SELECT id FROM restaurants WHERE slug = ?').get(slug)).toBeUndefined();
  });

  it('rejects forged PostgreSQL tenant and system context without a signed backend context', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        SELECT set_config('app.tenant_id', 'forged-tenant', true),
               set_config('app.system_access', 'true', true),
               set_config('app.auth_lookup', 'true', true),
               set_config('app.context_signature', repeat('0', 64), true)
      `);
      const result = await client.query(`SELECT easydine_private.context_valid() AS valid`);
      expect(result.rows[0].valid).toBe(false);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  it('rotates refresh tokens concurrently and revokes a reused token family', async () => {
    const login = await request(app).post('/api/auth/login').send({
      email: 'cashier@saffronember.com',
      password: 'Cashier@123',
    });
    expect(login.status).toBe(200);
    const oldCookies = authCookie(login);
    const oldRefreshToken = cookieValue(oldCookies, 'easydine_refresh');
    const csrfToken = cookieValue(oldCookies, 'easydine_csrf');
    const refresh = () => request(app)
      .post('/api/auth/refresh')
      .set('Cookie', oldCookies)
      .set('X-CSRF-Token', csrfToken);

    const [first, concurrent] = await Promise.all([refresh(), refresh()]);
    expect(first.status).toBe(200);
    expect(concurrent.status).toBe(200);
    const firstSessionId = JSON.parse(Buffer.from(first.body.token.split('.')[1], 'base64url').toString('utf8')).sessionId;
    const concurrentSessionId = JSON.parse(Buffer.from(concurrent.body.token.split('.')[1], 'base64url').toString('utf8')).sessionId;
    expect(firstSessionId).toBe(concurrentSessionId);
    const rotatedCookies = authCookie(first);
    expect(cookieValue(rotatedCookies, 'easydine_refresh')).not.toBe(oldRefreshToken);
    const oldSession = await db.prepare(`
      SELECT id, family_id FROM auth_sessions WHERE refresh_token_hash = ?
    `).get(sha256(oldRefreshToken)) as { id: string; family_id: string };
    const activeFamilySessions = await db.prepare(`
      SELECT COUNT(*) AS count FROM auth_sessions
      WHERE family_id = ? AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP
    `).get(oldSession.family_id) as { count: number };
    expect(Number(activeFamilySessions.count)).toBe(1);

    await db.prepare(`
      UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP - INTERVAL '30 seconds'
      WHERE id = ?
    `).run(oldSession.id);
    const reused = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', oldCookies)
      .set('X-CSRF-Token', csrfToken);
    expect(reused.status).toBe(401);
    const remainingSessions = await db.prepare(`
      SELECT COUNT(*) AS count FROM auth_sessions
      WHERE family_id = ? AND revoked_at IS NULL
    `).get(oldSession.family_id) as { count: number };
    expect(Number(remainingSessions.count)).toBe(0);

    const revokedAccess = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${first.body.token}`);
    expect(revokedAccess.status).toBe(401);
  });

  it('1. Customer QR ordering calculates totals server-side and deduplicates via idempotencyKey', async () => {
    const entry = await openAuthorizedTable('saffron-ember', 'T04');
    expect(entry.status).toBe(200);
    expect(entry.body.restaurant.slug).toBe('saffron-ember');
    expect(entry.body.table.tableNumber).toBe('T04');
    expect(entry.body.menuItems.length).toBeGreaterThanOrEqual(20);

    const { id: tableSessionId } = entry.body.tableSession;
    const idempotencyKey = 'idem_test_order_001';

    const submitSameOrder = () =>
      asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
        .send({
          tableSessionId,
          idempotencyKey,
          customerName: 'Aarav Patel',
          items: [{ menuItemId: 'item_01', quantity: 2 }],
        });
    const [orderRes1, orderRes2] = await Promise.all([submitSameOrder(), submitSameOrder()]);

    expect([orderRes1.status, orderRes2.status].sort()).toEqual([200, 201]);
    expect(orderRes1.body.order.status).toBe('PENDING');
    expect(orderRes1.body.order.subtotal).toBeGreaterThan(0);
    expect(orderRes1.body.order.total_amount).toBeGreaterThan(orderRes1.body.order.subtotal);

    const duplicateResponse = orderRes1.status === 200 ? orderRes1 : orderRes2;
    expect(duplicateResponse.body.deduplicated).toBe(true);
    expect(orderRes1.body.order.id).toBe(orderRes2.body.order.id);
  });

  it('2. Kitchen Display System processes order lifecycle and Waiter serves it', async () => {
    const kitchenToken = await loginAs('kitchen@saffronember.com', 'Kitchen@123');
    const waiterToken = await loginAs('waiter@saffronember.com', 'Waiter@123');

    const entry = await openAuthorizedTable('saffron-ember', 'T05');
    const { id: tableSessionId } = entry.body.tableSession;

    const placed = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({
        tableSessionId,
        idempotencyKey: 'idem_kitchen_flow_1',
        items: [{ menuItemId: 'item_01', quantity: 1 }],
      });
    const orderId = placed.body.order.id as string;
    const itemId = placed.body.order.items[0].id as string;

    const queue = await request(app).get('/api/kitchen/queue').set('Authorization', `Bearer ${kitchenToken}`);
    expect(queue.status).toBe(200);
    expect(queue.body.orders.some((o: any) => o.id === orderId)).toBe(true);

    const acc = await request(app)
      .post(`/api/kitchen/orders/${orderId}/accept`)
      .set('Authorization', `Bearer ${kitchenToken}`);
    expect(acc.status).toBe(200);
    expect(acc.body.order.status).toBe('ACCEPTED');

    const prep = await request(app)
      .post(`/api/kitchen/orders/${orderId}/start-prep`)
      .set('Authorization', `Bearer ${kitchenToken}`);
    expect(prep.status).toBe(200);
    expect(prep.body.order.status).toBe('PREPARING');

    const ready = await request(app)
      .post(`/api/kitchen/items/${itemId}/ready`)
      .set('Authorization', `Bearer ${kitchenToken}`);
    expect(ready.status).toBe(200);
    expect(ready.body.order.status).toBe('READY');

    const served = await request(app)
      .post(`/api/waiter/orders/${orderId}/serve`)
      .set('Authorization', `Bearer ${waiterToken}`);
    expect(served.status).toBe(200);
    expect(served.body.order.status).toBe('SERVED');
  });

  it('3. Service request workflow: customer sends WATER alert, waiter accepts & completes', async () => {
    const waiterToken = await loginAs('waiter2@saffronember.com', 'Waiter@123');
    const entry = await openAuthorizedTable('saffron-ember', 'T06');
    const { id: tableSessionId } = entry.body.tableSession;

    const srRes = await asCustomer(request(app).post('/api/public/r/saffron-ember/service-requests'), entry)
      .send({ tableSessionId, type: 'WATER', note: '2 chilled bottles' });
    expect(srRes.status).toBe(201);
    const reqId = srRes.body.serviceRequest.id as string;

    const acc = await request(app)
      .post(`/api/waiter/requests/${reqId}/accept`)
      .set('Authorization', `Bearer ${waiterToken}`);
    expect(acc.status).toBe(200);
    expect(acc.body.serviceRequest.status).toBe('ACCEPTED');

    const done = await request(app)
      .post(`/api/waiter/requests/${reqId}/complete`)
      .set('Authorization', `Bearer ${waiterToken}`);
    expect(done.status).toBe(200);
    expect(done.body.serviceRequest.status).toBe('COMPLETED');
  });

  it('4. Cashier billing, split check, discount, payment settlement & recipe inventory deduction', async () => {
    const cashierToken = await loginAs('cashier@saffronember.com', 'Cashier@123');
    const entry = await openAuthorizedTable('saffron-ember', 'T07');
    const { id: tableSessionId } = entry.body.tableSession;

    const paneerBefore = await db.prepare('SELECT stock_qty FROM ingredients WHERE id = ?').get('ing_paneer') as {
      stock_qty: number;
    };

    await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({
        tableSessionId,
        idempotencyKey: crypto.randomUUID(),
        items: [{ menuItemId: 'item_01', quantity: 2 }], // recipe requires 0.25kg paneer * 2 = 0.50kg
      });

    const gen = await request(app)
      .post('/api/cashier/bills/generate')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ tableSessionId });
    expect(gen.status).toBe(201);
    const billId = gen.body.bill.id as string;

    const split = await request(app)
      .post(`/api/cashier/bills/${billId}/split`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ splitCount: 2 });
    expect(split.status).toBe(200);
    expect(split.body.splits).toHaveLength(2);

    const disc = await request(app)
      .post(`/api/cashier/bills/${billId}/discount`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ discountAmount: 50, tipAmount: 40 });
    expect(disc.status).toBe(200);
    expect(disc.body.bill.discount_amount).toBe(50);

    const submitPayment = () =>
      request(app)
        .post(`/api/cashier/bills/${billId}/pay`)
        .set('Authorization', `Bearer ${cashierToken}`)
        .send({ method: 'UPI' });
    const simulatedOnlinePayment = await request(app)
      .post(`/api/cashier/bills/${billId}/pay`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ method: 'RAZORPAY' });
    expect(simulatedOnlinePayment.status).toBe(400);
    const payments = await Promise.all([submitPayment(), submitPayment()]);
    expect(payments.filter((response) => response.status === 200)).toHaveLength(1);
    expect(payments.filter((response) => response.status === 400 || response.status === 409)).toHaveLength(1);
    const pay = payments.find((response) => response.status === 200)!;
    expect(pay.body.bill.status).toBe('PAID');
    expect(pay.body.payment.verification_source).toBe('OFFLINE_STAFF');
    const paidPaymentCount = await db
      .prepare("SELECT COUNT(*) AS count FROM payments WHERE bill_id = ? AND status = 'PAID'")
      .get(billId) as { count: number };
    expect(Number(paidPaymentCount.count)).toBe(1);

    const paneerAfter = await db.prepare('SELECT stock_qty FROM ingredients WHERE id = ?').get('ing_paneer') as {
      stock_qty: number;
    };
    expect(Math.round((paneerBefore.stock_qty - paneerAfter.stock_qty) * 100)).toBe(50);
  });

  it('5. Wait & Play game session anti-cheat, server answer check, duplicate block & loyalty points', async () => {
    const entry = await openAuthorizedTable('saffron-ember', 'T08');
    const { id: tableSessionId } = entry.body.tableSession;
    const start = await asCustomer(request(app).post('/api/games/saffron-ember/start'), entry).send({
      gameCode: 'SPICE_QUIZ',
      playerName: 'Riya',
      tableSessionId,
    });
    expect(start.status).toBe(200);
    expect(start.body.questions.length).toBeGreaterThan(0);
    // Ensure server never leaks correct_index to the client
    expect(start.body.questions[0].correct_index).toBeUndefined();

    const { id: gameSessionId, nonce } = start.body.gameSession;
    const qId = start.body.questions[0].id as string;

    const check = await asCustomer(request(app).post('/api/games/saffron-ember/check-answer'), entry).send({
      gameSessionId,
      nonce,
      questionId: qId,
      selectedIndex: 0,
    });
    expect(check.status).toBe(200);
    expect(typeof check.body.correct).toBe('boolean');

    const complete1 = await asCustomer(request(app).post('/api/games/saffron-ember/complete'), entry).send({
      gameSessionId,
      nonce,
      score: 120,
      durationSecs: 25,
    });
    expect(complete1.status).toBe(200);
    expect(complete1.body.pointsAwarded).toBeGreaterThan(0);
    expect(complete1.body.wallet.points).toBeGreaterThan(50);

    // Duplicate submission must be blocked with 409
    const complete2 = await asCustomer(request(app).post('/api/games/saffron-ember/complete'), entry).send({
      gameSessionId,
      nonce,
      score: 120,
      durationSecs: 25,
    });
    expect(complete2.status).toBe(409);

    const hub = await asCustomer(
      request(app).get(`/api/games/saffron-ember/hub?tableSessionId=${tableSessionId}&playerName=Riya`),
      entry
    );
    expect(hub.status).toBe(200);
    expect(hub.body.leaderboard.some((r: any) => r.player_name === 'Riya')).toBe(true);
  });

  it('6. Spin & Win authoritative spin generates coupon and applies to customer order', async () => {
    // Force deterministic winning coupon slice for test verification
    await db.prepare("UPDATE spin_wheel_slices SET is_active = 0 WHERE restaurant_id = 'rest_saffron_ember'").run();
    await db.prepare(
      `INSERT INTO spin_wheel_slices (id, restaurant_id, label, reward_type, value, color, weight, is_active)
       VALUES ('sw_test_fixed', 'rest_saffron_ember', '₹100 Flat Off', 'FLAT_DISCOUNT', 100, '#f97316', 100, 1)`
    ).run();

    const entry = await openAuthorizedTable('saffron-ember', 'T06');
    const { id: tableSessionId } = entry.body.tableSession;

    const spin = await asCustomer(request(app).post('/api/games/saffron-ember/spin'), entry).send({
      playerName: 'Dev',
      tableSessionId,
    });
    expect(spin.status).toBe(200);
    expect(spin.body.coupon).toBeTruthy();
    const couponCode = spin.body.coupon.code as string;

    const orderRes = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({
        tableSessionId,
        idempotencyKey: 'idem_coupon_order_1',
        couponCode,
        items: [{ menuItemId: 'item_01', quantity: 1 }],
      });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.order.discount_amount).toBe(100);

    // Reusing single-use coupon fails
    const validateAgain = await request(app)
      .post('/api/public/r/saffron-ember/validate-coupon')
      .send({ code: couponCode, subtotal: 500 });
    expect(validateAgain.status).toBe(404);
  });

  it('7. Multiplayer Table Challenge room creation & strict table-session security isolation', async () => {
    const t9 = await openAuthorizedTable('saffron-ember', 'T09');
    const t10 = await openAuthorizedTable('saffron-ember', 'T10');

    const createRoom = await asCustomer(request(app).post('/api/games/saffron-ember/rooms'), t9).send({
      tableSessionId: t9.body.tableSession.id,
      hostName: 'Kabir',
    });
    expect(createRoom.status).toBe(201);
    expect(createRoom.body.room.room_code).toBeTruthy();

    // T09 session sees its room
    const listOwn = await asCustomer(
      request(app).get(`/api/games/saffron-ember/rooms?tableSessionId=${t9.body.tableSession.id}`),
      t9
    );
    expect(listOwn.status).toBe(200);
    expect(listOwn.body.rooms.length).toBeGreaterThanOrEqual(1);

    // A forged table-session ID is rejected without the matching customer cookie.
    const listForged = await request(app).get(
      `/api/games/saffron-ember/rooms?tableSessionId=${t9.body.tableSession.id}`
    ).set('Cookie', customerCookie(t10));
    expect(listForged.status).toBe(403);

    // Different table T10 does not see T09's private table room
    const listOtherTable = await asCustomer(
      request(app).get(`/api/games/saffron-ember/rooms?tableSessionId=${t10.body.tableSession.id}`),
      t10
    );
    expect(listOtherTable.status).toBe(200);
    expect(listOtherTable.body.rooms.some((r: any) => r.id === createRoom.body.room.id)).toBe(false);
  });

  it('8. Strict multi-tenant isolation blocks cross-tenant access between Saffron & Ember and Coastal Spice', async () => {
    const coastalOwnerToken = await loginAs('owner@coastalspice.com', 'Coastal@123');

    // Coastal Spice owner tries to access Saffron & Ember overview via restaurantId parameter
    const crossTenantRes = await request(app)
      .get('/api/owner/overview?restaurantId=rest_saffron_ember')
      .set('Authorization', `Bearer ${coastalOwnerToken}`);
    expect(crossTenantRes.status).toBe(403);

    // Coastal Spice owner's own menu only contains Coastal Spice dishes (no Saffron & Ember dishes)
    const coastalMenu = await request(app)
      .get('/api/owner/menu')
      .set('Authorization', `Bearer ${coastalOwnerToken}`);
    expect(coastalMenu.status).toBe(200);
    expect(coastalMenu.body.items.some((i: any) => i.name === 'Malabar Veg Stew & Appam')).toBe(true);
    expect(coastalMenu.body.items.some((i: any) => i.name === 'Hyderabadi Saffron Dum Biryani')).toBe(false);

    // Waiter role cannot access Owner-only routes
    const waiterToken = await loginAs('waiter@saffronember.com', 'Waiter@123');
    const forbiddenOwner = await request(app)
      .get('/api/owner/overview')
      .set('Authorization', `Bearer ${waiterToken}`);
    expect(forbiddenOwner.status).toBe(403);
  });

  it('9. Owner registration, 7-step onboarding settings, categories CRUD, custom staff sections & staff invitation acceptance', async () => {
    // 1. Register new restaurant owner
    const reg = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Royal Thali House',
      slug: 'royal-thali-house',
      ownerName: 'Kiran Patel',
      email: 'kiran@royalthali.com',
      password: 'Password@123',
      phone: '+91 98250 99887',
      planCode: 'PROFESSIONAL',
      restaurantType: 'GUJARATI_THALI',
      foodCategory: 'Gujarati',
      vegetarianConfirmed: true,
    });
    expect(reg.status).toBe(202);
    const verificationEmail = getTestEmailOutbox().find((email) => email.to === 'kiran@royalthali.com');
    expect(verificationEmail).toBeTruthy();
    const verificationToken = new URL(verificationEmail!.text.match(/https?:\/\/\S+/)![0]).searchParams.get('token');
    expect(verificationToken).toBeTruthy();
    const verified = await request(app).post('/api/auth/email/verify').send({ token: verificationToken });
    expect(verified.status).toBe(200);
    expect(verified.body.mfaSetupRequired).toBe(true);
    const reusedVerification = await request(app).post('/api/auth/email/verify').send({ token: verificationToken });
    expect(reusedVerification.status).toBe(400);
    const mfaSetup = await request(app).post('/api/auth/mfa/setup').send({
      challengeToken: verified.body.challengeToken,
    });
    expect(mfaSetup.status).toBe(200);
    const mfaConfirmed = await request(app).post('/api/auth/mfa/confirm').send({
      challengeToken: verified.body.challengeToken,
      code: generateTotpCode(mfaSetup.body.secret),
    });
    expect(mfaConfirmed.status).toBe(200);
    const ownerToken = mfaConfirmed.body.token as string;

    // 2. Save Steps 1-6 restaurant onboarding settings (Pure Veg, optional GST off, Gujarati+Hindi+English)
    const saveSettings = await request(app)
      .put('/api/owner/settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        restaurantType: 'PURE_VEG',
        foodCategory: 'Gujarati Thali',
        vegetarianConfirmed: true,
        gstRegistered: false,
        taxRate: 0,
        primaryColor: '#f97316',
        secondaryColor: '#10b981',
        menuAppearance: 'cards',
        showFoodImages: true,
        enabledLanguages: ['en', 'gu'],
        paymentMethods: ['CASH', 'UPI'],
        wifiSsid: 'RoyalThali_Guest',
        wifiPassword: 'Thali2026',
        wifiVisible: true,
        address: 'Fixture dining address',
        phone: '+91 90000 00000',
        onboardingCompleted: true,
        onboardingStep: 8,
      });
    expect(saveSettings.status).toBe(200);
    expect(saveSettings.body.restaurant.restaurant_type).toBe('PURE_VEG');
    expect(saveSettings.body.restaurant.gst_registered).toBe(0);
    expect(saveSettings.body.restaurant.onboarding_completed).toBe(1);

    // 3. Public QR menu reflects onboarding settings
    const pubMenu = await openAuthorizedTable('royal-thali-house', 'T01');
    expect(pubMenu.status).toBe(200);
    expect(pubMenu.body.restaurant.restaurantType).toBe('PURE_VEG');
    expect(pubMenu.body.restaurant.languages).toEqual(['en', 'gu']);

    // 4. Create custom staff section + invite a Waiter
    const customSec = await request(app)
      .post('/api/owner/staff-sections')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Bakery', mappedRole: 'KITCHEN_STAFF', description: 'Pastry & Breads' });
    expect(customSec.status).toBe(201);

    const inviteRes = await request(app)
      .post('/api/owner/staff/invite')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        fullName: 'Asha Mehta',
        email: 'asha.waiter@royalthali.com',
        phone: '+91 99000 11223',
        role: 'WAITER',
        departmentName: 'Waiter',
        permissions: ['ORDERS_VIEW'],
      });
    expect(inviteRes.status).toBe(201);
    const inviteToken = new URL(inviteRes.body.inviteUrl).pathname.split('/').pop() as string;

    // 5. Inspect & accept invitation (role is locked to WAITER, bound to Royal Thali House)
    const inspectInv = await request(app).get(`/api/auth/invitation/${inviteToken}`);
    expect(inspectInv.status).toBe(200);
    expect(inspectInv.body.invitation.role).toBe('WAITER');
    expect(inspectInv.body.restaurant.slug).toBe('royal-thali-house');

    const acceptInv = await request(app).post('/api/auth/accept-invitation').send({
      token: inviteToken,
      password: 'WaiterPass@123',
    });
    expect(acceptInv.status).toBe(200);
    expect(acceptInv.body.user.role).toBe('WAITER');
    expect(acceptInv.body.user.restaurantId).toBe(mfaConfirmed.body.user.restaurantId);

    const waiterTokenNew = acceptInv.body.token as string;
    // Waiter can access waiter endpoint for their restaurant, blocked from owner & admin & cross-tenant
    const waiterOv = await request(app)
      .get('/api/waiter/overview')
      .set('Authorization', `Bearer ${waiterTokenNew}`);
    expect(waiterOv.status).toBe(200);

    const blockedOwner = await request(app)
      .get('/api/owner/overview')
      .set('Authorization', `Bearer ${waiterTokenNew}`);
    expect(blockedOwner.status).toBe(403);

    const resetRequest = await request(app).post('/api/auth/password/forgot').send({ email: 'kiran@royalthali.com' });
    expect(resetRequest.status).toBe(202);
    const resetEmail = getTestEmailOutbox()
      .filter((email) => email.to === 'kiran@royalthali.com' && email.subject.toLowerCase().includes('reset'))
      .slice(-1)[0];
    expect(resetEmail).toBeTruthy();
    const resetToken = new URL(resetEmail!.text.match(/https?:\/\/\S+/)![0]).searchParams.get('token');
    expect(resetToken).toBeTruthy();
    const changedPassword = 'NewOwnerPassword@123';
    const passwordReset = await request(app).post('/api/auth/password/reset').send({
      token: resetToken,
      password: changedPassword,
    });
    expect(passwordReset.status).toBe(200);
    const reusedReset = await request(app).post('/api/auth/password/reset').send({
      token: resetToken,
      password: changedPassword,
    });
    expect(reusedReset.status).toBe(400);
    const expiredResetToken = crypto.randomBytes(32).toString('base64url');
    await db.prepare(`
      INSERT INTO auth_one_time_tokens (id, user_id, token_hash, purpose, expires_at)
      VALUES (?, ?, ?, 'PASSWORD_RESET', CURRENT_TIMESTAMP - INTERVAL '1 minute')
    `).run(`expired_${crypto.randomUUID()}`, mfaConfirmed.body.user.id, sha256(expiredResetToken));
    const expiredReset = await request(app).post('/api/auth/password/reset').send({
      token: expiredResetToken,
      password: changedPassword,
    });
    expect(expiredReset.status).toBe(400);
    const invalidatedOwnerSession = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(invalidatedOwnerSession.status).toBe(401);

    const recoveryCode = mfaConfirmed.body.recoveryCodes[0] as string;
    const recoveryLogin = await request(app).post('/api/auth/login').send({
      email: 'kiran@royalthali.com',
      password: changedPassword,
    });
    expect(recoveryLogin.body.mfaRequired).toBe(true);
    const recoveryVerified = await request(app).post('/api/auth/mfa/verify').send({
      challengeToken: recoveryLogin.body.challengeToken,
      code: recoveryCode,
    });
    expect(recoveryVerified.status).toBe(200);

    const recoveryReuseLogin = await request(app).post('/api/auth/login').send({
      email: 'kiran@royalthali.com',
      password: changedPassword,
    });
    expect(recoveryReuseLogin.body.mfaRequired).toBe(true);
    const recoveryReuse = await request(app).post('/api/auth/mfa/verify').send({
      challengeToken: recoveryReuseLogin.body.challengeToken,
      code: recoveryCode,
    });
    expect(recoveryReuse.status).toBe(401);
  });

  it('10. Customer order isolation, Help single-waiter assignment + 4-stage lifecycle, dynamic menu move/edit, and per-user theme preferences', async () => {
    // 1. Customer order isolation on the same table
    const entry = await openAuthorizedTable('saffron-ember', 'T02');
    const entryB = await openAuthorizedTable('saffron-ember', 'T02');
    const { id: tableSessionId } = entry.body.tableSession;

    const ordCustA = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({
        tableSessionId,
        idempotencyKey: crypto.randomUUID(),
        items: [{ menuItemId: 'item_01', quantity: 1 }],
      });
    expect(ordCustA.status).toBe(201);

    const ordCustB = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entryB)
      .send({
        tableSessionId,
        idempotencyKey: crypto.randomUUID(),
        items: [{ menuItemId: 'item_02', quantity: 1 }],
      });
    expect(ordCustB.status).toBe(201);

    const cashierToken = await loginAs('cashier@saffronember.com', 'Cashier@123');
    const sharedBill = await request(app)
      .post('/api/cashier/bills/generate')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ tableSessionId });
    expect(sharedBill.status).toBe(201);

    const sessA = await asCustomer(
      request(app).get(`/api/public/r/saffron-ember/session/${tableSessionId}`),
      entry
    );
    expect(sessA.status).toBe(200);
    expect(sessA.body.orders.some((o: any) => o.id === ordCustA.body.order.id)).toBe(true);
    expect(sessA.body.orders.some((o: any) => o.id === ordCustB.body.order.id)).toBe(false);
    expect(sessA.body.bill).toBeFalsy();
    expect(sessA.body.payments).toEqual([]);

    const sharedBillRequest = await asCustomer(
      request(app).post('/api/public/r/saffron-ember/bill/request'),
      entry
    ).send({ tableSessionId });
    expect(sharedBillRequest.status).toBe(409);

    const sharedBillPayment = await asCustomer(
      request(app).post('/api/public/r/saffron-ember/bill/pay'),
      entry
    ).send({
      tableSessionId,
      billId: sharedBill.body.bill.id,
      method: 'CASH',
    });
    expect(sharedBillPayment.status).toBe(409);

    // 2. Customer Help request -> single waiter claim -> In Progress -> Completed
    const helpRes = await asCustomer(request(app).post('/api/public/r/saffron-ember/service-requests'), entry)
      .send({
        tableSessionId,
        type: 'ASSISTANCE',
        note: 'Need help with spicy options',
      });
    expect(helpRes.status).toBe(201);
    const helpId = helpRes.body.serviceRequest.id as string;

    const waiter1Token = await loginAs('waiter@saffronember.com', 'Waiter@123');
    const waiter2Token = await loginAs('waiter2@saffronember.com', 'Waiter@123');

    const acc1 = await request(app)
      .post(`/api/waiter/requests/${helpId}/accept`)
      .set('Authorization', `Bearer ${waiter1Token}`);
    expect(acc1.status).toBe(200);
    expect(acc1.body.serviceRequest.status).toBe('ACCEPTED');
    expect(acc1.body.serviceRequest.accepted_by_name).toBe('Rohan Verma');

    // Second waiter cannot accept an already-accepted request
    const acc2 = await request(app)
      .post(`/api/waiter/requests/${helpId}/accept`)
      .set('Authorization', `Bearer ${waiter2Token}`);
    expect(acc2.status).toBe(409);

    // Second waiter cannot complete another waiter's assigned request
    const comp2 = await request(app)
      .post(`/api/waiter/requests/${helpId}/complete`)
      .set('Authorization', `Bearer ${waiter2Token}`);
    expect(comp2.status).toBe(403);

    const prog1 = await request(app)
      .post(`/api/waiter/requests/${helpId}/in-progress`)
      .set('Authorization', `Bearer ${waiter1Token}`);
    expect(prog1.status).toBe(200);
    expect(prog1.body.serviceRequest.status).toBe('IN_PROGRESS');

    const comp1 = await request(app)
      .post(`/api/waiter/requests/${helpId}/complete`)
      .set('Authorization', `Bearer ${waiter1Token}`);
    expect(comp1.status).toBe(200);
    expect(comp1.body.serviceRequest.status).toBe('COMPLETED');

    // 3. Dynamic menu sections + Vegan item + move item between sections
    const ownerToken = await loginAs('owner@saffronember.com', 'Owner@123');
    const sec1 = await request(app)
      .post('/api/owner/categories')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Vegan Bowls', dietaryType: 'VEG' });
    expect(sec1.status).toBe(201);
    const sec2 = await request(app)
      .post('/api/owner/categories')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Chef Specials', dietaryType: 'VEGETARIAN' });
    expect(sec2.status).toBe(201);

    const newItem = await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Quinoa Khichdi Bowl',
        categoryId: sec1.body.category.id,
        price: 320,
        dietaryType: 'VEGAN',
        description: 'Plant-based superfood bowl',
      });
    expect(newItem.status).toBe(201);
    expect(newItem.body.item.dietary_type).toBe('VEGAN');

    const movedItem = await request(app)
      .patch(`/api/owner/menu-items/${newItem.body.item.id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ categoryId: sec2.body.category.id, price: 350 });
    expect(movedItem.status).toBe(200);
    expect(movedItem.body.item.category_id).toBe(sec2.body.category.id);
    expect(movedItem.body.item.price).toBe(350);

    // 4. Per-user theme preferences isolation (Waiter 1 vs Waiter 2)
    const prefRes = await request(app)
      .put('/api/auth/preferences')
      .set('Authorization', `Bearer ${waiter1Token}`)
      .send({ themeMode: 'light', themeColor: '#10b981', language: 'gu' });
    expect(prefRes.status).toBe(200);
    expect(prefRes.body.preferences.themeMode).toBe('light');

    const me1 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${waiter1Token}`);
    expect(me1.body.user.preferences.themeMode).toBe('light');
    expect(me1.body.user.preferences.themeColor).toBe('#10b981');

    const me2 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${waiter2Token}`);
    expect(me2.body.user.preferences.themeMode).toBe('dark');
    expect(me2.body.user.preferences.themeColor).toBe('#f97316');
  });

  it('11. Pure Vegetarian platform enforcement rejects non-veg entries and excludes legacy non-veg rows publicly', async () => {
    // Reject registration without vegetarianConfirmed: true
    const regNoConfirm = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Green Leaf Cafe',
      slug: 'green-leaf-cafe',
      ownerName: 'Rohan Desai',
      email: 'rohan@greenleaf.com',
      password: 'Password@123',
      restaurantType: 'VEG_CAFE',
    });
    expect(regNoConfirm.status).toBe(400);

    // Reject registration with mixed/non-veg restaurant type
    const regNonVeg = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Mixed Grill Bistro',
      slug: 'mixed-grill',
      ownerName: 'Dev Mehta',
      email: 'dev@mixedgrill.com',
      password: 'Password@123',
      restaurantType: 'BOTH',
      vegetarianConfirmed: true,
    });
    expect(regNonVeg.status).toBe(400);

    // Owner cannot create NON_VEG item/category or switch restaurantType to BOTH
    const ownerToken = await loginAs('owner@saffronember.com', 'Owner@123');
    const badSettings = await request(app)
      .put('/api/owner/settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ restaurantType: 'BOTH' });
    expect(badSettings.status).toBe(400);

    const badCat = await request(app)
      .post('/api/owner/categories')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Grills', dietaryType: 'NON_VEG' });
    expect(badCat.status).toBe(400);

    const badItem = await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Chicken Skewers',
        categoryId: 'cat_s_starters',
        price: 390,
        isVeg: false,
        dietaryType: 'NON_VEG',
      });
    expect(badItem.status).toBe(400);

    // Multi-tag vegetarian dietary classifications save cleanly
    const multiTagItem = await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Jain & Swaminarayan Khichdi',
        categoryId: 'cat_s_mains',
        price: 310,
        dietaryTags: ['VEGETARIAN', 'JAIN', 'SWAMINARAYAN', 'NO_ONION_NO_GARLIC'],
      });
    expect(multiTagItem.status).toBe(201);
    expect(multiTagItem.body.item.dietaryTags).toEqual(
      expect.arrayContaining(['VEGETARIAN', 'JAIN', 'SWAMINARAYAN', 'NO_ONION_NO_GARLIC'])
    );

    // Legacy BOTH restaurant and NON_VEG menu item are strictly excluded from public discovery, menus, and ordering
    await db.prepare(
      `INSERT INTO restaurants (id, slug, name, restaurant_type, vegetarian_confirmed, is_active)
       VALUES ('rest_legacy_both', 'legacy-grill', 'Legacy NonVeg Grill', 'BOTH', 0, 1)`
    ).run();
    await db.prepare(
      `INSERT INTO tables (id, restaurant_id, table_number, qr_token, dining_pin, dining_pin_hash)
       VALUES ('tbl_legacy_1', 'rest_legacy_both', 'T01', 'qr_legacy_1', '', ?)`
    ).run(hashTablePin('9999'));
    await db.prepare(
      `INSERT INTO menu_items (id, restaurant_id, category_id, name, price, is_veg, dietary_type, is_available)
       VALUES ('item_legacy_nv', 'rest_saffron_ember', 'cat_s_mains', 'Legacy Non-Veg Curry', 490, 0, 'NON_VEG', 1)`
    ).run();

    const dirRes = await request(app).get('/api/public/restaurants');
    expect(dirRes.status).toBe(200);
    expect(dirRes.body.restaurants.some((r: any) => r.slug === 'saffron-ember')).toBe(true);
    expect(dirRes.body.restaurants.some((r: any) => r.slug === 'legacy-grill')).toBe(false);

    const blockedLegacy = await request(app).get('/api/public/r/legacy-grill/menu');
    expect(blockedLegacy.status).toBe(404);

    const previewSaffron = await request(app).get('/api/public/r/saffron-ember/menu');
    expect(previewSaffron.status).toBe(200);
    expect(previewSaffron.body.menuItems.some((m: any) => m.id === 'item_legacy_nv')).toBe(false);

    const t4 = await openAuthorizedTable('saffron-ember', 'T04');
    const orderLegacyItem = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), t4)
      .send({
        tableSessionId: t4.body.tableSession.id,
        idempotencyKey: 'idem_reject_legacy_nv',
        items: [{ menuItemId: 'item_legacy_nv', quantity: 1 }],
      });
    expect(orderLegacyItem.status).toBe(400);
  });

  it('12. Table ordering requires valid QR token or 4-digit Table PIN (table number alone is rejected)', async () => {
    // Entering table number alone without qr or pin is rejected with 403 requiresPin
    const unauth = await request(app).get('/api/public/r/saffron-ember/table/T04');
    expect(unauth.status).toBe(403);
    expect(unauth.body.requiresPin).toBe(true);

    // Wrong PIN fails
    const badPin = await request(app)
      .post('/api/public/r/saffron-ember/verify-table')
      .send({ tableNumber: 'T04', diningPin: '0000' });
    expect(badPin.status).toBe(403);

    // Valid table PIN returns authorized QR redirectUrl and active tableSession
    const okPin = await request(app)
      .post('/api/public/r/saffron-ember/verify-table')
      .send({ tableNumber: 'T04', diningPin: '1004' });
    expect(okPin.status).toBe(200);
    expect(okPin.body.verified).toBe(true);
    expect(okPin.body.redirectUrl).toContain('/r/saffron-ember/table/T04?qr=');
    expect(okPin.body.tableSession.customerSessionId).toBeTruthy();

    // Opening the returned redirectUrl succeeds
    const opened = await request(app).get(`/api/public${okPin.body.redirectUrl}`)
      .set('Cookie', customerCookie(okPin));
    expect(opened.status).toBe(200);
    expect(opened.body.table.tableNumber).toBe('T04');
  });

  it('authenticates Socket.IO staff and customer sessions and rejects invalid origins and table rooms', async () => {
    const origin = 'http://localhost:3000';
    const connectSocket = (
      auth: Record<string, string>,
      options: { cookie?: string; origin?: string } = {}
    ): Promise<ClientSocket> => new Promise((resolve, reject) => {
      const socket = createSocketClient(`http://127.0.0.1:${socketServerPort}`, {
        transports: ['websocket'],
        auth,
        extraHeaders: {
          ...(options.cookie ? { Cookie: options.cookie } : {}),
          Origin: options.origin ?? origin,
        },
        reconnection: false,
        timeout: 5000,
      });
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', (error) => {
        socket.close();
        reject(error);
      });
    });

    const managerToken = await loginAs('manager@saffronember.com', 'Manager@123');
    const staffSocket = await connectSocket({ token: managerToken });
    expect(staffSocket.connected).toBe(true);
    staffSocket.close();

    await expect(connectSocket({ token: 'invalid.jwt.token' })).rejects.toThrow();
    await expect(connectSocket({}, { origin: 'https://attacker.example' })).rejects.toThrow();

    const entry = await openAuthorizedTable('saffron-ember', 'T01');
    expect(entry.status).toBe(200);
    const customerSocket = await connectSocket(
      { tableSessionId: entry.body.tableSession.id },
      { cookie: customerCookie(entry) }
    );
    const tableJoined = new Promise<Record<string, unknown>>((resolve) => {
      customerSocket.once('joined:table', resolve);
    });
    customerSocket.emit('join:table', { tableSessionId: entry.body.tableSession.id });
    expect(await tableJoined).toMatchObject({ tableSessionId: entry.body.tableSession.id });

    const rejectedRoom = new Promise<Record<string, unknown>>((resolve) => {
      customerSocket.once('socket:error', resolve);
    });
    customerSocket.emit('join:table', { tableSessionId: 'another-tenants-session' });
    expect(await rejectedRoom).toMatchObject({ error: 'Invalid table session' });

    await db.prepare(`
      UPDATE customer_sessions SET revoked_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(entry.body.tableSession.customerSessionId);
    const revokedRoom = new Promise<Record<string, unknown>>((resolve) => {
      customerSocket.once('socket:error', resolve);
    });
    customerSocket.emit('join:table', { tableSessionId: entry.body.tableSession.id });
    expect(await revokedRoom).toMatchObject({ error: 'Invalid table session' });
    customerSocket.close();
  }, 30_000);

  it('17. Operating cutoff, concurrent last-stock orders, fulfillment, cashier settlement and safe reset', async () => {
    const owner = await loginAs('owner@saffronember.com', 'Owner@123');
    const kitchen = await loginAs('kitchen@saffronember.com', 'Kitchen@123');
    const cashier = await loginAs('cashier@saffronember.com', 'Cashier@123');
    const waiter = await loginAs('waiter@saffronember.com', 'Waiter@123');
    const ownerHeader = { Authorization: `Bearer ${owner}` };

    const table = await request(app).post('/api/owner/tables').set(ownerHeader)
      .send({ tableNumber: 'T88', label: 'Operations Test', capacity: 4 }).expect(201);
    const tableId = table.body.table.id as string;

    await db.prepare(`
      INSERT INTO menu_items (id, restaurant_id, category_id, name, price, is_veg, dietary_type, is_available)
      VALUES ('item_last_stock', 'rest_saffron_ember', 'cat_s_mains', 'Fixture Veg Plate', 101, 1, 'VEGETARIAN', 1)
    `).run();
    await db.prepare(`
      INSERT INTO ingredients (id, restaurant_id, name, unit, stock_qty, min_threshold)
      VALUES ('ing_last_stock', 'rest_saffron_ember', 'Fixture Ingredient', 'unit', 1, 0)
    `).run();
    await db.prepare(`
      INSERT INTO recipes (id, restaurant_id, menu_item_id, ingredient_id, qty_required)
      VALUES ('recipe_last_stock', 'rest_saffron_ember', 'item_last_stock', 'ing_last_stock', 1)
    `).run();

    const first = await openAuthorizedTable('saffron-ember', 'T88');
    const second = await openAuthorizedTable('saffron-ember', 'T88');
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const sessionId = first.body.tableSession.id as string;
    const ordersUrl = '/api/public/r/saffron-ember/orders';
    const orderBody = (key: string) => ({
      tableSessionId: sessionId, idempotencyKey: key, items: [{ menuItemId: 'item_last_stock', quantity: 1 }],
    });

    await request(app).put('/api/owner/operating-status').set(ownerHeader)
      .send({ status: 'CLOSING', timezone: 'Asia/Kolkata', hours: [] }).expect(200);
    await asCustomer(request(app).post(ordersUrl), first).send(orderBody('task8-closed')).expect(409);
    await request(app).put('/api/owner/operating-status').set(ownerHeader)
      .send({ status: 'OPEN', timezone: 'Asia/Kolkata', hours: [] }).expect(200);

    const entries = [first, second];
    const attempts = await Promise.all(entries.map((entry, index) =>
      asCustomer(request(app).post(ordersUrl), entry).send(orderBody('task8-stock-' + index))));
    expect(attempts.map((attempt) => attempt.status).sort()).toEqual([201, 409]);
    const index = attempts.findIndex((attempt) => attempt.status === 201);
    const winner = entries[index];
    const orderId = attempts[index].body.order.id as string;
    await asCustomer(request(app).post(ordersUrl), winner).send(orderBody('task8-stock-' + index)).expect(200);
    await request(app).patch(`/api/owner/tables/${tableId}`).set(ownerHeader)
      .send({ status: 'AVAILABLE' }).expect(409);

    const accept = await Promise.all([0, 1].map(() => request(app)
      .post(`/api/kitchen/orders/${orderId}/accept`).set('Authorization', `Bearer ${kitchen}`)));
    expect(accept.map((response) => response.status).sort()).toEqual([200, 409]);

    await request(app).put('/api/owner/operating-status').set(ownerHeader)
      .send({ status: 'CLOSING', timezone: 'Asia/Kolkata', hours: [] }).expect(200);
    await asCustomer(request(app).post('/api/public/r/saffron-ember/orders/' + orderId + '/cancel'), winner)
      .send({ tableSessionId: sessionId }).expect(409);
    await request(app).post(`/api/kitchen/orders/${orderId}/start-prep`)
      .set('Authorization', `Bearer ${kitchen}`).expect(200);
    await request(app).post(`/api/kitchen/orders/${orderId}/ready`)
      .set('Authorization', `Bearer ${kitchen}`).expect(200);
    await request(app).post(`/api/waiter/orders/${orderId}/serve`)
      .set('Authorization', `Bearer ${waiter}`).expect(200);

    const cashierHeader = { Authorization: `Bearer ${cashier}` };
    const billRequests = await Promise.all([
      asCustomer(request(app).post('/api/public/r/saffron-ember/bill/request'), winner).send({ tableSessionId: sessionId }),
      request(app).post('/api/cashier/bills/generate').set(cashierHeader).send({ tableSessionId: sessionId }),
    ]);
    expect(billRequests.map((result) => result.status)).toEqual([200, 201]);
    const bill = billRequests[0].body.bill;
    expect(bill.id).toBe(billRequests[1].body.bill.id);
    expect(bill.gst_amount).toBe(5.05);
    await asCustomer(request(app).post('/api/public/r/saffron-ember/bill/pay'), winner)
      .send({ tableSessionId: sessionId, billId: bill.id, method: 'CASH' }).expect(200);
    await request(app).patch(`/api/owner/tables/${tableId}`).set(ownerHeader)
      .send({ status: 'AVAILABLE' }).expect(409);
    await request(app).post(`/api/cashier/bills/${bill.id}/pay`).set(cashierHeader)
      .send({ method: 'CASH' }).expect(200);

    await asCustomer(request(app).post('/api/public/r/saffron-ember/bill/receipt-email'), winner)
      .send({ tableSessionId: sessionId, billId: bill.id, email: 'operations-fixture@example.test' }).expect(202);
    await request(app).patch(`/api/owner/tables/${tableId}`).set(ownerHeader)
      .send({ status: 'AVAILABLE' }).expect(200);
    await asCustomer(request(app).post(ordersUrl), winner).send(orderBody('task8-reset')).expect(403);
    const stock = await db.prepare('SELECT stock_qty FROM ingredients WHERE id = ?').get('ing_last_stock');
    expect(stock?.stock_qty).toBe(0);

    await request(app).put('/api/owner/operating-status').set(ownerHeader)
      .send({ status: 'OPEN', timezone: 'Asia/Kolkata', hours: [] }).expect(200);
  });


  it.runIf(
    configuredTestDatabaseUrl?.startsWith('postgresql://task8_local@127.0.0.1:55481/easydine_task8_disposable') === true ||
    configuredTestDatabaseUrl?.startsWith('postgresql://postgres@127.0.0.1:55439/easydine_test') === true
  )('18. Restricted PostgreSQL reads only see the active tenant inventory reservations', async () => {
    const setupUrl = new URL(configuredTestDatabaseUrl!);
    if (setupUrl.hostname !== '127.0.0.1' || !['/easydine_task8_disposable', '/easydine_test'].includes(setupUrl.pathname)) {
      throw new Error('Expected the disposable local PostgreSQL database');
    }
    const role = 'task8_rls_' + process.pid;
    const ownerDb = await db.connect();
    setupUrl.username = role;
    const restricted = createDatabase(setupUrl.toString());
    try {
      await ownerDb.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOBYPASSRLS`);
      await ownerDb.query(`GRANT USAGE ON SCHEMA "${testSchema}", easydine_private TO "${role}"`);
      await ownerDb.query(`GRANT SELECT ON "${testSchema}".order_inventory_reservations TO "${role}"`);
      const roles = await restricted.prepare('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user').get();
      expect(roles).toMatchObject({ rolsuper: false, rolbypassrls: false });
      const select = () => restricted.prepare("SELECT status FROM order_inventory_reservations WHERE ingredient_id = 'ing_last_stock'").all();
      await expect(select()).resolves.toEqual([]);
      await expect(withDatabaseTenant('rest_saffron_ember', select)).resolves.toEqual([{ status: 'CONSUMED' }]);
      await expect(withDatabaseTenant('rest_coastal_spice', select)).resolves.toEqual([]);
    } finally {
      await restricted.close();
      await ownerDb.query(`DROP OWNED BY "${role}"`);
      await ownerDb.query(`DROP ROLE IF EXISTS "${role}"`);
      ownerDb.release();
    }
  });


  it('19. Concurrent online checkout and refund requests use a single mocked provider operation', async () => {
    const owner = await loginAs('owner@saffronember.com', 'Owner@123');
    const cashier = await loginAs('cashier@saffronember.com', 'Cashier@123');
    await request(app).post('/api/owner/tables').set('Authorization', `Bearer ${owner}`)
      .send({ tableNumber: 'T90' }).expect(201);
    const entry = await openAuthorizedTable('saffron-ember', 'T90');
    const tableSessionId = entry.body.tableSession.id;
    const placed = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({ tableSessionId, idempotencyKey: 'task8-online-fixture', items: [{ menuItemId: 'item_01', quantity: 1 }] }).expect(201);
    const requested = await asCustomer(request(app).post('/api/public/r/saffron-ember/bill/request'), entry)
      .send({ tableSessionId }).expect(200);
    const bill = requested.body.bill;
    const amount = Math.round(bill.total_amount * 100);
    const orderId = 'order_task8_fixture';
    const paymentId = 'pay_task8_fixture';
    const key = 'local-mocked-only';
    vi.stubEnv('PAYMENT_MODE', 'test');
    vi.stubEnv('RAZORPAY_KEY_ID', 'rzp_test_task8fixture');
    vi.stubEnv('RAZORPAY_KEY_SECRET', key);
    const provider = vi.fn(async (url: string, options?: RequestInit) => {
      if (url === 'https://api.razorpay.com/v1/orders') {
        expect(JSON.parse(String(options?.body)).amount).toBe(amount);
        await new Promise((resolve) => setTimeout(resolve, 30));
        return Response.json({ id: orderId, amount, status: 'created', currency: 'INR' });
      }
      if (url === 'https://api.razorpay.com/v1/payments/' + paymentId) {
        return Response.json({ id: paymentId, order_id: orderId, amount, currency: 'INR', status: 'captured' });
      }
      if (url === 'https://api.razorpay.com/v1/payments/' + paymentId + '/refund') {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return Response.json({ id: 'rfnd_task8_fixture', payment_id: paymentId, amount, status: 'processed' });
      }
      throw new Error('Unexpected outbound request in mocked checkout');
    });
    vi.stubGlobal('fetch', provider);
    try {
      const payUrl = '/api/public/r/saffron-ember/bill/pay';
      const checkoutBody = { tableSessionId, billId: bill.id, method: 'RAZORPAY' };
      const checkouts = await Promise.all([0, 1].map(() =>
        asCustomer(request(app).post(payUrl), entry).send(checkoutBody)));
      expect(checkouts.map((result) => result.status)).toEqual([200, 200]);
      expect(checkouts.map((result) => result.body.razorpayOrderId)).toEqual([orderId, orderId]);
      expect(provider).toHaveBeenCalledTimes(1);

      await request(app).post(`/api/cashier/bills/${bill.id}/pay`)
        .set('Authorization', `Bearer ${cashier}`).send({ method: 'CASH' }).expect(409);
      const sig = crypto.createHmac('sha256', key).update(orderId + '|' + paymentId).digest('hex');
      await asCustomer(request(app).post(payUrl), entry).send({
        ...checkoutBody, razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: sig,
      }).expect(200);
      const current = await db.prepare('SELECT status FROM orders WHERE id = ?').get(placed.body.order.id);
      expect(current?.status).toBe('PENDING');

      const refunds = await Promise.all([0, 1].map(() => request(app)
        .post(`/api/cashier/bills/${bill.id}/refund`).set('Authorization', `Bearer ${cashier}`)
        .send({ amount: amount / 100, reason: 'Fixture duplicate check' })));
      expect(refunds.map((result) => result.status).sort()).toEqual([200, 409]);
      expect(provider.mock.calls.filter(([url]) => url.endsWith('/refund'))).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

});

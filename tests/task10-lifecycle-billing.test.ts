import crypto from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server.ts';
import { closeDatabase, initDatabase, runMigrations, setDbForTest, type Database } from '../server/db/database.ts';
import { seedDatabase } from '../server/db/seed.ts';
import { runWithDatabaseTenantContext, setDatabaseUserId } from '../server/db/tenant-context.ts';
import { generateTotpCode } from '../server/lib/secure-tokens.ts';
import { getTestEmailOutbox } from '../server/services/email.ts';
import { initSocketIO } from '../server/services/socket.ts';

let app: ReturnType<typeof createApp>;
let socketHttpServer: HttpServer;
let socketServer: ReturnType<typeof initSocketIO>;
let db: Database;
const testSchema = `easydine_t10_life_${process.pid}_${Date.now()}`;
let schemaCreated = false;
const configuredDatabaseUrl = process.env.DATABASE_URL;
const configuredTestDatabaseUrl = process.env.TEST_DATABASE_URL;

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

describe('Task 10 Complete Restaurant Operating Day Lifecycle & Financial Verification', () => {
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
    const migrationStart = performance.now();
    await runMigrations(db);
    console.info(`[lifecycle-setup] migrations ${(performance.now() - migrationStart).toFixed(1)}ms`);
    const seedStart = performance.now();
    await seedDatabase(db);
    console.info(`[lifecycle-setup] seed-fixtures ${(performance.now() - seedStart).toFixed(1)}ms`);

    app = createApp();
    socketHttpServer = createServer(app);
    socketServer = initSocketIO(socketHttpServer);
  }, 120_000);

  afterAll(async () => {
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

  it('executes full end-to-end operating day lifecycle for a newly registered pure-veg restaurant', async () => {
    const slug = `green-lotus-${Date.now()}`;
    const ownerEmail = `owner@${slug}.in`;
    const ownerPass = 'LotusOwner@12345';

    // 1. Register new vegetarian restaurant
    const regRes = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Green Lotus Pure Veg',
      slug,
      ownerName: 'Meera Patel',
      email: ownerEmail,
      phone: '+91 98765 43210',
      password: ownerPass,
      restaurantType: 'PURE_VEG',
      vegetarianConfirmed: true,
      planCode: 'STARTER',
    }).expect(202);
    expect(regRes.body.verificationRequired).toBe(true);

    // 2. Verify email from test outbox & complete MFA enrollment
    const outbox = getTestEmailOutbox();
    const verifyMail = [...outbox].reverse().find((m) => m.to === ownerEmail && m.text.includes('verify-email?token='));
    expect(verifyMail).toBeTruthy();
    const verifyToken = new URL(verifyMail!.text.match(/https?:\/\/[^\s]+/)![0]).searchParams.get('token')!;
    await request(app).post('/api/auth/email/verify').send({ token: verifyToken }).expect(200);

    const loginInit = await request(app).post('/api/auth/login').send({ email: ownerEmail, password: ownerPass }).expect(200);
    expect(loginInit.body.mfaSetupRequired).toBe(true);
    const setupRes = await request(app).post('/api/auth/mfa/setup').send({ challengeToken: loginInit.body.challengeToken }).expect(200);
    const mfaCode = generateTotpCode(setupRes.body.secret);
    const confirmRes = await request(app).post('/api/auth/mfa/confirm').send({
      challengeToken: loginInit.body.challengeToken,
      code: mfaCode,
    }).expect(200);
    const ownerToken = confirmRes.body.token as string;
    expect(ownerToken).toBeTruthy();

    // 3. Complete onboarding, GST settings, and operating hours
    await request(app).put('/api/owner/settings').set('Authorization', `Bearer ${ownerToken}`).send({
      name: 'Green Lotus Pure Veg',
      address: '12 CG Road, Ahmedabad',
      phone: '+91 98765 43210',
      taxRate: 5,
      serviceChargeRate: 0,
      gstNumber: '24AABCG1234F1Z5',
      onboardingCompleted: true,
      onboardingStep: 7,
    }).expect(200);

    await request(app).put('/api/owner/operating-status').set('Authorization', `Bearer ${ownerToken}`).send({
      status: 'OPEN',
      timezone: 'Asia/Kolkata',
      hours: [],
    }).expect(200);

    // 4. Create category, veg dish with variant & add-on, ingredient & recipe mapping
    const catRes = await request(app).post('/api/owner/categories').set('Authorization', `Bearer ${ownerToken}`).send({
      name: 'Gujarati Specials',
    }).expect(201);
    const categoryId = catRes.body.category.id as string;

    const itemRes = await request(app).post('/api/owner/menu-items').set('Authorization', `Bearer ${ownerToken}`).send({
      categoryId,
      name: 'Undhiyu Platter',
      description: 'Traditional pure veg winter delicacy',
      price: 200,
      dietaryType: 'JAIN',
      variants: [{ name: 'Regular', priceDelta: 0 }, { name: 'Family', priceDelta: 100 }],
      addons: [{ name: 'Extra Puri', price: 40 }],
    }).expect(201);
    const itemId = itemRes.body.item.id as string;

    const ingRes = await request(app).post('/api/owner/ingredients').set('Authorization', `Bearer ${ownerToken}`).send({
      name: 'Surti Papdi',
      unit: 'g',
      stockQty: 1000,
      minThreshold: 100,
      costPerUnit: 0.5,
    }).expect(201);
    const ingredientId = ingRes.body.ingredient.id as string;
    await db.prepare('INSERT INTO recipes (id, restaurant_id, menu_item_id, ingredient_id, qty_required) VALUES (?, ?, ?, ?, ?)')
      .run(`rec_${crypto.randomBytes(5).toString('hex')}`, confirmRes.body.restaurant.id, itemId, ingredientId, 200);

    // 5. Create table + QR + PIN
    const tableRes = await request(app).post('/api/owner/tables').set('Authorization', `Bearer ${ownerToken}`).send({
      tableNumber: 'G01',
      label: 'Window Booth',
      capacity: 4,
    }).expect(201);
    const tableId = tableRes.body.table.id as string;

    // 6. Invite and accept kitchen, waiter, cashier staff
    const staffTokens: Record<string, string> = {};
    for (const role of ['KITCHEN_STAFF', 'WAITER', 'CASHIER'] as const) {
      const staffEmail = `${role.toLowerCase()}@${slug}.in`;
      const invRes = await request(app).post('/api/owner/staff/invite').set('Authorization', `Bearer ${ownerToken}`).send({
        fullName: `${role} Staff`,
        email: staffEmail,
        role,
      }).expect(201);
      const invToken = new URL(invRes.body.inviteUrl).pathname.split('/').pop()!;
      const accRes = await request(app).post('/api/auth/accept-invitation').send({
        token: invToken,
        password: 'StaffPassword@123',
      }).expect(200);
      staffTokens[role] = accRes.body.token as string;
    }

    // 7. Customer opens QR, places customized order (200 + 100 variant + 40 addon = 340)
    const tableRow = await db.prepare('SELECT qr_token FROM tables WHERE id = ?').get(tableId) as { qr_token: string };
    const qrEntry = await request(app)
      .get(`/api/public/r/${slug}/table/G01?qr=${encodeURIComponent(tableRow.qr_token)}`)
      .expect(200);
    const sessionId = qrEntry.body.tableSession.id as string;

    const orderRes = await asCustomer(request(app).post(`/api/public/r/${slug}/orders`), qrEntry).send({
      tableSessionId: sessionId,
      idempotencyKey: 't10-life-order-1',
      items: [{ menuItemId: itemId, quantity: 1, variantName: 'Family', addonNames: ['Extra Puri'] }],
    }).expect(201);
    const orderId = orderRes.body.order.id as string;
    expect(orderRes.body.order.subtotal).toBe(340);
    expect(orderRes.body.order.tax_amount).toBe(17); // 5% GST of 340
    expect(orderRes.body.order.total_amount).toBe(357);

    // 8. Kitchen accepts -> starts prep -> marks ready
    await request(app).post(`/api/kitchen/orders/${orderId}/accept`).set('Authorization', `Bearer ${staffTokens.KITCHEN_STAFF}`).expect(200);
    await request(app).post(`/api/kitchen/orders/${orderId}/start-prep`).set('Authorization', `Bearer ${staffTokens.KITCHEN_STAFF}`).expect(200);
    await request(app).post(`/api/kitchen/orders/${orderId}/ready`).set('Authorization', `Bearer ${staffTokens.KITCHEN_STAFF}`).expect(200);

    // 9. Customer sends help request -> waiter accepts & completes -> waiter serves food
    const helpRes = await asCustomer(request(app).post(`/api/public/r/${slug}/service-requests`), qrEntry).send({
      tableSessionId: sessionId,
      type: 'WATER',
    }).expect(201);
    const reqId = helpRes.body.serviceRequest.id as string;
    await request(app).post(`/api/waiter/requests/${reqId}/accept`).set('Authorization', `Bearer ${staffTokens.WAITER}`).expect(200);
    await request(app).post(`/api/waiter/requests/${reqId}/complete`).set('Authorization', `Bearer ${staffTokens.WAITER}`).expect(200);
    await request(app).post(`/api/waiter/orders/${orderId}/serve`).set('Authorization', `Bearer ${staffTokens.WAITER}`).expect(200);

    // 10. Customer requests bill -> verify GST & totals -> cashier collects cash payment
    const billRes = await asCustomer(request(app).post(`/api/public/r/${slug}/bill/request`), qrEntry).send({
      tableSessionId: sessionId,
    }).expect(200);
    const bill = billRes.body.bill;
    expect(bill.subtotal).toBe(340);
    expect(bill.gst_amount).toBe(17);
    expect(bill.total_amount).toBe(357);

    // Split bill equally into 2 parts -> sum of splits must equal 357 exactly
    const splitRes = await request(app).post(`/api/cashier/bills/${bill.id}/split`).set('Authorization', `Bearer ${staffTokens.CASHIER}`).send({
      splitCount: 2,
    }).expect(200);
    const splitSum = splitRes.body.splits.reduce((s: number, p: any) => s + p.amount, 0);
    expect(Math.round(splitSum * 100) / 100).toBe(357);

    await request(app).post(`/api/cashier/bills/${bill.id}/pay`).set('Authorization', `Bearer ${staffTokens.CASHIER}`).send({
      method: 'CASH', confirmed:true, expectedOutstanding:bill.total_amount,
    }).expect(200);

    // 11. Verify inventory consumed (1000 - 200 = 800)
    const ingAfter = await db.prepare('SELECT stock_qty FROM ingredients WHERE id = ?').get(ingredientId) as { stock_qty: number };
    expect(ingAfter.stock_qty).toBe(800);

    // 12. Verify sales reporting & CSV export match authoritative DB
    const ownerOverview = await request(app).get('/api/owner/overview?section=summary').set('Authorization', `Bearer ${ownerToken}`).expect(200);
    expect(Number(ownerOverview.body.kpis.today_revenue)).toBe(357);
    expect(Number(ownerOverview.body.kpis.gross_collected)).toBe(357);
    expect(Number(ownerOverview.body.kpis.net_collected)).toBe(357);

    const csvRes = await request(app).get('/api/owner/reports/csv').set('Authorization', `Bearer ${ownerToken}`).expect(200);
    expect(csvRes.text).toContain('357');

    // 13. Safe table reset revokes old customer session, allows new customer session
    await request(app).post(`/api/waiter/tables/${tableId}/status`).set('Authorization', `Bearer ${staffTokens.WAITER}`).send({
      status: 'AVAILABLE',
    }).expect(200);

    // Old customer session is revoked
    await asCustomer(request(app).get(`/api/public/r/${slug}/session/${sessionId}`), qrEntry).expect(403);

    // New customer session at same table works
    const newEntry = await request(app).get(`/api/public/r/${slug}/table/G01?qr=${encodeURIComponent(tableRow.qr_token)}`).expect(200);
    expect(newEntry.body.tableSession.id).not.toBe(sessionId);

    // 14. Close restaurant -> new orders are blocked
    await request(app).put('/api/owner/operating-status').set('Authorization', `Bearer ${ownerToken}`).send({
      status: 'CLOSED',
      timezone: 'Asia/Kolkata',
      hours: [],
    }).expect(200);

    const blockedOrder = await asCustomer(request(app).post(`/api/public/r/${slug}/orders`), newEntry).send({
      tableSessionId: newEntry.body.tableSession.id,
      idempotencyKey: 't10-closed-order',
      items: [{ menuItemId: itemId, quantity: 1 }],
    });
    expect(blockedOrder.status).toBe(409);
  }, 60_000);
});

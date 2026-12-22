import 'dotenv/config';
import crypto from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { assertRestrictedApplicationRole, closeDatabase, createDatabase, initDatabase, runMigrations, setDbForTest, type Database } from '../server/db/database.ts';
import { runWithDatabaseTenantContext, setDatabaseAuthLookup, setDatabaseTenantId } from '../server/db/tenant-context.ts';
import { setOwnerOtpDeliveryForTest, type OtpPurpose } from '../server/services/owner-email-otp.ts';
import { createTotpSecret, encryptTotpSecret } from '../server/lib/secure-tokens.ts';
import { provisionRestrictedTestRole } from './support/restricted-test-role.ts';

const schema = 'otp_test_' + crypto.randomBytes(8).toString('hex');
let db: Database;
let app: ReturnType<typeof createApp>;
let created = false;
let restoreTiming: (() => void) | undefined;
const timingSamples: Array<{ method: string; route: string; status: number; elapsedMs: number; stagesMs: Record<string, number> }> = [];
const deliveries: Array<{ email: string; purpose: OtpPurpose; code: string }> = [];
const target = process.env.TEST_DATABASE_URL;
function databaseTarget(value: string) {
  const url = new URL(value);
  return url.hostname.replace(/-pooler(?=\.)/, '') + ':' + url.port + url.pathname;
}
const authDb = <T>(work: () => Promise<T>) => runWithDatabaseTenantContext(() => {
  setDatabaseAuthLookup(true);
  return work();
});
async function ageSends() {
  await authDb(() => db.prepare("UPDATE owner_email_otp_sends SET created_at = CURRENT_TIMESTAMP - INTERVAL '2 hours'").run());
}
beforeAll(async () => {
  if (!target || (process.env.DATABASE_URL && databaseTarget(target) === databaseTarget(process.env.DATABASE_URL))) {
    throw new Error('A separate disposable TEST_DATABASE_URL is required');
  }
  const pool = new pg.Pool({ connectionString: target });
  try { await pool.query('CREATE SCHEMA "' + schema + '"'); created = true; }
  finally { await pool.end(); }
  process.env.NODE_ENV = 'test';
  const direct = new URL(target);
  direct.hostname = direct.hostname.replace(/-pooler(?=\.)/, '');
  process.env.DATABASE_URL = direct.toString();
  process.env.DB_SCHEMA = schema;
  process.env.REDIS_ENABLED = 'false';
  process.env.JWT_SECRET = crypto.randomBytes(48).toString('base64url');
  process.env.EMAIL_OTP_SECRET = crypto.randomBytes(48).toString('base64url');
  process.env.TABLE_PIN_PEPPER = crypto.randomBytes(32).toString('base64');
  process.env.TOTP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
  process.env.APP_URL = 'http://localhost:3000';
  process.env.API_TIMING_ENABLED = 'true';
  const timingSpy = vi.spyOn(console, 'info').mockImplementation((label, details) => {
    if (label !== 'api.timing' || !details || typeof details !== 'object') return;
    const sample = details as { method: string; route: string; status: number; elapsedMs: number; stagesMs: Record<string, number> };
    timingSamples.push({ method: sample.method, route: sample.route, status: sample.status,
      elapsedMs: Math.round(sample.elapsedMs), stagesMs: Object.fromEntries(Object.entries(sample.stagesMs)
        .filter(([, value]) => typeof value === 'number').map(([key, value]) => [key, Math.round(value)])) });
  });
  restoreTiming = () => timingSpy.mockRestore();
  db = initDatabase();
  setDbForTest(db);
  await runMigrations(db);
  await db.prepare(`INSERT INTO plans (id, code, name, description, monthly_price, annual_price, max_tables, max_menu_items, max_staff)
    VALUES ('plan_test', 'PROFESSIONAL', 'Test', 'Test', 0, 0, 20, 100, 20)`).run();
  const appTarget = process.env.TEST_APP_DATABASE_URL;
  if (!appTarget) throw new Error('A restricted TEST_APP_DATABASE_URL is required for RLS verification');
  const directApp = new URL(appTarget);
  directApp.hostname = directApp.hostname.replace(/-pooler(?=\.)/, '');
  await provisionRestrictedTestRole(schema, direct.toString(), directApp.toString());
  await closeDatabase();
  db = createDatabase(directApp.toString());
  setDbForTest(db);
  await assertRestrictedApplicationRole(db);
  setOwnerOtpDeliveryForTest(async (email, purpose, code) => { deliveries.push({ email, purpose, code }); });
  app = createApp();
}, 120000);
afterAll(async () => {
  setOwnerOtpDeliveryForTest();
  await closeDatabase();
  if (created && target) {
    const pool = new pg.Pool({ connectionString: target });
    try { await pool.query('DROP SCHEMA "' + schema + '" CASCADE'); }
    finally { await pool.end(); }
  }
  restoreTiming?.();
  console.info('[owner-otp-test-timings]', JSON.stringify(timingSamples));
});

describe('owner email OTP on isolated PostgreSQL', () => {
  it('stages registration, consumes once, requires login OTP and resets passwords', async () => {
    const data = { restaurantName: 'OTP Test Restaurant', slug: 'otp-test-restaurant', ownerName: 'Test Owner',
      email: 'owner@example.invalid', password: 'A strong test password 123!', confirmPassword: 'A strong test password 123!',
      consent: true, restaurantType: 'MIXED', foodCategory: 'Multi-Cuisine', planCode: 'PROFESSIONAL' };
    const registration = await request(app).post('/api/auth/register-restaurant').send(data).expect(202);
    expect(deliveries.at(-1)?.email).toBe(data.email);
    expect(deliveries.at(-1)?.purpose).toBe('REGISTER');
    const unauthorized = await runWithDatabaseTenantContext(() => {
      setDatabaseTenantId('other-tenant');
      return db.prepare('SELECT id FROM owner_email_otp_challenges').all();
    });
    expect(unauthorized).toEqual([]);
    await expect(runWithDatabaseTenantContext(() => db.prepare(`INSERT INTO owner_email_otp_sends
      (id, account_hash, ip_hash) VALUES (?, ?, ?)`).run('unauthorized', 'test', 'test')))
      .rejects.toMatchObject({ code: '42501' });
    const before = await authDb(() => db.prepare('SELECT id FROM users WHERE email = ?').get(data.email));
    expect(before).toBeUndefined();
    const token = registration.body.challengeToken;
    const code = deliveries.at(-1)!.code;
    const wrong = code === '000000' ? '000001' : '000000';
    await request(app).post('/api/auth/owner-otp/verify').send({ challengeToken: token, purpose: 'LOGIN', code }).expect(400);
    await request(app).post('/api/auth/owner-otp/verify').send({ challengeToken: token, purpose: 'REGISTER', code: wrong }).expect(400);
    const results = await Promise.all([1, 2].map(() => request(app).post('/api/auth/owner-otp/verify')
      .send({ challengeToken: token, purpose: 'REGISTER', code })));
    expect(results.map(r => r.status).sort()).toEqual([200, 400]);
    const session = results.find(r => r.status === 200)!;
    await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + session.body.token).expect(200);
    const count = deliveries.length;
    await request(app).post('/api/auth/login').send({ email: data.email, password: 'wrong' }).expect(401);
    expect(deliveries.length).toBe(count);
    await ageSends();
    const login = await request(app).post('/api/auth/login').send({ email: data.email, password: data.password }).expect(200);
    expect(login.body.token).toBeUndefined();
    await request(app).get('/api/auth/me').expect(401);
    expect(deliveries.at(-1)?.purpose).toBe('LOGIN');
    expect(deliveries.at(-1)?.email).toBe(data.email);
    await request(app).post('/api/auth/owner-otp/resend').send({ challengeToken: login.body.challengeToken, purpose: 'LOGIN' }).expect(429);
    const loggedIn = await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: login.body.challengeToken, purpose: 'LOGIN', code: deliveries.at(-1)!.code,
    }).expect(200);
    await ageSends();
    const reset = await request(app).post('/api/auth/password/forgot').send({ email: data.email }).expect(202);
    expect(deliveries.at(-1)?.purpose).toBe('RESET');
    const verified = await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: reset.body.challengeToken, purpose: 'RESET', code: deliveries.at(-1)!.code,
    }).expect(200);
    expect(verified.body.token).toBeUndefined();
    await request(app).post('/api/auth/password/reset').send({ token: verified.body.resetToken, password: 'Another strong password 456!' }).expect(200);
    await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + loggedIn.body.token).expect(401);
    await request(app).post('/api/auth/password/reset').send({ token: verified.body.resetToken, password: 'Another strong password 456!' }).expect(400);
    await ageSends();
    const newLogin = await request(app).post('/api/auth/login')
      .send({ email: data.email, password: 'Another strong password 456!' }).expect(200);
    const newSession = await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: newLogin.body.challengeToken, purpose: 'LOGIN', code: deliveries.at(-1)!.code,
    }).expect(200);
    await ageSends();
    const outstanding = await request(app).post('/api/auth/login')
      .send({ email: data.email, password: 'Another strong password 456!' }).expect(200);
    const outstandingCode = deliveries.at(-1)!.code;
    await request(app).put('/api/auth/password').set('Authorization', 'Bearer ' + newSession.body.token)
      .send({ currentPassword: 'Another strong password 456!', newPassword: 'Final strong password 789!' }).expect(200);
    await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: outstanding.body.challengeToken, purpose: 'LOGIN', code: outstandingCode,
    }).expect(400);
  }, 120000);

  it('enforces expiry and attempts, changes pending email, and fails closed on delivery errors', async () => {
    const data = { restaurantName: 'Second OTP Restaurant', slug: 'second-otp-restaurant', ownerName: 'Test Owner',
      email: 'second@example.invalid', password: 'A strong test password 123!', confirmPassword: 'A strong test password 123!',
      consent: true, restaurantType: 'MIXED', foodCategory: 'Multi-Cuisine', planCode: 'PROFESSIONAL' };
    const registered = await request(app).post('/api/auth/register-restaurant').send(data).expect(202);
    const oldCode = deliveries.at(-1)!.code;
    const changed = await request(app).post('/api/auth/owner-otp/change-registration-email')
      .send({ challengeToken: registered.body.challengeToken, email: 'changed@example.invalid' }).expect(200);
    expect(deliveries.at(-1)?.email).toBe('changed@example.invalid');
    await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: registered.body.challengeToken, purpose: 'REGISTER', code: oldCode,
    }).expect(400);
    const token = changed.body.challengeToken;
    const code = deliveries.at(-1)!.code;
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) {
      await request(app).post('/api/auth/owner-otp/verify').send({ challengeToken: token, purpose: 'REGISTER', code: wrong }).expect(400);
    }
    await request(app).post('/api/auth/owner-otp/verify').send({ challengeToken: token, purpose: 'REGISTER', code }).expect(400);
    await ageSends();
    const third = await request(app).post('/api/auth/register-restaurant').send({
      ...data, slug: 'third-otp-restaurant', email: 'third@example.invalid',
    }).expect(202);
    const thirdCode = deliveries.at(-1)!.code;
    await authDb(() => db.prepare("UPDATE owner_email_otp_challenges SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE email = ?")
      .run('third@example.invalid'));
    await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: third.body.challengeToken, purpose: 'REGISTER', code: thirdCode,
    }).expect(400);
    await ageSends();
    await request(app).post('/api/auth/owner-otp/resend').send({
      challengeToken: third.body.challengeToken, purpose: 'REGISTER',
    }).expect(200);
    const resent = deliveries.at(-1)!.code;
    if (resent !== thirdCode) {
      await request(app).post('/api/auth/owner-otp/verify').send({
        challengeToken: third.body.challengeToken, purpose: 'REGISTER', code: thirdCode,
      }).expect(400);
    }
    await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: third.body.challengeToken, purpose: 'REGISTER', code: resent,
    }).expect(200);
    await setOwnerOtpDeliveryForTest(async () => { throw new Error('Provider unavailable'); });
    await request(app).post('/api/auth/register-restaurant').send({
      ...data, slug: 'failure-otp-restaurant', email: 'failure@example.invalid',
    }).expect(503);
    expect(await authDb(() => db.prepare('SELECT id FROM users WHERE email = ?').get('failure@example.invalid'))).toBeUndefined();
    setOwnerOtpDeliveryForTest(async (email, purpose, code) => { deliveries.push({ email, purpose, code }); });
  }, 120000);

  it('migrates an existing owner using email OTP without an authenticator', async () => {
    const data = { restaurantName: 'Legacy OTP Restaurant', slug: 'legacy-otp-restaurant', ownerName: 'Legacy Owner',
      email: 'legacy@example.invalid', password: 'A strong test password 123!', confirmPassword: 'A strong test password 123!',
      consent: true, restaurantType: 'MIXED', foodCategory: 'Multi-Cuisine', planCode: 'PROFESSIONAL' };
    const registered = await request(app).post('/api/auth/register-restaurant').send(data).expect(202);
    const session = await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: registered.body.challengeToken, purpose: 'REGISTER', code: deliveries.at(-1)!.code,
    }).expect(200);
    const secret = createTotpSecret();
    const owner = await authDb(() => db.prepare('SELECT id FROM users WHERE email = ?').get<{ id: string }>(data.email));
    await authDb(async () => {
      await db.prepare('UPDATE users SET email_otp_enabled_at = NULL WHERE id = ?').run(owner!.id);
      await db.prepare('INSERT INTO user_mfa (user_id, secret_encrypted, enabled_at) VALUES (?, ?, CURRENT_TIMESTAMP)')
        .run(owner!.id, encryptTotpSecret(secret));
    });
    await ageSends();
    const login = await request(app).post('/api/auth/login').send({ email: data.email, password: data.password }).expect(200);
    expect(login.body.emailOtpRequired).toBe(true);
    expect(login.body.purpose).toBe('LOGIN');
    expect(login.body.mfaRequired).toBeUndefined();
    expect(login.body.token).toBeUndefined();
    const migrated = await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: login.body.challengeToken, purpose: 'LOGIN', code: deliveries.at(-1)!.code,
    }).expect(200);
    await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + session.body.token).expect(401);
    await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + migrated.body.token).expect(200);
    expect(await authDb(() => db.prepare('SELECT user_id FROM user_mfa WHERE user_id = ?').get(owner!.id))).toBeUndefined();
    const key = crypto.randomUUID();
    const createCategory = () => request(app).post('/api/owner/categories')
      .set('Authorization', 'Bearer ' + migrated.body.token)
      .set('Idempotency-Key', key).send({ name: 'Test category', dietaryType: 'BOTH' });
    const [first, replay] = await Promise.all([createCategory(), createCategory()]);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(first.body.category.id).toBe(replay.body.category.id);
    await request(app).post('/api/owner/categories')
      .set('Authorization', 'Bearer ' + migrated.body.token)
      .set('Idempotency-Key', key).send({ name: 'Different category', dietaryType: 'BOTH' }).expect(409);
    expect(await authDb(() => db.prepare('SELECT request_key FROM action_idempotency WHERE request_key = ?').get(key))).toBeUndefined();
    const createTable = () => request(app).post('/api/owner/tables')
      .set('Authorization', 'Bearer ' + migrated.body.token).send({ tableNumber: 'T99', capacity: 4 });
    const tables = await Promise.all([createTable(), createTable()]);
    expect(tables.map(result => result.status).sort()).toEqual([201, 409]);
    expect(tables.find(result => result.status === 409)?.body.error).toMatch(/already exists/i);
  }, 120000);
});

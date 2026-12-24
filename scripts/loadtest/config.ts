import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'dotenv';

export const directory = resolve('.loadtest');
export const manifestPath = resolve(directory, 'fixtures.json');
export const markerPath = resolve(directory, 'run.json');
export const staffRoles = ['OWNER', 'MANAGER', 'KITCHEN_STAFF', 'CASHIER',
  'WAITER', 'WAITER', 'WAITER', 'WAITER', 'WAITER'] as const;
export const restaurantCount = 5;
export const customersPerRestaurant = 49;
export const usersPerRestaurant = staffRoles.length + customersPerRestaurant;
export const totalVUs = restaurantCount * usersPerRestaurant;

export interface StaffFixture {
  role: typeof staffRoles[number]; userId: string; token: string;
}
export interface CustomerFixture {
  tableNumber: string; tableSessionId: string; cookie: string; menuItemId: string;
}
export interface RestaurantFixture {
  id: string; slug: string; staff: StaffFixture[]; customers: CustomerFixture[];
}
export interface RunMarker { schema: string; nonce: string; targetHash: string }
export interface Manifest extends RunMarker { restaurants: RestaurantFixture[] }

function target(url: string): string {
  const u = new URL(url);
  if (!['postgres:', 'postgresql:'].includes(u.protocol)) throw new Error('PostgreSQL URL required');
  return u.hostname.toLowerCase().replace(/-pooler(?=\.)/, '') + ':' + (u.port || '5432') + u.pathname;
}
export function targetHash(url: string): string {
  return createHash('sha256').update(target(url)).digest('hex');
}

// Load only the dedicated file. Never let the application's .env select the database.
export function configureLoadTest() {
  if (process.env.NODE_ENV === 'production') throw new Error('Load tests cannot run in production');
  const path = resolve('.env.loadtest');
  if (!existsSync(path)) throw new Error('Create .env.loadtest from .env.loadtest.example first');
  const env = parse(readFileSync(path));
  if (env.LOADTEST_CONFIRM !== 'DISPOSABLE_DATABASE_ONLY') throw new Error('Disposable database confirmation required');
  const app = env.LOADTEST_APP_DATABASE_URL;
  const migration = env.LOADTEST_MIGRATION_DATABASE_URL;
  if (!app || !migration || target(app) !== target(migration)) throw new Error('Both URLs must target the same disposable database');
  const a = new URL(app), m = new URL(migration);
  if (!decodeURIComponent(a.pathname.slice(1)).endsWith('_loadtest') || !a.username || a.username === m.username) {
    throw new Error('Use a dedicated database ending in _loadtest and distinct application/migration roles');
  }
  for (const url of [app, migration]) {
    const seen = new Set<string>();
    for (const key of new URL(url).searchParams.keys()) {
      if (!['sslmode', 'channel_binding'].includes(key) || seen.has(key)) throw new Error('Unsupported database URL option');
      seen.add(key);
    }
    if (new URL(url).searchParams.get('sslmode') === 'disable' && !['localhost', '127.0.0.1'].includes(a.hostname)) {
      throw new Error('Remote load-test connections must verify TLS');
    }
    if (!['localhost', '127.0.0.1'].includes(a.hostname) && new URL(url).searchParams.get('sslmode') !== 'verify-full') {
      throw new Error('Remote load-test URLs must explicitly use sslmode=verify-full');
    }
  }
  const other = existsSync(resolve('.env')) ? parse(readFileSync(resolve('.env'))) : {};
  for (const existing of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL, other.DATABASE_URL, other.MIGRATION_DATABASE_URL]) {
    if (existing && target(existing) === target(app)) throw new Error('Load-test database must differ from application database');
  }
  const redis = env.LOADTEST_REDIS_URL;
  if (!redis) throw new Error('A dedicated load-test Redis URL is required');
  const redisTarget = (value: string) => {
    const u = new URL(value);
    return u.hostname.toLowerCase() + ':' + (u.port || '6379');
  };


const redisUrl = new URL(redis);
const localRedis = ['localhost', '127.0.0.1'].includes(redisUrl.hostname.toLowerCase());

if (redisUrl.protocol !== 'rediss:' && !(redisUrl.protocol === 'redis:' && localRedis)) {
  throw new Error('Remote load-test Redis must use TLS; plaintext is allowed only on localhost');
}
  for (const existing of [process.env.REDIS_URL, other.REDIS_URL]) {
    if (existing && redisTarget(existing) === redisTarget(redis)) throw new Error('Load-test Redis must be separate');
  }
  for (const key of ['JWT_SECRET', 'RLS_CONTEXT_SECRET', 'TABLE_PIN_PEPPER', 'TOTP_ENCRYPTION_KEY']) {
    if (!env[key]) throw new Error(key + ' is required in .env.loadtest');
    process.env[key] = env[key];
  }
  if (env.JWT_SECRET.length < 32 || env.RLS_CONTEXT_SECRET.length < 32 || env.JWT_SECRET === env.RLS_CONTEXT_SECRET) {
    throw new Error('Use separate JWT and RLS secrets of at least 32 bytes');
  }
  for (const key of ['TABLE_PIN_PEPPER', 'TOTP_ENCRYPTION_KEY']) {
    const decoded = Buffer.from(env[key], 'base64');
    if (decoded.length !== 32 || decoded.toString('base64').replace(/=+$/, '') !== env[key].replace(/=+$/, '')) {
      throw new Error(key + ' must encode 32 random bytes in base64');
    }
  }
  Object.assign(process.env, {
    NODE_ENV: 'test', VITEST: 'true', DATABASE_URL: app, MIGRATION_DATABASE_URL: migration,
    APP_URL: 'http://127.0.0.1:3100', REDIS_ENABLED: 'true', REDIS_URL: redis, PAYMENT_MODE: 'disabled',
    SUBSCRIPTION_PAYMENT_ENABLED: 'false', SEED_DEMO_DATA: 'false', TRUST_PROXY_HOPS: '0',
    CORS_ALLOWED_ORIGINS: 'http://127.0.0.1:3100', ACCESS_TOKEN_TTL_SECONDS: '3600',
    LOADTEST_LOCAL_REDIS_ALLOWED: localRedis ? 'true' : 'false',
    LOADTEST_CONFIRM: 'DISPOSABLE_DATABASE_ONLY',
  });
  delete process.env.DB_SCHEMA;
  return { app, migration, targetHash: targetHash(app) };
}

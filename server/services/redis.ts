import { recordRedisOperation, timed } from '../lib/timing.ts';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { RedisStore, type RedisReply } from 'rate-limit-redis';

interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiry: 'EX', ttlSeconds: number): Promise<unknown>;
  del(key: string): Promise<number>;
  eval?(script: string, numberOfKeys: number, ...args: string[]): Promise<unknown>;
}

export interface CacheMetrics {
  hits: number;
  misses: number;
  redisFailures: number;
}

export function createJsonCache(getStore: () => CacheStore | null) {
  const inFlight = new Map<string, Promise<unknown>>();
  const metrics: CacheMetrics = { hits: 0, misses: 0, redisFailures: 0 };

  async function getOrLoad<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
    const active = inFlight.get(key);
    if (active) return active as Promise<T>;

    let pending!: Promise<T>;
    pending = (async () => {
      const store = getStore();
      let writable = true;
      if (store) {
        try {
          const cached = await timed('redis', async () => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              recordRedisOperation();
              return await Promise.race([store.get(key), new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Menu cache timeout')), 250);
              })]);
            } finally { clearTimeout(timer); }
          });
          if (cached !== null) {
            try {
              const parsed = JSON.parse(cached) as T;
              metrics.hits += 1;
              return parsed;
            } catch {
              metrics.redisFailures += 1;
            }
          }
        } catch {
          writable = false;
          metrics.redisFailures += 1;
        }
      }

      metrics.misses += 1;
      // A generation protects against another server invalidating while this
      // server is loading an older database snapshot.
      let generation = '';
      if (store?.eval && writable) {
        try {
          recordRedisOperation();
          generation = (await timed('redis', async () => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              return await Promise.race([store.get(key + ':generation'), new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Menu cache timeout')), 250);
              })]);
            } finally { clearTimeout(timer); }
          })) || '';
        } catch { writable = false; metrics.redisFailures += 1; }
      }
      const value = await load();
      // A same-process invalidation may have detached this load while it awaited SQL.
      if (store && writable && inFlight.get(key) === pending) {
        try {
          recordRedisOperation();
          if (store.eval) {
            await timed('redis', () => store.eval!(`
              if (redis.call('GET', KEYS[2]) or '') == ARGV[1] then
                return redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
              end
              return false
            `, 2, key, key + ':generation', generation, JSON.stringify(value), String(ttlSeconds)));
          } else {
            await timed('redis', () => store.set(key, JSON.stringify(value), 'EX', ttlSeconds));
          }
        } catch {
          metrics.redisFailures += 1;
        }
      }
      return value;
    })();

    inFlight.set(key, pending);
    try {
      return await pending;
    } finally {
      if (inFlight.get(key) === pending) inFlight.delete(key);
    }
  }

  async function invalidate(key: string): Promise<void> {
    const store = getStore();
    inFlight.delete(key);
    if (!store) return;
    try {
      recordRedisOperation();
      if (store.eval) {
        const evaluate = store.eval.bind(store);
        await timed('redis', () => evaluate(`
          redis.call('SET', KEYS[2], ARGV[1], 'EX', 86400)
          return redis.call('DEL', KEYS[1])
        `, 2, key, key + ':generation', randomUUID()));
      } else await timed('redis', () => store.del(key));
    } catch {
      metrics.redisFailures += 1;
    }
  }

  return { getOrLoad, invalidate, metrics };
}

let redisClient: Redis | null = null;
let lastFailureLogAt = 0;

function logRedisFailure(error: unknown): void {
  const now = Date.now();
  if (now - lastFailureLogAt < 30_000) return;
  lastFailureLogAt = now;
  console.error('Redis operation failed; using uncached PostgreSQL reads', {
    errorType: error instanceof Error ? error.name : 'UnknownError',
  });
}

function redisOptions() {
  return {
    family: 4,
    lazyConnect: true,
    connectTimeout: 10_000,
    commandTimeout: 8_000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (attempt: number) => attempt <= 3 ? Math.min(attempt * 250, 750) : null,
    tls: process.env.REDIS_URL?.startsWith('rediss://') ? { rejectUnauthorized: true } : undefined,
  };
}

export async function initializeRedis(): Promise<Redis | null> {
  if (process.env.REDIS_ENABLED !== 'true') return null;
  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    console.error('Redis disabled: REDIS_URL is required when REDIS_ENABLED=true');
    return null;
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    console.error('Redis disabled: REDIS_URL is invalid');
    return null;
  }
  if (!['redis:', 'rediss:'].includes(parsedUrl.protocol)) {
    console.error('Redis disabled: REDIS_URL must use redis:// or rediss://');
    return null;
  }
const isLocalRedis = ['localhost', '127.0.0.1'].includes(parsedUrl.hostname.toLowerCase());
const localRedisAllowed = process.env.LOADTEST_LOCAL_REDIS_ALLOWED === 'true';

if (parsedUrl.protocol !== 'rediss:' && !(
  parsedUrl.protocol === 'redis:' && isLocalRedis && localRedisAllowed
)) {
  console.error('Redis disabled: remote REDIS_URL must use rediss://; local redis:// requires explicit load-test permission');
  return null;
}

  const client = new Redis(url, redisOptions());
  client.on('error', (error) => logRedisFailure(error));
  try {
    await client.connect();
    await client.ping();
    redisClient = client;
    return client;
  } catch (error) {
    logRedisFailure(error);
    client.disconnect();
    return null;
  }
}

export function getRedisClient(): Redis | null {
  return redisClient?.status === 'ready' ? redisClient : null;
}

export function getRedisNamespace(): string {
  const environment = process.env.NODE_ENV === 'production'
    ? 'production'
    : process.env.NODE_ENV === 'test'
      ? 'test'
      : 'development';
  return `easydine:${environment}`;
}

export function publicMenuCacheKey(restaurantId: string): string {
  return `${getRedisNamespace()}:restaurant:${encodeURIComponent(restaurantId)}:public-menu`;
}

export function createDistributedRateLimitStore(prefix: string): RedisStore | undefined {
  if (process.env.REDIS_ENABLED !== 'true' || !getRedisClient()) return undefined;
  return new RedisStore({
    prefix: `${getRedisNamespace()}:rate-limit:${prefix}:`,
    sendCommand: async (...args: string[]): Promise<RedisReply> => {
      const client = getRedisClient();
      if (!client || !args[0]) throw new Error('Redis unavailable for distributed rate limiting');
      recordRedisOperation();
      return await timed('redis', () => client.call(args[0], args.slice(1)) as Promise<RedisReply>);
    },
  });
}

export const publicMenuCache = createJsonCache(getRedisClient);
export const subscriptionConfigCache = createJsonCache(getRedisClient);

export function getPublicMenuCacheMetrics(): CacheMetrics {
  return { ...publicMenuCache.metrics };
}

export async function closeRedis(): Promise<void> {
  const client = redisClient;
  redisClient = null;
  if (!client || client.status === 'end') return;
  if (client.status === 'ready') await client.quit();
  else client.disconnect();
}

export async function verifyRedisPubSub(client: Redis): Promise<void> {
  const subscriber = client.duplicate(redisOptions());
  const channel = `${getRedisNamespace()}:health:${randomUUID()}`;
  const expected = randomUUID();
  let onMessage: ((message: string, receivedChannel: string) => void) | undefined;
  let timeout: NodeJS.Timeout | undefined;

  try {
    await subscriber.connect();
    const received = new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Redis Pub/Sub verification timed out')), 5_000);
      onMessage = (receivedChannel, message) => {
        if (receivedChannel !== channel || message !== expected) return;
        if (timeout) clearTimeout(timeout);
        resolve();
      };
      subscriber.on('message', onMessage);
    });
    await subscriber.subscribe(channel);
    await Promise.all([client.publish(channel, expected), received]);
  } finally {
    if (timeout) clearTimeout(timeout);
    if (onMessage) subscriber.off('message', onMessage);
    if (subscriber.status === 'ready') {
      await subscriber.unsubscribe(channel).catch(() => undefined);
      await subscriber.quit();
    } else {
      subscriber.disconnect();
    }
  }
}

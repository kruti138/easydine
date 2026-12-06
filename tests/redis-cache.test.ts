import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import rateLimit, { type Store } from 'express-rate-limit';
import request from 'supertest';
import { createJsonCache, initializeRedis, publicMenuCacheKey } from '../server/services/redis.ts';

describe('tenant-scoped Redis cache', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
  });

  it('uses separate namespaced keys for each restaurant', () => {
    expect(publicMenuCacheKey('restaurant-a')).not.toBe(publicMenuCacheKey('restaurant-b'));
    expect(publicMenuCacheKey('restaurant-a')).toContain('easydine:test:restaurant:');
  });

  it('refuses Redis credentials over a non-TLS URL', async () => {
    const previousEnabled = process.env.REDIS_ENABLED;
    const previousUrl = process.env.REDIS_URL;
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    process.env.REDIS_ENABLED = 'true';
    process.env.REDIS_URL = 'redis://localhost:6379';

    try {
      await expect(initializeRedis()).resolves.toBeNull();
      expect(logError).toHaveBeenCalledOnce();
    } finally {
      if (previousEnabled === undefined) delete process.env.REDIS_ENABLED;
      else process.env.REDIS_ENABLED = previousEnabled;
      if (previousUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previousUrl;
      logError.mockRestore();
    }
  });

  it('safely disables Redis when the URL contains a nested environment assignment', async () => {
    const previousEnabled = process.env.REDIS_ENABLED;
    const previousUrl = process.env.REDIS_URL;
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    process.env.REDIS_ENABLED = 'true';
    process.env.REDIS_URL = 'REDIS_URL=rediss://invalid';

    try {
      await expect(initializeRedis()).resolves.toBeNull();
      expect(logError).toHaveBeenCalledOnce();
    } finally {
      if (previousEnabled === undefined) delete process.env.REDIS_ENABLED;
      else process.env.REDIS_ENABLED = previousEnabled;
      if (previousUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previousUrl;
      logError.mockRestore();
    }
  });

  it('caches values, coalesces concurrent misses, and invalidates after writes', async () => {
    const values = new Map<string, string>();
    const store = {
      get: vi.fn(async (key: string) => values.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => {
        values.set(key, value);
        return 'OK';
      }),
      del: vi.fn(async (key: string) => Number(values.delete(key))),
    };
    const cache = createJsonCache(() => store);
    const load = vi.fn(async () => ({ item: 'fresh' }));

    const [first, concurrent] = await Promise.all([
      cache.getOrLoad('easydine:test:restaurant:a:public-menu', 180, load),
      cache.getOrLoad('easydine:test:restaurant:a:public-menu', 180, load),
    ]);
    expect(first).toEqual({ item: 'fresh' });
    expect(concurrent).toEqual(first);
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.metrics.misses).toBe(1);

    await cache.getOrLoad('easydine:test:restaurant:a:public-menu', 180, load);
    expect(cache.metrics.hits).toBe(1);

    await cache.invalidate('easydine:test:restaurant:a:public-menu');
    await cache.getOrLoad('easydine:test:restaurant:a:public-menu', 180, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('falls back to the loader when Redis reads and writes fail', async () => {
    const store = {
      get: vi.fn(async () => { throw new Error('offline'); }),
      set: vi.fn(async () => { throw new Error('offline'); }),
      del: vi.fn(async () => { throw new Error('offline'); }),
    };
    const cache = createJsonCache(() => store);
    const value = await cache.getOrLoad('easydine:test:restaurant:a:public-menu', 180, async () => 'postgres');

    expect(value).toBe('postgres');
    expect(cache.metrics.redisFailures).toBe(2);
  });

  it('fails closed when the distributed rate-limit store is unavailable', async () => {
    const unavailableStore: Store = {
      increment: async () => { throw new Error('Redis unavailable'); },
      decrement: async () => undefined,
      resetKey: async () => undefined,
    };
    const app = express();
    app.use(rateLimit({
      windowMs: 60_000,
      limit: 1,
      store: unavailableStore,
      passOnStoreError: false,
    }));
    app.get('/limited', (_req, res) => res.sendStatus(204));
    app.use((_error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.sendStatus(500);
    });

    expect((await request(app).get('/limited')).status).toBe(500);
  });
});

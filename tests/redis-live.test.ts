import dotenv from 'dotenv';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { Server as SocketIOServer } from 'socket.io';
import { io as socketClient } from 'socket.io-client';
import { createAdapter } from '@socket.io/redis-adapter';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeRedis,
  createDistributedRateLimitStore,
  getRedisClient,
  getRedisNamespace,
  initializeRedis,
  publicMenuCache,
  publicMenuCacheKey,
  verifyRedisPubSub,
} from '../server/services/redis.ts';
import { closeSocketRedisAdapter, initializeSocketRedisAdapter } from '../server/services/socket.ts';

dotenv.config({ override: true, quiet: true });

const liveSuite = process.env.RUN_REDIS_LIVE_TESTS === 'true' ? describe : describe.skip;

liveSuite('live Redis integration', () => {
  beforeAll(async () => {
    expect(await initializeRedis()).not.toBeNull();
  });

  afterAll(async () => {
    await closeSocketRedisAdapter();
    await closeRedis();
  });

  it('verifies TLS Redis commands, TTL expiry, deletion, Lua, and Pub/Sub', async () => {
    const redis = getRedisClient();
    expect(redis).not.toBeNull();
    if (!redis) throw new Error('Redis connection was not initialized');

    const prefix = `${getRedisNamespace()}:verification:${randomUUID()}`;
    const deleteKey = `${prefix}:delete`;
    const expiryKey = `${prefix}:expiry`;
    const luaKey = `${prefix}:lua`;
    try {
      expect(await redis.ping()).toBe('PONG');
      await redis.set(deleteKey, 'temporary', 'EX', 60);
      expect(await redis.get(deleteKey)).toBe('temporary');
      expect(await redis.ttl(deleteKey)).toBeGreaterThan(0);
      expect(await redis.del(deleteKey)).toBe(1);
      expect(await redis.get(deleteKey)).toBeNull();

      await redis.set(expiryKey, 'short-lived', 'EX', 2);
      await new Promise((resolve) => setTimeout(resolve, 2_200));
      expect(await redis.get(expiryKey)).toBeNull();

      expect(await redis.eval(
        "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],15) end; return n",
        1,
        luaKey
      )).toBe(1);
      await verifyRedisPubSub(redis);
    } finally {
      await redis.del(deleteKey, expiryKey, luaKey);
    }
  }, 25_000);

  it('verifies cross-instance Socket.IO broadcasts using the Redis adapter', async () => {
    const redis = getRedisClient();
    expect(redis).not.toBeNull();
    if (!redis) throw new Error('Redis connection was not initialized');

    const serverA = createServer();
    const serverB = createServer();
    const ioA = new SocketIOServer(serverA);
    const ioB = new SocketIOServer(serverB);
    let client: ReturnType<typeof socketClient> | undefined;
    let pubB: ReturnType<typeof redis.duplicate> | undefined;
    let subB: ReturnType<typeof redis.duplicate> | undefined;

    try {
      await initializeSocketRedisAdapter(ioA);
      pubB = redis.duplicate();
      subB = redis.duplicate();
      await Promise.all([pubB.connect(), subB.connect()]);
      ioB.adapter(createAdapter(pubB, subB));

      await Promise.all([
        new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', resolve)),
        new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', resolve)),
      ]);
      const addressA = serverA.address();
      if (!addressA || typeof addressA === 'string') throw new Error('Socket test server did not bind');
      const room = `redis-verification:${randomUUID()}`;
      const expected = randomUUID();
      ioA.on('connection', (socket) => {
        void Promise.resolve(socket.join(room)).then(() => socket.emit('verification:joined'));
      });

      client = socketClient(`http://127.0.0.1:${addressA.port}`, {
        transports: ['websocket'],
        reconnection: false,
      });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Socket client connect timed out')), 5_000);
        client!.once('verification:joined', () => {
          clearTimeout(timer);
          resolve();
        });
        client!.once('connect_error', () => {
          clearTimeout(timer);
          reject(new Error('Socket client connection failed'));
        });
      });

      const received = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Cross-instance event timed out')), 5_000);
        client!.once('verification:event', (value: string) => {
          clearTimeout(timer);
          resolve(value);
        });
      });
      ioB.to(room).emit('verification:event', expected);
      await expect(received).resolves.toBe(expected);
    } finally {
      client?.disconnect();
      await Promise.all([
        new Promise<void>((resolve) => ioA.close(() => resolve())),
        new Promise<void>((resolve) => ioB.close(() => resolve())),
      ]);
      if (pubB?.status === 'ready') await pubB.quit();
      else pubB?.disconnect();
      if (subB?.status === 'ready') await subB.quit();
      else subB?.disconnect();
    }
  }, 30_000);

  it('shares rate-limit counts across separate app instances', async () => {
    const identity = `verification:${randomUUID()}`;
    const prefix = `verification-rate-limit-${randomUUID()}`;
    const stores = [
      createDistributedRateLimitStore(prefix),
      createDistributedRateLimitStore(prefix),
    ];
    const [storeA, storeB] = stores;
    expect(storeA).toBeInstanceOf(RedisStore);
    expect(storeB).toBeInstanceOf(RedisStore);
    if (!storeA || !storeB) throw new Error('Redis rate-limit stores are unavailable');

    const makeApp = (store: RedisStore) => {
      const app = express();
      app.use(rateLimit({
        windowMs: 60_000,
        limit: 1,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: () => identity,
        store,
        passOnStoreError: false,
      }));
      app.get('/limited', (_req, res) => res.sendStatus(204));
      return app;
    };

    try {
      expect((await request(makeApp(storeA)).get('/limited')).status).toBe(204);
      expect((await request(makeApp(storeB)).get('/limited')).status).toBe(429);
    } finally {
      await Promise.all([storeA.resetKey(identity), storeB.resetKey(identity)]);
    }
  }, 25_000);

  it('verifies cached tenant data is isolated and invalidation reloads it', async () => {
    const tenantA = `verification-a-${randomUUID()}`;
    const tenantB = `verification-b-${randomUUID()}`;
    const keyA = publicMenuCacheKey(tenantA);
    const keyB = publicMenuCacheKey(tenantB);
    const loadA = async () => ({ restaurantId: tenantA, version: 1 });
    const loadB = async () => ({ restaurantId: tenantB, version: 1 });
    try {
      expect(keyA).not.toBe(keyB);
      expect(await publicMenuCache.getOrLoad(keyA, 30, loadA)).toEqual({ restaurantId: tenantA, version: 1 });
      expect(await publicMenuCache.getOrLoad(keyA, 30, async () => ({ restaurantId: tenantA, version: 2 })))
        .toEqual({ restaurantId: tenantA, version: 1 });
      expect(await publicMenuCache.getOrLoad(keyB, 30, loadB)).toEqual({ restaurantId: tenantB, version: 1 });
      await publicMenuCache.invalidate(keyA);
      expect(await publicMenuCache.getOrLoad(keyA, 30, async () => ({ restaurantId: tenantA, version: 2 })))
        .toEqual({ restaurantId: tenantA, version: 2 });
    } finally {
      await Promise.all([publicMenuCache.invalidate(keyA), publicMenuCache.invalidate(keyB)]);
      const redis = getRedisClient();
      if (redis) await redis.del(keyA + ':generation', keyB + ':generation');
    }
  }, 10_000);
});

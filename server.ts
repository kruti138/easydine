import 'dotenv/config';
import { mountProductionAssets } from './server/middleware/static-assets.ts';
import 'express-async-errors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import http from 'http';
import path from 'path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import {
  assertRestrictedApplicationRole,
  closeDatabase,
  createDatabase,
  getDb,
  getDatabaseQueryCount,
  getDatabasePoolState,
  getMigrationDatabaseUrl,
  initDatabase,
  runMigrations,
} from './server/db/database.ts';
import { seedDatabase } from './server/db/seed.ts';
import { runWithDatabaseTenantContext } from './server/db/tenant-context.ts';
import adminRoutes from './server/routes/admin.routes.ts';
import authRoutes from './server/routes/auth.routes.ts';
import cashierRoutes from './server/routes/cashier.routes.ts';
import gamesRoutes from './server/routes/games.routes.ts';
import kitchenRoutes from './server/routes/kitchen.routes.ts';
import ownerRoutes from './server/routes/owner.routes.ts';
import publicRoutes from './server/routes/public.routes.ts';
import contactRoutes from './server/routes/contact.routes.ts';
import waiterRoutes from './server/routes/waiter.routes.ts';
import { initSocketIO, initializeSocketRedisAdapter } from './server/services/socket.ts';
import { getSecurityConfig, validateEnvironment } from './server/config/security.ts';
import { requestId, safeErrorHandler, strictCors, createSecurityHeaders, developmentRequestTiming } from './server/middleware/security.ts';
import { startEmailWorker } from './server/services/email.ts';
import { resendWebhook } from './server/routes/resend-webhook.ts';
import { handleRazorpaySubscriptionWebhook, runSubscriptionLifecycleSweep } from './server/services/subscription-lifecycle.ts';
import {
  closeRedis,
  createDistributedRateLimitStore,
  getRedisClient,
  getPublicMenuCacheMetrics,
  initializeRedis,
} from './server/services/redis.ts';
import { closeSocketRedisAdapter } from './server/services/socket.ts';

export function createApp() {
  const app = express();
  app.set('trust proxy', getSecurityConfig().trustProxyHops);
  app.use(requestId);
  app.use(developmentRequestTiming);
  app.use(strictCors);
  app.use(createSecurityHeaders());

  app.use('/api/webhooks/resend', express.raw({ type: 'application/json', limit: '256kb' }));
  app.use('/api/webhooks/razorpay-subscription', express.raw({ type: 'application/json', limit: '256kb' }));
  app.use(express.json({ limit: '5mb' }));

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: process.env.NODE_ENV === 'test' &&
  process.env.LOADTEST_CONFIRM === 'DISPOSABLE_DATABASE_ONLY'
    ? 100_000
    : 300,
    standardHeaders: true,
    legacyHeaders: false,
    store: createDistributedRateLimitStore('api'),
    passOnStoreError: false,
  });
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: { error: 'Unable to authenticate. Try again later.' },
    store: createDistributedRateLimitStore('login'),
    passOnStoreError: false,
  });
  const { production, appUrl } = getSecurityConfig();
  // Probes must remain reachable when the Redis-backed API limiter is down.
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'RestaurantOS by Nirvaan Tech' });
  });
  app.get('/api/ready', async (_req, res) => {
    try {
      await getDb().prepare('SELECT 1').get();
      if (production) {
        const redis = getRedisClient();
        if (!redis) throw new Error('Redis is not connected');
        await redis.ping();
      }
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'not_ready' });
    }
  });
  const localDev = !production && process.env.NODE_ENV !== 'test'
    && ['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname);
  const createRecoveryLimiter = (storePrefix: string) => rateLimit({
    windowMs: localDev ? 60_000 : 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Unable to process this request. Try again later.' },
    store: createDistributedRateLimitStore(localDev ? 'local-' + storePrefix : storePrefix),
    passOnStoreError: false,
  });
  const mfaLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: { error: 'Unable to process this request. Try again later.' },
    store: createDistributedRateLimitStore('mfa'),
    passOnStoreError: false,
  });
  const customerPinLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many table verification attempts. Try again later.' },
    store: createDistributedRateLimitStore('table-pin'),
    passOnStoreError: false,
  });
  const gameActionLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many game requests. Try again later.' },
    store: createDistributedRateLimitStore('game-actions'),
    passOnStoreError: false,
  });
  const enrollmentLimiter = rateLimit({
    windowMs: localDev ? 60_000 : 60 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many registration attempts. Please wait before trying again.' },
    store: createDistributedRateLimitStore(localDev ? 'local-enrollment' : 'enrollment'),
    passOnStoreError: false,
  });
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  }, apiLimiter);
  app.use('/api/auth/login', authLimiter);
  app.use('/api/auth/register-restaurant', enrollmentLimiter);
  app.use('/api/auth/accept-invitation', enrollmentLimiter);
  app.use('/api/auth/password/forgot', createRecoveryLimiter('password-forgot'));
  app.use('/api/auth/password/reset', createRecoveryLimiter('password-reset'));
  app.use('/api/auth/email/verification/resend', createRecoveryLimiter('email-verification'));
  app.use('/api/auth/mfa', mfaLimiter);
  app.use('/api/auth/owner-otp', rateLimit({
    windowMs: 15 * 60_000, max: 60, standardHeaders: true, legacyHeaders: false,
    store: createDistributedRateLimitStore('owner-email-otp'), passOnStoreError: false,
    message: { error: 'Too many verification requests. Please try again later.' },
  }));
  app.use('/api/public/r/:slug/verify-table', customerPinLimiter);
  app.use('/api/public/r/:slug/bill/receipt-email', rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    store: createDistributedRateLimitStore('customer-receipt-email'),
    passOnStoreError: false,
  }));
  app.use('/api/games', gameActionLimiter);
  app.use('/api/public/restaurants/search', rateLimit({
    windowMs: 60_000, max: 60, standardHeaders: true, legacyHeaders: false,
    store: createDistributedRateLimitStore('public-directory-search'), passOnStoreError: false,
  }));
  app.use('/api/contact', rateLimit({
    windowMs: 15 * 60_000, max: 5, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many enquiries. Please try again later.' },
    store: createDistributedRateLimitStore('public-contact'), passOnStoreError: false,
  }));
  app.use((_req, _res, next) => {
    runWithDatabaseTenantContext(next);
  });


  app.post('/api/webhooks/resend', resendWebhook);
  app.post('/api/webhooks/razorpay-subscription', async (req, res) => {
    try {
      const signature = String(req.headers['x-razorpay-signature'] || '');
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
      const result = await handleRazorpaySubscriptionWebhook(rawBody, signature);
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid webhook' });
    }
  });
  app.use('/api/auth', authRoutes);
  app.use('/api/public', publicRoutes);
  app.use('/api/contact', contactRoutes);
  app.use('/api/kitchen', kitchenRoutes);
  app.use('/api/waiter', waiterRoutes);
  app.use('/api/cashier', cashierRoutes);
  app.use('/api/owner', ownerRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/games', gamesRoutes);
  app.use(safeErrorHandler);

  return app;
}

async function startServer() {
  validateEnvironment();
  const migrationDb = createDatabase(getMigrationDatabaseUrl());
  try {
    await runMigrations(migrationDb);
    if (process.env.SEED_DEMO_DATA === 'true') {
      await seedDatabase(migrationDb);
    }
  } finally {
    await migrationDb.close();
  }
  const db = initDatabase();
  if (process.env.NODE_ENV === 'production') await assertRestrictedApplicationRole(db);
  const redis = await initializeRedis();
  if (process.env.NODE_ENV === 'production' && !redis) {
    throw new Error('Redis readiness check failed; production startup aborted');
  }

  const app = createApp();
  const httpServer = http.createServer(app);
  const io = initSocketIO(httpServer);
  await initializeSocketRedisAdapter(io);

  const isProd = process.env.NODE_ENV === 'production';
  const runtimeMetricsEnabled = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'production';
  const eventLoopDelay = runtimeMetricsEnabled
    ? monitorEventLoopDelay({ resolution: 20 })
    : null;
  eventLoopDelay?.enable();
  let previousQueryCount = getDatabaseQueryCount();
  let previousCpuUsage = process.cpuUsage();
  const performanceMetricsInterval = runtimeMetricsEnabled
    ? setInterval(() => {
      const currentQueryCount = getDatabaseQueryCount();
      const cpuUsage = process.cpuUsage(previousCpuUsage);
      previousCpuUsage = process.cpuUsage();
      console.info('Runtime performance metrics', {
        databaseQueriesSinceLastSample: currentQueryCount - previousQueryCount,
        databasePool: getDatabasePoolState(),
        publicMenuCache: getPublicMenuCacheMetrics(),
        socketConnections: io.engine.clientsCount,
        cpuUserMicros: cpuUsage.user,
        cpuSystemMicros: cpuUsage.system,
        eventLoopP95Ms: Number(((eventLoopDelay?.percentile(95) ?? 0) / 1e6).toFixed(2)),
        memoryBytes: process.memoryUsage(),
      });
      eventLoopDelay?.reset();
      previousQueryCount = currentQueryCount;
    }, 60_000)
    : null;
  performanceMetricsInterval?.unref();

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    mountProductionAssets(app, path.resolve(process.cwd(), 'dist'));
  }
  app.use(safeErrorHandler);

  const stopEmailWorker = startEmailWorker();
  const subscriptionSweepTimer = setInterval(() => {
    void runSubscriptionLifecycleSweep().catch((error) => {
      console.error('Subscription lifecycle sweep failed', {
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }, 5 * 60_000);
  subscriptionSweepTimer.unref();
  const PORT = Number(process.env.PORT || 3000);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log('SoftDine server listening', { port: PORT, production: isProd });
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (performanceMetricsInterval) clearInterval(performanceMetricsInterval);
    clearInterval(subscriptionSweepTimer);
    eventLoopDelay?.disable();
    console.log(`Received ${signal}; shutting down RestaurantOS`);
    io.close(async () => {
      try {
        await stopEmailWorker();
        await closeSocketRedisAdapter();
        await closeRedis();
        await closeDatabase();
      } catch (error) {
        console.error('Failed to close application resources cleanly', {
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
        process.exitCode = 1;
      }
    });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

// Only start HTTP listener when executed directly (not imported by Vitest)
const isTestEnv = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
if (!isTestEnv) {
  startServer().catch((err) => {
    console.error('Failed to start SoftDine server', {
      errorType: err instanceof Error ? err.name : 'UnknownError',
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
    process.exit(1);
  });
}

import 'dotenv/config';
import { mountProductionAssets } from './server/middleware/static-assets.ts';
import 'express-async-errors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  assertRestrictedApplicationRole,
  closeDatabase,
  createDatabase,
  getDatabaseQueryCount,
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
import waiterRoutes from './server/routes/waiter.routes.ts';
import { initSocketIO, initializeSocketRedisAdapter } from './server/services/socket.ts';
import { getSecurityConfig, validateEnvironment } from './server/config/security.ts';
import { requestId, safeErrorHandler, strictCors, createSecurityHeaders, developmentRequestTiming } from './server/middleware/security.ts';
import { startEmailWorker } from './server/services/email.ts';
import { resendWebhook } from './server/routes/resend-webhook.ts';
import {
  closeRedis,
  createDistributedRateLimitStore,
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
  app.use('/api/public/webhooks/razorpay', express.raw({ type: 'application/json', limit: '1mb' }));
  app.use(express.json({ limit: '5mb' }));

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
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
  app.use((_req, _res, next) => {
    runWithDatabaseTenantContext(next);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'RestaurantOS by Nirvaan Tech' });
  });

  app.post('/api/webhooks/resend', resendWebhook);
  app.use('/api/auth', authRoutes);
  app.use('/api/public', publicRoutes);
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
  await initializeRedis();

  const app = createApp();
  const httpServer = http.createServer(app);
  const io = initSocketIO(httpServer);
  await initializeSocketRedisAdapter(io);

  const isProd = process.env.NODE_ENV === 'production';
  let previousQueryCount = getDatabaseQueryCount();
  const performanceMetricsInterval = process.env.NODE_ENV === 'development'
    ? setInterval(() => {
      const currentQueryCount = getDatabaseQueryCount();
      console.info('Development performance metrics', {
        databaseQueriesSinceLastSample: currentQueryCount - previousQueryCount,
        publicMenuCache: getPublicMenuCacheMetrics(),
        socketConnections: io.engine.clientsCount,
      });
      previousQueryCount = currentQueryCount;
    }, 60_000)
    : null;
  performanceMetricsInterval?.unref();

  if (!isProd) {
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
  const PORT = Number(process.env.PORT || 3000);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`RestaurantOS server running on http://localhost:${PORT} (listening on 0.0.0.0:${PORT})`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (performanceMetricsInterval) clearInterval(performanceMetricsInterval);
    console.log(`Received ${signal}; shutting down RestaurantOS`);
    io.close(async () => {
      try {
        await stopEmailWorker();
        await closeSocketRedisAdapter();
        await closeRedis();
        await closeDatabase();
      } catch (error) {
        console.error('Failed to close application resources cleanly:', error);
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
    console.error('Failed to start RestaurantOS server:', err);
    process.exit(1);
  });
}

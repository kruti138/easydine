import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import { closeDatabase, initDatabase } from '../server/db/database.ts';
import { runWithDatabaseTenantContext, setDatabaseWebhookAccess } from '../server/db/tenant-context.ts';
import publicRoutes from '../server/routes/public.routes.ts';

/**
 * Isolated Razorpay webhook-only listener.
 * Exposes ONLY POST /api/public/webhooks/razorpay against TEST_APP_DATABASE_URL.
 * Do not expose the full EasyDine application through a public tunnel.
 */
async function main() {
  const testAppUrl = process.env.TEST_APP_DATABASE_URL;
  if (!testAppUrl) {
    throw new Error('TEST_APP_DATABASE_URL is required for the isolated webhook-only listener');
  }
  process.env.DATABASE_URL = testAppUrl;
  process.env.PAYMENT_MODE = 'test';
  process.env.SUBSCRIPTION_PAYMENT_ENABLED = 'false';

  initDatabase();

  const app = express();
  app.use('/api/public/webhooks/razorpay', express.raw({ type: 'application/json', limit: '1mb' }));
  app.use((_req, _res, next) => {
    runWithDatabaseTenantContext(() => {
      setDatabaseWebhookAccess(true);
      next();
    });
  });
  app.use('/api/public', (req, res, next) => {
    if (req.method === 'POST' && req.path === '/webhooks/razorpay') {
      return publicRoutes(req, res, next);
    }
    res.status(404).json({ error: 'Not found on webhook-only listener' });
  });

  const port = Number(process.env.WEBHOOK_ONLY_PORT || 3099);
  const server = http.createServer(app);
  server.listen(port, '127.0.0.1', () => {
    console.log(`Webhook-only listener ready on http://127.0.0.1:${port}/api/public/webhooks/razorpay`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await closeDatabase();
      process.exit(0);
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start webhook-only listener:', err);
  process.exit(1);
});

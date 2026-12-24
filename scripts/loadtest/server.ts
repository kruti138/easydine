import pg from 'pg';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { configureLoadTest, manifestPath, type Manifest } from './config.ts';
import { checkMarker, checkTarget, readMarker, restrictedRole } from './guard.ts';

async function main() {
  const config = configureLoadTest();
  const marker = readMarker();
  checkTarget(marker, config.targetHash);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
  if (manifest.schema !== marker.schema || manifest.nonce !== marker.nonce || manifest.targetHash !== marker.targetHash) {
    throw new Error('Fixture manifest mismatch');
  }
  const pool = new pg.Pool({ connectionString: config.app, max: 1 });
  try { await restrictedRole(pool); await checkMarker(pool, marker); }
  finally { await pool.end(); }
  process.env.DB_SCHEMA = marker.schema;
  // server.ts exports the real application. VITEST prevents its standalone
  // entry point from starting a second listener or background email worker.
  const { createApp } = await import('../../server.ts');
  const { validateEnvironment } = await import('../../server/config/security.ts');
  const { initDatabase, assertRestrictedApplicationRole, closeDatabase } = await import('../../server/db/database.ts');
  const { initSocketIO, initializeSocketRedisAdapter, closeSocketRedisAdapter } = await import('../../server/services/socket.ts');
  const { initializeRedis, closeRedis } = await import('../../server/services/redis.ts');
  validateEnvironment();
  await assertRestrictedApplicationRole(initDatabase());
  if (!await initializeRedis()) throw new Error('Dedicated Redis is unavailable');
  const http = createServer(createApp());
  const io = initSocketIO(http);
  await initializeSocketRedisAdapter(io);
  http.listen(3100, '127.0.0.1', () => console.log('Isolated EasyDine load-test server listening on http://127.0.0.1:3100'));
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    io.close(() => { void (async () => {
      await closeSocketRedisAdapter();
      await closeRedis();
      await closeDatabase();
    })().catch(() => { process.exitCode = 1; }); });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  http.on('error', () => { console.error('Load-test listener failed'); stop(); process.exitCode = 1; });
}
main().catch(() => { console.error('Load-test server failed. Check the dedicated configuration and setup.'); process.exitCode = 1; });

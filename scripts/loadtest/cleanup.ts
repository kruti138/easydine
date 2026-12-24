import pg from 'pg';
import { existsSync, readFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { configureLoadTest, manifestPath, markerPath, type Manifest } from './config.ts';
import { checkMarker, checkTarget, readMarker } from './guard.ts';

async function main() {
  const config = configureLoadTest();
  const marker = readMarker();
  checkTarget(marker, config.targetHash);
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
    if (manifest.schema !== marker.schema || manifest.nonce !== marker.nonce || manifest.targetHash !== marker.targetHash) {
      throw new Error('Manifest mismatch');
    }
  }
  const pool = new pg.Pool({ connectionString: config.migration, max: 1 });
  try {
    const exists = await pool.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [marker.schema]);
    if (exists.rowCount) {
      await checkMarker(pool, marker);
      // The identifier was validated by readMarker and ownership confirmed by
      // the nonce. Never drop public or the database-wide private schema.
      await pool.query('DROP SCHEMA "' + marker.schema + '" CASCADE');
    }
  } finally { await pool.end(); }
  if (existsSync(manifestPath)) await unlink(manifestPath);
  await unlink(markerPath);
  console.log('Load-test schema and local credentials removed. Dispose of the dedicated database separately.');
}
main().catch(() => { console.error('Cleanup refused or failed. Retain .loadtest/run.json for recovery.'); process.exitCode = 1; });

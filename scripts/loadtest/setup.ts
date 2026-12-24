import pg from 'pg';
import crypto from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { configureLoadTest, directory, manifestPath, markerPath, type RunMarker } from './config.ts';
import { restrictedRole } from './guard.ts';

async function main() {
  const config = configureLoadTest();
  const migration = new pg.Pool({ connectionString: config.migration, max: 1 });
  const app = new pg.Pool({ connectionString: config.app, max: 1 });
  try {
    const role = await restrictedRole(app);
    const identity = await migration.query('SELECT rolname, rolsuper OR rolbypassrls AS privileged FROM pg_roles WHERE rolname=current_user');
    if (!identity.rows[0]?.privileged) throw new Error('Migration role must satisfy the existing migration requirements');
    const membership = await app.query('SELECT pg_has_role(current_user, $1, \'MEMBER\') AS member', [identity.rows[0].rolname]);
    if (membership.rows[0]?.member) throw new Error('Application role must not be a member of the migration role');
    // Migrations use a database-wide private security schema. Require a fresh
    // database so that they cannot modify an existing application's security state.
    const existing = await migration.query(`SELECT nspname FROM pg_namespace
      WHERE nspname NOT IN ('public','information_schema') AND nspname NOT LIKE 'pg_%'`);
    const publicRelations = await migration.query(`SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
      AND c.relkind IN ('r','p','v','m','S','f') LIMIT 1`);
    if (existing.rowCount || publicRelations.rowCount) throw new Error('A fresh empty disposable database is required');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    // An existing marker must be resolved by cleanup before another setup.
    const marker: RunMarker = { schema: 'ed_lt_' + crypto.randomBytes(12).toString('hex'),
      nonce: crypto.randomBytes(32).toString('hex'), targetHash: config.targetHash };
    await writeFile(markerPath, JSON.stringify(marker), { flag: 'wx', mode: 0o600 });
    const client = await migration.connect();
    try {
      await client.query('BEGIN');
      await client.query('CREATE SCHEMA "' + marker.schema + '"');
      await client.query('CREATE TABLE "' + marker.schema + '".loadtest_marker (nonce text PRIMARY KEY)');
      await client.query('INSERT INTO "' + marker.schema + '".loadtest_marker VALUES ($1)', [marker.nonce]);
      await client.query('CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { client.release(); }
    process.env.DB_SCHEMA = marker.schema;
    const { createDatabase } = await import('../../server/db/database.ts');
    const migrationDb = createDatabase(config.migration);
    try { await (await import('../../server/db/database.ts')).runMigrations(migrationDb); }
    finally { await migrationDb.close(); }
    await migration.query('GRANT USAGE ON SCHEMA "' + marker.schema + '" TO ' + role);
    await migration.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "' + marker.schema + '" TO ' + role);
    await migration.query('REVOKE ALL ON "' + marker.schema + '".schema_migrations FROM ' + role);
    await migration.query('REVOKE INSERT, UPDATE, DELETE ON "' + marker.schema + '".loadtest_marker FROM ' + role);
    const db = createDatabase(config.app);
    try {
      const { assertRestrictedApplicationRole } = await import('../../server/db/database.ts');
      await assertRestrictedApplicationRole(db);
      const { provisionFixtures } = await import('./fixtures.ts');
      const restaurants = await provisionFixtures(db);
      await writeFile(manifestPath, JSON.stringify({ ...marker, restaurants }), { flag: 'wx', mode: 0o600 });
    } finally { await db.close(); }
    console.log('Load-test fixtures created for 5 restaurants. Keep .loadtest private.');
  } finally { await Promise.all([migration.end(), app.end()]); }
}
main().catch((error) => {
  console.error('ACTUAL LOAD TEST ERROR:', error instanceof Error ? error.message : String(error));
  if (error instanceof Error && error.stack) {
    console.error(error.stack);
  }
  console.error('Load-test setup failed. Do not retry until the issue is resolved.');
  process.exitCode = 1;
});

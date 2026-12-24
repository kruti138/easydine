import pg from 'pg';
import { readFileSync } from 'node:fs';
import { markerPath, type RunMarker } from './config.ts';

export function readMarker(): RunMarker {
  const marker = JSON.parse(readFileSync(markerPath, 'utf8')) as RunMarker;
  if (!/^ed_lt_[a-f0-9]{24}$/.test(marker.schema) || !/^[a-f0-9]{64}$/.test(marker.nonce) ||
      !/^[a-f0-9]{64}$/.test(marker.targetHash)) throw new Error('Invalid load-test marker');
  return marker;
}
export function checkTarget(marker: RunMarker, hash: string) {
  if (marker.targetHash !== hash) throw new Error('Load-test database target changed');
}
export async function checkMarker(pool: pg.Pool, marker: RunMarker) {
  const exists = await pool.query('SELECT to_regclass($1) AS relation', [marker.schema + '.loadtest_marker']);
  if (!exists.rows[0].relation) throw new Error('Load-test schema marker is missing');
  const result = await pool.query('SELECT nonce FROM "' + marker.schema + '".loadtest_marker');
  if (result.rows.length !== 1 || result.rows[0].nonce !== marker.nonce) throw new Error('Load-test schema marker mismatch');
}
export async function restrictedRole(pool: pg.Pool): Promise<string> {
  const result = await pool.query('SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
  const role = result.rows[0];
  if (!role || role.rolsuper || role.rolbypassrls) throw new Error('Application role must be restricted with NOBYPASSRLS');
  return '"' + String(role.rolname).replaceAll('"', '""') + '"';
}

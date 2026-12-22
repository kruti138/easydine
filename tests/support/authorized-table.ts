import request from 'supertest';
import type { Express } from 'express';
import { randomInt } from 'node:crypto';
import type { Database } from '../../server/db/database.ts';
import { runWithDatabaseTenantContext, setDatabaseSystemAccess, setDatabaseTenantId } from '../../server/db/tenant-context.ts';
import { hashTablePin } from '../../server/lib/secure-tokens.ts';

// Test-only fixture setup. Call only after the suite has selected its disposable schema.
export async function openVerifiedFixture(app: Express, db: Database, slug: string, table: string) {
  const pin = String(1000 + (Number(table.match(/\d+$/)?.[0] || 1) % 9000)).padStart(4, '0');
  await runWithDatabaseTenantContext(async () => {
    setDatabaseSystemAccess(true);
    const restaurant = await db.prepare('SELECT id FROM restaurants WHERE slug = ?').get(slug);
    if (!restaurant) throw new Error('Synthetic restaurant fixture was not found');
    setDatabaseTenantId(String(restaurant.id));
    const updated = await db.prepare(`UPDATE tables SET dining_pin_hash = ? WHERE table_number = ?
      AND restaurant_id = (SELECT id FROM restaurants WHERE slug = ?) RETURNING id`).get(hashTablePin(pin), table, slug);
    if (!updated) throw new Error('Synthetic table fixture was not found');
  });
  // Each synthetic guest gets a distinct address so the real per-IP PIN limiter stays enabled.
  app.set('trust proxy', 1);
  const address = '10.' + randomInt(1, 255) + '.' + randomInt(1, 255) + '.' + randomInt(1, 255);
  const verified = await request(app).post('/api/public/r/' + encodeURIComponent(slug) + '/verify-table')
    .set('X-Forwarded-For', address)
    .send({ tableNumber: table, diningPin: pin });
  if (verified.status !== 200) throw new Error('Fixture PIN verification failed: ' + verified.status + ' ' + verified.body.error);
  const cookies = (verified.headers['set-cookie'] as unknown as string[] || []).join('; ');
  const entry = await request(app).get('/api/public/r/' + encodeURIComponent(slug) + '/table/' + encodeURIComponent(table))
    .query({ qr: new URL(verified.body.redirectUrl, 'http://localhost').searchParams.get('qr') })
    .set('Cookie', cookies);
  if (entry.status !== 200) throw new Error('Fixture QR bootstrap failed: ' + entry.status + ' ' + entry.body.error);
  entry.headers['set-cookie'] = verified.headers['set-cookie'];
  return entry;
}

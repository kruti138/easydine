import type { Database } from '../db/database.ts';

export async function lockTableSession(db: Database, restaurantId: string, tableId: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`${restaurantId}:${tableId}:session`]);
}

export async function hasUnresolvedTableWork(db: Database, restaurantId: string, tableId: string): Promise<boolean> {
  const result = await db.prepare(`
    SELECT EXISTS (
      SELECT 1 FROM table_sessions ts
      WHERE ts.restaurant_id = ? AND ts.table_id = ? AND ts.status IN ('ACTIVE','EXPIRED')
        AND (
          EXISTS (
            SELECT 1 FROM orders o WHERE o.restaurant_id = ts.restaurant_id AND o.table_session_id = ts.id
              AND o.status NOT IN ('REJECTED','CANCELLED')
              AND (o.status NOT IN ('SERVED','COMPLETED') OR NOT EXISTS (
                SELECT 1 FROM bills b WHERE b.restaurant_id = ts.restaurant_id AND b.table_session_id = ts.id AND b.status = 'PAID'
              ))
          )
          OR EXISTS (
            SELECT 1 FROM bills b WHERE b.restaurant_id = ts.restaurant_id AND b.table_session_id = ts.id
              AND (b.status <> 'PAID' OR EXISTS (
                SELECT 1 FROM payments p WHERE p.restaurant_id = ts.restaurant_id AND p.bill_id = b.id
                  AND p.status IN ('PENDING','PENDING_COLLECTION','PENDING_ONLINE','CREATED','AUTHORIZED')
              ))
          )
          OR EXISTS (
            SELECT 1 FROM service_requests sr WHERE sr.restaurant_id = ts.restaurant_id AND sr.table_session_id = ts.id
              AND sr.status IN ('PENDING','ACCEPTED','IN_PROGRESS')
          )
        )
    ) AS unresolved
  `).get<{ unresolved: boolean }>(restaurantId, tableId);
  return result?.unresolved !== false;
}

export async function closeTableSessions(db: Database, restaurantId: string, tableId: string) {
  await db.prepare(`
    UPDATE table_sessions SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP::text
    WHERE restaurant_id = ? AND table_id = ? AND status IN ('ACTIVE','EXPIRED')
  `).run(restaurantId, tableId);
  await db.prepare(`
    UPDATE customer_sessions SET revoked_at = CURRENT_TIMESTAMP
    WHERE restaurant_id = ? AND revoked_at IS NULL AND table_session_id IN (
      SELECT id FROM table_sessions WHERE restaurant_id = ? AND table_id = ? AND status = 'CLOSED'
    )
  `).run(restaurantId, restaurantId, tableId);
}

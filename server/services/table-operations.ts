import type { Database } from '../db/database.ts';

export async function lockTableSession(db: Database, restaurantId: string, tableId: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`${restaurantId}:${tableId}:session`]);
}

// Shared by the read-only floor preview and the locked release check. The outer row is t.
export const tableWorkSql = `
    WITH visits AS MATERIALIZED (
      SELECT id FROM table_sessions WHERE restaurant_id = t.restaurant_id AND table_id = t.id
        AND status IN ('ACTIVE','EXPIRED')
    ), invoices AS MATERIALIZED (
      SELECT b.id, b.table_session_id, b.status FROM bills b JOIN visits v ON v.id=b.table_session_id
      WHERE b.restaurant_id = t.restaurant_id
    ), items AS (
      SELECT o.status, o.table_session_id FROM orders o JOIN visits v ON v.id=o.table_session_id
      WHERE o.restaurant_id = t.restaurant_id AND o.status NOT IN ('CANCELLED','REJECTED')
    )
    SELECT
      (SELECT count(*)::int FROM items WHERE status NOT IN ('SERVED','COMPLETED')) AS "activeOrders",
      (SELECT count(DISTINCT i.table_session_id)::int FROM items i WHERE i.status IN ('SERVED','COMPLETED')
        AND NOT EXISTS (SELECT 1 FROM invoices b WHERE b.table_session_id=i.table_session_id)) AS "unbilledVisits",
      (SELECT count(*)::int FROM invoices WHERE status <> 'PAID') AS "unpaidBills",
      (SELECT count(*)::int FROM invoices WHERE status = 'PARTIAL') AS "partialBills",
      (SELECT count(*)::int FROM payments p JOIN invoices b ON b.id=p.bill_id
        WHERE p.restaurant_id = t.restaurant_id AND p.status IN ('PENDING_ONLINE','CREATED','AUTHORIZED')) AS "pendingVerifications",
      (SELECT count(*)::int FROM payments p JOIN invoices b ON b.id=p.bill_id
        WHERE p.restaurant_id = t.restaurant_id AND p.status IN ('PENDING','PENDING_COLLECTION')) AS "pendingCollections",
      (SELECT count(*)::int FROM service_requests sr JOIN visits v ON v.id=sr.table_session_id
        WHERE sr.restaurant_id = t.restaurant_id AND sr.status IN ('PENDING','ACCEPTED','IN_PROGRESS')) AS "pendingServiceRequests"
`;

// Expiry ends QR access, not financial obligations.
export async function tableWork(db: Database, restaurantId: string, tableId: string) {
  const work = await db.prepare(`
    SELECT summary.* FROM (SELECT ?::text AS restaurant_id, ?::text AS id) t
    CROSS JOIN LATERAL (${tableWorkSql}) summary
  `).get<Record<string,number>>(restaurantId, tableId);
  if (!work) throw new Error('Missing table work summary');
  return { details:work, message:tableWorkMessage(work) };
}

export function tableWorkMessage(work: Record<string,number>) {
  const reasons = [
    work.activeOrders && 'Finish and serve the active kitchen orders.',
    work.unbilledVisits && 'Generate and settle the bill.',
    work.partialBills && 'Collect the remaining balance on the split bill.',
    !work.pendingVerifications && !work.pendingCollections && work.unpaidBills > work.partialBills && 'Settle the unpaid bill.',
    work.pendingVerifications && 'Ask the cashier to verify the pending online payment.',
    work.pendingCollections && 'Ask the cashier to reconcile the pending collection.',
    work.pendingServiceRequests && 'Resolve the open service requests.',
  ].filter(Boolean);
  return reasons.join(' ');
}

export async function hasUnresolvedTableWork(db: Database, restaurantId: string, tableId: string) {
  return Boolean((await tableWork(db, restaurantId, tableId)).message);
}

export async function closeTableSessions(db: Database, restaurantId: string, tableId: string) {
  return db.prepare(`
    WITH closed AS (
      UPDATE table_sessions SET status='CLOSED', closed_at=CURRENT_TIMESTAMP::text
      WHERE restaurant_id=? AND table_id=? AND status IN ('ACTIVE','EXPIRED') RETURNING id
    )
    UPDATE customer_sessions SET revoked_at=CURRENT_TIMESTAMP
    WHERE restaurant_id=? AND revoked_at IS NULL AND table_session_id IN (SELECT id FROM closed)
    RETURNING id, table_session_id
  `).all<{id:string; table_session_id:string}>(restaurantId, tableId, restaurantId);
}

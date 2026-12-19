import crypto from 'node:crypto';
import type { Database } from '../db/database.ts';
import { lockTableSession } from './table-operations.ts';

// A paid order can still be at the pass. Keep the billing lock until service finishes.
export async function updatePaidFloor(db: Database, restaurantId: string, tableId: string, visit: string) {
  await db.prepare(`
    UPDATE tables SET status = CASE WHEN EXISTS (
      SELECT 1 FROM orders WHERE restaurant_id=? AND table_session_id=?
        AND status NOT IN ('SERVED','COMPLETED','CANCELLED','REJECTED')
    ) THEN 'BILL_REQUESTED' ELSE 'CLEANING' END
    WHERE restaurant_id=? AND id=? AND status NOT IN ('AVAILABLE','INACTIVE')
  `).run(restaurantId, visit, restaurantId, tableId);
}

export async function getOrCreateSessionBill(
  db: Database, restaurantId: string, tableSessionId: string, tableId: string, userId?: string,
) {
  await lockTableSession(db, restaurantId, tableId);
  const session = await db.prepare(`
    SELECT id FROM table_sessions WHERE id = ? AND restaurant_id = ? AND table_id = ? AND status IN ('ACTIVE','EXPIRED')
  `).get(tableSessionId, restaurantId, tableId);
  if (!session) return null;

  const existing = await db.prepare(`
    SELECT * FROM bills WHERE restaurant_id = ? AND table_session_id = ? ORDER BY created_at DESC, id DESC LIMIT 1
  `).get(restaurantId, tableSessionId);
  if (existing) return existing;

  const totals = await db.prepare(`
    SELECT COALESCE(SUM(subtotal),0) AS subtotal, COALESCE(SUM(tax_amount),0) AS gst,
      COALESCE(SUM(service_charge),0) AS service, COALESCE(SUM(discount_amount),0) AS discount,
      COALESCE(SUM(total_amount),0) AS total
    FROM orders WHERE restaurant_id = ? AND table_session_id = ? AND status NOT IN ('REJECTED','CANCELLED')
  `).get(restaurantId, tableSessionId);
  if (!totals || Number(totals.total) <= 0) return null;

  const billId = 'bill_' + crypto.randomBytes(8).toString('hex');
  const billNumber = `BILL-${new Date().getFullYear()}-${crypto.randomInt(1000, 10000)}`;
  const bill = await db.prepare(`
    INSERT INTO bills (id, restaurant_id, table_id, table_session_id, bill_number,
      subtotal, gst_amount, service_charge, discount_amount, total_amount, generated_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
  `).get(billId, restaurantId, tableId, tableSessionId, billNumber,
    totals.subtotal, totals.gst, totals.service, totals.discount, totals.total, userId ?? null);
  await db.prepare("UPDATE tables SET status = 'BILL_REQUESTED' WHERE id = ? AND restaurant_id = ?")
    .run(tableId, restaurantId);
  return bill;
}

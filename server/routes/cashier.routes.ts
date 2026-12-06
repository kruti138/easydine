import { splitBillAmounts } from '../lib/operations.ts';
import { getOrCreateSessionBill } from '../services/session-billing.ts';
import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { groupRowsBy } from '../db/group-rows.ts';
import { getDb, withTransaction } from '../db/database.ts';
import { authenticate, recordAuditLog, requireRole, resolveTenantRestaurantId, type AuthedRequest } from '../middleware/auth.ts';
import { dispatchNotification } from '../services/notification.ts';
import { getIO } from '../services/socket.ts';
import { deductInventoryForSession } from './public.routes.ts';
import { calculateRefundState, createRazorpayRefund } from '../services/razorpay.ts';

const router = Router();
router.use(authenticate, requireRole('CASHIER', 'OWNER', 'MANAGER', 'SUPER_ADMIN'));

router.get('/overview', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const restaurant = await db
    .prepare('SELECT id, name, address, phone, gst_number, currency_symbol, tax_rate, service_charge_rate FROM restaurants WHERE id = ?')
    .get(restaurantId);

  const activeSessions = await db
    .prepare(
      `SELECT ts.id as table_session_id, ts.started_at, t.id as table_id, t.table_number, t.label, t.status as table_status,
              totals.orders_total, totals.orders_count
       FROM table_sessions ts
       JOIN tables t ON t.id = ts.table_id
       CROSS JOIN LATERAL (
         SELECT COALESCE(SUM(o.total_amount),0) as orders_total, COUNT(*) as orders_count
         FROM orders o
         WHERE o.table_session_id = ts.id AND o.status NOT IN ('REJECTED','CANCELLED')
       ) totals
       WHERE ts.restaurant_id = ? AND ts.status = 'ACTIVE'
       ORDER BY t.table_number ASC`
    )
    .all(restaurantId);

  const billRows = await db.prepare(`
    SELECT b.*, t.table_number, t.label as table_label
    FROM bills b
    JOIN tables t ON t.id = b.table_id
    WHERE b.restaurant_id = ?
    ORDER BY CASE b.status WHEN 'UNPAID' THEN 0 WHEN 'PARTIAL' THEN 1 ELSE 2 END, b.created_at DESC
    LIMIT 50
  `).all(restaurantId);

  const [billItems, billPayments] = billRows.length
    ? await Promise.all([
        db.prepare(`
          SELECT o.table_session_id, oi.item_name, oi.quantity, oi.unit_price, oi.total_price, oi.variant_name
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          WHERE o.table_session_id = ANY(?::text[]) AND o.status NOT IN ('REJECTED','CANCELLED')
        `).all([...new Set(billRows.map((bill) => bill.table_session_id))]),
        db.prepare('SELECT * FROM payments WHERE bill_id = ANY(?::text[]) ORDER BY created_at DESC')
          .all(billRows.map((bill) => bill.id)),
      ])
    : [[], []];
  const itemsBySession = groupRowsBy(billItems, (item) => item.table_session_id);
  const paymentsByBill = groupRowsBy(billPayments, (payment) => payment.bill_id);
  const bills = billRows.map((bill) => ({
    ...bill,
    splits: JSON.parse(bill.splits_json || '[]'),
    items: (itemsBySession.get(bill.table_session_id) ?? []).map(({ table_session_id, ...item }) => item),
    payments: paymentsByBill.get(bill.id) ?? [],
  }));

  const payments = await db
    .prepare(
      `SELECT p.*, b.bill_number, t.table_number
       FROM payments p
       JOIN bills b ON b.id = p.bill_id
       JOIN tables t ON t.id = b.table_id
       WHERE p.restaurant_id = ?
       ORDER BY p.created_at DESC LIMIT 40`
    )
    .all(restaurantId);

  const collectionStats = await db
    .prepare(
      `SELECT method, COUNT(*) as count, COALESCE(SUM(amount),0) as total
       FROM payments
       WHERE restaurant_id = ? AND status = 'PAID' AND created_at::timestamp::date = CURRENT_DATE
       GROUP BY method`
    )
    .all(restaurantId);

  res.json({ restaurant, activeSessions, bills, payments, collectionStats });
});

router.post('/bills/generate', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({ tableSessionId: z.string().min(1).max(100) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid table session' });
    return;
  }
  const { tableSessionId } = parsed.data;

  const db = getDb();
  const session = await db
    .prepare('SELECT id, table_id FROM table_sessions WHERE id = ? AND restaurant_id = ?')
    .get(tableSessionId, restaurantId) as { id: string; table_id: string } | undefined;
  if (!session) {
    res.status(404).json({ error: 'Table session not found' });
    return;
  }

  const bill = await withTransaction((tx) =>
    getOrCreateSessionBill(tx, restaurantId, session.id, session.table_id, req.user?.userId));
  if (!bill) {
    res.status(409).json({ error: 'No active orders to bill' });
    return;
  }

  res.status(201).json({ bill });
});

router.post('/bills/:billId/split', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({ splitCount: z.number().int().min(1).max(12).default(2) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid split count' });
    return;
  }
  const { splitCount } = parsed.data;
  const db = getDb();

  const bill = await db
    .prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id = ?')
    .get(req.params.billId, restaurantId) as { id: string; total_amount: number } | undefined;
  if (!bill) {
    res.status(404).json({ error: 'Bill not found' });
    return;
  }

  const result = await withTransaction(async (tx) => {
    const locked = await tx.prepare('SELECT total_amount, status FROM bills WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(bill.id, restaurantId);
    if (!locked || locked.status !== 'UNPAID') return null;
    const pending = await tx.prepare(`
      SELECT id FROM payments WHERE bill_id = ? AND restaurant_id = ?
        AND status IN ('PENDING_ONLINE','PENDING_COLLECTION','PAID')
    `).get(bill.id, restaurantId);
    if (pending) return null;
    const parts = splitBillAmounts(locked.total_amount, splitCount)
      .map((amount, index) => ({ part: index + 1, amount, paid: false }));
    await tx.prepare('UPDATE bills SET split_count = ?, splits_json = ? WHERE id = ? AND restaurant_id = ?')
      .run(splitCount, JSON.stringify(parts), bill.id, restaurantId);
    return parts;
  });
  if (!result) {
    res.status(409).json({ error: 'Split changes are unavailable after payment begins' });
    return;
  }
  const splits = result;
  const updated = await db.prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id = ?').get(bill.id, restaurantId);
  getIO()?.to(`restaurant:${restaurantId}:cashier`).emit('bill:updated', { id: bill.id });
  res.json({ bill: updated, splits });
});

router.post('/bills/:billId/discount', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({
    discountAmount: z.number().finite().min(0).max(10000000).default(0),
    tipAmount: z.number().finite().min(0).max(100000).default(0),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid bill adjustment' });
    return;
  }
  const { discountAmount, tipAmount } = parsed.data;
  const db = getDb();

  const bill = await db
    .prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id = ?')
    .get(req.params.billId, restaurantId) as
    | { id: string; subtotal: number; gst_amount: number; service_charge: number; status: string }
    | undefined;
  if (!bill) {
    res.status(404).json({ error: 'Bill not found' });
    return;
  }
  if (bill.status === 'PAID') {
    res.status(400).json({ error: 'Cannot adjust a paid bill' });
    return;
  }

  const change = await withTransaction(async (tx) => {
    const locked = await tx.prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(bill.id, restaurantId);
    if (!locked || locked.status !== 'UNPAID') return null;
    const pending = await tx.prepare(`
      SELECT id FROM payments WHERE bill_id = ? AND restaurant_id = ?
        AND status IN ('PENDING_ONLINE','PENDING_COLLECTION','PAID')
    `).get(bill.id, restaurantId);
    if (pending) return null;
    const cappedDiscount = Math.min(locked.subtotal, discountAmount);
    const total = Math.round((locked.subtotal - cappedDiscount + locked.gst_amount + locked.service_charge + tipAmount) * 100) / 100;
    await tx.prepare('UPDATE bills SET discount_amount = ?, tip_amount = ?, total_amount = ? WHERE id = ? AND restaurant_id = ?')
      .run(cappedDiscount, tipAmount, total, bill.id, restaurantId);
    return { cappedDiscount };
  });
  if (!change) {
    res.status(409).json({ error: 'Bill totals cannot change after payment begins' });
    return;
  }
  const { cappedDiscount } = change;

  await recordAuditLog({
    restaurantId,
    userId: req.user?.userId,
    actorEmail: req.user?.email,
    action: 'APPLY_DISCOUNT',
    resource: 'BILL',
    resourceId: bill.id,
    details: { discountAmount: cappedDiscount, tipAmount },
  });

  res.json({ bill: await db.prepare('SELECT * FROM bills WHERE id = ?').get(bill.id) });
});

router.post('/bills/:billId/pay', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({
    method: z.enum(['CASH', 'UPI', 'CARD']),
    tipAmount: z.number().finite().min(0).max(100000).optional(),
    amount: z.number().finite().positive().max(10000000).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid offline payment details' });
    return;
  }
  const { method, tipAmount, amount } = parsed.data;

  const db = getDb();
  const bill = await db
    .prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id = ?')
    .get(req.params.billId, restaurantId) as
    | {
        id: string;
        table_id: string;
        table_session_id: string;
        bill_number: string;
        subtotal: number;
        gst_amount: number;
        service_charge: number;
        discount_amount: number;
        tip_amount: number;
        total_amount: number;
        status: string;
      }
    | undefined;

  if (!bill) {
    res.status(404).json({ error: 'Bill not found' });
    return;
  }
  if (bill.status === 'PAID') {
    res.status(400).json({ error: 'Bill already settled' });
    return;
  }

  let paidAmt = 0;

  const result = await withTransaction(async (txDb) => {
    const lockedBill = await txDb
      .prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id = ? FOR UPDATE')
      .get(bill.id, restaurantId) as
      | {
          id: string;
          subtotal: number;
          gst_amount: number;
          service_charge: number;
          discount_amount: number;
          tip_amount: number;
          total_amount: number;
          status: string;
        }
      | undefined;
    if (!lockedBill || lockedBill.status === 'PAID') return null;

    const online = await txDb.prepare(`
      SELECT id FROM payments WHERE restaurant_id = ? AND bill_id = ? AND status = 'PENDING_ONLINE'
    `).get(restaurantId, bill.id);
    if (online) return null;
    const tip = tipAmount !== undefined ? Math.max(0, Number(tipAmount)) : lockedBill.tip_amount;
    const computedTotal = Math.round((lockedBill.subtotal - lockedBill.discount_amount + lockedBill.gst_amount + lockedBill.service_charge + tip) * 100) / 100;
    const totalPaidRow = await txDb
      .prepare("SELECT COALESCE(SUM(amount),0) as paid FROM payments WHERE bill_id = ? AND status = 'PAID'")
      .get(bill.id) as { paid: number };
    const remaining = Math.max(0, computedTotal - totalPaidRow.paid);
    if (remaining <= 0.009) return null;
    paidAmt = amount !== undefined ? Math.min(remaining, Math.max(0, Number(amount))) : remaining;
    if (!Number.isFinite(paidAmt) || paidAmt <= 0) {
      throw new Error('Payment amount must be greater than zero');
    }

    const payId = `pay_${crypto.randomBytes(6).toString('hex')}`;
    const receiptNum = `RCPT-${Math.floor(10000 + Math.random() * 89999)}`;

    await txDb
      .prepare(
        `INSERT INTO payments
           (id, restaurant_id, bill_id, amount, method, status, receipt_number, collected_by_user_id, verification_source, verified_at)
         VALUES (?, ?, ?, ?, ?, 'PAID', ?, ?, 'OFFLINE_STAFF', CURRENT_TIMESTAMP)`
      )
      .run(payId, restaurantId, bill.id, paidAmt, method, receiptNum, req.user?.userId);

    const isFullyPaid = totalPaidRow.paid + paidAmt + 0.01 >= computedTotal;
    await txDb
      .prepare("UPDATE bills SET tip_amount = ?, total_amount = ?, status = ?, paid_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP::text ELSE paid_at END WHERE id = ?")
      .run(tip, computedTotal, isFullyPaid ? 'PAID' : 'PARTIAL', isFullyPaid ? 1 : 0, bill.id);

    if (isFullyPaid) {
      await txDb.prepare(`
        UPDATE payments SET status = 'COLLECTION_CONFIRMED'
        WHERE bill_id = ? AND restaurant_id = ? AND status = 'PENDING_COLLECTION'
      `).run(bill.id, restaurantId);
      await txDb
        .prepare("UPDATE orders SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text WHERE table_session_id = ? AND status = 'SERVED'")
        .run(bill.table_session_id);
      await txDb.prepare("UPDATE tables SET status = 'CLEANING' WHERE id = ?").run(bill.table_id);
      await txDb.prepare(`
        UPDATE service_requests SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text, completed_by_user_id = ?
        WHERE restaurant_id = ? AND table_session_id = ? AND type = 'REQUEST_BILL'
          AND status IN ('PENDING','ACCEPTED','IN_PROGRESS')
      `).run(req.user?.userId, restaurantId, bill.table_session_id);
      await deductInventoryForSession(txDb, restaurantId, bill.table_session_id);
    }

    return {
      bill: await txDb.prepare('SELECT * FROM bills WHERE id = ?').get(bill.id),
      payment: await txDb.prepare('SELECT * FROM payments WHERE id = ?').get(payId),
    };
  });

  if (!result) {
    res.status(409).json({ error: 'Bill is already settled or has an online payment pending' });
    return;
  }

  const io = getIO();
  if (io) {
    io.to(`restaurant:${restaurantId}:cashier`).emit('bill:paid', result);
    io.to(`restaurant:${restaurantId}:owner`).emit('bill:paid', result);
    const customerSessions = await getDb().prepare(`
      SELECT DISTINCT customer_session_id FROM orders
      WHERE restaurant_id = ? AND table_session_id = ? AND customer_session_id IS NOT NULL
    `).all(restaurantId, bill.table_session_id) as Array<{ customer_session_id: string }>;
    for (const customerSession of customerSessions) {
      io.to(`customer:${customerSession.customer_session_id}`).emit('bill:updated');
    }
  }

  await dispatchNotification({
    restaurantId,
    targetRole: 'OWNER',
    type: 'PAYMENT_RECEIVED',
    title: `Bill ${bill.bill_number} Payment Received`,
    dedupKey: String((result.payment as any).id),
    message: `Collected ₹${paidAmt} via ${method}`,
  });

  res.json(result);
});

router.post('/bills/:billId/refund', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({
    amount: z.number().finite().positive().max(10000000).optional(),
    reason: z.string().trim().min(3).max(300).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid refund amount or reason' });
    return;
  }
  const db = getDb();
  const payment = await db.prepare(`
    SELECT * FROM payments
    WHERE bill_id = ? AND restaurant_id = ? AND method = 'RAZORPAY'
      AND status IN ('PAID', 'PARTIALLY_REFUND_PROCESSED') AND razorpay_payment_id <> ''
    ORDER BY created_at DESC LIMIT 1
  `).get(req.params.billId, restaurantId) as Record<string, any> | undefined;
  if (!payment) {
    res.status(404).json({ error: 'Settled Razorpay payment not found' });
    return;
  }
  if (process.env.PAYMENT_MODE !== 'test') {
    res.status(503).json({ error: 'Refunds are restricted to Razorpay Test Mode' });
    return;
  }
  const maximumPaise = Math.round(Number(payment.amount) * 100);
  const priorRefundPaise = Math.round(Number(payment.refund_amount || 0) * 100);
  const remainingPaise = maximumPaise - priorRefundPaise;
  const refundPaise = parsed.data.amount === undefined
    ? remainingPaise
    : Math.round(parsed.data.amount * 100);
  if (refundPaise <= 0) {
    res.status(409).json({ error: 'Payment is already fully refunded' });
    return;
  }

  if (refundPaise > remainingPaise) {
    res.status(400).json({ error: 'Refund exceeds the remaining refundable amount' });
    return;
  }
  const claim = await db.prepare(`
    UPDATE payments SET reconciliation_status = 'REFUND_REQUEST_IN_PROGRESS'
    WHERE id = ? AND restaurant_id = ? AND refund_amount = ?
      AND status IN ('PAID','PARTIALLY_REFUND_PROCESSED')
      AND reconciliation_status NOT IN ('REFUND_REQUEST_IN_PROGRESS','REFUND_REVIEW_REQUIRED')
  `).run(payment.id, restaurantId, priorRefundPaise / 100);
  if (!claim.changes) {
    res.status(409).json({ error: 'A refund is already in progress or the balance changed' });
    return;
  }
  await recordAuditLog({
    restaurantId, userId: req.user?.userId, actorEmail: req.user?.email,
    action: 'REQUEST_RAZORPAY_REFUND', resource: 'PAYMENT', resourceId: payment.id,
    details: { amountPaise: refundPaise, reason: parsed.data.reason ?? 'Staff requested refund' },
  });
  let refund;
  try {
    refund = await createRazorpayRefund(payment.razorpay_payment_id, refundPaise);
  } catch {
    await db.prepare(`
      UPDATE payments SET reconciliation_status = 'REFUND_REVIEW_REQUIRED'
      WHERE id = ? AND restaurant_id = ? AND reconciliation_status = 'REFUND_REQUEST_IN_PROGRESS'
    `).run(payment.id, restaurantId);
    res.status(502).json({ error: 'Refund outcome is uncertain. Reconcile with the provider before retrying.' });
    return;
  }
  if (refund.status !== 'processed' || refund.payment_id !== payment.razorpay_payment_id || Number(refund.amount) !== refundPaise) {
    await db.prepare(`
      UPDATE payments SET razorpay_refund_id = ?, reconciliation_status = 'REFUND_REVIEW_REQUIRED'
      WHERE id = ? AND restaurant_id = ? AND reconciliation_status = 'REFUND_REQUEST_IN_PROGRESS'
    `).run(refund.id, payment.id, restaurantId);
    res.status(202).json({ refunded: false, refundId: refund.id, status: 'REFUND_REVIEW_REQUIRED' });
    return;
  }
  const refundAmount = Number(refund.amount) / 100;
  const refundState = calculateRefundState(maximumPaise, priorRefundPaise, Number(refund.amount));
  const totalRefunded = refundState.totalRefundedPaise;
  const fullyRefunded = refundState.status === 'REFUND_PROCESSED';
  await db.prepare(
    `UPDATE payments SET status = ?, refund_amount = ?, razorpay_refund_id = ?,
      refunded_at = CURRENT_TIMESTAMP::text, reconciliation_status = ?
     WHERE id = ? AND restaurant_id = ? AND reconciliation_status = 'REFUND_REQUEST_IN_PROGRESS'`
  ).run(
    refundState.status,
    totalRefunded / 100,
    refund.id,
    refundState.reconciliationStatus,
    payment.id, restaurantId
  );
  await recordAuditLog({
    restaurantId,
    userId: req.user?.userId,
    actorEmail: req.user?.email,
    action: 'RAZORPAY_REFUND',
    resource: 'PAYMENT',
    resourceId: payment.id,
    details: { refundId: refund.id, refundAmount },
  });
  await dispatchNotification({
    restaurantId, targetRole: 'OWNER', type: 'PAYMENT_REFUND', dedupKey: refund.id,
    title: refund.status === 'processed' ? 'Payment refund processed' : 'Payment refund submitted',
    message: `Razorpay reported ${refund.status} for a refund of ₹${refundAmount}.`,
  });
  res.json({
    refunded: true,
    refundId: refund.id,
    refundAmount,
    status: fullyRefunded ? 'REFUND_PROCESSED' : 'PARTIALLY_REFUND_PROCESSED',
  });
});

export default router;

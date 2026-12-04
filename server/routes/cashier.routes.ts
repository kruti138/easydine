import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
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
              (SELECT COALESCE(SUM(total_amount),0) FROM orders o WHERE o.table_session_id = ts.id AND o.status NOT IN ('REJECTED','CANCELLED')) as orders_total,
              (SELECT COUNT(*) FROM orders o WHERE o.table_session_id = ts.id AND o.status NOT IN ('REJECTED','CANCELLED')) as orders_count
       FROM table_sessions ts
       JOIN tables t ON t.id = ts.table_id
       WHERE ts.restaurant_id = ? AND ts.status = 'ACTIVE'
       ORDER BY t.table_number ASC`
    )
    .all(restaurantId);

  const bills = await Promise.all((await db
    .prepare(
      `SELECT b.*, t.table_number, t.label as table_label
       FROM bills b
       JOIN tables t ON t.id = b.table_id
       WHERE b.restaurant_id = ?
       ORDER BY CASE b.status WHEN 'UNPAID' THEN 0 WHEN 'PARTIAL' THEN 1 ELSE 2 END, b.created_at DESC
       LIMIT 50`
    )
    .all(restaurantId)).map(async (b: any) => ({
      ...b,
      splits: JSON.parse(b.splits_json || '[]'),
      items: await db
        .prepare(
          `SELECT oi.item_name, oi.quantity, oi.unit_price, oi.total_price, oi.variant_name
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           WHERE o.table_session_id = ? AND o.status NOT IN ('REJECTED','CANCELLED')`
        )
        .all(b.table_session_id),
      payments: await db.prepare('SELECT * FROM payments WHERE bill_id = ? ORDER BY created_at DESC').all(b.id),
    })));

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

  const agg = await db
    .prepare(
      `SELECT COALESCE(SUM(subtotal),0) as sub, COALESCE(SUM(tax_amount),0) as tax,
              COALESCE(SUM(service_charge),0) as sc, COALESCE(SUM(discount_amount),0) as disc,
              COALESCE(SUM(total_amount),0) as tot
       FROM orders WHERE table_session_id = ? AND status NOT IN ('REJECTED','CANCELLED')`
    )
    .get(session.id) as { sub: number; tax: number; sc: number; disc: number; tot: number };

  if (agg.tot <= 0) {
    res.status(400).json({ error: 'No active orders to bill' });
    return;
  }

  let bill = await db.prepare('SELECT * FROM bills WHERE table_session_id = ? AND restaurant_id = ?').get(session.id, restaurantId) as
    | Record<string, unknown>
    | undefined;

  if (!bill) {
    const billId = `bill_${crypto.randomBytes(6).toString('hex')}`;
    const billNum = `BILL-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 8999)}`;
    await db.prepare(
      `INSERT INTO bills (id, restaurant_id, table_id, table_session_id, bill_number, subtotal, gst_amount, service_charge, discount_amount, total_amount, generated_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(billId, restaurantId, session.table_id, session.id, billNum, agg.sub, agg.tax, agg.sc, agg.disc, agg.tot, req.user?.userId);
    bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId) as Record<string, unknown>;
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

  const perPerson = Math.round((bill.total_amount / splitCount) * 100) / 100;
  const splits = Array.from({ length: splitCount }, (_, idx) => ({
    part: idx + 1,
    amount:
      idx === splitCount - 1
        ? Math.round((bill.total_amount - perPerson * (splitCount - 1)) * 100) / 100
        : perPerson,
    paid: false,
  }));

  await db.prepare('UPDATE bills SET split_count = ?, splits_json = ? WHERE id = ?').run(splitCount, JSON.stringify(splits), bill.id);
  res.json({ bill: await db.prepare('SELECT * FROM bills WHERE id = ?').get(bill.id), splits });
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

  const cappedDiscount = Math.min(bill.subtotal, discountAmount);
  const total = Math.round((bill.subtotal - cappedDiscount + bill.gst_amount + bill.service_charge + tipAmount) * 100) / 100;

  await db.prepare('UPDATE bills SET discount_amount = ?, tip_amount = ?, total_amount = ? WHERE id = ?').run(
    cappedDiscount,
    tipAmount,
    total,
    bill.id
  );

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
           (id, restaurant_id, bill_id, amount, method, status, receipt_number, collected_by_user_id, verification_source)
         VALUES (?, ?, ?, ?, ?, 'PAID', ?, ?, 'OFFLINE_STAFF')`
      )
      .run(payId, restaurantId, bill.id, paidAmt, method, receiptNum, req.user?.userId);

    const isFullyPaid = totalPaidRow.paid + paidAmt + 0.01 >= computedTotal;
    await txDb
      .prepare("UPDATE bills SET tip_amount = ?, total_amount = ?, status = ?, paid_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP::text ELSE paid_at END WHERE id = ?")
      .run(tip, computedTotal, isFullyPaid ? 'PAID' : 'PARTIAL', isFullyPaid ? 1 : 0, bill.id);

    if (isFullyPaid) {
      await txDb
        .prepare("UPDATE orders SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text WHERE table_session_id = ? AND status NOT IN ('REJECTED','CANCELLED')")
        .run(bill.table_session_id);
      await txDb.prepare("UPDATE tables SET status = 'CLEANING' WHERE id = ?").run(bill.table_id);
      await deductInventoryForSession(txDb, restaurantId, bill.table_session_id);
    }

    return {
      bill: await txDb.prepare('SELECT * FROM bills WHERE id = ?').get(bill.id),
      payment: await txDb.prepare('SELECT * FROM payments WHERE id = ?').get(payId),
    };
  });

  if (!result) {
    res.status(409).json({ error: 'Bill has already been fully paid' });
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
      io.to(`customer:${customerSession.customer_session_id}`).emit('bill:paid', result);
    }
  }

  await dispatchNotification({
    restaurantId,
    targetRole: 'OWNER',
    type: 'PAYMENT_RECEIVED',
    title: `Bill ${bill.bill_number} Settled`,
    message: `Collected ₹${paidAmt} via ${method}`,
  });

  res.json(result);
});

router.post('/bills/:billId/refund', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({
    amount: z.number().finite().positive().max(10000000).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid refund amount' });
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
    : Math.min(Math.round(parsed.data.amount * 100), remainingPaise);
  if (refundPaise <= 0) {
    res.status(409).json({ error: 'Payment is already fully refunded' });
    return;
  }

  let refund;
  try {
    refund = await createRazorpayRefund(payment.razorpay_payment_id, refundPaise);
  } catch {
    res.status(502).json({ error: 'Unable to create Razorpay refund' });
    return;
  }
  const refundAmount = Number(refund.amount) / 100;
  const refundState = calculateRefundState(maximumPaise, priorRefundPaise, Number(refund.amount));
  const totalRefunded = refundState.totalRefundedPaise;
  const fullyRefunded = refundState.status === 'REFUND_PROCESSED';
  await db.prepare(
    `UPDATE payments SET status = ?, refund_amount = ?, razorpay_refund_id = ?,
      refunded_at = CURRENT_TIMESTAMP::text, reconciliation_status = ?
     WHERE id = ?`
  ).run(
    refundState.status,
    totalRefunded / 100,
    refund.id,
    refundState.reconciliationStatus,
    payment.id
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
  res.json({
    refunded: true,
    refundId: refund.id,
    refundAmount,
    status: fullyRefunded ? 'REFUND_PROCESSED' : 'PARTIALLY_REFUND_PROCESSED',
  });
});

export default router;

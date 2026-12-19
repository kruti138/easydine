import { notifyBillChange } from '../services/bill-events.ts';
import { billState, paise } from '../services/bill-state.ts';
import { lockTableSession } from '../services/table-operations.ts';
import { splitBillAmounts } from '../lib/operations.ts';
import { updatePaidFloor, getOrCreateSessionBill } from '../services/session-billing.ts';
import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { groupRowsBy } from '../db/group-rows.ts';
import { getDb, withTransaction } from '../db/database.ts';
import { authenticate, recordAuditLog, requireRole, resolveTenantRestaurantId, type AuthedRequest } from '../middleware/auth.ts';
import { dispatchNotification } from '../services/notification.ts';
import { publishTableChange } from '../services/socket.ts';
import { deductInventoryForSession } from './public.routes.ts';
import { calculateRefundState, createRazorpayRefund, createRazorpayOrder, inspectRazorpayOrder } from '../services/razorpay.ts';

const router = Router();
router.use(authenticate, requireRole('CASHIER', 'OWNER', 'MANAGER', 'SUPER_ADMIN'));

router.get('/overview', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();

  const [restaurant, activeSessions, billRows] = await Promise.all([
    db
    .prepare('SELECT id, name, address, phone, gst_number, currency_symbol, tax_rate, service_charge_rate FROM restaurants WHERE id = ?')
    .get(restaurantId),
    db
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
       WHERE ts.restaurant_id = ? AND ts.status IN ('ACTIVE','EXPIRED')
       ORDER BY t.table_number ASC`
    )
    .all(restaurantId),
    db.prepare(`
    SELECT b.*, t.table_number, t.label as table_label
    FROM bills b
    JOIN tables t ON t.id = b.table_id
    WHERE b.restaurant_id = ?
    ORDER BY CASE b.status WHEN 'UNPAID' THEN 0 WHEN 'PARTIAL' THEN 1 ELSE 2 END, b.created_at DESC
    LIMIT 50
  `).all(restaurantId),
  ]);

  const [billItems, billPayments] = billRows.length
    ? await Promise.all([
        db.prepare(`
          SELECT o.table_session_id, oi.item_name, oi.quantity, oi.unit_price, oi.total_price, oi.variant_name
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          WHERE o.table_session_id = ANY(?::text[]) AND o.status NOT IN ('REJECTED','CANCELLED')
        `).all([...new Set(billRows.map((bill) => bill.table_session_id))]),
        db.prepare('SELECT id,bill_id,amount,method,status,receipt_number,refund_amount,reconciliation_status,created_at FROM payments WHERE bill_id = ANY(?::text[]) AND restaurant_id=? ORDER BY created_at DESC')
          .all(billRows.map((bill) => bill.id), restaurantId),
      ])
    : [[], []];
  const itemsBySession = groupRowsBy(billItems, (item) => item.table_session_id);
  const paymentsByBill = groupRowsBy(billPayments, (payment) => payment.bill_id);
  const bills = billRows.map((bill) => ({
    ...bill,
    settlement: billState(bill,paymentsByBill.get(bill.id) ?? []),
    items: (itemsBySession.get(bill.table_session_id) ?? []).map(({ table_session_id, ...item }) => item),
    payments: paymentsByBill.get(bill.id) ?? [],
  }));

  const [payments, collectionStats] = await Promise.all([
    db
    .prepare(
      `SELECT p.id,p.status,p.method,p.amount,p.receipt_number,p.created_at,p.refund_amount,b.bill_number,t.table_number
       FROM payments p
       JOIN bills b ON b.id = p.bill_id
       JOIN tables t ON t.id = b.table_id
       WHERE p.restaurant_id = ?
       ORDER BY p.created_at DESC LIMIT 40`
    )
    .all(restaurantId),
    db
    .prepare(
      `SELECT method, COUNT(*) as count, COALESCE(SUM(amount),0) as total
       FROM payments
       WHERE restaurant_id = ? AND status = 'PAID' AND created_at::timestamp::date = CURRENT_DATE
       GROUP BY method`
    )
    .all(restaurantId),
  ]);

  res.json({ restaurant, activeSessions, bills, payments, collectionStats, razorpayEnabled: process.env.PAYMENT_MODE==='test' });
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

  publishTableChange(restaurantId, session.table_id);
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
        AND status IN ('PENDING_ONLINE','PENDING_COLLECTION','PAID','PENDING','CREATED','AUTHORIZED')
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
  await notifyBillChange(restaurantId,bill.id);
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
        AND status IN ('PENDING_ONLINE','PENDING_COLLECTION','PAID','PENDING','CREATED','AUTHORIZED')
    `).get(bill.id, restaurantId);
    if (pending) return null;
    const cappedDiscount = Math.min(locked.subtotal, discountAmount);
    const total = Math.round((locked.subtotal - cappedDiscount + locked.gst_amount + locked.service_charge + tipAmount) * 100) / 100;
    if (total<=0) return null;
    const shares = splitBillAmounts(total,locked.split_count || 1).map((amount,i)=>({part:i+1,amount,paid:false}));
    await tx.prepare('UPDATE bills SET discount_amount=?,tip_amount=?,total_amount=?,splits_json=? WHERE id=? AND restaurant_id=?')
      .run(cappedDiscount,tipAmount,total,JSON.stringify(shares),bill.id,restaurantId);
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

  await notifyBillChange(restaurantId, bill.id);
  res.json({ bill: await db.prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id=?').get(bill.id,restaurantId) });
});

router.post('/bills/:billId/checkout', async (req:AuthedRequest,res)=>{
  const restaurantId=resolveTenantRestaurantId(req,res);
  if(!restaurantId) return;
  if(process.env.PAYMENT_MODE!=='test') return void res.status(503).json({error:'Razorpay checkout is disabled.'});
  const expected=z.number().positive().safeParse(req.body?.expectedOutstanding);
  if(!expected.success) return void res.status(400).json({error:'Refresh the bill before checkout.'});
  const id=String(req.params.billId);
  const db=getDb();
  const target=await db.prepare('SELECT table_id FROM bills WHERE id=? AND restaurant_id=?').get(id,restaurantId);
  if(!target) return void res.status(404).json({error:'Bill not found'});
  try {
    const checkout=await withTransaction(async tx=>{
      await lockTableSession(tx,restaurantId,target.table_id);
      const bill=await tx.prepare("SELECT * FROM bills WHERE id=? AND restaurant_id=? AND status='UNPAID' FOR UPDATE").get(id,restaurantId);
      if(!bill || paise(bill.total_amount)!==paise(expected.data)) return null;
      const attempts=await tx.prepare('SELECT * FROM payments WHERE restaurant_id=? AND bill_id=?').all(restaurantId,id);
      const state=billState(bill,attempts);
      const amount=paise(bill.total_amount);
      const existing=attempts.find(p=>p.status==='PENDING_ONLINE');
      if(existing?.razorpay_order_id && state.status==='PENDING_ONLINE') return {orderId:existing.razorpay_order_id,amount};
      if(!state.canAdjust) return null;
      const receipt='RCPT-'+crypto.randomBytes(8).toString('hex');
      const provider=await createRazorpayOrder({amountPaise:amount,receipt,notes:{restaurantId,billId:id,tableSessionId:bill.table_session_id}});
      if(provider.amount!==amount || provider.currency!=='INR') throw new Error('Checkout mismatch');
      await tx.prepare(`INSERT INTO payments
        (id,restaurant_id,bill_id,amount,method,status,razorpay_order_id,receipt_number,verification_source,reconciliation_status)
        VALUES(?,?,?,?,'RAZORPAY','PENDING_ONLINE',?,?,'RAZORPAY_CHECKOUT','PENDING')`)
        .run('pay_'+crypto.randomUUID(),restaurantId,id,amount/100,provider.id,receipt);
      return {orderId:provider.id,amount};
    });
    if(!checkout) return void res.status(409).json({error:'Refresh the bill and check existing collections.'});
    await notifyBillChange(restaurantId,id);
    res.json({...checkout,keyId:process.env.RAZORPAY_KEY_ID});
  } catch { res.status(502).json({error:'Checkout could not be confirmed. Refresh before retrying.'}); }
});

router.post('/bills/:billId/reconcile', async (req:AuthedRequest,res)=>{
  const restaurantId=resolveTenantRestaurantId(req,res);
  if(!restaurantId) return;
  const id=String(req.params.billId);
  const rows=await getDb().prepare(`
    SELECT b.table_id,p.id,p.razorpay_order_id,p.amount FROM bills b JOIN payments p
      ON p.bill_id=b.id AND p.restaurant_id=b.restaurant_id
    WHERE b.restaurant_id=? AND b.id=? AND p.status='PENDING_ONLINE' AND p.method='RAZORPAY'
  `).all(restaurantId,id);
  if(rows.length!==1) return void res.status(409).json({error:'No unique pending checkout. Refresh the bill and review payment history.'});
  const pending=rows[0];
  const order=pending.razorpay_order_id;
  if(process.env.PAYMENT_MODE!=='test') return void res.status(503).json({error:'Razorpay is disabled. Ask the manager to verify the original order with the provider. Do not collect again.'});
  const provider=await inspectRazorpayOrder(order,paise(pending.amount)).catch(()=>null);
  if(!provider) return void res.status(502).json({error:'Unable to verify this payment. Review the provider order before collecting.'});
  if(!provider.paymentId) return void res.json({settled:false,message:provider.message+' Other payment methods remain blocked.'});
  const settled=await withTransaction(async tx=>{
    await lockTableSession(tx,restaurantId,pending.table_id);
    const bill=await tx.prepare('SELECT * FROM bills WHERE id=? AND restaurant_id=? FOR UPDATE').get(id,restaurantId);
    if(!bill || bill.status!=='UNPAID' || paise(bill.total_amount)!==paise(pending.amount)) return false;
    const attempts=await tx.prepare('SELECT * FROM payments WHERE restaurant_id=? AND bill_id=? FOR UPDATE').all(restaurantId,id);
    if(billState(bill,attempts).status!=='PENDING_ONLINE') return false;
    const updated=await tx.prepare(`UPDATE payments SET status='PAID',razorpay_payment_id=?,verified_at=CURRENT_TIMESTAMP,
      verification_source='RAZORPAY_API',reconciliation_status='MATCHED'
      WHERE restaurant_id=? AND bill_id=? AND id=? AND razorpay_order_id=? AND status='PENDING_ONLINE'`)
      .run(provider.paymentId,restaurantId,id,pending.id,order);
    if(updated.changes!==1) return false;
    await tx.prepare("UPDATE bills SET status='PAID',paid_at=CURRENT_TIMESTAMP::text WHERE id=? AND restaurant_id=?").run(id,restaurantId);
    await tx.prepare("UPDATE orders SET status='COMPLETED',completed_at=CURRENT_TIMESTAMP::text WHERE table_session_id=? AND restaurant_id=? AND status='SERVED'").run(bill.table_session_id,restaurantId);
    await updatePaidFloor(tx,restaurantId,bill.table_id,bill.table_session_id);
    await tx.prepare(`UPDATE service_requests SET status='COMPLETED',completed_at=CURRENT_TIMESTAMP::text
      WHERE restaurant_id=? AND table_session_id=? AND type='REQUEST_BILL' AND status IN ('PENDING','ACCEPTED','IN_PROGRESS')`).run(restaurantId,bill.table_session_id);
    await deductInventoryForSession(tx,restaurantId,bill.table_session_id);
    await recordAuditLog({restaurantId,userId:req.user?.userId,action:'RECONCILE_PAYMENT',resource:'BILL',resourceId:id},tx);
    return true;
  });
  if(!settled) return void res.status(409).json({error:'Payment changed during verification. Refresh the bill.'});
  await notifyBillChange(restaurantId,id,true);
  res.json({settled:true,message:provider.message});
});

router.post('/bills/:billId/pay', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({
    method: z.enum(['CASH', 'UPI', 'CARD']),
    confirmed: z.literal(true),
    expectedOutstanding: z.number().finite().positive(),
    tipAmount: z.number().finite().min(0).max(100000).optional(),
    amount: z.number().finite().positive().max(10000000).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Confirm receipt and refresh the outstanding balance before collecting.' });
    return;
  }
  const { method, tipAmount, amount } = parsed.data; // Only confirmed offline receipts reach this route.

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
  let conflict='The bill changed. Refresh and check the remaining balance.';

  const result = await withTransaction(async (txDb) => {
    await lockTableSession(txDb, restaurantId, bill.table_id);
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

    const history = await txDb.prepare('SELECT status,amount,refund_amount,reconciliation_status FROM payments WHERE restaurant_id=? AND bill_id=?')
      .all(restaurantId,bill.id);
    const state = billState(lockedBill,history);
    if (state.hasOnline) {
      conflict='A Razorpay checkout is pending. Check its status before collecting another payment.';
      return null;
    }
    if (!state.canCollect || paise(parsed.data.expectedOutstanding)!==paise(state.outstanding)) return null;
    const tip = lockedBill.tip_amount;
    if (tipAmount!==undefined && paise(tipAmount)!==paise(tip)) return null;
    const computedTotal = lockedBill.total_amount;
    const units=paise(amount ?? state.outstanding);
    if (units<=0 || units>paise(state.outstanding) || (amount!==undefined && amount!==units/100)) return null;
    paidAmt=units/100;
    const payId = `pay_${crypto.randomBytes(6).toString('hex')}`;
    const receiptNum = `RCPT-${Math.floor(10000 + Math.random() * 89999)}`;

    await txDb
      .prepare(
        `INSERT INTO payments
           (id, restaurant_id, bill_id, amount, method, status, receipt_number, collected_by_user_id, verification_source, verified_at)
         VALUES (?, ?, ?, ?, ?, 'PAID', ?, ?, 'OFFLINE_STAFF', CURRENT_TIMESTAMP)`
      )
      .run(payId, restaurantId, bill.id, paidAmt, method, receiptNum, req.user?.userId);

    const isFullyPaid = units===paise(state.outstanding);
    const shares=billState({...lockedBill,status:isFullyPaid?'PAID':'PARTIAL'},[...history.filter(p=>p.status!=='PENDING_COLLECTION'),{amount:paidAmt,status:'PAID'}]).splits;
    await txDb
      .prepare("UPDATE bills SET splits_json=?, tip_amount = ?, total_amount = ?, status = ?, paid_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP::text ELSE paid_at END WHERE id = ?")
      .run(JSON.stringify(shares), tip, computedTotal, isFullyPaid ? 'PAID' : 'PARTIAL', isFullyPaid ? 1 : 0, bill.id);

    if (isFullyPaid) {
      await txDb.prepare(`
        UPDATE payments SET status = 'COLLECTION_CONFIRMED'
        WHERE bill_id = ? AND restaurant_id = ? AND status = 'PENDING_COLLECTION'
      `).run(bill.id, restaurantId);
      await txDb
        .prepare("UPDATE orders SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text WHERE table_session_id = ? AND status = 'SERVED'")
        .run(bill.table_session_id);
      await updatePaidFloor(txDb, restaurantId, bill.table_id, bill.table_session_id);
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
    res.status(409).json({ error: conflict, code:'COLLECTION_BLOCKED' });
    return;
  }

  await notifyBillChange(restaurantId,bill.id,result.bill?.status==='PAID');
  await dispatchNotification({
    restaurantId,
    targetRole: 'OWNER',
    type: 'PAYMENT_RECEIVED',
    title: `Bill ${bill.bill_number} Payment Received`,
    dedupKey: String((result.payment as any).id),
    message: `Collected ₹${paidAmt} via ${method}`,
  }).catch(() => console.error('Payment notification unavailable'));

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

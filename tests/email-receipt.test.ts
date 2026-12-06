import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ prepare: vi.fn(), enqueue: vi.fn(), customer: vi.fn() }));
vi.mock('../server/db/database.ts', async (load) => ({
  ...await load<typeof import('../server/db/database.ts')>(),
  getDb: () => db,
  withTransaction: (work: (tx: typeof db) => unknown) => work(db),
}));
vi.mock('../server/services/email.ts', () => ({ enqueueSecurityEmail: db.enqueue }));
vi.mock('../server/services/customer-session.ts', async (load) => ({
  ...await load<typeof import('../server/services/customer-session.ts')>(),
  resolveCustomerSession: db.customer,
}));

import publicRoutes from '../server/routes/public.routes.ts';
const app = express().use(express.json()).use('/api/public', publicRoutes);
const endpoint = '/api/public/r/fixture/bill/receipt-email';
const send = (overrides = {}) => request(app).post(endpoint).send({
  tableSessionId: 'table-fixture', billId: 'bill-fixture', email: 'guest@example.com', language: 'hi', ...overrides,
});

let ownsBill: boolean;
let recipientEnabled: boolean;
let paid: boolean;
let paymentTotal: number;
let queriedItems: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetAllMocks();
  ownsBill = true;
  recipientEnabled = true;
  paid = true;
  paymentTotal = 131.25;
  queriedItems = vi.fn().mockResolvedValue([{ item_name: 'Paneer', quantity: 1, total_price: 125 }]);
  db.customer.mockResolvedValue({ id: 'customer-fixture', table_id: 'table-1' });
  db.enqueue.mockResolvedValue(true);
  db.prepare.mockImplementation((sql: string) => ({
    get: async () => {
      if (sql.includes('sole_order_owner')) return { owns_all_orders: ownsBill };
      if (sql.includes('notification_prefs_json')) return { notification_prefs_json: JSON.stringify({ receiptEmail: recipientEnabled }) };
      if (sql.includes('FROM bills')) return paid ? {
        id: 'bill-fixture', bill_number: 'BILL-01', subtotal: 125, gst_amount: 6.25, total_amount: 131.25,
        discount_amount: 0, service_charge: 0, tip_amount: 0, paid_at: '2026-12-04',
      } : undefined;
      return { id: 'restaurant-fixture', name: 'Fixture Bistro', currency: 'INR' };
    },
    all: sql.includes('FROM order_items') ? queriedItems : async () => [{ method: 'RAZORPAY', amount: paymentTotal }],
  }));
});

describe('optional paid customer receipts', () => {
  it('uses the session owner, canonical totals and requested language', async () => {
    await send().expect(202, { queued: true });
    expect(queriedItems).toHaveBeenCalledWith('restaurant-fixture', 'table-fixture', 'customer-fixture');
    expect(db.enqueue.mock.calls[0][0]).toEqual(expect.objectContaining({
      to: 'guest@example.com', dedupKey: 'paid-receipt:bill-fixture', category: 'receipt',
      subject: 'भुगतान रसीद BILL-01',
      text: expect.stringContaining('₹131.25'),
    }));
  });

  it('rejects invalid addresses or shared bills before queuing any email', async () => {
    await send({ email: 'bad@example.com\r\nBcc: sale@example.com' }).expect(400);
    ownsBill = false;
    await send().expect(403);
    expect(db.enqueue).not.toHaveBeenCalled();
  });

  it('requires paid state, matching settled totals and the restaurant preference', async () => {
    paid = false;
    await send().expect(409);
    paid = true;
    paymentTotal = 125;
    await send().expect(409);
    paymentTotal = 131.25;
    recipientEnabled = false;
    await send().expect(409);
    expect(db.enqueue).not.toHaveBeenCalled();
  });

  it('does not queue a second email for the same paid bill', async () => {
    db.enqueue.mockResolvedValue(false);
    await send({ email: 'other@example.com' }).expect(409);
    expect(db.enqueue.mock.calls[0][0].dedupKey).toBe('paid-receipt:bill-fixture');
  });
});

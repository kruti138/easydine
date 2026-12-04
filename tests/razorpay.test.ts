import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRazorpayOrder,
  createRazorpayRefund,
  calculateRefundState,
  fetchRazorpayPayment,
  verifyRazorpayCheckoutSignature,
} from '../server/services/razorpay.ts';

const originalEnv = {
  keyId: process.env.RAZORPAY_KEY_ID,
  keySecret: process.env.RAZORPAY_KEY_SECRET,
  mode: process.env.PAYMENT_MODE,
};

afterEach(() => {
  vi.restoreAllMocks();
  if (originalEnv.keyId === undefined) delete process.env.RAZORPAY_KEY_ID;
  else process.env.RAZORPAY_KEY_ID = originalEnv.keyId;
  if (originalEnv.keySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
  else process.env.RAZORPAY_KEY_SECRET = originalEnv.keySecret;
  if (originalEnv.mode === undefined) delete process.env.PAYMENT_MODE;
  else process.env.PAYMENT_MODE = originalEnv.mode;
});

function configureTestCredentials() {
  process.env.PAYMENT_MODE = 'test';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_mocked';
  process.env.RAZORPAY_KEY_SECRET = 'mocked-secret';
}

describe('Razorpay Test Mode integration', () => {
  it('calculates partial and full refund reconciliation states', () => {
    expect(calculateRefundState(12500, 0, 2500)).toEqual({
      status: 'PARTIALLY_REFUND_PROCESSED',
      reconciliationStatus: 'PARTIALLY_REFUNDED',
      totalRefundedPaise: 2500,
    });
    expect(calculateRefundState(12500, 2500, 10000)).toEqual({
      status: 'REFUND_PROCESSED',
      reconciliationStatus: 'REFUNDED',
      totalRefundedPaise: 12500,
    });
  });
  it('verifies and rejects checkout signatures', () => {
    configureTestCredentials();
    const signature = crypto
      .createHmac('sha256', 'mocked-secret')
      .update('order_mocked|pay_mocked')
      .digest('hex');
    expect(verifyRazorpayCheckoutSignature('order_mocked', 'pay_mocked', signature)).toBe(true);
    expect(verifyRazorpayCheckoutSignature('order_mocked', 'pay_mocked', '0'.repeat(64))).toBe(false);
  });

  it('creates a Test order through the provider API', async () => {
    configureTestCredentials();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      id: 'order_mocked',
      amount: 12500,
      currency: 'INR',
      status: 'created',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const order = await createRazorpayOrder({
      amountPaise: 12500,
      receipt: 'RCPT-test',
      notes: { billId: 'bill_test' },
    });
    expect(order.id).toBe('order_mocked');
  });

  it('fetches payment state and creates refunds with mocked provider responses', async () => {
    configureTestCredentials();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'pay_mocked',
        order_id: 'order_mocked',
        amount: 12500,
        currency: 'INR',
        status: 'captured',
        method: 'card',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'rfnd_mocked',
        payment_id: 'pay_mocked',
        amount: 12500,
        status: 'processed',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    expect((await fetchRazorpayPayment('pay_mocked')).status).toBe('captured');
    expect((await createRazorpayRefund('pay_mocked', 12500)).id).toBe('rfnd_mocked');
  });

  it('rejects Live credentials even if explicitly configured', async () => {
    process.env.PAYMENT_MODE = 'test';
    process.env.RAZORPAY_KEY_ID = 'rzp_live_forbidden';
    process.env.RAZORPAY_KEY_SECRET = 'mocked-secret';
    await expect(createRazorpayOrder({
      amountPaise: 100,
      receipt: 'live-test',
      notes: {},
    })).rejects.toThrow('Razorpay Test Mode credentials');
  });
});

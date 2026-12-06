import crypto from 'crypto';

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  status: string;
}

function requireTestCredentials(): { keyId: string; keySecret: string } {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (!keyId?.startsWith('rzp_test_') || !keySecret) {
    throw new Error('Razorpay Test Mode credentials are not configured');
  }
  if (process.env.PAYMENT_MODE !== 'test') {
    throw new Error('Razorpay payments are restricted to Test Mode');
  }
  return { keyId, keySecret };
}

function authorizationHeader(keyId: string, keySecret: string): string {
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`, 'utf8').toString('base64')}`;
}

export function verifyRazorpayCheckoutSignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  razorpaySignature: string
): boolean {
  const { keySecret } = requireTestCredentials();
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`, 'utf8')
    .digest('hex');
  const supplied = Buffer.from(razorpaySignature, 'utf8');
  const actual = Buffer.from(expected, 'utf8');
  return supplied.length === actual.length && crypto.timingSafeEqual(actual, supplied);
}

export async function createRazorpayOrder(params: {
  amountPaise: number;
  receipt: string;
  notes: Record<string, string>;
}): Promise<RazorpayOrder> {
  const { keyId, keySecret } = requireTestCredentials();
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    signal: AbortSignal.timeout(8_000),
    headers: {
      Authorization: authorizationHeader(keyId, keySecret),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: params.amountPaise,
      currency: 'INR',
      receipt: params.receipt.slice(0, 40),
      notes: params.notes,
    }),
  });
  if (!response.ok) {
    throw new Error('Unable to create Razorpay Test order');
  }
  const order = await response.json() as RazorpayOrder;
  if (!order.id?.startsWith('order_')) throw new Error('Invalid Razorpay order response');
  return order;
}

export async function fetchRazorpayPayment(paymentId: string): Promise<{
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  method: string;
}> {
  const { keyId, keySecret } = requireTestCredentials();
  const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: authorizationHeader(keyId, keySecret) },
  });
  if (!response.ok) throw new Error('Unable to verify Razorpay payment');
  return await response.json();
}

export async function createRazorpayRefund(paymentId: string, amountPaise?: number): Promise<{
  id: string;
  payment_id: string;
  amount: number;
  status: string;
}> {
  const { keyId, keySecret } = requireTestCredentials();
  const body: Record<string, number> = {};
  if (amountPaise !== undefined) body.amount = amountPaise;
  const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/refund`, {
    method: 'POST',
    signal: AbortSignal.timeout(8_000),
    headers: {
      Authorization: authorizationHeader(keyId, keySecret),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Unable to create Razorpay Test refund');
  return await response.json();
}

export function calculateRefundState(
  capturedPaise: number,
  alreadyRefundedPaise: number,
  newlyRefundedPaise: number
): { status: 'REFUND_PROCESSED' | 'PARTIALLY_REFUND_PROCESSED'; reconciliationStatus: 'REFUNDED' | 'PARTIALLY_REFUNDED'; totalRefundedPaise: number } {
  if (!Number.isSafeInteger(capturedPaise) || capturedPaise <= 0 ||
      !Number.isSafeInteger(alreadyRefundedPaise) || alreadyRefundedPaise < 0 ||
      !Number.isSafeInteger(newlyRefundedPaise) || newlyRefundedPaise < 0) {
    throw new Error('Invalid refund amounts');
  }
  const totalRefundedPaise = alreadyRefundedPaise + newlyRefundedPaise;
  const fullyRefunded = totalRefundedPaise >= capturedPaise;
  return {
    status: fullyRefunded ? 'REFUND_PROCESSED' : 'PARTIALLY_REFUND_PROCESSED',
    reconciliationStatus: fullyRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
    totalRefundedPaise,
  };
}

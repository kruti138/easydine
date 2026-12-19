import { timed } from '../lib/timing.ts';
import crypto from 'crypto';
import https from 'node:https';

// A failed payment is not a closed order. The same checkout can be retried.
export async function inspectRazorpayOrder(id:string, expected:number) {
  if (!/^order_[a-zA-Z0-9_]+$/.test(id)) throw new Error('Missing provider order');
  const path = '/v1/orders/'+encodeURIComponent(id);
  type Attempt = { id:string; order_id:string; status:string; currency:string; amount:number; amount_refunded:number };
  const [order,list] = await Promise.all([
    razorpayRequest<RazorpayOrder & {amount_due:number;amount_paid:number}>(path,{errorMessage:'Order lookup failed'}),
    razorpayRequest<{items:Attempt[]}>(path+'/payments',{errorMessage:'Payment lookup failed'}),
  ]);
  if(order.id!==id || order.currency!=='INR' || order.amount!==expected || !Array.isArray(list.items) ||
    list.items.some(p=>p.order_id!==id || p.currency!=='INR')) throw new Error('Provider reference mismatch');
  const captured=list.items.filter(p=>p.status==='captured');
  const payment=captured[0];
  if(order.status==='paid' && order.amount_due===0 && order.amount_paid===expected &&
    captured.length===1 && payment.amount===expected && payment.amount_refunded===0 &&
    /^pay_[a-zA-Z0-9_]+$/.test(payment.id) && list.items.every(p=>p===payment || p.status==='failed')) {
    return { paymentId:payment.id, message:'Razorpay capture verified.' };
  }
  if (order.status==='paid' || captured.length || order.amount_paid ||
      list.items.some(p=>p.status==='refunded')) throw new Error('Payment requires review');
  const message=list.items.some(p=>p.status==='authorized') ? 'Payment authorized. Await capture or reversal.'
    : list.items.length && list.items.every(p=>p.status==='failed') ? 'Payment failed, but the order can still be retried.'
    : 'Razorpay checkout is still open. Complete the original checkout or contact payment support.';
  return { message };
}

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

function razorpayRequest<T>(path:string, options: Parameters<typeof sendRazorpayRequest>[1]) {
  return timed('gateway', () => sendRazorpayRequest<T>(path, options));
}

async function sendRazorpayRequest<T>(
  path: string,
  options: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; errorMessage: string }
): Promise<T> {
  const { keyId, keySecret } = requireTestCredentials();
  const headers: Record<string, string> = {
    Authorization: authorizationHeader(keyId, keySecret),
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
  };
  const payload = options.body ? JSON.stringify(options.body) : undefined;

  // Preserve Vitest global fetch mocks while forcing IPv4 in live Node runtime on Windows.
  if (process.env.VITEST === 'true' || typeof (globalThis.fetch as any)?.mock === 'object') {
    const response = await fetch(`https://api.razorpay.com${path}`, {
      method: options.method ?? 'GET',
      signal: AbortSignal.timeout(12_000),
      headers,
      ...(payload ? { body: payload } : {}),
    });
    if (!response.ok) throw new Error(options.errorMessage);
    return await response.json() as T;
  }

  return await new Promise<T>((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'api.razorpay.com',
        port: 443,
        path,
        method: options.method ?? 'GET',
        family: 4,
        timeout: 12_000,
        headers: payload
          ? { ...headers, 'Content-Length': Buffer.byteLength(payload, 'utf8') }
          : headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`${options.errorMessage} (${res.statusCode ?? 'unknown'})`));
            return;
          }
          try {
            resolve(JSON.parse(raw) as T);
          } catch {
            reject(new Error(options.errorMessage));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error(`${options.errorMessage} (timeout)`)));
    req.on('error', (err) => reject(err));
    if (payload) req.write(payload);
    req.end();
  });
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
  const order = await razorpayRequest<RazorpayOrder>('/v1/orders', {
    method: 'POST',
    body: {
      amount: params.amountPaise,
      currency: 'INR',
      receipt: params.receipt.slice(0, 40),
      notes: params.notes,
    },
    errorMessage: 'Unable to create Razorpay Test order',
  });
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
  return razorpayRequest(`/v1/payments/${encodeURIComponent(paymentId)}`, {
    method: 'GET',
    errorMessage: 'Unable to verify Razorpay payment',
  });
}

export async function createRazorpayRefund(paymentId: string, amountPaise?: number): Promise<{
  id: string;
  payment_id: string;
  amount: number;
  status: string;
}> {
  const body: Record<string, number> = {};
  if (amountPaise !== undefined) body.amount = amountPaise;
  return razorpayRequest(`/v1/payments/${encodeURIComponent(paymentId)}/refund`, {
    method: 'POST',
    body,
    errorMessage: 'Unable to create Razorpay Test refund',
  });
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

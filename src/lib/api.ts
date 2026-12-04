import { jsPDF } from 'jspdf';
import { io, type Socket } from 'socket.io-client';

let authTokenMemory: string | null = null;
let csrfTokenMemory: string | null = null;
let customerSocketTableSessionId: string | null = null;
let socketInstance: Socket | null = null;

export function setAuthToken(token: string | null): void {
  authTokenMemory = token;
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance.connect();
  }
}

export function getAuthToken(): string | null {
  return authTokenMemory;
}

export function setCustomerSocketSession(tableSessionId: string | null): void {
  customerSocketTableSessionId = tableSessionId;
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance.connect();
  }
}

function getCsrfToken(): string | null {
  if (csrfTokenMemory) return csrfTokenMemory;
  if (typeof document === 'undefined') return null;
  const csrfCookie = document.cookie.split(';').map((part) => part.trim())
    .find((part) => part.startsWith('easydine_csrf='));
  if (!csrfCookie) return null;
  try {
    csrfTokenMemory = decodeURIComponent(csrfCookie.slice('easydine_csrf='.length));
  } catch {
    return null;
  }
  return csrfTokenMemory;
}

async function refreshAccessToken(): Promise<boolean> {
  const headers = new Headers();
  const csrfToken = getCsrfToken();
  if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
  const response = await fetch('/api/auth/refresh', {
    method: 'POST',
    credentials: 'include',
    headers,
  });
  if (!response.ok) {
    authTokenMemory = null;
    csrfTokenMemory = null;
    return false;
  }
  const payload = await response.json() as { token: string; csrfToken: string };
  authTokenMemory = payload.token;
  csrfTokenMemory = payload.csrfToken;
  return true;
}

export async function restoreAuthSession(): Promise<string | null> {
  return await refreshAccessToken() ? authTokenMemory : null;
}

export async function fileToCompressedDataUrl(file: File, maxWidth = 960, quality = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const scale = Math.min(1, maxWidth / Math.max(img.width, 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export async function uploadManagedImage(kind: 'logo' | 'cover' | 'menu' | 'category', file: File, ownerId?: string): Promise<{ imageUrl: string }> {
  const form = new FormData();
  form.set('kind', kind);
  if (ownerId) form.set('ownerId', ownerId);
  form.set('image', file);
  return apiFetch<{ imageUrl: string }>('/api/owner/images/upload', {
    method: 'POST',
    body: form,
  });
}

export async function apiFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  const method = (options.method || 'GET').toUpperCase();
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrfToken = getCsrfToken();
    if (csrfToken && !headers.has('X-CSRF-Token')) headers.set('X-CSRF-Token', csrfToken);
  }
  if (authTokenMemory && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${authTokenMemory}`);
  }

  const res = await fetch(path, { ...options, headers, credentials: options.credentials || 'include' });
  if (
    res.status === 401 &&
    authTokenMemory &&
    !path.startsWith('/api/auth/refresh') &&
    !path.startsWith('/api/auth/login')
  ) {
    if (await refreshAccessToken()) {
      const retryHeaders = new Headers(options.headers || {});
      if (authTokenMemory) retryHeaders.set('Authorization', `Bearer ${authTokenMemory}`);
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        const csrfToken = getCsrfToken();
        if (csrfToken) retryHeaders.set('X-CSRF-Token', csrfToken);
      }
      const retry = await fetch(path, { ...options, headers: retryHeaders, credentials: options.credentials || 'include' });
      if (retry.ok) {
        const retryType = retry.headers.get('content-type') || '';
        return retryType.includes('application/json')
          ? await retry.json() as T
          : await retry.text() as unknown as T;
      }
      return await throwApiError(retry);
    }
  }
  const contentType = res.headers.get('content-type') || '';

  if (!res.ok) {
    await throwApiError(res);
  }

  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

async function throwApiError(res: Response): Promise<never> {
  const contentType = res.headers.get('content-type') || '';
  let message = `Request failed (${res.status})`;
  let errJson: any = {};
  if (contentType.includes('application/json')) {
    errJson = await res.json().catch(() => ({}));
    if (errJson?.error) message = errJson.error;
  }
  const err = new Error(message) as Error & { status?: number; requiresPin?: boolean };
  err.status = res.status;
  if (errJson?.requiresPin) err.requiresPin = true;
  throw err;
}

export function getSocket(): Socket {
  if (!socketInstance) {
    socketInstance = io({
      transports: ['websocket', 'polling'],
      autoConnect: false,
      withCredentials: true,
      auth: (callback) => callback(authTokenMemory
        ? { token: authTokenMemory }
        : customerSocketTableSessionId
          ? { tableSessionId: customerSocketTableSessionId }
          : {}),
    });
    socketInstance.connect();
  }
  return socketInstance;
}

export function downloadPdfReceipt(params: {
  restaurantName: string;
  address?: string;
  gstNumber?: string;
  billNumber: string;
  tableNumber: string;
  items: Array<{ item_name: string; quantity: number; total_price: number; variant_name?: string }>;
  subtotal: number;
  discount: number;
  gst: number;
  serviceCharge: number;
  tip: number;
  total: number;
  currencySymbol?: string;
  paymentMethod?: string;
  receiptNumber?: string;
}): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a5' });
  const sym = params.currencySymbol === '₹' ? 'INR ' : params.currencySymbol || 'INR ';
  let y = 40;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(params.restaurantName, 36, y);
  y += 18;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  if (params.address) {
    doc.text(params.address.slice(0, 62), 36, y);
    y += 14;
  }
  if (params.gstNumber) {
    doc.text(`GSTIN: ${params.gstNumber}`, 36, y);
    y += 14;
  }

  doc.line(36, y, 380, y);
  y += 16;

  doc.setFont('helvetica', 'bold');
  doc.text(`Bill: ${params.billNumber}   |   Table: ${params.tableNumber}`, 36, y);
  y += 14;
  doc.setFont('helvetica', 'normal');
  if (params.receiptNumber) {
    doc.text(`Receipt: ${params.receiptNumber}   |   Method: ${params.paymentMethod || 'PAID'}`, 36, y);
    y += 14;
  }
  doc.text(`Date: ${new Date().toLocaleString()}`, 36, y);
  y += 16;
  doc.line(36, y, 380, y);
  y += 16;

  for (const item of params.items) {
    const label = `${item.quantity}x ${item.item_name}${item.variant_name ? ` (${item.variant_name})` : ''}`.slice(0, 42);
    doc.text(label, 36, y);
    doc.text(`${sym}${Number(item.total_price).toFixed(2)}`, 378, y, { align: 'right' });
    y += 15;
    if (y > 510) {
      doc.addPage();
      y = 40;
    }
  }

  y += 6;
  doc.line(36, y, 380, y);
  y += 16;

  const row = (label: string, val: number, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.text(label, 36, y);
    doc.text(`${sym}${val.toFixed(2)}`, 378, y, { align: 'right' });
    y += 15;
  };

  row('Subtotal', params.subtotal);
  if (params.discount > 0) row('Discount', -params.discount);
  row('GST', params.gst);
  if (params.serviceCharge > 0) row('Service Charge', params.serviceCharge);
  if (params.tip > 0) row('Tip', params.tip);
  y += 4;
  doc.setFontSize(12);
  row('Grand Total', params.total, true);

  y += 20;
  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.text('Powered by RestaurantOS · Nirvaan Tech', 36, y);

  doc.save(`${params.billNumber}.pdf`);
}

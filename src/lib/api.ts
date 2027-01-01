import { io, type Socket } from 'socket.io-client';

let authTokenMemory: string | null = null;
let csrfTokenMemory: string | null = null;
let customerSocketTableSessionId: string | null = null;
let socketInstance: Socket | null = null;
let apiSessionGeneration = 0;
let staffSessionGeneration = 0;
let refreshRequest: { generation: number; promise: Promise<boolean> } | undefined;
const inFlightGetRequests = new Map<string, Promise<unknown>>();
const pendingActionKeys = new Map<string, { key: string; created: number }>();

function keyedCreate<T>(path: string, options: RequestInit): Promise<T> {
  const identity = JSON.stringify([apiSessionGeneration, path, options.body]);
  const now = Date.now();
  for (const [id, entry] of pendingActionKeys) {
    if (now - entry.created > 600_000) pendingActionKeys.delete(id);
  }
  let entry = pendingActionKeys.get(identity);
  if (!entry) {
    if (pendingActionKeys.size >= 100) pendingActionKeys.delete(pendingActionKeys.keys().next().value!);
    entry = { key: crypto.randomUUID(), created: now };
    pendingActionKeys.set(identity, entry);
  }
  const current = entry;
  const headers = new Headers(options.headers);
  headers.set('Idempotency-Key', current.key);
  const release = () => { if (pendingActionKeys.get(identity) === current) pendingActionKeys.delete(identity); };
  return performApiFetch<T>(path, { ...options, headers }).then(result => {
    release();
    return result;
  }, error => {
    if (error?.status >= 400 && error.status < 500) release();
    throw error;
  });
}

export function setAuthToken(token: string | null): void {
  staffSessionGeneration += 1;
  apiSessionGeneration += 1;
  csrfTokenMemory = null;
  authTokenMemory = token;
  if (socketInstance) {
    socketInstance.disconnect();
    if (authTokenMemory || customerSocketTableSessionId) socketInstance.connect();
  }
}

export function getAuthToken(): string | null {
  return authTokenMemory;
}

export function setCustomerSocketSession(tableSessionId: string | null): void {
  if (customerSocketTableSessionId === tableSessionId) return;
  apiSessionGeneration += 1;
  customerSocketTableSessionId = tableSessionId;
  if (socketInstance) {
    socketInstance.disconnect();
    if (authTokenMemory || customerSocketTableSessionId) socketInstance.connect();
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

function refreshAccessToken(): Promise<boolean> {
  const generation = staffSessionGeneration;
  if (refreshRequest?.generation === generation) return refreshRequest.promise;
  const promise = rotateAccessToken(generation).finally(() => {
    if (refreshRequest?.promise === promise) refreshRequest = undefined;
  });
  refreshRequest = { generation, promise };
  return promise;
}

async function rotateAccessToken(generation: number): Promise<boolean> {
  const headers = new Headers();
  const csrfToken = getCsrfToken();
  if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
  const response = await fetch('/api/auth/refresh', {
    method: 'POST',
    credentials: 'include',
    headers,
  });
  if (generation !== staffSessionGeneration) return false;
  if (!response.ok) {
    authTokenMemory = null;
    csrfTokenMemory = null;
    return false;
  }
  const payload = await response.json() as { token: string; csrfToken: string };
  if (generation !== staffSessionGeneration) return false;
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

export function apiFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  if (method === 'POST' && ['/api/owner/categories', '/api/owner/menu-items'].includes(path) &&
      typeof options.body === 'string' && !new Headers(options.headers).has('Idempotency-Key')) {
    return keyedCreate<T>(path, options);
  }
  if (method !== 'GET' || options.signal || options.body || options.headers) {
    return performApiFetch<T>(path, options);
  }

  const key = `${apiSessionGeneration}:${options.credentials || 'include'}:${path}`;
  const existing = inFlightGetRequests.get(key);
  if (existing) return existing as Promise<T>;

  const request = performApiFetch<T>(path, options);
  inFlightGetRequests.set(key, request);
  void request.finally(() => {
    if (inFlightGetRequests.get(key) === request) inFlightGetRequests.delete(key);
  }).catch(() => undefined);
  return request;
}

async function performApiFetch<T>(path: string, options: RequestInit): Promise<T> {
  const token = authTokenMemory;
  const generation = apiSessionGeneration;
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

  const started = import.meta.env.DEV ? performance.now() : 0;
  const res = await fetch(path, { ...options, headers, credentials: options.credentials || 'include' });
  if (import.meta.env.DEV) {
    console.debug('api.headers', { method, status:res.status, elapsedMs:performance.now()-started });
  }
  if (
    res.status === 401 &&
    (['GET', 'HEAD'].includes(method) || !/\b(?:pay|payments?|refunds?|checkout|settle|subscriptions?|bills?)\b/i.test(path.replaceAll('/', ' '))) &&
    token && authTokenMemory && generation === apiSessionGeneration &&
    !path.startsWith('/api/auth/refresh') &&
    !path.startsWith('/api/auth/login')
  ) {
    if ((token !== authTokenMemory || await refreshAccessToken()) && generation === apiSessionGeneration) {
      const retryHeaders = new Headers(headers);
      if (authTokenMemory) retryHeaders.set('Authorization', `Bearer ${authTokenMemory}`);
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        const csrfToken = getCsrfToken();
        if (csrfToken) retryHeaders.set('X-CSRF-Token', csrfToken);
      }
      const retry = await fetch(path, { ...options, headers: retryHeaders, credentials: options.credentials || 'include' });
      if (retry.ok) {
        const retryType = retry.headers.get('content-type') || '';
        if (path.startsWith('/api/') && retryType.includes('text/html')) {
          throw new Error('Service unavailable: received HTML instead of JSON.');
        }
        if (retryType.includes('application/json')) {
          try {
            return (await retry.json()) as T;
          } catch {
            throw new Error('Invalid JSON response from server.');
          }
        }
        return (await retry.text()) as unknown as T;
      }
      return await throwApiError(retry);
    }
  }
  const contentType = res.headers.get('content-type') || '';

  if (!res.ok) {
    await throwApiError(res);
  }

  if (path.startsWith('/api/') && contentType.includes('text/html')) {
    throw new Error('Service unavailable: received HTML instead of JSON.');
  }

  if (contentType.includes('application/json')) {
    try {
      return (await res.json()) as T;
    } catch {
      throw new Error('Invalid JSON response from server.');
    }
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
  if (res.status === 429) {
    const seconds = Number(res.headers.get('Retry-After'));
    const wait = seconds > 60 ? Math.ceil(seconds / 60) + ' minutes' : seconds + ' seconds';
    message = seconds > 0 ? `Too many attempts. Try again in ${wait}.` : 'Too many attempts. Please try again later.';
  }
  const err = new Error(message) as Error & {
    status?: number;
    requiresPin?: boolean;
    code?: string;
    feature?: string;
    featureName?: string;
    details?: Record<string, number>;
  };
  err.status = res.status;
  if (typeof errJson?.code === 'string') err.code = errJson.code;
  if (typeof errJson?.feature === 'string') err.feature = errJson.feature;
  if (typeof errJson?.featureName === 'string') err.featureName = errJson.featureName;
  if (errJson?.details && res.status === 409) err.details = errJson.details;
  if (errJson?.requiresPin) err.requiresPin = true;
  throw err;
}

export function getSocket(): Socket {
  if (!socketInstance) {
    socketInstance = io({
      transports: ['websocket', 'polling'],
      autoConnect: false,
      withCredentials: true,
      auth: (callback) => callback(customerSocketTableSessionId
        ? { tableSessionId: customerSocketTableSessionId }
        : authTokenMemory
          ? { token: authTokenMemory }
          : {}),
    });
  }
  if (!socketInstance.active) socketInstance.connect();
  return socketInstance;
}

export function subscribeToPlanCatalogUpdates(listener: () => void): () => void {
  const socket = getSocket();
  socket.on('plan_catalog:updated', listener);
  return () => socket.off('plan_catalog:updated', listener);
}

import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { getSecurityConfig } from '../config/security.ts';

export function createSecurityHeaders() {
  const config = getSecurityConfig();
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
        frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        connectSrc: ["'self'", ...config.allowedOrigins, 'https://api.razorpay.com'],
        ...(config.production ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  });
}

export function requestId(req: Request, res: Response, next: NextFunction): void {
  const id = crypto.randomUUID();
  res.locals.requestId = id;
  res.setHeader('X-Request-ID', id);
  next();
}

export function developmentRequestTiming(req: Request, res: Response, next: NextFunction): void {
  if (process.env.NODE_ENV !== 'development' || !req.path.startsWith('/api/')) {
    next();
    return;
  }
  const startedAt = process.hrtime.bigint();
  res.once('finish', () => {
    console.info('API response timing', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
    });
  });
  next();
}

export function strictCors(req: Request, res: Response, next: NextFunction): void {
  const { allowedOrigins } = getSecurityConfig();
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.includes(origin)) {
    res.status(403).json({ error: 'Origin is not allowed' });
    return;
  }
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-CSRF-Token,X-Request-ID');
    res.status(204).end();
    return;
  }
  next();
}

export function safeErrorHandler(
  error: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const requestIdValue = String(res.locals.requestId || '');
  const status = Number((error as { status?: number } | null)?.status);
  const rawDatabaseCode = (error as { code?: unknown } | null)?.code;
  const databaseErrorCode =
    typeof rawDatabaseCode === 'string' && /^[0-9A-Z]{5}$/.test(rawDatabaseCode)
      ? rawDatabaseCode
      : undefined;
  const safeStatus = Number.isInteger(status) && status >= 400 && status < 500 ? status : 500;
  console.error('Request failed', {
    requestId: requestIdValue,
    method: req.method,
    path: req.path,
    status: safeStatus,
    errorType: error instanceof Error ? error.name : 'UnknownError',
    ...(databaseErrorCode ? { databaseErrorCode } : {}),
  });
  if (res.headersSent) return;
  res.status(safeStatus).json({
    error: safeStatus === 500 ? 'Internal server error' : 'Request could not be completed',
    requestId: requestIdValue,
  });
}

import { requestTiming, addTime, type RequestTimingMetrics } from '../lib/timing.ts';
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
        scriptSrc: ["'self'"],
        frameSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        connectSrc: ["'self'", ...config.allowedOrigins],
        ...(config.production ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  });
}

export function requestId(_req: Request, res: Response, next: NextFunction): void {
  const id = crypto.randomUUID();
  res.locals.requestId = id;
  res.setHeader('X-Request-ID', id);
  next();
}

export function developmentRequestTiming(req: Request, res: Response, next: NextFunction): void {
  const timingEnabled = process.env.NODE_ENV === 'development' ||
    process.env.ED_TIMINGS === '1' || process.env.API_TIMING_ENABLED === 'true';
  if (!timingEnabled || !req.path.startsWith('/api/')) {
    next();
    return;
  }
  const start = performance.now();
  const metrics: RequestTimingMetrics = {
    databaseQueries: 0,
    databaseRoundTrips: 0,
    redisOperations: 0,
    databaseQueryDurationsMs: [],
    poolStatesAtAcquire: [],
  };
  const json = res.json.bind(res);
  res.json = body => {
    const t = performance.now();
    try { return json(body); } finally { addTime('json',t); }
  };
    res.once('finish', () => {
    console.info('api.timing', JSON.stringify({
      requestId: String(res.locals.requestId || ''),
      method: req.method,
      route: req.route?.path ?? 'middleware',
      status: res.statusCode,
      elapsedMs: performance.now() - start,
      stagesMs: metrics,
      databaseQueries: metrics.databaseQueries ?? 0,
      databaseRoundTrips: metrics.databaseRoundTrips ?? 0,
      redisOperations: metrics.redisOperations ?? 0,
      databaseQueryDurationsMs: metrics.databaseQueryDurationsMs ?? [],
      poolStatesAtAcquire: metrics.poolStatesAtAcquire ?? [],
    }));
  });
  requestTiming.run(metrics,next);
}

export function strictCors(req: Request, res: Response, next: NextFunction): void {
  const { allowedOrigins } = getSecurityConfig();
  const origin = req.headers.origin;
  const originAllowed = !origin || allowedOrigins.includes(origin);
  const isStaticSafeRead = (req.method === 'GET' || req.method === 'HEAD') && !req.path.startsWith('/api');
  if (!originAllowed && !isStaticSafeRead) {
    res.status(403).json({ error: 'Origin is not allowed' });
    return;
  }
  if (origin && originAllowed) {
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

    ...(process.env.NODE_ENV === 'test' &&
  process.env.LOADTEST_CONFIRM === 'DISPOSABLE_DATABASE_ONLY'
  ? {
      errorMessage: error instanceof Error ? error.message : String(error),
      databaseCode: typeof rawDatabaseCode === 'string' ? rawDatabaseCode : undefined,
    }
  : {}),
  });
  if (res.headersSent) return;
  res.status(safeStatus).json({
    error: safeStatus === 500 ? 'Internal server error' : 'Request could not be completed',
    requestId: requestIdValue,
  });
}

import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { getDb, type Database } from '../db/database.ts';
import { timed } from '../lib/timing.ts';
import {
  getDatabaseTenantContext,
  setDatabaseAuthLookup,
  setDatabaseSystemAccess,
  setDatabaseTenantId,
  setDatabaseUserId,
} from '../db/tenant-context.ts';

const JWT_ISSUER = 'easydine';
const JWT_AUDIENCE = 'easydine-api';

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must be configured with at least 32 bytes');
  }
  return secret;
}

export type StaffRole =
  | 'SUPER_ADMIN'
  | 'OWNER'
  | 'MANAGER'
  | 'WAITER'
  | 'CASHIER'
  | 'KITCHEN_STAFF';

export interface AuthUser {
  userId: string;
  email: string;
  name: string;
  role: StaffRole;
  restaurantId: string | null;
  kitchenStationId: string | null;
  sessionId: string;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  profile?: {
    phone: string | null;
    preferencesJson: string | null;
    restaurant: Record<string, unknown> | null;
  };
}

export function signAuthToken(user: AuthUser, expiresInSeconds = 900): string {
  return jwt.sign(user, getJwtSecret(), {
    algorithm: 'HS256',
    expiresIn: expiresInSeconds,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
}

export function verifyAuthToken(token: string): AuthUser | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret(), {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    if (
      typeof decoded === 'string' ||
      typeof decoded.userId !== 'string' ||
      typeof decoded.sessionId !== 'string' ||
      typeof decoded.role !== 'string' ||
      !['SUPER_ADMIN', 'OWNER', 'MANAGER', 'WAITER', 'CASHIER', 'KITCHEN_STAFF'].includes(decoded.role)
    ) {
      return null;
    }
    return decoded as AuthUser;
  } catch {
    return null;
  }
}

export function authenticate(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  return timed('auth', () => authenticateRequest(req, res, next, false));
}

export function authenticateWithProfile(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  return timed('auth', () => authenticateRequest(req, res, next, true));
}

async function authenticateRequest(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
  includeProfile: boolean
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    logDeniedAccess(req, undefined, 'UNAUTHENTICATED_ACCESS');
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = header.slice(7).trim();
  const decoded = verifyAuthToken(token);
  if (!decoded) {
    logDeniedAccess(req, undefined, 'INVALID_ACCESS_TOKEN');
    res.status(401).json({ error: 'Invalid or expired session token' });
    return;
  }

  setDatabaseAuthLookup(true);
  const db = getDb();
  const profileColumns = includeProfile ? `,
    u.phone, u.preferences_json,
    r.id AS r_id, r.slug AS r_slug, r.name AS r_name, r.logo_url AS r_logo_url,
    r.restaurant_type AS r_restaurant_type, r.currency_symbol AS r_currency_symbol,
    r.primary_color AS r_primary_color, r.subscription_status AS r_subscription_status,
    r.onboarding_completed AS r_onboarding_completed, r.onboarding_step AS r_onboarding_step` : '';
  const restaurantJoin = 'LEFT JOIN restaurants r ON r.id = u.restaurant_id';
  const dbUser = await db
    .prepare(`SELECT u.id, u.restaurant_id, u.name, u.email, u.role, u.kitchen_station_id, u.is_active,
                     m.enabled_at AS mfa_enabled_at, u.email_otp_enabled_at, u.email_verified, r.is_active AS restaurant_active${profileColumns}
              FROM users u JOIN auth_sessions s ON s.user_id = u.id
              LEFT JOIN user_mfa m ON m.user_id = u.id
              ${restaurantJoin}
              WHERE u.id = ? AND s.id = ? AND s.revoked_at IS NULL AND s.expires_at > CURRENT_TIMESTAMP`)
    .get(decoded.userId, decoded.sessionId) as
    | {
        id: string;
        restaurant_id: string | null;
        name: string;
        email: string;
        role: StaffRole;
        kitchen_station_id: string | null;
        is_active: number;
        restaurant_active: number | null;
        mfa_enabled_at: string | null;
        email_otp_enabled_at: string | null;
        email_verified: number;
        phone?: string | null;
        preferences_json?: string | null;
        r_id?: string | null;
        r_slug?: string | null;
        r_name?: string | null;
        r_logo_url?: string | null;
        r_restaurant_type?: string | null;
        r_currency_symbol?: string | null;
        r_primary_color?: string | null;
        r_subscription_status?: string | null;
        r_onboarding_completed?: number | null;
        r_onboarding_step?: number | null;
      }
    | undefined;

  if (!dbUser || dbUser.is_active !== 1 || (dbUser.restaurant_id && dbUser.restaurant_active !== 1)) {
    logDeniedAccess(req, undefined, 'REVOKED_OR_INACTIVE_SESSION');
    res.status(401).json({ error: 'Account inactive or not found' });
    return;
  }
  if (dbUser.role === 'OWNER' || dbUser.role === 'SUPER_ADMIN') {
    const verifiedMethod = dbUser.role === 'OWNER'
      ? dbUser.email_verified === 1 && Boolean(dbUser.email_otp_enabled_at || dbUser.mfa_enabled_at)
      : Boolean(dbUser.mfa_enabled_at);
    if (!verifiedMethod) {
      logDeniedAccess(req, {
        userId: dbUser.id,
        email: dbUser.email,
        name: dbUser.name,
        role: dbUser.role,
        restaurantId: dbUser.restaurant_id,
        kitchenStationId: dbUser.kitchen_station_id,
        sessionId: decoded.sessionId,
      }, 'PRIVILEGED_MFA_REQUIRED');
      res.status(403).json({ error: 'Privileged account MFA enrollment is required', code: 'MFA_SETUP_REQUIRED' });
      return;
    }
  }

  setDatabaseAuthLookup(false);
  setDatabaseTenantId(dbUser.restaurant_id);
  setDatabaseUserId(dbUser.id);
  setDatabaseSystemAccess(dbUser.role === 'SUPER_ADMIN');
  req.user = {
    userId: dbUser.id,
    email: dbUser.email,
    name: dbUser.name,
    role: dbUser.role,
    restaurantId: dbUser.restaurant_id,
    kitchenStationId: dbUser.kitchen_station_id,
    sessionId: decoded.sessionId,
  };
  if (includeProfile) {
    req.profile = {
      phone: dbUser.phone ?? null,
      preferencesJson: dbUser.preferences_json ?? null,
      restaurant: dbUser.r_id ? {
        id: dbUser.r_id,
        slug: dbUser.r_slug,
        name: dbUser.r_name,
        logo_url: dbUser.r_logo_url,
        restaurant_type: dbUser.r_restaurant_type,
        currency_symbol: dbUser.r_currency_symbol,
        primary_color: dbUser.r_primary_color,
        subscription_status: dbUser.r_subscription_status,
        onboarding_completed: dbUser.r_onboarding_completed,
        onboarding_step: dbUser.r_onboarding_step,
      } : null,
    };
  }
  next();
}

export async function recordSecurityEvent(params: {
  restaurantId?: string | null;
  userId?: string | null;
  eventType: string;
  outcome: 'SUCCESS' | 'FAILURE' | 'DENIED';
  requestId?: string;
  ipAddress?: string;
  details?: Record<string, unknown>;
}, db: Database = getDb()): Promise<void> {
  await db.prepare(`
    INSERT INTO security_events
      (id, restaurant_id, user_id, event_type, outcome, request_id, ip_address, details_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `sec_${crypto.randomBytes(12).toString('hex')}`,
    params.restaurantId ?? null,
    params.userId ?? null,
    params.eventType,
    params.outcome,
    params.requestId ?? '',
    params.ipAddress ?? '',
    JSON.stringify(params.details ?? {})
  );
}

function logDeniedAccess(req: Request, user: AuthUser | undefined, eventType: string): void {
  const previousAuthLookup = getDatabaseTenantContext().authLookup;
  setDatabaseAuthLookup(true);
  const recording = recordSecurityEvent({
    restaurantId: user?.restaurantId ?? null,
    userId: user?.userId ?? null,
    eventType,
    outcome: 'DENIED',
    requestId: String((req.res as Response | undefined)?.locals?.requestId || ''),
    ipAddress: req.ip,
    details: { method: req.method, path: req.path },
  });
  setDatabaseAuthLookup(previousAuthLookup);
  void recording.catch((error: unknown) => {
    console.error('Unable to record denied access event', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
  });
}

export function requireRole(...allowedRoles: StaffRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      logDeniedAccess(req, undefined, 'UNAUTHENTICATED_ACCESS');
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      logDeniedAccess(req, req.user, 'ROLE_ACCESS_DENIED');
      res.status(403).json({ error: 'Insufficient role permissions for this workspace' });
      return;
    }
    next();
  };
}

export function resolveTenantRestaurantId(req: AuthedRequest, res: Response): string | null {
  if (!req.user) {
    logDeniedAccess(req, undefined, 'UNAUTHENTICATED_ACCESS');
    res.status(401).json({ error: 'Authentication required' });
    return null;
  }

  const requestedRestaurantId =
    (req.params.restaurantId as string | undefined) ||
    (req.query.restaurantId as string | undefined) ||
    (req.body?.restaurantId as string | undefined);

  if (req.user.role === 'SUPER_ADMIN') {
    if (!requestedRestaurantId) {
      res.status(400).json({ error: 'restaurantId is required for platform admin scope' });
      return null;
    }
    return requestedRestaurantId;
  }

  if (!req.user.restaurantId) {
    res.status(403).json({ error: 'User is not bound to a restaurant tenant' });
    return null;
  }

  // Strict multi-tenant isolation check
  if (requestedRestaurantId && requestedRestaurantId !== req.user.restaurantId) {
    logDeniedAccess(req, req.user, 'CROSS_TENANT_ACCESS_DENIED');
    res.status(403).json({ error: 'Cross-tenant access denied' });
    return null;
  }

  return req.user.restaurantId;
}

export async function recordAuditLog(params: {
  restaurantId: string | null;
  userId?: string | null;
  actorEmail?: string;
  action: string;
  resource: string;
  resourceId?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
}, transaction?: ReturnType<typeof getDb>): Promise<void> {
  try {
    const db = transaction ?? getDb();
    await db.prepare(`
      INSERT INTO audit_logs (id, restaurant_id, user_id, actor_email, action, resource, resource_id, details_json, ip_address)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `aud_${crypto.randomBytes(6).toString('hex')}`,
      params.restaurantId,
      params.userId ?? null,
      params.actorEmail ?? 'system',
      params.action,
      params.resource,
      params.resourceId ?? '',
      JSON.stringify(params.details ?? {}),
      params.ipAddress ?? ''
    );
  } catch (error) {
    if (transaction) throw error;
    // Non-blocking audit logging
  }
}

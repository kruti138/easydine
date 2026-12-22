import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { getSecurityConfig } from '../config/security.ts';
import { getDb, withTransaction, type Database } from '../db/database.ts';
import { randomToken, sha256 } from '../lib/secure-tokens.ts';
import { getJwtSecret, signAuthToken, type AuthUser } from '../middleware/auth.ts';
import { timed } from '../lib/timing.ts';

const REFRESH_COOKIE = 'easydine_refresh';
const CSRF_COOKIE = 'easydine_csrf';
const REFRESH_REPLAY_GRACE_MS = 15_000;

export interface AuthenticatedUser {
  userId: string;
  email: string;
  name: string;
  role: AuthUser['role'];
  restaurantId: string | null;
  kitchenStationId: string | null;
}

export interface SessionTokens {
  token: string;
  csrfToken: string;
}

function cookieOptions(httpOnly: boolean, maxAge: number) {
  return {
    httpOnly,
    secure: getSecurityConfig().production,
    sameSite: 'strict' as const,
    path: httpOnly ? '/api/auth' : '/',
    maxAge,
  };
}

export function setRefreshCookies(res: Response, refreshToken: string, csrfToken = randomToken()): string {
  const maxAge = getSecurityConfig().refreshSessionTtlDays * 24 * 60 * 60 * 1000;
  res.cookie(REFRESH_COOKIE, refreshToken, cookieOptions(true, maxAge));
  res.cookie(CSRF_COOKIE, csrfToken, cookieOptions(false, maxAge));
  return csrfToken;
}

export function clearRefreshCookies(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, { ...cookieOptions(true, 0), maxAge: undefined });
  res.clearCookie(CSRF_COOKIE, { ...cookieOptions(false, 0), maxAge: undefined });
}

function readCookie(req: Request, name: string): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

export function getRefreshCookie(req: Request): string | null {
  return readCookie(req, REFRESH_COOKIE);
}

export function verifyCsrf(req: Request): boolean {
  const cookie = readCookie(req, CSRF_COOKIE);
  const header = req.get('X-CSRF-Token');
  if (!cookie || !header) return false;
  const cookieBytes = Buffer.from(cookie);
  const headerBytes = Buffer.from(header);
  return cookieBytes.length === headerBytes.length && crypto.timingSafeEqual(cookieBytes, headerBytes);
}

function signAccessToken(user: AuthenticatedUser, sessionId: string): string {
  return signAuthToken(
    {
      userId: user.userId,
      email: user.email,
      name: user.name,
      role: user.role,
      restaurantId: user.restaurantId,
      kitchenStationId: user.kitchenStationId,
      sessionId,
    },
    getSecurityConfig().accessTokenTtlSeconds
  );
}

function refreshTokenFor(parentToken: string, familyId: string): string {
  return crypto
    .createHmac('sha256', getJwtSecret())
    .update('refresh-child-v1\0')
    .update(familyId)
    .update('\0')
    .update(parentToken)
    .digest('base64url');
}

function requestMetadata(req: Request) {
  return {
    ipAddress: (req.ip || '').slice(0, 64),
    userAgent: (req.get('user-agent') || '').slice(0, 500),
  };
}

export async function createAuthSession(
  user: AuthenticatedUser,
  req: Request,
  res: Response
): Promise<SessionTokens> {
  const prepared = await prepareAuthSession(user, req, getDb());
  return finishAuthSession(user, prepared, res);
}

export async function prepareAuthSession(user: AuthenticatedUser, req: Request, db: Database) {
  const sessionId = `ses_${randomToken(18)}`;
  const familyId = `fam_${randomToken(18)}`;
  const refreshToken = randomToken();
  const ttlDays = getSecurityConfig().refreshSessionTtlDays;
  const metadata = requestMetadata(req);

  await timed('otpSession', () => db.prepare(`
    INSERT INTO auth_sessions
      (id, user_id, family_id, refresh_token_hash, expires_at, ip_address, user_agent)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'), ?, ?)
  `).run(sessionId, user.userId, familyId, sha256(refreshToken), ttlDays, metadata.ipAddress, metadata.userAgent));

  return { sessionId, refreshToken };
}

export function finishAuthSession(user: AuthenticatedUser, prepared: { sessionId: string; refreshToken: string }, res: Response): SessionTokens {
  const csrfToken = setRefreshCookies(res, prepared.refreshToken);
  return { token: signAccessToken(user, prepared.sessionId), csrfToken };
}

export interface RefreshResult {
  tokens?: SessionTokens;
  user?: AuthenticatedUser;
  userId?: string;
  failure?: 'INVALID' | 'REUSED' | 'INACTIVE';
}

export async function rotateRefreshSession(
  refreshToken: string,
  req: Request,
  res: Response
): Promise<RefreshResult> {
  const tokenHash = sha256(refreshToken);
  const metadata = requestMetadata(req);
  const result = await withTransaction(async (txDb) => {
    const session = await txDb.prepare(`
      SELECT s.id, s.user_id, s.family_id, s.refresh_token_hash, s.replaced_by_session_id,
             s.revoked_at, s.expires_at,
             u.email, u.name, u.role, u.restaurant_id, u.kitchen_station_id, u.is_active,
             r.is_active AS restaurant_active
      FROM auth_sessions s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN restaurants r ON r.id = u.restaurant_id
      WHERE s.refresh_token_hash = ?
      FOR UPDATE OF s
    `).get(tokenHash) as
      | {
          id: string;
          user_id: string;
          family_id: string;
          refresh_token_hash: string;
          replaced_by_session_id: string | null;
          revoked_at: string | null;
          expires_at: string;
          email: string;
          name: string;
          role: AuthUser['role'];
          restaurant_id: string | null;
          kitchen_station_id: string | null;
          is_active: number;
          restaurant_active: number | null;
        }
      | undefined;
    if (!session) return { failure: 'INVALID' as const };

    if (session.revoked_at && session.replaced_by_session_id) {
      const successor = await txDb.prepare(`
        SELECT id, refresh_token_hash, expires_at, revoked_at
        FROM auth_sessions WHERE id = ? AND family_id = ? FOR UPDATE
      `).get(session.replaced_by_session_id, session.family_id) as
        | { id: string; refresh_token_hash: string; expires_at: string; revoked_at: string | null }
        | undefined;
      const rotatedAt = new Date(session.revoked_at).getTime();
      const withinGrace = Date.now() - rotatedAt <= REFRESH_REPLAY_GRACE_MS;
      const childToken = refreshTokenFor(refreshToken, session.family_id);
      if (
        withinGrace &&
        successor &&
        !successor.revoked_at &&
        new Date(successor.expires_at).getTime() > Date.now() &&
        successor.refresh_token_hash === sha256(childToken)
      ) {
        if (session.is_active !== 1 || (session.restaurant_id && session.restaurant_active !== 1)) {
          return { failure: 'INACTIVE' as const };
        }
        return {
          sessionId: successor.id,
          refreshToken: childToken,
          user: {
            userId: session.user_id,
            email: session.email,
            name: session.name,
            role: session.role,
            restaurantId: session.restaurant_id,
            kitchenStationId: session.kitchen_station_id,
          } as AuthenticatedUser,
        };
      }

      await txDb.prepare(`
        UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP), revoke_reason = 'REFRESH_REUSE'
        WHERE family_id = ? AND revoked_at IS NULL
      `).run(session.family_id);
      return { failure: 'REUSED' as const, userId: session.user_id };
    }

    if (session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
      return { failure: 'INVALID' as const };
    }

    if (session.is_active !== 1 || (session.restaurant_id && session.restaurant_active !== 1)) {
      await txDb.prepare(`
        UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'ACCOUNT_INACTIVE'
        WHERE family_id = ? AND revoked_at IS NULL
      `).run(session.family_id);
      return { failure: 'INACTIVE' as const };
    }

    const childToken = refreshTokenFor(refreshToken, session.family_id);
    const childSessionId = `ses_${randomToken(18)}`;
    await txDb.prepare(`
      INSERT INTO auth_sessions
        (id, user_id, family_id, refresh_token_hash, expires_at, ip_address, user_agent)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'), ?, ?)
    `).run(
      childSessionId,
      session.user_id,
      session.family_id,
      sha256(childToken),
      getSecurityConfig().refreshSessionTtlDays,
      metadata.ipAddress,
      metadata.userAgent
    );
    await txDb.prepare(`
      UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP, replaced_by_session_id = ?,
        revoke_reason = 'ROTATED', last_used_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(childSessionId, session.id);

    return {
      sessionId: childSessionId,
      refreshToken: childToken,
      user: {
        userId: session.user_id,
        email: session.email,
        name: session.name,
        role: session.role,
        restaurantId: session.restaurant_id,
        kitchenStationId: session.kitchen_station_id,
      } as AuthenticatedUser,
    };
  });

  if (result.failure) return result;
  const csrfToken = setRefreshCookies(res, result.refreshToken);
  return {
    user: result.user,
    tokens: { token: signAccessToken(result.user, result.sessionId), csrfToken },
  };
}

export async function revokeUserSessions(userId: string, reason: string, exceptSessionId?: string): Promise<void> {
  await getDb().prepare(`
    UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = ?
    WHERE user_id = ? AND revoked_at IS NULL AND (?::text IS NULL OR id <> ?)
  `).run(reason, userId, exceptSessionId ?? null, exceptSessionId ?? null);
}

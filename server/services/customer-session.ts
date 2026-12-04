import type { Request, Response } from 'express';
import { getSecurityConfig } from '../config/security.ts';
import { getDb, type Database } from '../db/database.ts';
import {
  setDatabaseCustomerSessionId,
  setDatabaseCustomerTokenHash,
  setDatabaseTableId,
  setDatabaseTableSessionId,
  setDatabaseTenantId,
} from '../db/tenant-context.ts';
import { randomToken, sha256 } from '../lib/secure-tokens.ts';

export interface CustomerSession {
  id: string;
  tableSessionId: string;
}

function cookieName(tableSessionId: string): string {
  return `easydine_customer_${tableSessionId}`;
}

function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

function setCookie(res: Response, tableSessionId: string, token: string): void {
  const ttlMs = getSecurityConfig().customerSessionTtlHours * 60 * 60 * 1000;
  res.cookie(cookieName(tableSessionId), token, {
    httpOnly: true,
    secure: getSecurityConfig().production,
    sameSite: 'strict',
    path: '/',
    maxAge: ttlMs,
  });
}

function bindDatabaseSession(restaurantId: string, tableSessionId: string, customerSessionId: string): void {
  setDatabaseTenantId(restaurantId);
  setDatabaseTableSessionId(tableSessionId);
  setDatabaseCustomerSessionId(customerSessionId);
  setDatabaseCustomerTokenHash(null);
}

export async function getOrCreateCustomerSession(
  db: Database,
  restaurantId: string,
  tableSessionId: string,
  req: Request,
  res: Response
): Promise<CustomerSession> {
  const name = cookieName(tableSessionId);
  const existingToken = cookieValue(req, name);
  if (existingToken) {
    setDatabaseTenantId(restaurantId);
    setDatabaseTableSessionId(tableSessionId);
    setDatabaseCustomerTokenHash(sha256(existingToken));
    const existing = await db.prepare(`
      SELECT cs.id, cs.table_session_id
      FROM customer_sessions cs
      JOIN table_sessions ts ON ts.id = cs.table_session_id
      WHERE cs.restaurant_id = ? AND cs.table_session_id = ? AND cs.token_hash = ?
        AND cs.revoked_at IS NULL AND cs.expires_at > CURRENT_TIMESTAMP
        AND ts.status = 'ACTIVE' AND ts.expires_at > CURRENT_TIMESTAMP
    `).get(restaurantId, tableSessionId, sha256(existingToken)) as
      | { id: string; table_session_id: string }
      | undefined;
    if (existing) {
      await db.prepare('UPDATE customer_sessions SET last_activity_at = CURRENT_TIMESTAMP WHERE id = ?').run(existing.id);
      setCookie(res, tableSessionId, existingToken);
      bindDatabaseSession(restaurantId, tableSessionId, existing.id);
      return { id: existing.id, tableSessionId };
    }
  }

  const token = randomToken();
  const id = `cst_${randomToken(18)}`;
  setDatabaseTenantId(restaurantId);
  setDatabaseTableSessionId(tableSessionId);
  setDatabaseCustomerTokenHash(sha256(token));
  await db.prepare(`
    INSERT INTO customer_sessions (id, restaurant_id, table_session_id, token_hash, expires_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP + (?::int * INTERVAL '1 hour'))
  `).run(id, restaurantId, tableSessionId, sha256(token), getSecurityConfig().customerSessionTtlHours);
  setCookie(res, tableSessionId, token);
  bindDatabaseSession(restaurantId, tableSessionId, id);
  return { id, tableSessionId };
}

export async function resolveCustomerSession(
  db: Database,
  restaurantId: string,
  tableSessionId: string,
  req: Request
): Promise<{ id: string; table_id: string } | undefined> {
  const token = cookieValue(req, cookieName(tableSessionId));
  return resolveCustomerSessionToken(db, restaurantId, tableSessionId, token);
}

export async function resolveCustomerSessionToken(
  db: Database,
  restaurantId: string,
  tableSessionId: string,
  token: string | null | undefined
): Promise<{ id: string; table_id: string } | undefined> {
  if (!token || token.length > 200) return undefined;
  setDatabaseTenantId(restaurantId);
  setDatabaseTableSessionId(tableSessionId);
  setDatabaseCustomerTokenHash(sha256(token));
  const session = await db.prepare(`
    SELECT cs.id, ts.table_id
    FROM customer_sessions cs
    JOIN table_sessions ts ON ts.id = cs.table_session_id
    WHERE cs.restaurant_id = ? AND cs.table_session_id = ? AND cs.token_hash = ?
      AND cs.revoked_at IS NULL AND cs.expires_at > CURRENT_TIMESTAMP
      AND ts.status = 'ACTIVE' AND ts.expires_at > CURRENT_TIMESTAMP
  `).get(restaurantId, tableSessionId, sha256(token)) as
    | { id: string; table_id: string }
    | undefined;
  if (session) {
    setDatabaseTableId(session.table_id);
    bindDatabaseSession(restaurantId, tableSessionId, session.id);
    await db.prepare('UPDATE customer_sessions SET last_activity_at = CURRENT_TIMESTAMP WHERE id = ?').run(session.id);
  }
  return session;
}

export async function revokeCustomerSessions(tableSessionId: string): Promise<void> {
  await getDb().prepare(`
    UPDATE customer_sessions SET revoked_at = CURRENT_TIMESTAMP
    WHERE table_session_id = ? AND revoked_at IS NULL
  `).run(tableSessionId);
}

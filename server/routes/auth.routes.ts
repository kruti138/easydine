import { getSecurityConfig } from '../config/security.ts';
import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb, withTransaction, type Database } from '../db/database.ts';
import { generateTablePin, isEligibleVegetarianRestaurantType } from '../lib/vegetarian.ts';
import {
  authenticate,
  recordAuditLog,
  recordSecurityEvent,
  type AuthedRequest,
  type StaffRole,
} from '../middleware/auth.ts';
import {
  clearRefreshCookies,
  createAuthSession,
  getRefreshCookie,
  revokeUserSessions,
  rotateRefreshSession,
  verifyCsrf,
  type AuthenticatedUser,
} from '../services/auth-session.ts';
import {
  createRecoveryCode,
  createTotpSecret,
  createTotpUri,
  decryptTotpSecret,
  encryptTotpSecret,
  hashTablePin,
  randomToken,
  sha256,
  verifyTotp,
} from '../lib/secure-tokens.ts';
import { dispatchNotification } from '../services/notification.ts';
import { enqueueSecurityEmail } from '../services/email.ts';
import { setDatabaseAuthLookup, setDatabaseSystemAccess, withDatabaseTenant } from '../db/tenant-context.ts';
import { hashPassword, isAcceptablePasswordLength, needsPasswordRehash, verifyPassword } from '../services/password.ts';

const router = Router();
router.use((_req, _res, next) => {
  setDatabaseAuthLookup(true);
  next();
});

export interface UserPreferences {
  themeMode: 'dark' | 'light';
  themeColor: string;
  language: 'en' | 'gu' | 'hi';
  notifications: {
    soundEnabled: boolean;
    orderAlerts: boolean;
    serviceAlerts: boolean;
  };
}

function parseUserPreferences(raw?: string | null): UserPreferences {
  let parsed: any = {};
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    parsed = {};
  }
  return {
    themeMode: parsed.themeMode === 'light' ? 'light' : 'dark',
    themeColor: typeof parsed.themeColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.themeColor) ? parsed.themeColor : '#f97316',
    language: parsed.language === 'gu' || parsed.language === 'hi' ? parsed.language : 'en',
    notifications: {
      soundEnabled: parsed.notifications?.soundEnabled !== false,
      orderAlerts: parsed.notifications?.orderAlerts !== false,
      serviceAlerts: parsed.notifications?.serviceAlerts !== false,
    },
  };
}

const loginSchema = z.object({
  email: z.string().trim().email().transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(1024),
});

const passwordSchema = z.string().refine(isAcceptablePasswordLength, {
  message: 'Password must be 12 to 1024 UTF-8 bytes',
});

const privilegedRoles: StaffRole[] = ['SUPER_ADMIN', 'OWNER'];
const dummyPasswordHash = hashPassword('nonexistent-account-password');

async function createMfaChallenge(userId: string, purpose: 'LOGIN' | 'ENROLL'): Promise<string> {
  const token = randomToken();
  await getDb().prepare(`
    INSERT INTO auth_mfa_challenges (id, user_id, token_hash, purpose, expires_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP + INTERVAL '5 minutes')
  `).run(`mfc_${crypto.randomBytes(12).toString('hex')}`, userId, sha256(token), purpose);
  return token;
}

async function queueAccountLink(
  userId: string, email: string, restaurantId: string | null, purpose: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET',
  transaction?: Database,
): Promise<void> {
  const token = randomToken();
  const verification = purpose === 'EMAIL_VERIFICATION';
  const minutes = verification ? 1440 : 30;
  const url = new URL(verification ? '/verify-email' : '/reset-password', getSecurityConfig().appUrl);
  url.searchParams.set('token', token);
  const enqueue = async (db: Database) => {
    // A completed reset must not suppress a new request in the same time window.
    const lastReset = verification ? undefined : await db.prepare(`
      SELECT id FROM auth_one_time_tokens
      WHERE user_id = ? AND purpose = 'PASSWORD_RESET' AND consumed_at IS NOT NULL
      ORDER BY consumed_at DESC, id DESC LIMIT 1
    `).get<{ id: string }>(userId);
    const queued = await enqueueSecurityEmail({
      dedupKey: `${purpose}:${userId}:${Math.floor(Date.now() / (verification ? 60_000 : 900_000))}` + (lastReset ? ':' + lastReset.id : ''),
      restaurantId,
      to: email,
      subject: verification ? 'Verify your EasyDine email' : 'Reset your EasyDine password',
      text: verification
        ? `Verify your EasyDine email by opening: ${url}\n\nThis link expires in 24 hours.`
        : `Reset your EasyDine password by opening: ${url}\n\nThis link expires in 30 minutes.`,
      actionUrl: url.toString(),
      expiresInMinutes: minutes,
    }, db);
    if (!queued) return;
    await db.prepare(`
      INSERT INTO auth_one_time_tokens (id, user_id, token_hash, purpose, expires_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP + (?::int * INTERVAL '1 minute'))
    `).run('aot_' + crypto.randomBytes(12).toString('hex'), userId, sha256(token), purpose, minutes);
  };
  if (transaction) await enqueue(transaction);
  else await withTransaction(enqueue);
}

async function createVerificationToken(userId: string, email: string, restaurantId: string | null = null) {
  await queueAccountLink(userId, email, restaurantId, 'EMAIL_VERIFICATION');
}

function toAuthenticatedUser(user: {
  id: string;
  email: string;
  name: string;
  role: StaffRole;
  restaurant_id: string | null;
  kitchen_station_id: string | null;
}): AuthenticatedUser {
  return {
    userId: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    restaurantId: user.restaurant_id,
    kitchenStationId: user.kitchen_station_id,
  };
}

router.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  const db = getDb();
  const identifierHash = sha256(parsed.data.email);
  const ipHash = sha256(req.ip || 'unknown');
  const user = await db
    .prepare(
      `SELECT id, restaurant_id, name, email, phone, password_hash, role, kitchen_station_id,
              is_active, preferences_json, email_verified, failed_login_attempts, locked_until,
              (SELECT locked_until FROM auth_login_attempts
               WHERE identifier_hash = ? AND ip_hash = ?) AS attempt_locked_until
       FROM users WHERE lower(email) = lower(?)`
    )
    .get(identifierHash, ipHash, parsed.data.email) as
    | {
        id: string;
        restaurant_id: string | null;
        name: string;
        email: string;
        phone: string;
        password_hash: string;
        role: StaffRole;
        kitchen_station_id: string | null;
        is_active: number;
        preferences_json: string;
        email_verified: number;
        failed_login_attempts: number;
        attempt_locked_until: string | null;
        locked_until: string | null;
      }
    | undefined;

  const locked =
    Boolean(user?.attempt_locked_until && new Date(user.attempt_locked_until).getTime() > Date.now()) ||
    Boolean(user?.locked_until && new Date(user.locked_until).getTime() > Date.now());
  const passwordMatches = await verifyPassword(
    parsed.data.password,
    user && !locked ? user.password_hash : await dummyPasswordHash
  );
  if (!user || !passwordMatches || locked || user.is_active !== 1 || user.email_verified !== 1) {
    const updatedAttempt = await db.prepare(`
      INSERT INTO auth_login_attempts
        (identifier_hash, ip_hash, failed_count, window_started_at, locked_until, updated_at)
      VALUES (?, ?, 1, CURRENT_TIMESTAMP, NULL, CURRENT_TIMESTAMP)
      ON CONFLICT(identifier_hash, ip_hash) DO UPDATE SET
        failed_count = CASE
          WHEN auth_login_attempts.window_started_at < CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN 1
          ELSE auth_login_attempts.failed_count + 1
        END,
        window_started_at = CASE
          WHEN auth_login_attempts.window_started_at < CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN CURRENT_TIMESTAMP
          ELSE auth_login_attempts.window_started_at
        END,
        locked_until = CASE
          WHEN auth_login_attempts.window_started_at < CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN NULL
          WHEN auth_login_attempts.failed_count + 1 >= 5 THEN CURRENT_TIMESTAMP + INTERVAL '15 minutes'
          ELSE auth_login_attempts.locked_until
        END,
        updated_at = CURRENT_TIMESTAMP
      RETURNING failed_count
    `).get(identifierHash, ipHash) as { failed_count: number };

    if (user && updatedAttempt.failed_count >= 5) {
      await db.prepare(`
        UPDATE users SET failed_login_attempts = failed_login_attempts + 1,
          locked_until = CURRENT_TIMESTAMP + INTERVAL '15 minutes'
        WHERE id = ?
      `).run(user.id);
    }
    await recordSecurityEvent({
      userId: user?.id ?? null,
      eventType: 'LOGIN',
      outcome: 'FAILURE',
      requestId: String(res.locals.requestId || ''),
      ipAddress: req.ip,
      details: { identifierHash },
    });
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  if (await needsPasswordRehash(user.password_hash)) {
    await db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
      .run(await hashPassword(parsed.data.password), user.id);
  }

  // Use one post-password snapshot. Only the MFA flag is needed to choose the challenge.
  const state = await db.prepare(`
    WITH restaurant AS (
      SELECT id, slug, name, logo_url, restaurant_type, currency_symbol, primary_color,
             is_active, subscription_status, onboarding_completed, onboarding_step
      FROM restaurants WHERE id = ?
    ), cleared AS (
      DELETE FROM auth_login_attempts WHERE identifier_hash = ? AND ip_hash = ?
    )
    UPDATE users u SET failed_login_attempts = 0, locked_until = NULL,
      last_login_at = CASE WHEN EXISTS (SELECT 1 FROM restaurant WHERE is_active <> 1)
                           THEN u.last_login_at ELSE CURRENT_TIMESTAMP::text END
    WHERE u.id = ? AND u.is_active = 1 AND u.email_verified = 1
      AND u.restaurant_id IS NOT DISTINCT FROM ? AND u.role = ?
    RETURNING (SELECT row_to_json(r) FROM restaurant r) AS restaurant,
              EXISTS (SELECT 1 FROM user_mfa WHERE user_id = u.id AND enabled_at IS NOT NULL) AS mfa_enabled
  `).get(user.restaurant_id, identifierHash, ipHash, user.id, user.restaurant_id, user.role);
  if (!state) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }
  const restaurant = state.restaurant;
  if (user.restaurant_id && restaurant?.is_active !== 1) {
      await recordSecurityEvent({
        restaurantId: user.restaurant_id,
        userId: user.id,
        eventType: 'LOGIN',
        outcome: 'DENIED',
        requestId: String(res.locals.requestId || ''),
        ipAddress: req.ip,
        details: { reason: 'RESTAURANT_INACTIVE' },
      });
      res.status(401).json({ error: 'Invalid email or password' });
      return;
  }

  if (privilegedRoles.includes(user.role) && !state.mfa_enabled) {
    const challengeToken = await createMfaChallenge(user.id, 'ENROLL');
    res.json({
      mfaSetupRequired: true,
      challengeToken,
      user: { id: user.id, email: user.email, role: user.role },
    });
    return;
  }
  if (state.mfa_enabled) {
    const challengeToken = await createMfaChallenge(user.id, 'LOGIN');
    res.json({
      mfaRequired: true,
      challengeToken,
      user: { id: user.id, email: user.email, role: user.role },
    });
    return;
  }

  const authUser = toAuthenticatedUser(user);
  const sessionTokens = await createAuthSession(authUser, req, res);
  await Promise.all([recordAuditLog({
    restaurantId: user.restaurant_id,
    userId: user.id,
    actorEmail: user.email,
    action: 'LOGIN',
    resource: 'USER',
    resourceId: user.id,
    ipAddress: req.ip,
  }), recordSecurityEvent({
    restaurantId: user.restaurant_id,
    userId: user.id,
    eventType: 'LOGIN',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
  })]);
  res.json({
    token: sessionTokens.token,
    csrfToken: sessionTokens.csrfToken,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      role: user.role,
      restaurantId: user.restaurant_id,
      kitchenStationId: user.kitchen_station_id,
      preferences: parseUserPreferences(user.preferences_json),
    },
    restaurant,
  });
});

const registerRestaurantSchema = z.object({
  restaurantName: z.string().min(2).max(80),
  slug: z
    .string()
    .min(2)
    .max(50)
    .regex(/^[a-z0-9-]+$/),
  ownerName: z.string().min(2).max(80),
  email: z.string().trim().email().transform((value) => value.toLowerCase()),
  password: passwordSchema,
  phone: z.string().optional().default(''),
  planCode: z.enum(['STARTER', 'PROFESSIONAL', 'ENTERPRISE']).optional().default('PROFESSIONAL'),
  restaurantType: z.string().optional().default('PURE_VEG'),
  foodCategory: z.string().optional().default('Multi-Cuisine'),
  vegetarianConfirmed: z.boolean().optional(),
});

router.post('/email/verify', async (req, res) => {
  const parsed = z.object({ token: z.string().min(20).max(200) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid or expired verification link' });
    return;
  }
  const result = await withTransaction(async (txDb) => {
    const token = await txDb.prepare(`
      SELECT id, user_id FROM auth_one_time_tokens
      WHERE token_hash = ? AND purpose = 'EMAIL_VERIFICATION'
        AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP
      FOR UPDATE
    `).get(sha256(parsed.data.token)) as { id: string; user_id: string } | undefined;
    if (!token) return undefined;
    await txDb.prepare(`
      UPDATE auth_one_time_tokens SET consumed_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(token.id);
    await txDb.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(token.user_id);
    return txDb.prepare(`
      SELECT id, email, name, role, restaurant_id, kitchen_station_id FROM users WHERE id = ?
    `).get(token.user_id) as Promise<{
      id: string;
      email: string;
      name: string;
      role: StaffRole;
      restaurant_id: string | null;
      kitchen_station_id: string | null;
    }>;
  });
  if (!result) {
    res.status(400).json({ error: 'Invalid or expired verification link' });
    return;
  }
  const user = await result;
  await recordSecurityEvent({
    restaurantId: user.restaurant_id,
    userId: user.id,
    eventType: 'EMAIL_VERIFIED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
  });
  if (user.role === 'OWNER' && user.restaurant_id) {
    await enqueueSecurityEmail({
      dedupKey: 'owner-welcome:' + user.id,
      restaurantId: user.restaurant_id,
      to: user.email,
      subject: 'Welcome to EasyDine',
      category: 'onboarding',
      text: 'Your restaurant registration and email verification are confirmed. Sign in to your owner dashboard to set up your restaurant, create your menu and table QR codes, invite staff, and manage kitchen, waiter, and billing operations.',
      actionUrl: new URL('/dashboard', getSecurityConfig().appUrl).toString(),
    }).catch(() => console.error('Unable to enqueue owner welcome email'));
  }
  if (privilegedRoles.includes(user.role)) {
    res.json({
      mfaSetupRequired: true,
      challengeToken: await createMfaChallenge(user.id, 'ENROLL'),
      user: { id: user.id, email: user.email, role: user.role },
    });
    return;
  }
  const tokens = await createAuthSession(toAuthenticatedUser(user), req, res);
  res.json({
    token: tokens.token,
    csrfToken: tokens.csrfToken,
    user: { id: user.id, name: user.name, email: user.email, role: user.role, restaurantId: user.restaurant_id },
    restaurant: user.restaurant_id
      ? await getDb().prepare(`
          SELECT id, slug, name, currency_symbol, primary_color, subscription_status,
                 onboarding_completed, onboarding_step
          FROM restaurants WHERE id = ?
        `).get(user.restaurant_id)
      : null,
  });
});

router.post('/email/verification/resend', async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email().transform((value) => value.toLowerCase()) }).safeParse(req.body);
  if (parsed.success) {
    const user = await getDb().prepare('SELECT id, email, email_verified, restaurant_id FROM users WHERE lower(email) = lower(?)')
      .get(parsed.data.email) as { id: string; email: string; email_verified: number; restaurant_id: string | null } | undefined;
    if (user && user.email_verified !== 1) {
      await createVerificationToken(user.id, user.email, user.restaurant_id).catch(() => {
        console.error('Unable to enqueue email verification');
      });
    }
  }
  res.status(202).json({ message: 'If the account requires verification, a message will be sent.' });
});

router.post('/password/forgot', async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email().transform((value) => value.toLowerCase()) }).safeParse(req.body);
  if (parsed.success) {
    const user = await getDb().prepare('SELECT id, email, restaurant_id FROM users WHERE lower(email) = lower(?)')
      .get(parsed.data.email) as { id: string; email: string; restaurant_id: string | null } | undefined;
    if (user) {
      let queued = true;
      try {
        await queueAccountLink(user.id, user.email, user.restaurant_id, 'PASSWORD_RESET');
      } catch {
        queued = false;
        console.error('Unable to enqueue password reset');
      }
      await recordSecurityEvent({
        restaurantId: user.restaurant_id ?? null,
        userId: user.id,
        eventType: 'PASSWORD_RESET_REQUESTED',
        outcome: queued ? 'SUCCESS' : 'FAILURE',
        requestId: String(res.locals.requestId || ''),
        ipAddress: req.ip,
      });
    }
  }
  res.status(202).json({ message: 'If the account exists, password recovery instructions will be sent.' });
});

router.post('/password/reset', async (req, res) => {
  const parsed = z.object({ token: z.string().min(20).max(200), password: passwordSchema }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid or expired password reset link' });
    return;
  }
  const hashedPassword = await hashPassword(parsed.data.password);
  const user = await withTransaction(async (txDb) => {
    const token = await txDb.prepare(`
      SELECT id, user_id FROM auth_one_time_tokens
      WHERE token_hash = ? AND purpose = 'PASSWORD_RESET'
        AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP
      FOR UPDATE
    `).get(sha256(parsed.data.token)) as { id: string; user_id: string } | undefined;
    if (!token) return undefined;
    await txDb.prepare(`
      UPDATE auth_one_time_tokens SET consumed_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(token.id);
    await txDb.prepare(`
      UPDATE users SET password_hash = ?, password_changed_at = CURRENT_TIMESTAMP::text,
        failed_login_attempts = 0, locked_until = NULL
      WHERE id = ?
    `).run(hashedPassword, token.user_id);
    await txDb.prepare(`
      UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'PASSWORD_RESET'
      WHERE user_id = ? AND revoked_at IS NULL
    `).run(token.user_id);
    return txDb.prepare(`
      SELECT id, restaurant_id, email FROM users WHERE id = ?
    `).get(token.user_id) as Promise<{ id: string; restaurant_id: string | null; email: string }>;
  });
  if (!user) {
    res.status(400).json({ error: 'Invalid or expired password reset link' });
    return;
  }
  await recordSecurityEvent({
    restaurantId: user.restaurant_id,
    userId: user.id,
    eventType: 'PASSWORD_RESET',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
  });
  await enqueueSecurityEmail({
    dedupKey: `password-reset:${user.id}:${Math.floor(Date.now() / 900000)}`,
    restaurantId: user.restaurant_id,
    to: user.email,
    subject: 'Your EasyDine password was reset',
    text: 'For your security, your EasyDine password was reset and all active sessions were revoked. If you did not make this change, contact support immediately.',
  });
  res.json({ passwordReset: true });
});

router.post('/mfa/setup', async (req, res) => {
  const parsed = z.object({ challengeToken: z.string().min(20).max(200) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid or expired MFA challenge' });
    return;
  }
  const user = await getDb().prepare(`
    SELECT u.id, u.email, u.role, c.id AS challenge_id
    FROM auth_mfa_challenges c JOIN users u ON u.id = c.user_id
    WHERE c.token_hash = ? AND c.purpose = 'ENROLL' AND c.consumed_at IS NULL
      AND c.expires_at > CURRENT_TIMESTAMP AND u.is_active = 1
  `).get(sha256(parsed.data.challengeToken)) as
    | { id: string; email: string; role: StaffRole; challenge_id: string }
    | undefined;
  if (!user || !privilegedRoles.includes(user.role)) {
    res.status(400).json({ error: 'Invalid or expired MFA challenge' });
    return;
  }
  const secret = createTotpSecret();
  await getDb().prepare(`
    INSERT INTO user_mfa (user_id, secret_encrypted, enabled_at)
    VALUES (?, ?, NULL)
    ON CONFLICT(user_id) DO UPDATE SET secret_encrypted = excluded.secret_encrypted,
      enabled_at = NULL, updated_at = CURRENT_TIMESTAMP
  `).run(user.id, encryptTotpSecret(secret));
  res.json({ secret, otpauthUri: createTotpUri(secret, user.email) });
});

router.post('/mfa/confirm', async (req, res) => {
  const parsed = z.object({
    challengeToken: z.string().min(20).max(200),
    code: z.string().regex(/^\d{6}$/),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid MFA challenge or code' });
    return;
  }
  const result = await withTransaction(async (txDb) => {
    const challenge = await txDb.prepare(`
      SELECT c.id AS challenge_id, u.id, u.email, u.name, u.role, u.restaurant_id, u.kitchen_station_id,
             m.secret_encrypted
      FROM auth_mfa_challenges c
      JOIN users u ON u.id = c.user_id
      JOIN user_mfa m ON m.user_id = u.id
      WHERE c.token_hash = ? AND c.purpose = 'ENROLL' AND c.consumed_at IS NULL
        AND c.expires_at > CURRENT_TIMESTAMP AND m.enabled_at IS NULL AND u.is_active = 1
      FOR UPDATE OF c, m
    `).get(sha256(parsed.data.challengeToken)) as any;
    if (!challenge || !verifyTotp(decryptTotpSecret(challenge.secret_encrypted), parsed.data.code)) return undefined;
    await txDb.prepare('UPDATE user_mfa SET enabled_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?')
      .run(challenge.id);
    await txDb.prepare('UPDATE auth_mfa_challenges SET consumed_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(challenge.challenge_id);
    await txDb.prepare('DELETE FROM user_mfa_recovery_codes WHERE user_id = ?').run(challenge.id);
    const recoveryCodes: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const code = createRecoveryCode();
      recoveryCodes.push(code);
      await txDb.prepare(`
        INSERT INTO user_mfa_recovery_codes (id, user_id, code_hash)
        VALUES (?, ?, ?)
      `).run(`mrc_${crypto.randomBytes(12).toString('hex')}`, challenge.id, sha256(code));
    }
    return { user: challenge as AuthenticatedUser & Record<string, any>, recoveryCodes };
  });
  if (!result) {
    res.status(400).json({ error: 'Invalid MFA challenge or code' });
    return;
  }
  const user = toAuthenticatedUser({
    id: result.user.id,
    email: result.user.email,
    name: result.user.name,
    role: result.user.role,
    restaurant_id: result.user.restaurant_id,
    kitchen_station_id: result.user.kitchen_station_id,
  });
  const tokens = await createAuthSession(user, req, res);
  await recordSecurityEvent({
    restaurantId: user.restaurantId,
    userId: user.userId,
    eventType: 'MFA_ENABLED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
  });
  await enqueueSecurityEmail({
    dedupKey: `mfa-enabled:${user.userId}:${Math.floor(Date.now() / 900000)}`,
    restaurantId: user.restaurantId,
    to: user.email,
    subject: 'Multi-factor authentication enabled',
    text: 'Multi-factor authentication was enabled for your EasyDine account. If you did not make this change, contact support immediately.',
  });
  res.json({
    token: tokens.token,
    csrfToken: tokens.csrfToken,
    recoveryCodes: result.recoveryCodes,
    user: {
      id: user.userId,
      name: user.name,
      email: user.email,
      role: user.role,
      restaurantId: user.restaurantId,
    },
    restaurant: user.restaurantId
      ? await getDb().prepare(`
          SELECT id, slug, name, currency_symbol, primary_color, subscription_status,
                 onboarding_completed, onboarding_step
          FROM restaurants WHERE id = ?
        `).get(user.restaurantId)
      : null,
  });
});

router.post('/mfa/verify', async (req, res) => {
  const parsed = z.object({
    challengeToken: z.string().min(20).max(200),
    code: z.string().min(6).max(32),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(401).json({ error: 'Invalid authentication challenge' });
    return;
  }
  const result = await withTransaction(async (txDb) => {
    const challenge = await txDb.prepare(`
      SELECT c.id AS challenge_id, u.id, u.email, u.name, u.role, u.restaurant_id,
             u.kitchen_station_id, u.is_active, r.is_active AS restaurant_active,
             m.secret_encrypted, m.enabled_at
      FROM auth_mfa_challenges c
      JOIN users u ON u.id = c.user_id
      LEFT JOIN restaurants r ON r.id = u.restaurant_id
      JOIN user_mfa m ON m.user_id = u.id
      WHERE c.token_hash = ? AND c.purpose = 'LOGIN' AND c.consumed_at IS NULL
        AND c.expires_at > CURRENT_TIMESTAMP AND m.enabled_at IS NOT NULL
      FOR UPDATE OF c
    `).get(sha256(parsed.data.challengeToken)) as any;
    if (!challenge || challenge.is_active !== 1 || (challenge.restaurant_id && challenge.restaurant_active !== 1)) {
      return undefined;
    }
    let usedRecovery = false;
    let verified = verifyTotp(decryptTotpSecret(challenge.secret_encrypted), parsed.data.code);
    if (!verified) {
      const recovery = await txDb.prepare(`
        SELECT id FROM user_mfa_recovery_codes
        WHERE user_id = ? AND code_hash = ? AND used_at IS NULL
        FOR UPDATE
      `).get(challenge.id, sha256(parsed.data.code)) as { id: string } | undefined;
      if (recovery) {
        const updated = await txDb.prepare(`
          UPDATE user_mfa_recovery_codes SET used_at = CURRENT_TIMESTAMP
          WHERE id = ? AND used_at IS NULL
        `).run(recovery.id);
        verified = updated.changes === 1;
        usedRecovery = verified;
      }
    }
    if (!verified) return undefined;
    await txDb.prepare('UPDATE auth_mfa_challenges SET consumed_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(challenge.challenge_id);
    await txDb.prepare('UPDATE users SET last_login_at = CURRENT_TIMESTAMP::text WHERE id = ?').run(challenge.id);
    return { ...challenge, usedRecovery } as Record<string, any>;
  });
  if (!result) {
    await recordSecurityEvent({
      eventType: 'MFA_LOGIN',
      outcome: 'FAILURE',
      requestId: String(res.locals.requestId || ''),
      ipAddress: req.ip,
    });
    res.status(401).json({ error: 'Invalid authentication challenge' });
    return;
  }
  const user = toAuthenticatedUser({
    id: result.id,
    email: result.email,
    name: result.name,
    role: result.role,
    restaurant_id: result.restaurant_id,
    kitchen_station_id: result.kitchen_station_id,
  });
  const tokens = await createAuthSession(user, req, res);
  await recordSecurityEvent({
    restaurantId: user.restaurantId,
    userId: user.userId,
    eventType: 'LOGIN',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
    details: { mfa: true },
  });
  if (result.usedRecovery) {
    await enqueueSecurityEmail({
      dedupKey: 'mfa-recovery:' + result.challenge_id,
      restaurantId: user.restaurantId, to: user.email,
      subject: 'EasyDine recovery code used',
      text: 'A recovery code was used to sign in to your EasyDine account. If you did not sign in, review your account security and revoke your active sessions.',
    }).catch(() => console.error('Unable to enqueue MFA recovery notice'));
  }
  res.json({
    token: tokens.token,
    csrfToken: tokens.csrfToken,
    user: { id: user.userId, name: user.name, email: user.email, role: user.role, restaurantId: user.restaurantId },
    restaurant: user.restaurantId
      ? await getDb().prepare(`
          SELECT id, slug, name, currency_symbol, primary_color, subscription_status,
                 onboarding_completed, onboarding_step
          FROM restaurants WHERE id = ?
        `).get(user.restaurantId)
      : null,
  });
});

router.post('/register-restaurant', async (req, res) => {
  const parsed = registerRestaurantSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid registration details', issues: parsed.error.issues });
    return;
  }
  if (!isEligibleVegetarianRestaurantType(parsed.data.restaurantType)) {
    res.status(400).json({
      error: 'RestaurantOS accepts exclusively vegetarian restaurants. Non-vegetarian or mixed establishments are not permitted.',
    });
    return;
  }
  if (parsed.data.vegetarianConfirmed !== true) {
    res.status(400).json({
      error: 'You must confirm that your restaurant serves exclusively vegetarian food (no meat, fish, seafood, or eggs).',
    });
    return;
  }

  const db = getDb();
  const existsSlug = await db.prepare('SELECT id FROM restaurants WHERE slug = ?').get<{ id: string }>(parsed.data.slug);
  if (existsSlug) {
    const pendingOwner = await db.prepare(`
      SELECT id, email FROM users WHERE restaurant_id = ? AND role = 'OWNER'
        AND lower(email) = lower(?) AND email_verified = 0
    `).get<{ id: string; email: string }>(existsSlug.id, parsed.data.email);
    if (pendingOwner) {
      await createVerificationToken(pendingOwner.id, pendingOwner.email, existsSlug.id);
      res.status(202).json({ verificationRequired: true });
      return;
    }
    res.status(409).json({ error: 'Restaurant URL slug is already taken' });
    return;
  }
  const existsEmail = await db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(parsed.data.email);
  if (existsEmail) {
    res.status(202).json({ verificationRequired: true });
    return;
  }

  const plan = await db.prepare('SELECT id,monthly_price,trial_days FROM plans WHERE code = ?').get(parsed.data.planCode) as
    | { id: string; monthly_price: number; trial_days: number }
    | undefined;
  if (!plan) {
    res.status(400).json({ error: 'Selected plan not found' });
    return;
  }

  const restId = `rest_${crypto.randomBytes(6).toString('hex')}`;
  const ownerId = `usr_${crypto.randomBytes(6).toString('hex')}`;
  const floorId = `flr_${crypto.randomBytes(6).toString('hex')}`;
  const stationId = `st_${crypto.randomBytes(6).toString('hex')}`;
  const catId = `cat_${crypto.randomBytes(6).toString('hex')}`;
  const hashedPassword = await hashPassword(parsed.data.password);

  await withDatabaseTenant(restId, async () => {
    setDatabaseSystemAccess(true);
    try {
      await withTransaction(async (txDb) => {
    await txDb
      .prepare(
        `INSERT INTO restaurants (id, slug, name, email, phone, restaurant_type, food_category, vegetarian_confirmed, subscription_plan_id, subscription_status, trial_ends_at, subscription_ends_at, onboarding_completed, onboarding_step)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'TRIAL', (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text, (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text, 0, 1)`
      )
      .run(
        restId,
        parsed.data.slug,
        parsed.data.restaurantName,
        parsed.data.email,
        parsed.data.phone,
        parsed.data.restaurantType.toUpperCase(),
        parsed.data.foodCategory || 'Multi-Cuisine',
        plan.id,
        plan.trial_days,
        plan.trial_days
      );

    await txDb
      .prepare('INSERT INTO restaurant_settings (id, restaurant_id) VALUES (?, ?)')
      .run(`set_${crypto.randomBytes(6).toString('hex')}`, restId);

    await txDb
      .prepare(
        `INSERT INTO subscriptions (id, restaurant_id, plan_id, billing_cycle, status, amount, expires_at)
         VALUES (?, ?, ?, 'MONTHLY', 'TRIAL', 0, (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text)`
      )
      .run(`sub_${crypto.randomBytes(6).toString('hex')}`, restId, plan.id, plan.trial_days);

    await txDb
      .prepare(
        `INSERT INTO users (id, restaurant_id, name, email, phone, password_hash, role, email_verified)
         VALUES (?, ?, ?, ?, ?, ?, 'OWNER', 0)`
      )
      .run(ownerId, restId, parsed.data.ownerName, parsed.data.email, parsed.data.phone, hashedPassword);

    // Seed default 4 staff sections
    const defaultSections: Array<[string, string, string, number]> = [
      ['Manager', 'MANAGER', 'Operations & shift supervisors', 1],
      ['Cashier', 'CASHIER', 'Billing, receipts & payment desk', 2],
      ['Waiter', 'WAITER', 'Floor service & table requests', 3],
      ['Kitchen', 'KITCHEN_STAFF', 'Chefs & kitchen prep stations', 4],
    ];
    await txDb.prepare(`
      INSERT INTO staff_sections (id, restaurant_id, name, mapped_role, description, is_default, sort_order)
      VALUES ${defaultSections.map(() => '(?,?,?,?,?,1,?)').join(',')}
    `).run(...defaultSections.flatMap(([name, role, description, sort]) =>
      ['sec_' + crypto.randomBytes(5).toString('hex'), restId, name, role, description, sort]));

    await txDb.prepare('INSERT INTO floors (id, restaurant_id, name, sort_order) VALUES (?, ?, ?, 1)').run(floorId, restId, 'Main Dining');
    await txDb.prepare("INSERT INTO kitchen_stations (id, restaurant_id, name, code, sort_order) VALUES (?, ?, 'Main Kitchen', 'MAIN', 1)").run(stationId, restId);
    await txDb.prepare("INSERT INTO categories (id, restaurant_id, name, sort_order, dietary_type) VALUES (?, ?, 'Popular Plates', 1, 'VEGETARIAN')").run(catId, restId);

    const numbers = [1,2,3,4];
    await txDb.prepare(`
      INSERT INTO tables (id, restaurant_id, floor_id, table_number, label, capacity, qr_token, dining_pin, dining_pin_hash)
      VALUES ${numbers.map(() => "(?,?,?,?,?,4,?,'',?)").join(',')}
    `).run(...numbers.flatMap(i => [
      'tbl_' + crypto.randomBytes(5).toString('hex'), restId, floorId, 'T0' + i, 'Table ' + i,
      'qr_' + randomToken(), hashTablePin(generateTablePin()),
    ]));

    // Seed default 10 game entries disabled/enabled for new tenant
    const gameCodes = [
      ['SPICE_QUIZ', 'Spice Quiz', 'QUIZ'],
      ['GUESS_THE_DISH', 'Guess the Dish', 'VISUAL'],
      ['FOOD_TRIVIA', 'Food Trivia', 'QUIZ'],
      ['SPIN_WIN', 'Spin & Win', 'REWARD'],
      ['MEMORY_MATCH', 'Memory Match', 'PUZZLE'],
      ['FOOD_PUZZLE', 'Food Puzzle', 'PUZZLE'],
      ['TABLE_CHALLENGE', 'Table Challenge', 'MULTIPLAYER'],
      ['QUICK_TAP', 'Quick Tap Challenge', 'ARCADE'],
      ['CATCH_FOOD', 'Catch the Food', 'ARCADE'],
      ['WORD_SCRAMBLE', 'Word Scramble', 'WORD'],
    ];
    await txDb.prepare(`
      INSERT INTO games (id, restaurant_id, code, title, category)
      VALUES ${gameCodes.map(() => '(?,?,?,?,?)').join(',')}
    `).run(...gameCodes.flatMap(game => ['gm_' + crypto.randomBytes(5).toString('hex'), restId, ...game]));
    await queueAccountLink(ownerId, parsed.data.email, restId, 'EMAIL_VERIFICATION', txDb);
      });
      await recordSecurityEvent({
        restaurantId: restId,
        userId: ownerId,
        eventType: 'REGISTRATION',
        outcome: 'SUCCESS',
        requestId: String(res.locals.requestId || ''),
        ipAddress: req.ip,
      });
    } finally {
      setDatabaseSystemAccess(false);
    }
  });

  res.status(202).json({
    verificationRequired: true,
  });
});

router.get('/me', authenticate, async (req: AuthedRequest, res) => {
  const db = getDb();
  const dbUser = await db
    .prepare('SELECT id, restaurant_id, name, email, phone, role, kitchen_station_id, preferences_json FROM users WHERE id = ?')
    .get(req.user!.userId) as any;

  let restaurant: Record<string, unknown> | null = null;
  if (req.user?.restaurantId) {
    restaurant =
      (await db
        .prepare(
          'SELECT id, slug, name, logo_url, restaurant_type, currency_symbol, primary_color, subscription_status, onboarding_completed, onboarding_step FROM restaurants WHERE id = ?'
        )
        .get(req.user.restaurantId) as Record<string, unknown> | undefined) ?? null;
  }
  res.json({
    user: {
      ...req.user,
      id: dbUser?.id || req.user?.userId,
      name: dbUser?.name || req.user?.name,
      phone: dbUser?.phone || '',
      preferences: parseUserPreferences(dbUser?.preferences_json),
    },
    restaurant,
  });
});

router.post('/refresh', async (req, res) => {

  const refreshToken = getRefreshCookie(req);
  if (!refreshToken) {
    clearRefreshCookies(res);
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const result = await rotateRefreshSession(refreshToken, req, res);
  if (!result.tokens || !result.user) {
    clearRefreshCookies(res);
    await recordSecurityEvent({
      userId: result.userId ?? null,
      eventType: result.failure === 'REUSED' ? 'REFRESH_TOKEN_REUSE' : 'REFRESH_SESSION',
      outcome: 'DENIED',
      requestId: String(res.locals.requestId || ''),
      ipAddress: req.ip,
    });
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  res.json({ token: result.tokens.token, csrfToken: result.tokens.csrfToken });
});

router.post('/logout', async (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'CSRF validation failed' });
    return;
  }
  const refreshToken = getRefreshCookie(req);
  if (refreshToken) {
    const row = await getDb().prepare('SELECT user_id, restaurant_id FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE refresh_token_hash = ?')
      .get(sha256(refreshToken)) as { user_id: string; restaurant_id: string | null } | undefined;
    await getDb().prepare(`
      UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP), revoke_reason = 'LOGOUT'
      WHERE refresh_token_hash = ?
    `).run(sha256(refreshToken));
    if (row) {
      await recordSecurityEvent({
        restaurantId: row.restaurant_id,
        userId: row.user_id,
        eventType: 'SESSION_REVOKED',
        outcome: 'SUCCESS',
        requestId: String(res.locals.requestId || ''),
        ipAddress: req.ip,
        details: { reason: 'LOGOUT' },
      });
    }
  }
  clearRefreshCookies(res);
  res.json({ loggedOut: true });
});

router.post('/logout-all', authenticate, async (req: AuthedRequest, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'CSRF validation failed' });
    return;
  }
  await revokeUserSessions(req.user!.userId, 'LOGOUT_ALL');
  await recordSecurityEvent({
    restaurantId: req.user!.restaurantId,
    userId: req.user!.userId,
    eventType: 'SESSION_REVOKED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
    details: { reason: 'LOGOUT_ALL' },
  });
  await enqueueSecurityEmail({
    dedupKey: `logout-all:${req.user!.userId}:${Math.floor(Date.now() / 900000)}`,
    restaurantId: req.user!.restaurantId,
    to: req.user!.email,
    subject: 'All EasyDine sessions were revoked',
    text: 'For your security, all active EasyDine sessions for your account were revoked. If you did not initiate this action, contact support immediately.',
  });
  clearRefreshCookies(res);
  res.json({ loggedOut: true });
});

router.get('/sessions', authenticate, async (req: AuthedRequest, res) => {
  const sessions = await getDb().prepare(`
    SELECT id, created_at, last_used_at, expires_at, user_agent, ip_address
    FROM auth_sessions
    WHERE user_id = ? AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP
    ORDER BY last_used_at DESC
  `).all(req.user!.userId);
  res.json({ sessions: sessions.map((session: any) => ({ ...session, current: session.id === req.user!.sessionId })) });
});

router.delete('/sessions/:sessionId', authenticate, async (req: AuthedRequest, res) => {
  const result = await getDb().prepare(`
    UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'USER_REVOKED'
    WHERE id = ? AND user_id = ? AND revoked_at IS NULL
  `).run(req.params.sessionId, req.user!.userId);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  await recordSecurityEvent({
    restaurantId: req.user!.restaurantId,
    userId: req.user!.userId,
    eventType: 'SESSION_REVOKED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
    details: { revokedSessionId: req.params.sessionId },
  });
  await enqueueSecurityEmail({
    dedupKey: 'session-revoked:' + req.params.sessionId,
    restaurantId: req.user!.restaurantId,
    to: req.user!.email,
    subject: 'An EasyDine session was revoked',
    text: 'A signed-in session was revoked from your EasyDine account. If you did not make this change, review your account security.',
  }).catch(() => console.error('Unable to enqueue session revocation notice'));
  res.json({ revoked: true });
});

router.put('/profile', authenticate, async (req: AuthedRequest, res) => {
  const parsed = z.object({
    name: z.string().trim().min(2).max(100),
    phone: z.string().trim().max(30).regex(/^[+0-9(). -]*$/, 'Invalid phone number').optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid profile payload' });
    return;
  }
  const { name, phone } = parsed.data;
  const db = getDb();
  await db.prepare('UPDATE users SET name = ?, phone = ? WHERE id = ?').run(name.trim(), (phone ?? '').trim(), req.user!.userId);
  const updated = await db
    .prepare('SELECT id, name, email, phone, role, restaurant_id, kitchen_station_id, preferences_json FROM users WHERE id = ?')
    .get(req.user!.userId) as any;
  res.json({
    user: {
      id: updated.id,
      name: updated.name,
      email: updated.email,
      phone: updated.phone || '',
      role: updated.role,
      restaurantId: updated.restaurant_id,
      kitchenStationId: updated.kitchen_station_id,
      preferences: parseUserPreferences(updated.preferences_json),
    },
  });
});

router.put('/password', authenticate, async (req: AuthedRequest, res) => {
  const parsed = z.object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: passwordSchema,
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Current password and a 12-character minimum passphrase are required' });
    return;
  }
  const db = getDb();
  const row = await db.prepare('SELECT password_hash, email FROM users WHERE id = ?').get(req.user!.userId) as
    | { password_hash: string; email: string }
    | undefined;
  if (!row || !(await verifyPassword(parsed.data.currentPassword, row.password_hash))) {
    res.status(401).json({ error: 'Current password is incorrect' });
    return;
  }
  await db.prepare(`
    UPDATE users SET password_hash = ?, password_changed_at = CURRENT_TIMESTAMP::text
    WHERE id = ?
  `).run(await hashPassword(parsed.data.newPassword), req.user!.userId);
  await revokeUserSessions(req.user!.userId, 'PASSWORD_CHANGED', req.user!.sessionId);
  await recordSecurityEvent({
    restaurantId: req.user!.restaurantId,
    userId: req.user!.userId,
    eventType: 'PASSWORD_CHANGED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
  });
  await enqueueSecurityEmail({
    dedupKey: `password-changed:${req.user!.userId}:${Math.floor(Date.now() / 900000)}`,
    restaurantId: req.user!.restaurantId,
    to: row.email,
    subject: 'Your EasyDine password changed',
    text: 'Your EasyDine password was changed. If you did not make this change, contact support immediately.',
  });
  res.json({ updated: true });
});

router.put('/preferences', authenticate, async (req: AuthedRequest, res) => {
  const parsed = z.object({
    themeMode: z.enum(['dark', 'light']).optional(),
    themeColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    language: z.enum(['en', 'gu', 'hi']).optional(),
    notifications: z.object({
      soundEnabled: z.boolean().optional(),
      orderAlerts: z.boolean().optional(),
      serviceAlerts: z.boolean().optional(),
    }).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid preferences payload' });
    return;
  }
  const db = getDb();
  const existingRow = await db.prepare('SELECT preferences_json FROM users WHERE id = ?').get(req.user!.userId) as
    | { preferences_json: string }
    | undefined;
  const current = parseUserPreferences(existingRow?.preferences_json);
  const b = parsed.data;
  const next: UserPreferences = {
    themeMode: b.themeMode === 'light' || b.themeMode === 'dark' ? b.themeMode : current.themeMode,
    themeColor:
      typeof b.themeColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(b.themeColor) ? b.themeColor : current.themeColor,
    language: b.language === 'en' || b.language === 'gu' || b.language === 'hi' ? b.language : current.language,
    notifications: {
      soundEnabled: b.notifications?.soundEnabled ?? current.notifications.soundEnabled,
      orderAlerts: b.notifications?.orderAlerts ?? current.notifications.orderAlerts,
      serviceAlerts: b.notifications?.serviceAlerts ?? current.notifications.serviceAlerts,
    },
  };
  await db.prepare('UPDATE users SET preferences_json = ? WHERE id = ?').run(JSON.stringify(next), req.user!.userId);
  res.json({ preferences: next });
});

router.get('/invitation/:token', async (req, res) => {
  const db = getDb();
  const inv = await db
    .prepare(
      `SELECT si.*, r.name as restaurant_name, r.slug as restaurant_slug, r.logo_url as restaurant_logo_url
       FROM staff_invitations si
       JOIN restaurants r ON r.id = si.restaurant_id
       WHERE si.token_hash = ? AND si.status = 'PENDING' AND si.expires_at::timestamptz > CURRENT_TIMESTAMP`
    )
    .get(sha256(req.params.token)) as any;

  if (!inv) {
    res.status(404).json({ error: 'Staff invitation not found' });
    return;
  }
  res.json({
    invitation: {
      id: inv.id,
      fullName: inv.full_name,
      email: inv.email,
      phone: inv.phone,
      role: inv.role,
      departmentName: inv.department_name,
      permissions: JSON.parse(inv.permissions_json || '[]'),
      status: inv.status,
      expiresAt: inv.expires_at,
    },
    restaurant: {
      id: inv.restaurant_id,
      name: inv.restaurant_name,
      slug: inv.restaurant_slug,
      logoUrl: inv.restaurant_logo_url,
    },
  });
});

const acceptInviteSchema = z.object({
  token: z.string().min(20).max(200),
  password: passwordSchema,
  currentPassword: z.string().min(1).max(1024).optional(),
  fullName: z.string().min(2).max(80).optional(),
  phone: z.string().max(30).optional(),
});

router.post('/accept-invitation', async (req, res) => {
  const parsed = acceptInviteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid invitation token and a 12-character minimum passphrase are required' });
    return;
  }

  const db = getDb();
  const acceptance = await withTransaction(async (txDb) => {
    const inv = await txDb
      .prepare(
      `SELECT si.*, r.is_active as restaurant_active, r.slug as restaurant_slug, r.name as restaurant_name,
              r.currency_symbol, r.primary_color, r.logo_url, r.restaurant_type, r.subscription_status,
              r.onboarding_completed, r.onboarding_step
       FROM staff_invitations si
       JOIN restaurants r ON r.id = si.restaurant_id
       WHERE si.token_hash = ? AND si.status = 'PENDING' AND si.expires_at::timestamptz > CURRENT_TIMESTAMP
       FOR UPDATE OF si`
      )
      .get(sha256(parsed.data.token)) as any;
    if (!inv || inv.restaurant_active !== 1) return undefined;
    const allowedStaffRoles: StaffRole[] = ['MANAGER', 'WAITER', 'CASHIER', 'KITCHEN_STAFF'];
    if (!allowedStaffRoles.includes(inv.role)) return undefined;

    const existingUser = await txDb
      .prepare('SELECT id, restaurant_id, password_hash, role FROM users WHERE lower(email) = lower(?) FOR UPDATE')
      .get(inv.email) as { id: string; restaurant_id: string | null; password_hash: string; role: StaffRole } | undefined;
    if (existingUser && (
      !existingUser.restaurant_id ||
      existingUser.restaurant_id !== inv.restaurant_id ||
      existingUser.role === 'SUPER_ADMIN' ||
      existingUser.role === 'OWNER' ||
      !parsed.data.currentPassword ||
      !(await verifyPassword(parsed.data.currentPassword, existingUser.password_hash))
    )) {
      return undefined;
    }

    const finalName = (parsed.data.fullName || inv.full_name).trim();
    const finalPhone = parsed.data.phone ?? inv.phone ?? '';
    const passwordHash = existingUser ? existingUser.password_hash : await hashPassword(parsed.data.password);
    const userId = existingUser?.id ?? `usr_${crypto.randomBytes(12).toString('hex')}`;

    if (existingUser) {
      await txDb
        .prepare(
          `UPDATE users SET restaurant_id = ?, name = ?, phone = ?, password_hash = ?, role = ?,
           section_id = ?, department_name = ?, permissions_json = ?, is_active = 1,
           email_verified = 1, last_login_at = CURRENT_TIMESTAMP::text
           WHERE id = ?`
        )
        .run(
          inv.restaurant_id,
          finalName,
          finalPhone,
          passwordHash,
          inv.role,
          inv.section_id ?? null,
          inv.department_name ?? '',
          inv.permissions_json ?? '[]',
          userId
        );
    } else {
      await txDb
        .prepare(
          `INSERT INTO users
             (id, restaurant_id, name, email, phone, password_hash, role, section_id, department_name,
              permissions_json, is_active, email_verified, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, CURRENT_TIMESTAMP::text)`
        )
        .run(
          userId,
          inv.restaurant_id,
          finalName,
          inv.email,
          finalPhone,
          passwordHash,
          inv.role,
          inv.section_id ?? null,
          inv.department_name ?? '',
          inv.permissions_json ?? '[]'
        );
    }

    const updatedInvitation = await txDb
      .prepare(`
        UPDATE staff_invitations SET status = 'ACCEPTED', accepted_at = CURRENT_TIMESTAMP::text
        WHERE id = ? AND status = 'PENDING' AND expires_at::timestamptz > CURRENT_TIMESTAMP
      `)
      .run(inv.id);
    if (updatedInvitation.changes !== 1) throw new Error('Invitation could not be accepted');
    return {
      inv,
      userId,
      finalName,
    };
  });

  if (!acceptance) {
    res.status(400).json({ error: 'Invitation is invalid, expired, or could not be accepted' });
    return;
  }
  const { inv, userId, finalName } = acceptance;
  const tokens = await createAuthSession({
    userId,
    email: inv.email,
    name: finalName,
    role: inv.role,
    restaurantId: inv.restaurant_id,
    kitchenStationId: null,
  }, req, res);

  await recordAuditLog({
    restaurantId: inv.restaurant_id,
    userId: userId!,
    actorEmail: inv.email,
    action: 'ACCEPT_STAFF_INVITATION',
    resource: 'USER',
    resourceId: userId!,
    details: { role: inv.role, department: inv.department_name },
    ipAddress: req.ip,
  });
  await recordSecurityEvent({
    restaurantId: inv.restaurant_id,
    userId,
    eventType: 'STAFF_INVITATION_ACCEPTED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
    details: { role: inv.role },
  });

  await withDatabaseTenant(inv.restaurant_id, () => Promise.all(['OWNER', 'MANAGER'].map((role) => dispatchNotification({
    restaurantId: inv.restaurant_id,
    type: 'STAFF_INVITATION_ACCEPTED',
    targetRole: role,
    dedupKey: inv.id + ':' + role,
    title: 'Staff invitation accepted',
    message: `${finalName} accepted the ${inv.role} invitation.`,
  }))));

  res.status(200).json({
    token: tokens.token,
    csrfToken: tokens.csrfToken,
    user: {
      id: userId,
      name: finalName,
      email: inv.email,
      role: inv.role,
      restaurantId: inv.restaurant_id,
      kitchenStationId: null,
    },
    restaurant: {
      id: inv.restaurant_id,
      slug: inv.restaurant_slug,
      name: inv.restaurant_name,
      logo_url: inv.logo_url,
      restaurant_type: inv.restaurant_type,
      currency_symbol: inv.currency_symbol,
      primary_color: inv.primary_color,
      subscription_status: inv.subscription_status,
      onboarding_completed: inv.onboarding_completed,
      onboarding_step: inv.onboarding_step,
    },
  });
});

export default router;

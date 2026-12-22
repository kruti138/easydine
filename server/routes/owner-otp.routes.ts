import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDb } from '../db/database.ts';
import { isSupportedRestaurantType, isVegetarianOnlyRestaurant } from '../lib/vegetarian.ts';
import { randomToken, sha256 } from '../lib/secure-tokens.ts';
import { hashPassword, isAcceptablePasswordLength } from '../services/password.ts';
import { completeOwnerRegistration, type PendingOwnerRegistration } from '../services/owner-registration.ts';
import { consumeOwnerOtp, issueOwnerOtp, lookupOwnerOtp, OtpError, type OtpPurpose } from '../services/owner-email-otp.ts';
import { prepareAuthSession, finishAuthSession, type AuthenticatedUser } from '../services/auth-session.ts';
import { recordSecurityEvent } from '../middleware/auth.ts';
import { timed } from '../lib/timing.ts';
import { enqueueSecurityEmail } from '../services/email.ts';
import { getSecurityConfig } from '../config/security.ts';

const router = Router();
const emailSchema = z.string().trim().max(254).email().transform(value => value.toLowerCase());
const tokenSchema = z.string().min(20).max(200);
const purposeSchema = z.enum(['REGISTER', 'LOGIN', 'MIGRATE', 'RESET']);
const registration = z.object({
  restaurantName: z.string().trim().min(2).max(80), slug: z.string().min(2).max(50).regex(/^[a-z0-9-]+$/),
  ownerName: z.string().trim().min(2).max(80), email: emailSchema,
  password: z.string().refine(isAcceptablePasswordLength), confirmPassword: z.string(),
  consent: z.literal(true), phone: z.string().trim().max(30).default(''),
  planCode: z.enum(['STARTER', 'PROFESSIONAL', 'ENTERPRISE']).default('PROFESSIONAL'),
  restaurantType: z.string().max(40), foodCategory: z.string().trim().max(60).default('Multi-Cuisine'),
  vegetarianConfirmed: z.boolean().default(false),
}).refine(data => data.password === data.confirmPassword && isSupportedRestaurantType(data.restaurantType) &&
  (!isVegetarianOnlyRestaurant(data.restaurantType) || data.vegetarianConfirmed), 'Invalid registration details');

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return local.slice(0, 1) + '***@' + domain;
}
export function otpFailure(res: Response, error: unknown): void {
  if (error instanceof OtpError) { res.status(error.status).json({ error: error.message }); return; }
  res.status(503).json({ error: 'Email verification is temporarily unavailable.' });
}
export async function sendOwnerChallenge(req: Request, res: Response, purpose: 'LOGIN' | 'MIGRATE', email: string, userId: string, credentialHash: string) {
  try {
    const result = await issueOwnerOtp({ purpose, email, userId, payload: { credentialHash }, ip: req.ip || 'unknown' });
    res.json({ emailOtpRequired: true, purpose, challengeToken: result.challengeToken, maskedEmail: maskEmail(email), resendAfter: 60 });
  } catch (error) { otpFailure(res, error); }
}
export async function registerOwner(req: Request, res: Response): Promise<void> {
  const parsed = registration.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Check your registration details, password confirmation and consent.' }); return; }
  const data = parsed.data;
  try {
    const existing = await getDb().prepare(`SELECT
      EXISTS(SELECT 1 FROM users WHERE lower(email) = lower(?)) AS email_exists,
      EXISTS(SELECT 1 FROM restaurants WHERE slug = ?) AS slug_exists,
      EXISTS(SELECT 1 FROM plans WHERE code = ? AND is_active = 1) AS plan_exists`)
      .get<{ email_exists: boolean; slug_exists: boolean; plan_exists: boolean }>(data.email, data.slug, data.planCode);
    if (!existing || existing.email_exists || existing.slug_exists || !existing.plan_exists) {
      throw new OtpError('Unable to register with these details. Check your email, restaurant URL and plan.', 409);
    }
    const { password, confirmPassword: _confirm, consent: _consent, ...fields } = data;
    const payload: PendingOwnerRegistration = { ...fields, passwordHash: await hashPassword(password) };
    const result = await issueOwnerOtp({ purpose: 'REGISTER', email: data.email, payload, ip: req.ip || 'unknown' });
    res.status(202).json({ emailOtpRequired: true, purpose: 'REGISTER', challengeToken: result.challengeToken,
      maskedEmail: maskEmail(data.email), resendAfter: 60 });
  } catch (error) { otpFailure(res, error); }
}

export async function requestPasswordOtp(req: Request, res: Response): Promise<void> {
  const parsed = emailSchema.safeParse(req.body?.email);
  let challengeToken = randomToken();
  if (parsed.success) {
    try {
      const user = await getDb().prepare(`SELECT u.id, u.email FROM users u LEFT JOIN restaurants r ON r.id = u.restaurant_id
        WHERE lower(u.email) = ? AND u.is_active = 1 AND u.email_verified = 1
          AND (u.restaurant_id IS NULL OR r.is_active = 1)`).get<{ id: string; email: string }>(parsed.data);
      if (user) challengeToken = (await issueOwnerOtp({ purpose: 'RESET', email: user.email,
        userId: user.id, ip: req.ip || 'unknown' })).challengeToken;
    } catch {
      // A generic response prevents account and provider-state enumeration.
    }
  }
  res.status(202).json({ challengeToken, purpose: 'RESET', resendAfter: 60,
    message: 'If the account exists, a verification code will be sent.' });
}

router.post('/resend', async (req, res) => {
  const parsed = z.object({ challengeToken: tokenSchema, purpose: purposeSchema }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid challenge.' }); return; }
  try {
    const row = await lookupOwnerOtp(parsed.data.challengeToken);
    if (!row || row.purpose !== parsed.data.purpose) throw new OtpError('Invalid or expired challenge.');
    if (row.purpose !== 'REGISTER') {
      const account = await getDb().prepare(`SELECT u.email FROM users u LEFT JOIN restaurants r ON r.id = u.restaurant_id
        WHERE lower(u.email) = ? AND u.is_active = 1 AND u.email_verified = 1
          AND (u.restaurant_id IS NULL OR r.is_active = 1)`).get<{ email: string }>(row.email);
      if (!account) throw new OtpError('Invalid or expired challenge.');
    }
    await issueOwnerOtp({ purpose: row.purpose, email: row.email, resendToken: parsed.data.challengeToken, ip: req.ip || 'unknown' });
    res.json(row.purpose === 'RESET'
      ? { message: 'If the account exists, a verification code will be sent.', resendAfter: 60 }
      : { sent: true, resendAfter: 60 });
  } catch (error) {
    if (parsed.data.purpose === 'RESET') {
      res.json({ message: 'If the account exists, a verification code will be sent.', resendAfter: 60 });
    } else otpFailure(res, error);
  }
});

router.post('/change-registration-email', async (req, res) => {
  const parsed = z.object({ challengeToken: tokenSchema, email: emailSchema }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid email or challenge.' }); return; }
  try {
    const old = await lookupOwnerOtp(parsed.data.challengeToken);
    if (!old || old.purpose !== 'REGISTER' || !old.payload) throw new OtpError('Invalid registration.');
    const exists = await getDb().prepare('SELECT id FROM users WHERE lower(email) = ?').get(parsed.data.email);
    if (exists) throw new OtpError('Unable to use this email address.', 409);
    const result = await issueOwnerOtp({ purpose: 'REGISTER', email: parsed.data.email,
      payload: { ...old.payload, email: parsed.data.email }, replaceToken: parsed.data.challengeToken, ip: req.ip || 'unknown' });
    res.json({ emailOtpRequired: true, purpose: 'REGISTER', challengeToken: result.challengeToken,
      maskedEmail: maskEmail(result.email), resendAfter: 60 });
  } catch (error) { otpFailure(res, error); }
});

router.post('/verify', async (req, res) => {
  const parsed = z.object({ challengeToken: tokenSchema, purpose: purposeSchema, code: z.string().regex(/^\d{6}$/) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Enter a six-digit verification code.' }); return; }
  try {
    const result = await consumeOwnerOtp(parsed.data.challengeToken, parsed.data.code, parsed.data.purpose, async (db, challenge) => {
      let userId = challenge.user_id;
      if (challenge.purpose === 'REGISTER') {
        const payload = challenge.payload as PendingOwnerRegistration;
        if (!payload || payload.email !== challenge.email) throw new OtpError('Invalid registration.');
        const created = await timed('otpRegistration', () => completeOwnerRegistration(db, payload));
        userId = created.userId;
      }
      const user = await db.prepare(`SELECT u.id, u.email, u.name, u.role, u.restaurant_id, u.kitchen_station_id, u.password_hash,
          u.is_active, u.email_verified, u.email_otp_enabled_at, r.is_active AS restaurant_active,
          m.enabled_at AS legacy_mfa
        FROM users u LEFT JOIN restaurants r ON r.id = u.restaurant_id LEFT JOIN user_mfa m ON m.user_id = u.id
        WHERE u.id = ? FOR UPDATE OF u`).get<any>(userId);
      if (!user || user.email.toLowerCase() !== challenge.email || user.is_active !== 1 || user.email_verified !== 1 ||
        (user.restaurant_id && user.restaurant_active !== 1)) throw new OtpError('Account unavailable.');
      if (challenge.purpose !== 'RESET' && user.role !== 'OWNER') throw new OtpError('Invalid account.');
      if ((challenge.purpose === 'LOGIN' || challenge.purpose === 'MIGRATE') &&
          challenge.payload?.credentialHash !== sha256(user.password_hash)) throw new OtpError('Account credentials changed. Sign in again.');
      if (challenge.purpose === 'MIGRATE' && (!user.legacy_mfa || user.email_otp_enabled_at)) throw new OtpError('Invalid migration.');
      if (challenge.purpose === 'RESET') {
        const resetToken = randomToken();
        await db.prepare(`INSERT INTO auth_one_time_tokens (id, user_id, token_hash, purpose, expires_at)
          VALUES (?, ?, ?, 'OTP_PASSWORD_RESET', CURRENT_TIMESTAMP + INTERVAL '10 minutes')`)
          .run('aot_' + randomToken(18), user.id, sha256(resetToken));
        return { resetToken };
      }
      if (!user.email_otp_enabled_at || (user.role === 'OWNER' && user.legacy_mfa)) {
        await db.prepare('UPDATE users SET email_otp_enabled_at = CURRENT_TIMESTAMP, email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP) WHERE id = ?').run(user.id);
        await db.prepare("UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'EMAIL_OTP_MIGRATION' WHERE user_id = ? AND revoked_at IS NULL").run(user.id);
        if (user.role === 'OWNER' && user.legacy_mfa) {
          await db.prepare('DELETE FROM user_mfa_recovery_codes WHERE user_id = ?').run(user.id);
          await db.prepare('DELETE FROM user_mfa WHERE user_id = ?').run(user.id);
          await db.prepare('UPDATE auth_mfa_challenges SET consumed_at = CURRENT_TIMESTAMP WHERE user_id = ? AND consumed_at IS NULL').run(user.id);
        }
      }
      await db.prepare('UPDATE users SET last_login_at = CURRENT_TIMESTAMP::text WHERE id = ?').run(user.id);
      const authenticated: AuthenticatedUser = { userId: user.id, email: user.email, name: user.name,
        role: user.role, restaurantId: user.restaurant_id, kitchenStationId: user.kitchen_station_id };
      if (challenge.purpose === 'REGISTER') {
        await recordSecurityEvent({ restaurantId: user.restaurant_id, userId: user.id, eventType: 'REGISTRATION',
          outcome: 'SUCCESS', requestId: String(res.locals.requestId || ''), ipAddress: req.ip }, db);
        await enqueueSecurityEmail({
          dedupKey: 'owner-welcome:' + user.id, restaurantId: user.restaurant_id, to: user.email,
          subject: 'Welcome to EasyDine', category: 'onboarding',
          text: 'Your EasyDine email is verified. Sign in to your owner dashboard to set up your restaurant, menu, tables and staff.',
          actionUrl: new URL('/dashboard', getSecurityConfig().appUrl).toString(),
        }, db);
      }
      await recordSecurityEvent({ restaurantId: user.restaurant_id, userId: user.id, eventType: 'LOGIN',
        outcome: 'SUCCESS', requestId: String(res.locals.requestId || ''), ipAddress: req.ip, details: { emailOtp: true } }, db);
      const restaurant = await db.prepare(`SELECT id, slug, name, currency_symbol, primary_color,
        subscription_status, onboarding_completed, onboarding_step FROM restaurants WHERE id = ?`).get(user.restaurant_id);
      return { user: authenticated, prepared: await prepareAuthSession(authenticated, req, db), restaurant };
    });
    if ('resetToken' in result) { res.json(result); return; }
    const user = result.user;
    const tokens = finishAuthSession(user, result.prepared, res);
    res.json({ ...tokens, user: { id: user.userId, name: user.name, email: user.email, role: user.role,
      restaurantId: user.restaurantId }, restaurant: result.restaurant });
  } catch (error) {
    if (parsed.data.purpose === 'RESET' && error instanceof OtpError) {
      res.status(400).json({ error: 'Invalid or expired verification code.' });
    } else otpFailure(res, error);
  }
});

export default router;

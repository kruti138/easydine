import crypto from 'node:crypto';
import { Resend } from 'resend';
import { getDb, withTransaction, type Database } from '../db/database.ts';
import { randomToken, sha256 } from '../lib/secure-tokens.ts';
import { addTime, timed } from '../lib/timing.ts';

export type OtpPurpose = 'REGISTER' | 'LOGIN' | 'MIGRATE' | 'RESET';
type OtpRow = {
  id: string; token_hash: string; email: string; user_id: string | null; purpose: OtpPurpose;
  payload: any; code_hash: string; attempts: number; consumed_at: string | null;
  expired: boolean; sent_at: string;
};

export class OtpError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
type TestDelivery = (email: string, purpose: OtpPurpose, code: string) => Promise<void>;
let testDelivery: TestDelivery | undefined;
let lastCleanup = 0;
let cleanupInFlight: Promise<void> | undefined;
export function setOwnerOtpDeliveryForTest(delivery?: TestDelivery): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('Test delivery is only available in tests');
  testDelivery = delivery;
}
async function cleanupExpiredChallenges(): Promise<void> {
  if (Date.now() - lastCleanup < 3600000) return;
  if (!cleanupInFlight) {
    cleanupInFlight = (async () => {
      const db = getDb();
      await db.prepare(`UPDATE owner_email_otp_challenges SET payload = NULL
        WHERE payload IS NOT NULL AND created_at < CURRENT_TIMESTAMP - INTERVAL '30 minutes'`).run();
      await db.prepare("DELETE FROM owner_email_otp_challenges WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '1 day'").run();
      await db.prepare("DELETE FROM owner_email_otp_sends WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '1 day'").run();
      lastCleanup = Date.now();
    })().finally(() => { cleanupInFlight = undefined; });
  }
  await cleanupInFlight;
}

function secret(): Buffer {
  const value = process.env.EMAIL_OTP_SECRET;
  if (!value || Buffer.byteLength(value) < 32) throw new OtpError('Email verification is temporarily unavailable.', 503);
  return Buffer.from(value);
}
function mac(value: string): string {
  return crypto.createHmac('sha256', secret()).update(value).digest('hex');
}
export function otpDigest(tokenHash: string, purpose: OtpPurpose, email: string, code: string): string {
  return mac(JSON.stringify(['owner-otp-v1', tokenHash, purpose, email, code]));
}
function equalDigest(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex'), right = Buffer.from(b, 'hex');
  return left.length === 32 && right.length === 32 && crypto.timingSafeEqual(left, right);
}
export function makeOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}
function emailContent(purpose: OtpPurpose, code: string) {
  const subject = purpose === 'REGISTER' ? 'Verify your EasyDine account'
    : purpose === 'RESET' ? 'Your EasyDine password reset code' : 'Your EasyDine login verification code';
  const intro = purpose === 'REGISTER' ? 'Welcome to EasyDine! Your email verification code is:'
    : purpose === 'RESET' ? 'Your password reset code is:' : 'Your EasyDine login verification code is:';
  const note = purpose === 'REGISTER' ? 'Please enter this code to verify your email address and complete your registration.'
    : 'This code can only be used once.';
  const text = 'Hello,\n\n' + intro + '\n\n' + code + '\n\nThis code is valid for 5 minutes.\n' + note +
    '\nIf you did not request this code, ignore this email.\nNever share your verification code with anyone.\n\nEasyDine\nSmart Dining, Made Simple.\nPowered by Nirvaan Tech';
  // All interpolated values are fixed strings or a server-generated six-digit code.
  const html = '<!doctype html><html><body style="font:16px/1.6 Arial,sans-serif;color:#202124;background:#fff9f3;padding:16px">' +
    '<main style="max-width:520px;margin:auto;background:white;padding:24px;border-radius:12px">' +
    '<strong style="color:#c45100">EasyDine</strong><h1 style="font-size:24px">' + subject + '</h1><p>Hello,</p><p>' + intro +
    '</p><p style="font-size:30px;font-weight:bold;letter-spacing:5px;color:#c45100">' + code +
    '</p><p>This code is valid for 5 minutes. ' + note +
    '</p><p>If you did not request this code, ignore this email. Never share your verification code with anyone.</p>' +
    '<hr><p>EasyDine<br>Smart Dining, Made Simple.<br>Powered by Nirvaan Tech</p></main></body></html>';
  return { subject, text, html };
}
async function deliver(email: string, purpose: OtpPurpose, code: string, id: string): Promise<void> {
  if (process.env.NODE_ENV === 'test') {
    if (!testDelivery) throw new Error('Test email delivery is not configured');
    return testDelivery(email, purpose, code);
  }
  const key = process.env.RESEND_API_KEY?.trim(), from = process.env.EMAIL_FROM?.trim();
  if (!key || !from) throw new Error('Email unavailable');
  const result = await timed('gateway', () => new Resend(key).emails.send({
    from, to: email, ...emailContent(purpose, code),
  }, { idempotencyKey: 'owner-otp/' + id, signal: AbortSignal.timeout(10000) }));
  if (result.error || !result.data?.id) throw new Error('Email unavailable');
}

async function lockAccount(db: Database, email: string, ip: string) {
  const account = mac('account:' + email), ipHash = mac('ip:' + ip);
  await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))').get('otp-account:' + account);
  await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))').get('otp-ip:' + ipHash);
  const counts = await db.prepare(`SELECT
    (SELECT count(*)::int FROM owner_email_otp_sends WHERE account_hash = ? AND created_at > CURRENT_TIMESTAMP - INTERVAL '1 hour') AS account_count,
    (SELECT count(*)::int FROM owner_email_otp_sends WHERE ip_hash = ? AND created_at > CURRENT_TIMESTAMP - INTERVAL '1 hour') AS ip_count,
    (SELECT EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - max(created_at))) FROM owner_email_otp_sends WHERE account_hash = ?) AS age
  `).get<{ account_count: number; ip_count: number; age: number | null }>(account, ipHash, account);
  if (!counts || counts.account_count >= 5 || counts.ip_count >= 20) throw new OtpError('Too many codes requested. Try again later.', 429);
  const cooldown = Math.min(600, 60 * 2 ** Math.max(0, counts.account_count - 2));
  if (counts.age !== null && Number(counts.age) < cooldown) throw new OtpError('Please wait before requesting another code.', 429);
  await db.prepare('INSERT INTO owner_email_otp_sends (id, account_hash, ip_hash) VALUES (?, ?, ?)')
    .run(randomToken(18), account, ipHash);
}

export async function issueOwnerOtp(input: {
  purpose: OtpPurpose; email: string; userId?: string | null; payload?: unknown; ip: string;
  resendToken?: string; replaceToken?: string;
}): Promise<{ challengeToken: string; email: string }> {
  const email = input.email.trim().toLowerCase();
  const token = input.resendToken || randomToken();
  const tokenHash = sha256(token), started = performance.now();
  let code = makeOtp();
  addTime('otpGenerate', started);
  await cleanupExpiredChallenges();
  const id = await withTransaction(async db => {
    await lockAccount(db, email, input.ip);
    if (input.resendToken) {
      const row = await db.prepare(`SELECT id, email, purpose, attempts, consumed_at, code_hash,
        created_at > CURRENT_TIMESTAMP - INTERVAL '30 minutes' AS recent
        FROM owner_email_otp_challenges WHERE token_hash = ? FOR UPDATE`).get<any>(tokenHash);
      if (!row || row.email !== email || row.purpose !== input.purpose || row.consumed_at || !row.recent || row.attempts >= 5) {
        throw new OtpError('Invalid or expired verification challenge.');
      }
      while (equalDigest(row.code_hash, otpDigest(tokenHash, input.purpose, email, code))) code = makeOtp();
      await db.prepare(`UPDATE owner_email_otp_challenges SET code_hash = ?,
        expires_at = CURRENT_TIMESTAMP + INTERVAL '5 minutes', sent_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .run(otpDigest(tokenHash, input.purpose, email, code), row.id);
      return row.id as string;
    }
    if (input.replaceToken) {
      const changed = await db.prepare(`UPDATE owner_email_otp_challenges SET consumed_at = CURRENT_TIMESTAMP, payload = NULL
        WHERE token_hash = ? AND purpose = 'REGISTER' AND consumed_at IS NULL
          AND created_at > CURRENT_TIMESTAMP - INTERVAL '30 minutes' RETURNING id`).get(sha256(input.replaceToken));
      if (!changed) throw new OtpError('Invalid or expired registration.');
    }
    await db.prepare(`UPDATE owner_email_otp_challenges SET consumed_at = CURRENT_TIMESTAMP, payload = NULL
      WHERE email = ? AND purpose = ? AND consumed_at IS NULL`).run(email, input.purpose);
    const id = 'otp_' + randomToken(18);
    await db.prepare(`INSERT INTO owner_email_otp_challenges
      (id, token_hash, email, user_id, purpose, payload, code_hash, expires_at)
      VALUES (?, ?, ?, ?, ?, ?::jsonb, ?, CURRENT_TIMESTAMP + INTERVAL '5 minutes')`)
      .run(id, tokenHash, email, input.userId ?? null, input.purpose, input.payload ? JSON.stringify(input.payload) : null,
        otpDigest(tokenHash, input.purpose, email, code));
    return id;
  });
  try { await deliver(email, input.purpose, code, id + '/' + randomToken(12)); }
  catch {
    await getDb().prepare(`UPDATE owner_email_otp_challenges SET code_hash = ''
      WHERE id = ? AND code_hash = ?`).run(id, otpDigest(tokenHash, input.purpose, email, code));
    throw new OtpError('Email delivery is temporarily unavailable. Please try again later.', 503);
  }
  return { challengeToken: token, email };
}

export async function lookupOwnerOtp(token: string): Promise<{ email: string; purpose: OtpPurpose; payload: any } | undefined> {
  return getDb().prepare(`SELECT email, purpose, payload FROM owner_email_otp_challenges
    WHERE token_hash = ? AND consumed_at IS NULL AND created_at > CURRENT_TIMESTAMP - INTERVAL '30 minutes'`)
    .get(sha256(token));
}

export async function consumeOwnerOtp<T>(
  token: string, code: string, purpose: OtpPurpose, complete: (db: Database, row: OtpRow) => Promise<T>
): Promise<T> {
  const started = performance.now();
  const result = await withTransaction(async db => {
    const row = await db.prepare(`SELECT *, expires_at <= CURRENT_TIMESTAMP AS expired
      FROM owner_email_otp_challenges WHERE token_hash = ? FOR UPDATE`).get<OtpRow>(sha256(token));
    if (!row || row.purpose !== purpose || row.consumed_at) return { error: 'Invalid verification challenge.' };
    if (row.expired) return { error: 'Verification code expired.' };
    if (row.attempts >= 5) return { error: 'Too many verification attempts.' };
    if (!equalDigest(row.code_hash, otpDigest(row.token_hash, row.purpose, row.email, code))) {
      await db.prepare('UPDATE owner_email_otp_challenges SET attempts = attempts + 1 WHERE id = ?').run(row.id);
      return { error: row.attempts >= 4 ? 'Too many verification attempts.' : 'Incorrect verification code.' };
    }
    await db.prepare('UPDATE owner_email_otp_challenges SET consumed_at = CURRENT_TIMESTAMP, payload = NULL WHERE id = ?').run(row.id);
    return { value: await complete(db, row) };
  });
  addTime('otpVerify', started);
  if ('error' in result) throw new OtpError(result.error!);
  return result.value;
}

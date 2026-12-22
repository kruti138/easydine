import crypto from 'node:crypto';

export interface SecurityConfig {
  production: boolean;
  appUrl: URL;
  allowedOrigins: string[];
  accessTokenTtlSeconds: number;
  refreshSessionTtlDays: number;
  customerSessionTtlHours: number;
  legacyQrGraceDays: number;
  trustProxyHops: number;
}

function positiveInteger(name: string, value: string | undefined, fallback: number, max: number): number {
  const parsed = value === undefined || value.trim() === '' ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return parsed;
}

function decodeKey(name: string, value: string | undefined): Buffer {
  if (!value) throw new Error(`${name} is required`);
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length !== 32 || decoded.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
    throw new Error(`${name} must be a base64-encoded 32-byte key`);
  }
  return decoded;
}

export function getSecurityConfig(): SecurityConfig {
  const production = process.env.NODE_ENV === 'production';
  const rawAppUrl = process.env.APP_URL || 'http://localhost:3000';
  let appUrl: URL;
  try {
    appUrl = new URL(rawAppUrl);
  } catch {
    throw new Error('APP_URL must be an absolute URL');
  }
  if (appUrl.protocol !== 'https:' && production) {
    throw new Error('APP_URL must use HTTPS in production');
  }
  if (production && ['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname)) {
    throw new Error('APP_URL must use the public production hostname');
  }

  const configuredOrigins = process.env.CORS_ALLOWED_ORIGINS
    ?.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const allowedOrigins = configuredOrigins?.length ? configuredOrigins : [appUrl.origin];
  for (const origin of allowedOrigins) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error('CORS_ALLOWED_ORIGINS must contain absolute origins');
    }
    if (parsed.origin !== origin || (production && (
      parsed.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    ))) {
      throw new Error('CORS_ALLOWED_ORIGINS must contain origin-only HTTPS URLs in production');
    }
  }
  if (production && !allowedOrigins.includes(appUrl.origin)) {
    throw new Error('CORS_ALLOWED_ORIGINS must include APP_URL origin');
  }

  const trustProxyHops = process.env.TRUST_PROXY_HOPS === undefined
    ? 0
    : Number(process.env.TRUST_PROXY_HOPS);
  if (!Number.isSafeInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 5) {
    throw new Error('TRUST_PROXY_HOPS must be an integer from 0 to 5');
  }

  return {
    production,
    appUrl,
    allowedOrigins,
    accessTokenTtlSeconds: positiveInteger('ACCESS_TOKEN_TTL_SECONDS', process.env.ACCESS_TOKEN_TTL_SECONDS, 900, 3600),
    refreshSessionTtlDays: positiveInteger('REFRESH_SESSION_TTL_DAYS', process.env.REFRESH_SESSION_TTL_DAYS, 7, 30),
    customerSessionTtlHours: positiveInteger('CUSTOMER_SESSION_TTL_HOURS', process.env.CUSTOMER_SESSION_TTL_HOURS, 4, 24),
    legacyQrGraceDays: positiveInteger('LEGACY_QR_GRACE_DAYS', process.env.LEGACY_QR_GRACE_DAYS, 30, 60),
    trustProxyHops,
  };
}

export function validateEnvironment(): void {
  if (!process.env.DATABASE_URL?.trim()) throw new Error('DATABASE_URL is required');
  if (!process.env.JWT_SECRET || Buffer.byteLength(process.env.JWT_SECRET, 'utf8') < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes');
  }
  if (!process.env.RLS_CONTEXT_SECRET || Buffer.byteLength(process.env.RLS_CONTEXT_SECRET, 'utf8') < 32) {
    throw new Error('RLS_CONTEXT_SECRET must contain at least 32 bytes');
  }
  if (process.env.RLS_CONTEXT_SECRET === process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET and RLS_CONTEXT_SECRET must be different secrets');
  }
  const config = getSecurityConfig();
  decodeKey('TABLE_PIN_PEPPER', process.env.TABLE_PIN_PEPPER);
  decodeKey('TOTP_ENCRYPTION_KEY', process.env.TOTP_ENCRYPTION_KEY);
  if (config.production && (!process.env.EMAIL_OTP_SECRET || Buffer.byteLength(process.env.EMAIL_OTP_SECRET) < 32 ||
      process.env.EMAIL_OTP_SECRET === process.env.JWT_SECRET || process.env.EMAIL_OTP_SECRET === process.env.RLS_CONTEXT_SECRET)) {
    throw new Error('EMAIL_OTP_SECRET must be a separate secret containing at least 32 bytes');
  }

  if (config.production) {
    const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();
    if (!migrationUrl) throw new Error('MIGRATION_DATABASE_URL is required in production');
    let appUsername: string;
    let migrationUsername: string;
    try {
      appUsername = new URL(process.env.DATABASE_URL!).username;
      migrationUsername = new URL(migrationUrl).username;
    } catch {
      throw new Error('DATABASE_URL and MIGRATION_DATABASE_URL must be valid PostgreSQL URLs');
    }
    if (!appUsername || !migrationUsername || appUsername === migrationUsername) {
      throw new Error('Application and migration connections must use separate database roles');
    }
    if (process.env.REDIS_ENABLED !== 'true') throw new Error('REDIS_ENABLED=true is required in production');
    let redisUrl: URL;
    try {
      redisUrl = new URL(process.env.REDIS_URL || '');
    } catch {
      throw new Error('REDIS_URL must be configured in production');
    }
    if (redisUrl.protocol !== 'rediss:' || !redisUrl.hostname || !redisUrl.password) {
      throw new Error('REDIS_URL must be an authenticated TLS (rediss://) URL in production');
    }
    if (!process.env.RESEND_API_KEY?.trim()) throw new Error('RESEND_API_KEY is required in production');
    if (!process.env.EMAIL_FROM?.trim()) throw new Error('EMAIL_FROM is required in production');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.EMAIL_FROM.trim())) {
      throw new Error('EMAIL_FROM must be a valid sender email address');
    }
    if (!process.env.CORS_ALLOWED_ORIGINS?.trim()) throw new Error('CORS_ALLOWED_ORIGINS is required in production');
    if (process.env.SEED_DEMO_DATA === 'true') throw new Error('SEED_DEMO_DATA cannot be enabled in production');
    const cloudinary = [
      process.env.CLOUDINARY_CLOUD_NAME?.trim(),
      process.env.CLOUDINARY_API_KEY?.trim(),
      process.env.CLOUDINARY_API_SECRET?.trim(),
    ];
    if (cloudinary.some((value) => !value || /^(your_|change[-_]?me|example)/i.test(value))) {
      throw new Error('Valid Cloudinary credentials are required in production');
    }
    if (process.env.PAYMENT_MODE !== 'disabled') {
      throw new Error('PAYMENT_MODE=disabled is required in production until live Razorpay is implemented and verified');
    }
    if (process.env.SUBSCRIPTION_PAYMENT_ENABLED === 'true') {
      throw new Error('Subscription checkout cannot be enabled while production payments are disabled');
    }
    if (
      process.env.RAZORPAY_WEBHOOK_SECRET &&
      Buffer.byteLength(process.env.RAZORPAY_WEBHOOK_SECRET, 'utf8') < 32
    ) {
      throw new Error('RAZORPAY_WEBHOOK_SECRET must contain at least 32 bytes');
    }
  }
  if (process.env.PAYMENT_MODE && !['disabled', 'test'].includes(process.env.PAYMENT_MODE)) {
    throw new Error('Only Razorpay Test Mode is permitted');
  }
  if (process.env.PAYMENT_MODE === 'test') {
    if (!process.env.RAZORPAY_KEY_ID?.trim().startsWith('rzp_test_')) {
      throw new Error('PAYMENT_MODE=test requires an rzp_test_ Razorpay key');
    }
    if (!process.env.RAZORPAY_KEY_SECRET?.trim()) {
      throw new Error('RAZORPAY_KEY_SECRET is required in Test Mode');
    }
    if (!process.env.RAZORPAY_WEBHOOK_SECRET?.trim()) {
      throw new Error('RAZORPAY_WEBHOOK_SECRET is required in Test Mode');
    }
  }

  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.includes('change-me')) {
    throw new Error('JWT_SECRET must be a unique secret, not a placeholder');
  }
  if (process.env.NODE_ENV === 'production') {
    const secret = Buffer.from(process.env.JWT_SECRET);
    if (secret.length < 32 || crypto.timingSafeEqual(secret.subarray(0, 32), Buffer.alloc(32))) {
      throw new Error('JWT_SECRET is invalid');
    }
  }
}

export function getTablePinPepper(): Buffer {
  return decodeKey('TABLE_PIN_PEPPER', process.env.TABLE_PIN_PEPPER);
}

export function getTotpEncryptionKey(): Buffer {
  return decodeKey('TOTP_ENCRYPTION_KEY', process.env.TOTP_ENCRYPTION_KEY);
}

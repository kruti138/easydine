import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateEnvironment } from '../server/config/security.ts';

function configureValidProduction(): void {
  const key = () => crypto.randomBytes(32).toString('base64');
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('APP_URL', 'https://app.example.test');
  vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://app.example.test');
  vi.stubEnv('DATABASE_URL', 'postgresql://app_role:secret@db.example.test/easydine?sslmode=require');
  vi.stubEnv('MIGRATION_DATABASE_URL', 'postgresql://migration_role:secret@db.example.test/easydine?sslmode=require');
  vi.stubEnv('JWT_SECRET', crypto.randomBytes(48).toString('base64url'));
  vi.stubEnv('RLS_CONTEXT_SECRET', crypto.randomBytes(48).toString('base64url'));
  vi.stubEnv('EMAIL_OTP_SECRET', crypto.randomBytes(48).toString('base64url'));
  vi.stubEnv('TABLE_PIN_PEPPER', key());
  vi.stubEnv('TOTP_ENCRYPTION_KEY', key());
  vi.stubEnv('REDIS_ENABLED', 'true');
  vi.stubEnv('REDIS_URL', 'rediss://default:secret@redis.example.test:6379');
  vi.stubEnv('RESEND_API_KEY', 're_test_only_placeholder');
  vi.stubEnv('EMAIL_FROM', 'noreply@example.test');
  vi.stubEnv('CLOUDINARY_CLOUD_NAME', 'easydine-test-cloud');
  vi.stubEnv('CLOUDINARY_API_KEY', 'safe-test-key');
  vi.stubEnv('CLOUDINARY_API_SECRET', 'safe-test-secret');
  vi.stubEnv('SEED_DEMO_DATA', 'false');
  vi.stubEnv('PAYMENT_MODE', 'disabled');
}

afterEach(() => vi.unstubAllEnvs());

describe('production environment readiness', () => {
  it('accepts secure required configuration with payments disabled', () => {
    configureValidProduction();
    expect(() => validateEnvironment()).not.toThrow();
  });

  it('refuses online payment mode in production', () => {
    configureValidProduction();
    vi.stubEnv('PAYMENT_MODE', 'test');
    expect(() => validateEnvironment()).toThrow(/PAYMENT_MODE=disabled is required in production/);
  });

  it('requires authenticated TLS Redis for shared production rate limits', () => {
    configureValidProduction();
    vi.stubEnv('REDIS_URL', 'redis://redis.example.test:6379');
    expect(() => validateEnvironment()).toThrow(/authenticated TLS/);
  });

  it('requires a separate email OTP secret', () => {
    configureValidProduction();
    vi.stubEnv('EMAIL_OTP_SECRET', process.env.JWT_SECRET);
    expect(() => validateEnvironment()).toThrow(/EMAIL_OTP_SECRET/);
  });

  it('rejects partial Cloudinary configuration before production startup', () => {
    configureValidProduction();
    vi.stubEnv('CLOUDINARY_API_SECRET', '');
    expect(() => validateEnvironment()).toThrow(/Valid Cloudinary credentials/);
  });

  it('requires APP_URL to be an allowed public HTTPS origin', () => {
    configureValidProduction();
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://other.example.test');
    expect(() => validateEnvironment()).toThrow(/must include APP_URL origin/);
  });
});

import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createTotpSecret,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpCode,
  secureHexEqual,
  verifyTotp,
} from '../server/lib/secure-tokens.ts';
import { hashPassword, isAcceptablePasswordLength, verifyPassword } from '../server/services/password.ts';
import { signAuthToken, verifyAuthToken, type AuthUser } from '../server/middleware/auth.ts';
import { createSecurityHeaders } from '../server/middleware/security.ts';

const user: AuthUser = {
  userId: 'usr_test',
  email: 'test@example.com',
  name: 'Test User',
  role: 'MANAGER',
  restaurantId: 'rest_test',
  kitchenStationId: null,
  sessionId: 'ses_test',
};

beforeEach(() => {
  process.env.JWT_SECRET = crypto.randomBytes(48).toString('base64url');
  process.env.TOTP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
});

describe('security primitives', () => {
  it('rejects invalid and expired access tokens', () => {
    const expired = signAuthToken(user, 0);
    expect(verifyAuthToken('not-a-jwt')).toBeNull();
    expect(verifyAuthToken(expired)).toBeNull();
  });

  it('accepts a valid signed access token and rejects invalid roles', () => {
    expect(verifyAuthToken(signAuthToken(user))?.userId).toBe(user.userId);
    const invalidRole = signAuthToken({ ...user, role: 'CUSTOMER' as AuthUser['role'] });
    expect(verifyAuthToken(invalidRole)).toBeNull();
  });

  it('verifies TOTP within its time window and rejects malformed codes', () => {
    const secret = createTotpSecret();
    const now = 1_700_000_000_000;
    const code = generateTotpCode(secret, now);
    expect(verifyTotp(secret, code, now)).toBe(true);
    expect(verifyTotp(secret, code, now + 30_000)).toBe(true);
    expect(verifyTotp(secret, '12345', now)).toBe(false);
  });

  it('authenticates encrypted TOTP secrets and detects tampering', () => {
    const encrypted = encryptTotpSecret('TOTP test secret');
    expect(decryptTotpSecret(encrypted)).toBe('TOTP test secret');
    const parts = encrypted.split('.');
    parts[3] = `${parts[3][0] === 'A' ? 'B' : 'A'}${parts[3].slice(1)}`;
    expect(() => decryptTotpSecret(parts.join('.'))).toThrow();
  });

  it('enforces password byte limits and verifies password hashes', async () => {
    expect(isAcceptablePasswordLength('short')).toBe(false);
    expect(isAcceptablePasswordLength('a'.repeat(12))).toBe(true);
    expect(isAcceptablePasswordLength('a'.repeat(1025))).toBe(false);
    const hash = await hashPassword('Correct-Horse-Battery-1!');
    expect(hash).not.toContain('Correct-Horse');
    expect(await verifyPassword('Correct-Horse-Battery-1!', hash)).toBe(true);
    expect(await verifyPassword('Wrong-password-123!', hash)).toBe(false);
  });

  it('compares valid hexadecimal signatures without accepting malformed input', () => {
    expect(secureHexEqual('aabbcc', 'AABBCC')).toBe(true);
    expect(secureHexEqual('aabbcc', 'aabbcd')).toBe(false);
    expect(secureHexEqual('not-hex', 'not-hex')).toBe(false);
  });
});

describe('security headers', () => {
  it('allows Razorpay checkout resources while keeping scripts same-origin by default', async () => {
    const app = express();
    app.use(createSecurityHeaders());
    app.get('/', (_req, res) => res.sendStatus(204));

    const response = await request(app).get('/');
    const policy = response.headers['content-security-policy'] as string;
    const directives = Object.fromEntries(policy.split(/;\s*/).map((directive) => {
      const [name, ...sources] = directive.split(' ');
      return [name, sources.join(' ')];
    }));

    expect(directives['script-src']).toBe("'self' https://checkout.razorpay.com");
    expect(directives['frame-src']).toBe("'self' https://api.razorpay.com https://checkout.razorpay.com");
    expect(directives['connect-src']).toMatch(/(?:^| )https:\/\/api\.razorpay\.com$/);
    expect(response.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
  });
});

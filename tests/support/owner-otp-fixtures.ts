import crypto from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import type { Database } from '../../server/db/database.ts';
import { runWithDatabaseTenantContext, setDatabaseAuthLookup } from '../../server/db/tenant-context.ts';
import { setOwnerOtpDeliveryForTest, type OtpPurpose } from '../../server/services/owner-email-otp.ts';

const codes = new Map<string, string>();
export function enableOwnerOtpFixtures() {
  if (process.env.NODE_ENV !== 'test') throw new Error('Test environment required');
  process.env.EMAIL_OTP_SECRET = crypto.randomBytes(48).toString('base64url');
  setOwnerOtpDeliveryForTest(async (email, purpose, code) => { codes.set(email + ':' + purpose, code); });
}
export function disableOwnerOtpFixtures() {
  setOwnerOtpDeliveryForTest();
  codes.clear();
}
export function fixtureCode(email: string, purpose: OtpPurpose): string {
  const code = codes.get(email.toLowerCase() + ':' + purpose);
  if (!code) throw new Error('No captured test OTP');
  return code;
}
// Advance the send window for synthetic workflow fixtures. OTP security limits
// are exercised independently by owner-email-otp.integration.test.ts.
export async function advanceFixtureSendWindow(db: Database) {
  await runWithDatabaseTenantContext(() => {
    setDatabaseAuthLookup(true);
    return db.prepare("UPDATE owner_email_otp_sends SET created_at = CURRENT_TIMESTAMP - INTERVAL '2 hours'").run();
  });
}
export async function verifyFixtureOtp(app: Express, challengeToken: string, email: string, purpose: OtpPurpose) {
  return request(app).post('/api/auth/owner-otp/verify')
    .send({ challengeToken, purpose, code: fixtureCode(email, purpose) }).expect(200);
}

import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addCalendarMonths,
  calculateCrossCycleConversionPaise,
  calculateProratedUpgradePaise,
  classifyPlanOption,
  computeImmediateDowngradeCreditQuote,
  computeSubscriptionState,
  generateSubscriptionInvoiceNumber,
  generateSubscriptionRequestRef,
  getConfiguredTrialDays,
  rupeesToPaise,
  signSubscriptionQuote,
  verifySubscriptionQuote,
  type SignedQuotePayload,
} from '../server/services/subscription-billing.ts';
import { classifyPlanCard } from '../src/lib/subscription-ui.ts';
import { getAdminApprovalMeta } from '../src/components/admin/AdminSubscriptionsPanel.tsx';
import { verifyRazorpaySignature } from '../server/services/subscription-lifecycle.ts';
import { validateEnvironment } from '../server/config/security.ts';

afterEach(() => vi.unstubAllEnvs());

describe('subscription calendar billing and leap years', () => {
  it('handles month-end clamping and leap years accurately', () => {
    const jan31NonLeap = new Date(Date.UTC(2025, 0, 31, 10, 0, 0));
    expect(addCalendarMonths(jan31NonLeap, 1).toISOString()).toBe('2025-02-28T10:00:00.000Z');

    const jan31Leap = new Date(Date.UTC(2024, 0, 31, 10, 0, 0));
    expect(addCalendarMonths(jan31Leap, 1).toISOString()).toBe('2024-02-29T10:00:00.000Z');

    const feb29Leap = new Date(Date.UTC(2024, 1, 29, 10, 0, 0));
    expect(addCalendarMonths(feb29Leap, 12).toISOString()).toBe('2025-02-28T10:00:00.000Z');

    const may31 = new Date(Date.UTC(2026, 4, 31, 12, 0, 0));
    expect(addCalendarMonths(may31, 1).toISOString()).toBe('2026-06-30T12:00:00.000Z');
  });

  it('uses 7 days as the default configurable trial duration', () => {
    vi.stubEnv('SUBSCRIPTION_TRIAL_DAYS', '');
    expect(getConfiguredTrialDays(undefined)).toBe(7);
    vi.stubEnv('SUBSCRIPTION_TRIAL_DAYS', '14');
    expect(getConfiguredTrialDays(7)).toBe(14);
  });
});

describe('prorated upgrade calculations in integer paise', () => {
  it('computes exact ₹250 upgrade for Starter (₹499) -> Professional (₹999) at 15/30 days', () => {
    const start = Date.UTC(2026, 0, 1);
    const end = Date.UTC(2026, 0, 31);
    const mid = Date.UTC(2026, 0, 16);
    const result = calculateProratedUpgradePaise({
      currentPricePaise: rupeesToPaise(499),
      newPricePaise: rupeesToPaise(999),
      periodStartMs: start,
      periodEndMs: end,
      nowMs: mid,
      taxRatePercent: 0,
    });
    expect(result.proratedPaise).toBe(25000);
    expect(result.totalPaise).toBe(25000);
  });

  it('never produces negative proration when remaining time is zero', () => {
    const start = Date.UTC(2026, 0, 1);
    const end = Date.UTC(2026, 0, 31);
    const result = calculateProratedUpgradePaise({
      currentPricePaise: rupeesToPaise(499),
      newPricePaise: rupeesToPaise(1499),
      periodStartMs: start,
      periodEndMs: end,
      nowMs: end + 10_000,
      taxRatePercent: 18,
    });
    expect(result.proratedPaise).toBe(0);
    expect(result.totalPaise).toBe(0);
  });
});

describe('authoritative subscription state & expiry enforcement', () => {
  it('enforces expiry immediately when expiry timestamp has passed even if DB status is ACTIVE or TRIAL', () => {
    const now = Date.UTC(2026, 5, 15, 12, 0, 0);
    const activeExpired = computeSubscriptionState(
      {
        subscription_status: 'ACTIVE',
        subscription_ends_at: new Date(now - 1000).toISOString(),
      },
      now
    );
    expect(activeExpired.status).toBe('EXPIRED');
    expect(activeExpired.isOperational).toBe(false);
    expect(activeExpired.isExpired).toBe(true);

    const trialExpired = computeSubscriptionState(
      {
        subscription_status: 'TRIAL',
        trial_ends_at: new Date(now - 5000).toISOString(),
      },
      now
    );
    expect(trialExpired.status).toBe('EXPIRED');
    expect(trialExpired.isOperational).toBe(false);
  });

  it('preserves legacy ACTIVE restaurants with missing expiry timestamp for safe reconciliation', () => {
    const legacy = computeSubscriptionState({ subscription_status: 'ACTIVE', subscription_ends_at: null });
    expect(legacy.status).toBe('ACTIVE');
    expect(legacy.isOperational).toBe(true);
    expect(legacy.missingExpiryTimestamp).toBe(true);
  });
});

describe('signed quote anti-tampering and Razorpay signature verification', () => {
  it('rejects tampered or expired pricing quotes', () => {
    vi.stubEnv('JWT_SECRET', 'a'.repeat(48));
    const payload: SignedQuotePayload = {
      restaurantId: 'rest_1',
      actionType: 'UPGRADE',
      currentPlanId: 'plan_starter',
      targetPlanId: 'plan_pro',
      billingCycle: 'MONTHLY',
      amountPaise: 25000,
      taxPaise: 0,
      totalPaise: 25000,
      effectiveAt: '2026-01-16T00:00:00.000Z',
      expiresAt: '2026-01-31T00:00:00.000Z',
      quoteExpiresAtMs: Date.now() + 60_000,
    };
    const sig = signSubscriptionQuote(payload);
    expect(verifySubscriptionQuote(payload, sig)).toBe(true);
    expect(verifySubscriptionQuote({ ...payload, totalPaise: 100 }, sig)).toBe(false);
    expect(verifySubscriptionQuote({ ...payload, quoteExpiresAtMs: Date.now() - 1000 }, sig)).toBe(false);
  });

  it('verifies Razorpay HMAC-SHA256 payment signatures securely', () => {
    const secret = 'rzp_test_secret_1234567890';
    vi.stubEnv('RAZORPAY_KEY_SECRET', secret);
    const orderId = 'order_test_123';
    const paymentId = 'pay_test_456';
    const validSig = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
    expect(verifyRazorpaySignature(orderId, paymentId, validSig)).toBe(true);
    expect(verifyRazorpaySignature(orderId, paymentId, '0'.repeat(64))).toBe(false);
  });

  it('validates Razorpay credentials when SUBSCRIPTION_PAYMENT_ENABLED=true in production', () => {
    const key = () => crypto.randomBytes(32).toString('base64');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('APP_URL', 'https://softdine.nirvaantech.in');
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://softdine.nirvaantech.in');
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
    vi.stubEnv('CLOUDINARY_CLOUD_NAME', 'softdine-test-cloud');
    vi.stubEnv('CLOUDINARY_API_KEY', 'safe-test-key');
    vi.stubEnv('CLOUDINARY_API_SECRET', 'safe-test-secret');
    vi.stubEnv('SEED_DEMO_DATA', 'false');
    vi.stubEnv('PAYMENT_MODE', 'disabled');
    vi.stubEnv('SUBSCRIPTION_PAYMENT_ENABLED', 'true');
    vi.stubEnv('RAZORPAY_KEY_ID', 'rzp_live_valid_key');
    vi.stubEnv('RAZORPAY_KEY_SECRET', 'rzp_live_valid_secret');

    expect(() => validateEnvironment()).not.toThrow();
  });

  it('generates unique request references and invoice numbers', () => {
    const reqRef = generateSubscriptionRequestRef(new Date(Date.UTC(2026, 11, 27)));
    const invRef = generateSubscriptionInvoiceNumber(new Date(Date.UTC(2026, 11, 27)));
    expect(reqRef).toMatch(/^SD-REQ-20261227-[0-9A-F]{6}$/);
    expect(invRef).toMatch(/^SD-SUB-20261227-[0-9A-F]{6}$/);
    expect(reqRef).not.toBe(generateSubscriptionRequestRef(new Date(Date.UTC(2026, 11, 27))));
  });
});

describe('billing cycle identification, cross-cycle unused credit, and plan card classification', () => {
  it('computes unused credit from actual Professional Monthly (₹999) when switching to Business Yearly (₹14,999)', () => {
    const start = Date.UTC(2026, 0, 1);
    const end = Date.UTC(2026, 0, 31);
    const mid = Date.UTC(2026, 0, 16); // 15 of 30 days remaining = 50%

    const conversion = calculateCrossCycleConversionPaise({
      currentCyclePricePaise: rupeesToPaise(999),
      targetCyclePricePaise: rupeesToPaise(14999),
      periodStartMs: start,
      periodEndMs: end,
      nowMs: mid,
      taxRatePercent: 0,
    });

    expect(conversion.standardPricePaise).toBe(1499900);
    expect(conversion.unusedCreditPaise).toBe(49950);
    expect(conversion.netAmountPaise).toBe(1449950);
    expect(conversion.totalPaise).toBe(1449950);
  });

  it('classifies all Monthly and Yearly combinations accurately for Professional Monthly active plan', () => {
    const base = {
      currentPlanId: 'plan_pro',
      currentMonthlyPrice: 999,
      currentBillingCycle: 'MONTHLY' as const,
      isTrial: false,
      isExpired: false,
    };

    // Viewing Monthly tab
    expect(classifyPlanCard({ ...base, targetPlanId: 'plan_starter', targetMonthlyPrice: 499, displayCycle: 'MONTHLY' }))
      .toMatchObject({ relation: 'DOWNGRADE', badgeLabel: 'Downgrade', buttonLabel: 'Request Downgrade', isCurrent: false });
    expect(classifyPlanCard({ ...base, targetPlanId: 'plan_pro', targetMonthlyPrice: 999, displayCycle: 'MONTHLY' }))
      .toMatchObject({ relation: 'CURRENT', badgeLabel: 'Current Plan', buttonLabel: 'Request Renewal', actionType: 'RENEWAL', isCurrent: true });
    expect(classifyPlanCard({ ...base, targetPlanId: 'plan_biz', targetMonthlyPrice: 1499, displayCycle: 'MONTHLY' }))
      .toMatchObject({ relation: 'UPGRADE', badgeLabel: 'Upgrade', buttonLabel: 'Request Upgrade', actionType: 'UPGRADE', isCurrent: false });

    // Viewing Yearly tab (Professional Yearly must NOT be marked Current Plan!)
    expect(classifyPlanCard({ ...base, targetPlanId: 'plan_starter', targetMonthlyPrice: 499, displayCycle: 'YEARLY' }))
      .toMatchObject({ relation: 'DOWNGRADE', badgeLabel: 'Downgrade', buttonLabel: 'Request Downgrade', isCurrent: false });
    expect(classifyPlanCard({ ...base, targetPlanId: 'plan_pro', targetMonthlyPrice: 999, displayCycle: 'YEARLY' }))
      .toMatchObject({ relation: 'SWITCH_BILLING', badgeLabel: 'Switch Billing', buttonLabel: 'Switch to Yearly', actionType: 'BILLING_CYCLE_CHANGE', isCurrent: false });
    expect(classifyPlanCard({ ...base, targetPlanId: 'plan_biz', targetMonthlyPrice: 1499, displayCycle: 'YEARLY' }))
      .toMatchObject({ relation: 'UPGRADE', badgeLabel: 'Upgrade', buttonLabel: 'Request Upgrade', actionType: 'UPGRADE', isCurrent: false });
  });

  it('classifies all Monthly and Yearly combinations accurately for Professional Yearly active plan', () => {
    const base = {
      currentPlanId: 'plan_pro',
      currentMonthlyPrice: 999,
      currentBillingCycle: 'YEARLY' as const,
      isTrial: false,
      isExpired: false,
    };

    expect(classifyPlanOption({ ...base, targetPlanId: 'plan_pro', targetMonthlyPrice: 999, displayCycle: 'YEARLY' }))
      .toMatchObject({ relation: 'CURRENT', actionType: 'RENEWAL', isCurrent: true });
    expect(classifyPlanOption({ ...base, targetPlanId: 'plan_pro', targetMonthlyPrice: 999, displayCycle: 'MONTHLY' }))
      .toMatchObject({ relation: 'SWITCH_BILLING', actionType: 'BILLING_CYCLE_CHANGE', isCurrent: false });
    expect(classifyPlanCard({ ...base, targetPlanId: 'plan_pro', targetMonthlyPrice: 999, displayCycle: 'MONTHLY' }))
      .toMatchObject({ badgeLabel: 'Switch Billing', buttonLabel: 'Switch to Monthly', isCurrent: false });
  });

  it('verifies all Starter, Professional, and Business monthly/yearly upgrade, downgrade, and conversion paths', () => {
    const plans = [
      { id: 'plan_starter', monthly: 499, yearly: 4999 },
      { id: 'plan_pro', monthly: 999, yearly: 9999 },
      { id: 'plan_biz', monthly: 1499, yearly: 14999 },
    ];
    for (const active of plans) {
      for (const activeCycle of ['MONTHLY', 'YEARLY'] as const) {
        for (const target of plans) {
          for (const targetCycle of ['MONTHLY', 'YEARLY'] as const) {
            const res = classifyPlanCard({
              currentPlanId: active.id,
              currentMonthlyPrice: active.monthly,
              currentBillingCycle: activeCycle,
              targetPlanId: target.id,
              targetMonthlyPrice: target.monthly,
              displayCycle: targetCycle,
              isTrial: false,
              isExpired: false,
            });
            if (active.id === target.id && activeCycle === targetCycle) {
              expect(res.isCurrent).toBe(true);
              expect(res.actionType).toBe('RENEWAL');
            } else if (active.id === target.id) {
              expect(res.isCurrent).toBe(false);
              expect(res.actionType).toBe('BILLING_CYCLE_CHANGE');
            } else if (target.monthly > active.monthly) {
              expect(res.actionType).toBe('UPGRADE');
            } else {
              expect(res.actionType).toBe('DOWNGRADE');
            }
          }
        }
      }
    }
  });

  it('returns dynamic Super Admin modal titles and confirmation button labels', () => {
    expect(getAdminApprovalMeta('DOWNGRADE', true)).toEqual({
      title: 'Schedule Subscription Change',
      buttonLabel: 'Confirm & Schedule',
    });
    expect(getAdminApprovalMeta('BILLING_CYCLE_CHANGE', true)).toEqual({
      title: 'Schedule Subscription Change',
      buttonLabel: 'Confirm & Schedule',
    });
    expect(getAdminApprovalMeta('UPGRADE', false)).toEqual({
      title: 'Approve & Upgrade Subscription',
      buttonLabel: 'Confirm & Upgrade',
    });
    expect(getAdminApprovalMeta('RENEWAL', false)).toEqual({
      title: 'Approve & Renew Subscription',
      buttonLabel: 'Confirm & Renew',
    });
    expect(getAdminApprovalMeta('TRIAL_CONVERSION', false)).toEqual({
      title: 'Approve & Activate Subscription',
      buttonLabel: 'Confirm & Activate',
    });
    expect(getAdminApprovalMeta('DOWNGRADE', false)).toEqual({
      title: 'Approve Immediate Downgrade',
      buttonLabel: 'Confirm Immediate Downgrade',
    });
  });

  it('computes immediate downgrade credit from Business Yearly (27 Dec 2026 -> 27 Dec 2027) to Starter Monthly (₹499)', () => {
    const start = new Date(Date.UTC(2026, 11, 27, 0, 0, 0));
    const end = addCalendarMonths(start, 12);
    expect(end.toISOString()).toBe('2027-12-27T00:00:00.000Z');

    const midMs = Math.floor((start.getTime() + end.getTime()) / 2);
    const immediate = computeImmediateDowngradeCreditQuote({
      eligiblePaidValuePaise: rupeesToPaise(14999),
      existingAvailableCreditPaise: 0,
      requestedStandardPaise: rupeesToPaise(499),
      periodStartMs: start.getTime(),
      periodEndMs: end.getTime(),
      activationMs: midMs,
    });

    expect(immediate.remainingUnusedValuePaise).toBeGreaterThan(700000);
    expect(immediate.creditAppliedPaise).toBe(49900);
    expect(immediate.amountPayableTodayPaise).toBe(0);
    expect(immediate.remainingCreditBalancePaise).toBe(immediate.remainingUnusedValuePaise - 49900);

    const noCredit = computeImmediateDowngradeCreditQuote({
      eligiblePaidValuePaise: 0,
      existingAvailableCreditPaise: 0,
      requestedStandardPaise: rupeesToPaise(499),
      periodStartMs: start.getTime(),
      periodEndMs: end.getTime(),
      activationMs: midMs,
    });
    expect(noCredit.creditAppliedPaise).toBe(0);
    expect(noCredit.amountPayableTodayPaise).toBe(49900);
  });
});

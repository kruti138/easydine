import crypto from 'node:crypto';

export const DEFAULT_RESTAURANT_TIMEZONE = 'Asia/Kolkata';
export const DEFAULT_TRIAL_DAYS = 7;

export type EffectiveSubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'EXPIRED' | 'SUSPENDED';
export type BillingInterval = 'MONTHLY' | 'YEARLY';
export type SubscriptionActionType =
  | 'NEW_SUBSCRIPTION'
  | 'TRIAL_CONVERSION'
  | 'RENEWAL'
  | 'UPGRADE'
  | 'DOWNGRADE'
  | 'REACTIVATION'
  | 'BILLING_CYCLE_CHANGE';

export function getConfiguredTrialDays(planTrialDays?: number | null): number {
  const envRaw = process.env.SUBSCRIPTION_TRIAL_DAYS?.trim();
  const parsed = envRaw ? Number(envRaw) : Number(planTrialDays || DEFAULT_TRIAL_DAYS);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_TRIAL_DAYS;
  return Math.min(90, Math.floor(parsed));
}

export function getSubscriptionGstRatePercent(): number {
  const raw = process.env.SUBSCRIPTION_GST_RATE?.trim();
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 50) return 0;
  return parsed;
}

export function rupeesToPaise(amountRupees: number): number {
  if (!Number.isFinite(amountRupees) || amountRupees < 0) return 0;
  return Math.round(amountRupees * 100);
}

export function paiseToRupees(paise: number): number {
  if (!Number.isFinite(paise) || paise <= 0) return 0;
  return Math.round(paise) / 100;
}

/**
 * Adds calendar months in UTC, clamping day-of-month to the last valid day
 * of the target month (handles 28/29/30/31-day months and leap years).
 */
export function addCalendarMonths(baseDate: Date, months: number): Date {
  const year = baseDate.getUTCFullYear();
  const month = baseDate.getUTCMonth();
  const day = baseDate.getUTCDate();
  const hours = baseDate.getUTCHours();
  const minutes = baseDate.getUTCMinutes();
  const seconds = baseDate.getUTCSeconds();
  const ms = baseDate.getUTCMilliseconds();

  const totalMonths = month + months;
  const targetYear = year + Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);

  return new Date(Date.UTC(targetYear, targetMonth, clampedDay, hours, minutes, seconds, ms));
}

export function billingIntervalMonths(interval: BillingInterval): number {
  return interval === 'YEARLY' ? 12 : 1;
}

export interface ProratedUpgradeInput {
  currentPricePaise: number;
  newPricePaise: number;
  periodStartMs: number;
  periodEndMs: number;
  nowMs: number;
  taxRatePercent?: number;
}

export interface ProratedUpgradeResult {
  proratedPaise: number;
  taxPaise: number;
  totalPaise: number;
  remainingMs: number;
  totalMs: number;
  remainingRatio: number;
}

export function calculateProratedUpgradePaise(input: ProratedUpgradeInput): ProratedUpgradeResult {
  const totalMs = Math.max(1, input.periodEndMs - input.periodStartMs);
  const remainingMs = Math.max(0, Math.min(totalMs, input.periodEndMs - input.nowMs));
  const remainingRatio = remainingMs / totalMs;
  const diffPaise = Math.max(0, input.newPricePaise - input.currentPricePaise);
  const proratedPaise = Math.max(0, Math.round(diffPaise * remainingRatio));
  const taxRate = input.taxRatePercent ?? getSubscriptionGstRatePercent();
  const taxPaise = Math.max(0, Math.round((proratedPaise * taxRate) / 100));
  return {
    proratedPaise,
    taxPaise,
    totalPaise: proratedPaise + taxPaise,
    remainingMs,
    totalMs,
    remainingRatio,
  };
}

export function calculateTaxAndTotalPaise(basePaise: number, taxRatePercent?: number): {
  amountPaise: number;
  taxPaise: number;
  totalPaise: number;
} {
  const amountPaise = Math.max(0, Math.round(basePaise));
  const taxRate = taxRatePercent ?? getSubscriptionGstRatePercent();
  const taxPaise = Math.max(0, Math.round((amountPaise * taxRate) / 100));
  return {
    amountPaise,
    taxPaise,
    totalPaise: amountPaise + taxPaise,
  };
}

export function calculateUnusedCreditPaise(input: {
  currentCyclePricePaise: number;
  periodStartMs: number;
  periodEndMs: number;
  nowMs: number;
}): { unusedCreditPaise: number; remainingMs: number; totalMs: number } {
  const totalMs = Math.max(1, input.periodEndMs - input.periodStartMs);
  const remainingMs = Math.max(0, Math.min(totalMs, input.periodEndMs - input.nowMs));
  const unusedCreditPaise = Math.max(0, Math.round(input.currentCyclePricePaise * (remainingMs / totalMs)));
  return { unusedCreditPaise, remainingMs, totalMs };
}

export function calculateCrossCycleConversionPaise(input: {
  currentCyclePricePaise: number;
  targetCyclePricePaise: number;
  periodStartMs: number;
  periodEndMs: number;
  nowMs: number;
  taxRatePercent?: number;
}): {
  standardPricePaise: number;
  unusedCreditPaise: number;
  netAmountPaise: number;
  taxPaise: number;
  totalPaise: number;
} {
  const { unusedCreditPaise } = calculateUnusedCreditPaise({
    currentCyclePricePaise: input.currentCyclePricePaise,
    periodStartMs: input.periodStartMs,
    periodEndMs: input.periodEndMs,
    nowMs: input.nowMs,
  });
  const netAmountPaise = Math.max(0, input.targetCyclePricePaise - unusedCreditPaise);
  const taxRate = input.taxRatePercent ?? getSubscriptionGstRatePercent();
  const taxPaise = Math.max(0, Math.round((netAmountPaise * taxRate) / 100));
  return {
    standardPricePaise: input.targetCyclePricePaise,
    unusedCreditPaise,
    netAmountPaise,
    taxPaise,
    totalPaise: netAmountPaise + taxPaise,
  };
}

export function computeImmediateDowngradeCreditQuote(input: {
  eligiblePaidValuePaise: number;
  existingAvailableCreditPaise: number;
  requestedStandardPaise: number;
  periodStartMs: number;
  periodEndMs: number;
  activationMs: number;
  discountPaise?: number;
  taxPaise?: number;
  isComplimentary?: boolean;
}) {
  const totalMs = Math.max(1, input.periodEndMs - input.periodStartMs);
  const remainingMs = Math.max(0, Math.min(totalMs, input.periodEndMs - input.activationMs));
  const elapsedMs = totalMs - remainingMs;

  const eligiblePaidValuePaise = Math.max(0, Math.round(input.eligiblePaidValuePaise));
  const consumedValuePaise = Math.max(0, Math.round(eligiblePaidValuePaise * (elapsedMs / totalMs)));
  const remainingUnusedValuePaise = Math.max(0, eligiblePaidValuePaise - consumedValuePaise);

  const existingAvailableCreditPaise = Math.max(0, Math.round(input.existingAvailableCreditPaise));
  const totalAvailableCreditPaise = existingAvailableCreditPaise + remainingUnusedValuePaise;

  const requestedStandardPaise = Math.max(0, Math.round(input.requestedStandardPaise));
  const discountPaise = Math.max(0, Math.round(input.discountPaise ?? 0));
  const taxPaise = Math.max(0, Math.round(input.taxPaise ?? 0));

  if (input.isComplimentary) {
    return {
      eligiblePaidValuePaise,
      consumedValuePaise,
      remainingUnusedValuePaise,
      existingAvailableCreditPaise,
      totalAvailableCreditPaise,
      requestedStandardPaise,
      discountPaise: 0,
      taxPaise: 0,
      creditAppliedPaise: 0,
      amountPayableTodayPaise: 0,
      remainingCreditBalancePaise: totalAvailableCreditPaise,
    };
  }

  const netBeforeCreditPaise = Math.max(0, requestedStandardPaise - discountPaise + taxPaise);
  const creditAppliedPaise = Math.min(totalAvailableCreditPaise, netBeforeCreditPaise);
  const amountPayableTodayPaise = Math.max(0, netBeforeCreditPaise - creditAppliedPaise);
  const remainingCreditBalancePaise = Math.max(0, totalAvailableCreditPaise - creditAppliedPaise);

  return {
    eligiblePaidValuePaise,
    consumedValuePaise,
    remainingUnusedValuePaise,
    existingAvailableCreditPaise,
    totalAvailableCreditPaise,
    requestedStandardPaise,
    discountPaise,
    taxPaise,
    creditAppliedPaise,
    amountPayableTodayPaise,
    remainingCreditBalancePaise,
  };
}

export type PlanCardRelation = 'CURRENT' | 'SCHEDULED' | 'SWITCH_BILLING' | 'UPGRADE' | 'DOWNGRADE' | 'SELECT';

export function classifyPlanOption(input: {
  currentPlanId: string | null;
  currentMonthlyPrice: number;
  currentBillingCycle: BillingInterval;
  targetPlanId: string;
  targetMonthlyPrice: number;
  displayCycle: BillingInterval;
  scheduledPlanId?: string | null;
  isTrial: boolean;
  isExpired: boolean;
}): { relation: PlanCardRelation; actionType: SubscriptionActionType; isCurrent: boolean; isScheduled: boolean } {
  const isCurrent = Boolean(input.currentPlanId && input.currentPlanId === input.targetPlanId && input.currentBillingCycle === input.displayCycle);
  const isScheduled = Boolean(input.scheduledPlanId && input.scheduledPlanId === input.targetPlanId);

  if (isCurrent) {
    return {
      relation: 'CURRENT',
      actionType: input.isTrial ? 'TRIAL_CONVERSION' : input.isExpired ? 'REACTIVATION' : 'RENEWAL',
      isCurrent: true,
      isScheduled,
    };
  }
  if (isScheduled) {
    return {
      relation: 'SCHEDULED',
      actionType: 'DOWNGRADE',
      isCurrent: false,
      isScheduled: true,
    };
  }
  if (input.currentPlanId && input.currentPlanId === input.targetPlanId && input.currentBillingCycle !== input.displayCycle) {
    return {
      relation: 'SWITCH_BILLING',
      actionType: input.isTrial ? 'TRIAL_CONVERSION' : input.isExpired ? 'REACTIVATION' : 'BILLING_CYCLE_CHANGE',
      isCurrent: false,
      isScheduled: false,
    };
  }
  if (input.currentPlanId) {
    if (input.targetMonthlyPrice > input.currentMonthlyPrice) {
      return {
        relation: 'UPGRADE',
        actionType: input.isTrial ? 'TRIAL_CONVERSION' : input.isExpired ? 'REACTIVATION' : 'UPGRADE',
        isCurrent: false,
        isScheduled: false,
      };
    }
    if (input.targetMonthlyPrice < input.currentMonthlyPrice) {
      return {
        relation: 'DOWNGRADE',
        actionType: 'DOWNGRADE',
        isCurrent: false,
        isScheduled: false,
      };
    }
  }
  return {
    relation: 'SELECT',
    actionType: 'NEW_SUBSCRIPTION',
    isCurrent: false,
    isScheduled: false,
  };
}

export interface SubscriptionStateInput {
  subscription_status?: string | null;
  subscription_ends_at?: string | null;
  trial_ends_at?: string | null;
  current_period_start?: string | null;
  subscription_activated_at?: string | null;
  created_at?: string | null;
}

export interface ComputedSubscriptionState {
  status: EffectiveSubscriptionStatus;
  rawStatus: string;
  isOperational: boolean;
  isExpired: boolean;
  isTrial: boolean;
  isSuspended: boolean;
  missingExpiryTimestamp: boolean;
  periodStartIso: string | null;
  expiresAtIso: string | null;
  expiresAtMs: number | null;
  remainingMs: number;
  remainingDays: number;
  totalPeriodMs: number;
  progressPercent: number;
}

export function computeSubscriptionState(
  row: SubscriptionStateInput,
  nowMs = Date.now()
): ComputedSubscriptionState {
  const rawStatus = String(row.subscription_status || 'ACTIVE').toUpperCase();
  const rawExpiry =
    rawStatus === 'TRIAL'
      ? row.trial_ends_at || row.subscription_ends_at || null
      : row.subscription_ends_at || row.trial_ends_at || null;
  const parsedExpiry = rawExpiry ? Date.parse(rawExpiry) : Number.NaN;
  const hasValidExpiry = Number.isFinite(parsedExpiry);

  const rawStart = row.current_period_start || row.subscription_activated_at || row.created_at || null;
  const parsedStart = rawStart ? Date.parse(rawStart) : Number.NaN;
  const hasValidStart = Number.isFinite(parsedStart);

  let status: EffectiveSubscriptionStatus;
  if (rawStatus === 'SUSPENDED') {
    status = 'SUSPENDED';
  } else if (rawStatus === 'EXPIRED') {
    status = 'EXPIRED';
  } else if (hasValidExpiry && parsedExpiry <= nowMs) {
    status = 'EXPIRED';
  } else if (rawStatus === 'TRIAL') {
    status = 'TRIAL';
  } else {
    status = 'ACTIVE';
  }

  const remainingMs = hasValidExpiry ? Math.max(0, parsedExpiry - nowMs) : 0;
  const remainingDays = hasValidExpiry ? Math.max(0, Math.ceil(remainingMs / 86_400_000)) : 0;
  const totalPeriodMs =
    hasValidExpiry && hasValidStart && parsedExpiry > parsedStart
      ? parsedExpiry - parsedStart
      : 30 * 86_400_000;
  const elapsedMs = hasValidExpiry ? Math.max(0, totalPeriodMs - remainingMs) : 0;
  const progressPercent = hasValidExpiry
    ? Math.max(0, Math.min(100, Math.round(((totalPeriodMs - elapsedMs) / totalPeriodMs) * 100)))
    : 100;

  return {
    status,
    rawStatus,
    isOperational: status === 'ACTIVE' || status === 'TRIAL',
    isExpired: status === 'EXPIRED',
    isTrial: status === 'TRIAL',
    isSuspended: status === 'SUSPENDED',
    missingExpiryTimestamp: !hasValidExpiry && status === 'ACTIVE',
    periodStartIso: hasValidStart ? new Date(parsedStart).toISOString() : null,
    expiresAtIso: hasValidExpiry ? new Date(parsedExpiry).toISOString() : null,
    expiresAtMs: hasValidExpiry ? parsedExpiry : null,
    remainingMs,
    remainingDays,
    totalPeriodMs,
    progressPercent,
  };
}

function getQuoteSecret(): string {
  const secret =
    process.env.SUBSCRIPTION_QUOTE_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim() ||
    process.env.RLS_CONTEXT_SECRET?.trim();
  if (!secret) {
    throw new Error('Subscription quote secret is unavailable');
  }
  return secret;
}

export interface SignedQuotePayload {
  restaurantId: string;
  actionType: SubscriptionActionType;
  currentPlanId: string | null;
  targetPlanId: string;
  billingCycle: BillingInterval;
  amountPaise: number;
  taxPaise: number;
  totalPaise: number;
  effectiveAt: string;
  expiresAt: string;
  quoteExpiresAtMs: number;
}

export function signSubscriptionQuote(payload: SignedQuotePayload): string {
  const canonical = JSON.stringify(payload);
  return crypto.createHmac('sha256', getQuoteSecret()).update(canonical, 'utf8').digest('hex');
}

export function verifySubscriptionQuote(payload: SignedQuotePayload, signature: string): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  if (Date.now() > payload.quoteExpiresAtMs) return false;
  const expected = signSubscriptionQuote(payload);
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
}

export function generateSubscriptionInvoiceNumber(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SD-SUB-${y}${m}${d}-${rand}`;
}

export function generateSubscriptionRequestRef(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SD-REQ-${y}${m}${d}-${rand}`;
}

export function formatInTimezone(isoOrDate: string | Date | null | undefined, timezone = DEFAULT_RESTAURANT_TIMEZONE): string {
  if (!isoOrDate) return '—';
  const date = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timezone || DEFAULT_RESTAURANT_TIMEZONE,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export type BillingCycle = 'MONTHLY' | 'YEARLY';
export type PlanCardActionType =
  | 'NEW_SUBSCRIPTION'
  | 'TRIAL_CONVERSION'
  | 'RENEWAL'
  | 'UPGRADE'
  | 'DOWNGRADE'
  | 'REACTIVATION'
  | 'BILLING_CYCLE_CHANGE';

export interface PlanCardClassification {
  relation: 'CURRENT' | 'SCHEDULED' | 'SWITCH_BILLING' | 'UPGRADE' | 'DOWNGRADE' | 'SELECT';
  badgeLabel: string;
  badgeTone: 'orange' | 'green' | 'neutral';
  buttonLabel: string;
  actionType: PlanCardActionType;
  isCurrent: boolean;
  isScheduled: boolean;
}

export function classifyPlanCard(params: {
  currentPlanId: string | null;
  currentMonthlyPrice: number;
  currentBillingCycle: BillingCycle;
  targetPlanId: string;
  targetMonthlyPrice: number;
  displayCycle: BillingCycle;
  scheduledPlanId?: string | null;
  isTrial: boolean;
  isExpired: boolean;
}): PlanCardClassification {
  const isCurrent = Boolean(
    params.currentPlanId &&
      params.currentPlanId === params.targetPlanId &&
      params.currentBillingCycle === params.displayCycle
  );
  const isScheduled = Boolean(params.scheduledPlanId && params.scheduledPlanId === params.targetPlanId);

  if (isCurrent) {
    return {
      relation: 'CURRENT',
      badgeLabel: 'Current Plan',
      badgeTone: 'orange',
      buttonLabel: params.isTrial ? 'Request Activation' : 'Request Renewal',
      actionType: params.isTrial ? 'TRIAL_CONVERSION' : params.isExpired ? 'REACTIVATION' : 'RENEWAL',
      isCurrent: true,
      isScheduled,
    };
  }

  if (isScheduled) {
    return {
      relation: 'SCHEDULED',
      badgeLabel: 'Scheduled Plan',
      badgeTone: 'neutral',
      buttonLabel: 'Scheduled for Next Cycle',
      actionType: 'DOWNGRADE',
      isCurrent: false,
      isScheduled: true,
    };
  }

  if (params.currentPlanId && params.currentPlanId === params.targetPlanId && params.currentBillingCycle !== params.displayCycle) {
    return {
      relation: 'SWITCH_BILLING',
      badgeLabel: 'Switch Billing',
      badgeTone: 'neutral',
      buttonLabel: params.displayCycle === 'YEARLY' ? 'Switch to Yearly' : 'Switch to Monthly',
      actionType: params.isTrial ? 'TRIAL_CONVERSION' : params.isExpired ? 'REACTIVATION' : 'BILLING_CYCLE_CHANGE',
      isCurrent: false,
      isScheduled: false,
    };
  }

  if (params.currentPlanId) {
    if (params.targetMonthlyPrice > params.currentMonthlyPrice) {
      return {
        relation: 'UPGRADE',
        badgeLabel: 'Upgrade',
        badgeTone: 'green',
        buttonLabel: params.isTrial || params.isExpired ? 'Request Plan' : 'Request Upgrade',
        actionType: params.isTrial ? 'TRIAL_CONVERSION' : params.isExpired ? 'REACTIVATION' : 'UPGRADE',
        isCurrent: false,
        isScheduled: false,
      };
    }
    if (params.targetMonthlyPrice < params.currentMonthlyPrice) {
      return {
        relation: 'DOWNGRADE',
        badgeLabel: 'Downgrade',
        badgeTone: 'neutral',
        buttonLabel: 'Request Downgrade',
        actionType: 'DOWNGRADE',
        isCurrent: false,
        isScheduled: false,
      };
    }
  }

  return {
    relation: 'SELECT',
    badgeLabel: 'Available',
    badgeTone: 'neutral',
    buttonLabel: 'Request Plan',
    actionType: 'NEW_SUBSCRIPTION',
    isCurrent: false,
    isScheduled: false,
  };
}

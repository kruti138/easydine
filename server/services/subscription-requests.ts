import crypto from 'node:crypto';
import { getDb, withTransaction } from '../db/database.ts';
import { setDatabaseSystemAccess, withDatabaseTenant } from '../db/tenant-context.ts';
import { enqueueSecurityEmail } from './email.ts';
import {
  addCalendarMonths,
  billingIntervalMonths,
  computeImmediateDowngradeCreditQuote,
  computeSubscriptionState,
  formatInTimezone,
  generateSubscriptionInvoiceNumber,
  generateSubscriptionRequestRef,
  rupeesToPaise,
  type BillingInterval,
  type SubscriptionActionType,
} from './subscription-billing.ts';
import {
  buildPlanChangeQuote,
  invalidateSubscriptionCache,
  notifySubscriptionEvent,
} from './subscription-lifecycle.ts';

const id = (prefix: string) => `${prefix}_${crypto.randomBytes(12).toString('hex')}`;

async function notifySuperAdmins(subject: string, message: string, dedupKey: string): Promise<void> {
  try {
    const db = getDb();
    const admins = (await db
      .prepare(`SELECT email FROM users WHERE role = 'SUPER_ADMIN' AND is_active = 1`)
      .all()) as Array<{ email: string }>;
    for (const admin of admins) {
      if (admin.email) {
        await enqueueSecurityEmail(
          {
            dedupKey: `${dedupKey}:${admin.email}`,
            to: admin.email,
            category: 'account',
            subject,
            text: message,
          },
          db
        );
      }
    }
  } catch {
    // Non-blocking notification.
  }
}

export async function submitSubscriptionRequest(params: {
  restaurantId: string;
  userId: string;
  targetPlanId: string;
  actionType: SubscriptionActionType;
  billingCycle?: BillingInterval;
  ownerNote?: string;
  keepTableIds?: string[];
  keepStaffIds?: string[];
  idempotencyKey: string;
}) {
  const db = getDb();
  const existingByKey = (await db
    .prepare('SELECT * FROM subscription_requests WHERE idempotency_key = ? AND restaurant_id = ?')
    .get(params.idempotencyKey, params.restaurantId)) as Record<string, any> | undefined;
  if (existingByKey) {
    return { request: existingByKey, deduplicated: true };
  }

  const quote = await buildPlanChangeQuote({
    restaurantId: params.restaurantId,
    targetPlanIdOrCode: params.targetPlanId,
    actionType: params.actionType,
    billingCycle: params.billingCycle,
  });

  const duplicateActive = (await db
    .prepare(
      `SELECT id, request_ref, status FROM subscription_requests
       WHERE restaurant_id = ? AND request_type = ? AND requested_plan_id = ?
         AND status IN ('PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT')
       LIMIT 1`
    )
    .get(params.restaurantId, params.actionType, quote.payload.targetPlanId)) as Record<string, any> | undefined;
  if (duplicateActive) {
    throw new Error(
      `An active request (${duplicateActive.request_ref}) for this plan is already ${duplicateActive.status.replace('_', ' ').toLowerCase()}.`
    );
  }

  const restaurant = (await db
    .prepare('SELECT name, subscription_status, subscription_ends_at, trial_ends_at FROM restaurants WHERE id = ?')
    .get(params.restaurantId)) as Record<string, any> | undefined;
  if (!restaurant) throw new Error('Restaurant not found');

  const computed = computeSubscriptionState(restaurant);
  const reqId = id('sreq');
  const requestRef = generateSubscriptionRequestRef();

  const created = await withTransaction(async (tx) => {
    return withDatabaseTenant(params.restaurantId, async () => {
      setDatabaseSystemAccess(true);
      const inserted = await tx
        .prepare(
          `INSERT INTO subscription_requests
           (id, request_ref, restaurant_id, owner_user_id, request_type, current_plan_id,
            requested_plan_id, current_billing_cycle, billing_cycle, current_status_snapshot, current_expiry_snapshot,
            unused_credit_paise, requested_standard_paise,
            estimated_amount_paise, estimated_tax_paise, estimated_total_paise,
            status, payment_status, owner_note, proposed_effective_at,
            keep_table_ids_json, keep_staff_ids_json, quote_signature, idempotency_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'UNPAID', ?, ?, ?, ?, ?, ?)
           RETURNING *`
        )
        .get(
          reqId,
          requestRef,
          params.restaurantId,
          params.userId,
          params.actionType,
          quote.payload.currentPlanId,
          quote.payload.targetPlanId,
          quote.summary.currentBillingCycle,
          quote.payload.billingCycle,
          computed.status,
          computed.expiresAtIso,
          quote.summary.unusedCreditPaise ?? 0,
          quote.summary.requestedStandardPaise ?? quote.payload.amountPaise,
          quote.payload.amountPaise,
          quote.payload.taxPaise,
          quote.payload.totalPaise,
          params.ownerNote?.trim() ?? '',
          quote.payload.effectiveAt,
          JSON.stringify(params.keepTableIds ?? []),
          JSON.stringify(params.keepStaffIds ?? []),
          quote.quoteSignature,
          params.idempotencyKey
        );

      await tx
        .prepare(
          `INSERT INTO subscription_request_history
           (id, request_id, restaurant_id, from_status, to_status, actor_type, actor_user_id, note)
           VALUES (?, ?, ?, '', 'PENDING', 'OWNER', ?, ?)`
        )
        .run(id('srh'), reqId, params.restaurantId, params.userId, params.ownerNote?.trim() || 'Request submitted by owner');

      return inserted;
    });
  });

  await notifySubscriptionEvent(params.restaurantId, `REQ_SUBMITTED_${reqId}`, reqId, {
    title: 'Subscription request submitted',
    message: `Your subscription request ${requestRef} for ${quote.summary.targetPlanName} has been submitted. Our team will contact you shortly.`,
  });

  await notifySuperAdmins(
    `New SoftDine subscription request ${requestRef}`,
    `Restaurant "${restaurant.name}" submitted a ${params.actionType} request (${requestRef}) for ${quote.summary.targetPlanName}.`,
    `admin-req:${reqId}`
  );

  return { request: created, quote, deduplicated: false };
}

export async function cancelOwnerSubscriptionRequest(params: {
  restaurantId: string;
  userId: string;
  requestId: string;
}) {
  const cancelled = await withTransaction(async (tx) => {
    return withDatabaseTenant(params.restaurantId, async () => {
      setDatabaseSystemAccess(true);
      const existing = (await tx
        .prepare('SELECT * FROM subscription_requests WHERE id = ? AND restaurant_id = ? FOR UPDATE')
        .get(params.requestId, params.restaurantId)) as Record<string, any> | undefined;
      if (!existing) throw new Error('Subscription request not found');
      if (!['PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT'].includes(existing.status)) {
        throw new Error('Only pending or awaiting-payment requests can be cancelled.');
      }
      const updated = await tx
        .prepare(
          `UPDATE subscription_requests
           SET status = 'CANCELLED', cancelled_at = CURRENT_TIMESTAMP::text, updated_at = CURRENT_TIMESTAMP::text
           WHERE id = ? RETURNING *`
        )
        .get(params.requestId);

      await tx
        .prepare(
          `INSERT INTO subscription_request_history
           (id, request_id, restaurant_id, from_status, to_status, actor_type, actor_user_id, note)
           VALUES (?, ?, ?, ?, 'CANCELLED', 'OWNER', ?, 'Cancelled by restaurant owner')`
        )
        .run(id('srh'), params.requestId, params.restaurantId, existing.status, params.userId);
      return updated;
    });
  });
  return cancelled;
}

export async function getAdminSubscriptionDashboard(filters: {
  status?: string;
  planId?: string;
  expiringWithinDays?: number | null;
  search?: string;
}) {
  const db = getDb();
  const [restaurants, requests, scheduledChanges, recentTransactions, recentAuditLogs, plans, revenueRow] =
    await Promise.all([
      db
        .prepare(
          `SELECT r.id, r.name, r.slug, r.email, r.phone, r.is_active, r.timezone, r.subscription_plan_id,
                  r.subscription_status, r.billing_cycle, r.trial_ends_at, r.subscription_ends_at,
                  r.subscription_activated_at, r.current_period_start, r.scheduled_plan_id,
                  r.scheduled_change_at, r.created_at,
                  p.name AS plan_name, p.code AS plan_code, p.monthly_price, p.annual_price,
                  p.max_tables, p.max_menu_items, p.max_staff, p.games_enabled, p.analytics_enabled, p.inventory_enabled
           FROM restaurants r
           LEFT JOIN plans p ON p.id = r.subscription_plan_id
           ORDER BY r.created_at DESC`
        )
        .all() as Promise<Array<Record<string, any>>>,
      db
        .prepare(
          `SELECT sr.*, r.name AS restaurant_name, r.slug AS restaurant_slug, r.email AS restaurant_email, r.phone AS restaurant_phone,
                  r.billing_cycle AS live_billing_cycle, r.subscription_ends_at AS live_expires_at, r.subscription_status AS live_status,
                  u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone,
                  cp.name AS current_plan_name, cp.monthly_price AS current_monthly_price, cp.annual_price AS current_annual_price,
                  rp.name AS requested_plan_name, rp.monthly_price AS requested_monthly_price, rp.annual_price AS requested_annual_price
           FROM subscription_requests sr
           JOIN restaurants r ON r.id = sr.restaurant_id
           LEFT JOIN users u ON u.id = sr.owner_user_id
           LEFT JOIN plans cp ON cp.id = sr.current_plan_id
           JOIN plans rp ON rp.id = sr.requested_plan_id
           ORDER BY sr.created_at DESC LIMIT 200`
        )
        .all() as Promise<Array<Record<string, any>>>,
      db
        .prepare(
          `SELECT sc.*, r.name AS restaurant_name, cp.name AS current_plan_name, tp.name AS target_plan_name
           FROM scheduled_plan_changes sc
           JOIN restaurants r ON r.id = sc.restaurant_id
           JOIN plans cp ON cp.id = sc.current_plan_id
           JOIN plans tp ON tp.id = sc.target_plan_id
           WHERE sc.status = 'SCHEDULED'
           ORDER BY sc.effective_at ASC`
        )
        .all(),
      db
        .prepare(
          `SELECT st.*, r.name AS restaurant_name, p.name AS plan_name
           FROM subscription_transactions st
           JOIN restaurants r ON r.id = st.restaurant_id
           JOIN plans p ON p.id = st.plan_id
           ORDER BY st.created_at DESC LIMIT 100`
        )
        .all(),
      db
        .prepare(
          `SELECT sal.*, r.name AS restaurant_name
           FROM subscription_audit_logs sal
           JOIN restaurants r ON r.id = sal.restaurant_id
           ORDER BY sal.created_at DESC LIMIT 100`
        )
        .all(),
      db.prepare('SELECT * FROM plans WHERE is_active = 1 ORDER BY display_order ASC, monthly_price ASC').all(),
      db
        .prepare(
          `SELECT COALESCE(SUM(total_paise), 0)::bigint AS total_paise
           FROM subscription_transactions
           WHERE payment_status = 'PAID' AND is_complimentary = 0`
        )
        .get() as Promise<{ total_paise: number }>,
    ]);

  const enrichedRestaurants: Array<Record<string, any>> = restaurants.map((r): Record<string, any> => {
    const computed = computeSubscriptionState(r);
    const effectiveStatus = Number(r.is_active) === 0 ? 'SUSPENDED' : computed.status;
    const pendingRequestCount = requests.filter(
      (req) => req.restaurant_id === r.id && ['PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT'].includes(req.status)
    ).length;
    return {
      ...r,
      effectiveStatus,
      remainingDays: computed.remainingDays,
      expiresAtIso: computed.expiresAtIso,
      missingExpiryTimestamp: computed.missingExpiryTimestamp,
      pendingRequestCount,
    };
  });

  const search = filters.search?.trim().toLowerCase() || '';
  const statusFilter = filters.status?.toUpperCase() || '';
  const planFilter = filters.planId || '';
  const filteredRestaurants = enrichedRestaurants.filter((r) => {
    if (statusFilter && r.effectiveStatus !== statusFilter) return false;
    if (planFilter && r.subscription_plan_id !== planFilter) return false;
    if (filters.expiringWithinDays !== null && filters.expiringWithinDays !== undefined && Number.isFinite(filters.expiringWithinDays)) {
      if (!['ACTIVE', 'TRIAL'].includes(r.effectiveStatus) || r.remainingDays > filters.expiringWithinDays) return false;
    }
    if (search && !`${r.name} ${r.slug} ${r.email}`.toLowerCase().includes(search)) return false;
    return true;
  });

  const metrics = {
    totalRequests: requests.length,
    pendingRequests: requests.filter((r) => ['PENDING', 'UNDER_REVIEW'].includes(r.status)).length,
    awaitingPayment: requests.filter((r) => r.status === 'AWAITING_PAYMENT').length,
    activePaid: enrichedRestaurants.filter((r) => r.effectiveStatus === 'ACTIVE').length,
    activeTrials: enrichedRestaurants.filter((r) => r.effectiveStatus === 'TRIAL').length,
    expiringSoon: enrichedRestaurants.filter((r) => ['ACTIVE', 'TRIAL'].includes(r.effectiveStatus) && r.remainingDays <= 7).length,
    expiredCount: enrichedRestaurants.filter((r) => r.effectiveStatus === 'EXPIRED').length,
    scheduledChangesCount: scheduledChanges.length,
    collectedRevenueRupees: Number(revenueRow?.total_paise ?? 0) / 100,
  };

  return {
    metrics,
    subscriptions: filteredRestaurants,
    requests,
    scheduledChanges,
    recentTransactions,
    recentAuditLogs,
    plans,
  };
}

export async function updateAdminRequestStatus(params: {
  adminUserId: string;
  adminEmail: string;
  requestId: string;
  nextStatus: 'UNDER_REVIEW' | 'AWAITING_PAYMENT' | 'REJECTED' | 'CANCELLED';
  adminResponse?: string;
  internalNotes?: string;
  rejectionReason?: string;
  approvedAmountPaise?: number;
}) {
  if (['REJECTED', 'CANCELLED'].includes(params.nextStatus) && (!params.rejectionReason || params.rejectionReason.trim().length < 3)) {
    throw new Error('A reason is required when rejecting or cancelling a request.');
  }

  const updated = await withTransaction(async (tx) => {
    const reqRow = (await tx
      .prepare('SELECT * FROM subscription_requests WHERE id = ? FOR UPDATE')
      .get(params.requestId)) as Record<string, any> | undefined;
    if (!reqRow) throw new Error('Subscription request not found');
    if (['COMPLETED', 'REJECTED', 'CANCELLED'].includes(reqRow.status)) {
      throw new Error(`Request is already ${reqRow.status.toLowerCase()}.`);
    }

    return withDatabaseTenant(reqRow.restaurant_id, async () => {
      setDatabaseSystemAccess(true);
      const saved = await tx
        .prepare(
          `UPDATE subscription_requests
           SET status = ?,
               admin_response = COALESCE(NULLIF(?, ''), admin_response),
               internal_notes = COALESCE(NULLIF(?, ''), internal_notes),
               rejection_reason = COALESCE(NULLIF(?, ''), rejection_reason),
               approved_amount_paise = COALESCE(?, approved_amount_paise),
               reviewed_by_user_id = ?,
               reviewed_at = CURRENT_TIMESTAMP::text,
               updated_at = CURRENT_TIMESTAMP::text
           WHERE id = ? RETURNING *`
        )
        .get(
          params.nextStatus,
          params.adminResponse ?? '',
          params.internalNotes ?? '',
          params.rejectionReason ?? '',
          params.approvedAmountPaise ?? null,
          params.adminUserId,
          params.requestId
        );

      await tx
        .prepare(
          `INSERT INTO subscription_request_history
           (id, request_id, restaurant_id, from_status, to_status, actor_type, actor_user_id, actor_email, note)
           VALUES (?, ?, ?, ?, ?, 'ADMIN', ?, ?, ?)`
        )
        .run(
          id('srh'),
          params.requestId,
          reqRow.restaurant_id,
          reqRow.status,
          params.nextStatus,
          params.adminUserId,
          params.adminEmail,
          params.rejectionReason || params.adminResponse || `Marked ${params.nextStatus}`
        );

      await tx
        .prepare(
          `INSERT INTO subscription_audit_logs
           (id, restaurant_id, request_id, request_ref, admin_user_id, admin_email, action, previous_values_json, new_values_json, reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id('sal'),
          reqRow.restaurant_id,
          params.requestId,
          reqRow.request_ref,
          params.adminUserId,
          params.adminEmail,
          `REQUEST_${params.nextStatus}`,
          JSON.stringify({ status: reqRow.status }),
          JSON.stringify({ status: params.nextStatus }),
          params.rejectionReason || params.adminResponse || `Request marked ${params.nextStatus}`
        );

      return saved as Record<string, any>;
    });
  });

  const labelMap: Record<string, string> = {
    UNDER_REVIEW: 'Your subscription request is now under review.',
    AWAITING_PAYMENT: 'Payment is requested for your subscription request. Our team will share payment instructions.',
    REJECTED: `Your subscription request (${updated.request_ref}) was declined. Reason: ${params.rejectionReason}`,
    CANCELLED: `Your subscription request (${updated.request_ref}) was cancelled. Reason: ${params.rejectionReason}`,
  };
  await notifySubscriptionEvent(updated.restaurant_id, `REQ_${params.nextStatus}_${updated.id}`, updated.id, {
    title: `Subscription request ${updated.request_ref} updated`,
    message: labelMap[params.nextStatus] || `Request status updated to ${params.nextStatus}.`,
  });

  return updated;
}

export async function recordAdminManualPayment(params: {
  adminUserId: string;
  adminEmail: string;
  requestId?: string | null;
  restaurantId: string;
  planId?: string;
  amountPaise: number;
  paymentMethod: 'UPI' | 'BANK_TRANSFER' | 'CASH' | 'CHEQUE' | 'OTHER';
  transactionReference: string;
  paymentDate?: string;
  verifyImmediately?: boolean;
  internalNotes?: string;
  paymentProofUrl?: string;
}) {
  if (!Number.isSafeInteger(params.amountPaise) || params.amountPaise <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }
  const ref = params.transactionReference.trim();
  if (!ref && ['UPI', 'BANK_TRANSFER', 'CHEQUE'].includes(params.paymentMethod)) {
    throw new Error('Transaction reference / UTR is required for UPI, bank transfer, or cheque.');
  }

  const db = getDb();
  if (ref) {
    const dupRef = await db
      .prepare('SELECT id FROM subscription_transactions WHERE transaction_reference = ? LIMIT 1')
      .get(ref);
    if (dupRef) throw new Error(`Transaction reference "${ref}" has already been recorded.`);
  }

  const verified = Boolean(params.verifyImmediately);
  const nowIso = new Date().toISOString();
  const txId = id('stx');
  const invoiceNumber = verified ? generateSubscriptionInvoiceNumber() : null;

  const saved = await withTransaction(async (tx) => {
    return withDatabaseTenant(params.restaurantId, async () => {
      setDatabaseSystemAccess(true);
      let resolvedPlanId = params.planId;
      let paymentType = 'MANUAL_ACTIVATION';
      let billingCycle = 'MONTHLY';
      let requestRef = '';

      if (params.requestId) {
        const reqRow = (await tx
          .prepare('SELECT * FROM subscription_requests WHERE id = ? AND restaurant_id = ? FOR UPDATE')
          .get(params.requestId, params.restaurantId)) as Record<string, any> | undefined;
        if (!reqRow) throw new Error('Subscription request not found for this restaurant.');
        resolvedPlanId = resolvedPlanId || reqRow.requested_plan_id;
        paymentType = reqRow.request_type;
        billingCycle = reqRow.billing_cycle;
        requestRef = reqRow.request_ref;

        await tx
          .prepare(
            `UPDATE subscription_requests
             SET payment_status = ?,
                 final_amount_paise = ?,
                 updated_at = CURRENT_TIMESTAMP::text
             WHERE id = ?`
          )
          .run(verified ? 'VERIFIED' : 'RECORDED_UNVERIFIED', params.amountPaise, params.requestId);
      }

      if (!resolvedPlanId) {
        const rest = (await tx.prepare('SELECT subscription_plan_id FROM restaurants WHERE id = ?').get(params.restaurantId)) as any;
        resolvedPlanId = rest?.subscription_plan_id;
      }
      if (!resolvedPlanId) throw new Error('Plan ID is required to record payment.');

      const inserted = await tx
        .prepare(
          `INSERT INTO subscription_transactions
           (id, restaurant_id, request_id, plan_id, payment_type, billing_cycle,
            amount_paise, tax_paise, total_paise, currency, payment_method, payment_status,
            transaction_reference, payment_date, payment_verification_status, internal_notes,
            payment_proof_url, invoice_number, created_by_user_id, verified_by_user_id, verified_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          txId,
          params.restaurantId,
          params.requestId ?? null,
          resolvedPlanId,
          paymentType,
          billingCycle,
          params.amountPaise,
          params.amountPaise,
          params.paymentMethod,
          verified ? 'PAID' : 'PENDING',
          ref,
          params.paymentDate || nowIso,
          verified ? 'VERIFIED' : 'UNVERIFIED',
          params.internalNotes?.trim() ?? '',
          params.paymentProofUrl?.trim() ?? '',
          invoiceNumber,
          params.adminUserId,
          verified ? params.adminUserId : null,
          verified ? nowIso : null
        );

      await tx
        .prepare(
          `INSERT INTO subscription_audit_logs
           (id, restaurant_id, request_id, request_ref, admin_user_id, admin_email, action, payment_reference, previous_values_json, new_values_json, reason)
           VALUES (?, ?, ?, ?, ?, ?, 'RECORD_MANUAL_PAYMENT', ?, '{}', ?, ?)`
        )
        .run(
          id('sal'),
          params.restaurantId,
          params.requestId ?? null,
          requestRef,
          params.adminUserId,
          params.adminEmail,
          ref || txId,
          JSON.stringify({ amountPaise: params.amountPaise, method: params.paymentMethod, verified, invoiceNumber }),
          params.internalNotes?.trim() || 'Offline payment recorded by Super Admin'
        );

      return inserted;
    });
  });

  if (verified) {
    await notifySubscriptionEvent(params.restaurantId, `PAY_VERIFIED_${txId}`, txId, {
      title: 'Subscription payment verified',
      message: `Your offline payment of ₹${(params.amountPaise / 100).toFixed(2)} (${params.paymentMethod}) has been verified${invoiceNumber ? ` (Invoice ${invoiceNumber})` : ''}.`,
    });
  }

  return { transactionId: txId, invoiceNumber, verified, saved };
}

export async function approveAndActivateSubscriptionRequest(params: {
  adminUserId: string;
  adminEmail: string;
  requestId: string;
  planId?: string;
  billingCycle?: BillingInterval;
  months?: number;
  activationDate?: string;
  expiryDate?: string;
  finalAmountPaise?: number;
  discountPaise?: number;
  taxPaise?: number;
  isComplimentary?: boolean;
  scheduleAtPeriodEnd?: boolean;
  reason: string;
  adminResponse?: string;
  internalNotes?: string;
}) {
  if (!params.reason || params.reason.trim().length < 3) {
    throw new Error('An explicit administrative reason is required.');
  }

  const result: any = await withTransaction(async (tx) => {
    const reqRow = (await tx
      .prepare('SELECT * FROM subscription_requests WHERE id = ? FOR UPDATE')
      .get(params.requestId)) as Record<string, any> | undefined;
    if (!reqRow) throw new Error('Subscription request not found');
    if (['COMPLETED', 'APPROVED', 'SCHEDULED'].includes(reqRow.status)) {
      return { alreadyApproved: true, restaurantId: reqRow.restaurant_id, request: reqRow };
    }
    if (['REJECTED', 'CANCELLED'].includes(reqRow.status)) {
      throw new Error(`Cannot approve a ${reqRow.status.toLowerCase()} request.`);
    }

    return withDatabaseTenant(reqRow.restaurant_id, async () => {
      setDatabaseSystemAccess(true);
      const restaurant = (await tx
        .prepare('SELECT * FROM restaurants WHERE id = ? FOR UPDATE')
        .get(reqRow.restaurant_id)) as Record<string, any> | undefined;
      if (!restaurant) throw new Error('Restaurant not found');

      const targetPlanId = params.planId || reqRow.requested_plan_id;
      const plan = (await tx.prepare('SELECT * FROM plans WHERE id = ?').get(targetPlanId)) as Record<string, any> | undefined;
      if (!plan) throw new Error('Selected plan not found');

      const billingCycle: BillingInterval = params.billingCycle || (reqRow.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY');
      const months = params.months && params.months > 0 ? Math.min(36, Math.floor(params.months)) : billingIntervalMonths(billingCycle);
      const computed = computeSubscriptionState(restaurant);
      const now = new Date();
      const activationDateObj =
        params.activationDate && !Number.isNaN(Date.parse(params.activationDate))
          ? new Date(params.activationDate)
          : now;
      const activationIso = activationDateObj.toISOString();

      // Schedule downgrade / future billing cycle change at period end instead of immediate removal of paid features
      if (params.scheduleAtPeriodEnd || (reqRow.request_type === 'DOWNGRADE' && params.scheduleAtPeriodEnd !== false && computed.isOperational && !computed.isTrial)) {
        if (!computed.expiresAtIso) {
          throw new Error('Cannot schedule change at period end without an active expiry timestamp.');
        }
        const effectiveAt = computed.expiresAtIso;
        const standardNextPaise = rupeesToPaise(billingCycle === 'YEARLY' ? Number(plan.annual_price) : Number(plan.monthly_price));
        const discountPaise = params.discountPaise ?? 0;
        const taxPaise = params.taxPaise ?? 0;
        const nextBillingAmountPaise = Math.max(0, standardNextPaise - discountPaise + taxPaise);

        await tx
          .prepare(`UPDATE scheduled_plan_changes SET status = 'CANCELLED', cancelled_at = ? WHERE restaurant_id = ? AND status = 'SCHEDULED'`)
          .run(now.toISOString(), reqRow.restaurant_id);
        await tx
          .prepare(
            `INSERT INTO scheduled_plan_changes
             (id, restaurant_id, current_plan_id, target_plan_id, change_type, status, effective_at,
              keep_table_ids_json, keep_staff_ids_json, reason, created_by_user_id)
             VALUES (?, ?, ?, ?, ?, 'SCHEDULED', ?, ?, ?, ?, ?)`
          )
          .run(
            id('sch'),
            reqRow.restaurant_id,
            restaurant.subscription_plan_id || reqRow.current_plan_id,
            targetPlanId,
            reqRow.request_type === 'DOWNGRADE' ? 'DOWNGRADE' : 'PLAN_CHANGE',
            effectiveAt,
            reqRow.keep_table_ids_json || '[]',
            reqRow.keep_staff_ids_json || '[]',
            params.reason.trim(),
            params.adminUserId
          );
        await tx
          .prepare(`UPDATE restaurants SET scheduled_plan_id = ?, scheduled_change_at = ?, scheduled_change_reason = ? WHERE id = ?`)
          .run(targetPlanId, effectiveAt, params.reason.trim(), reqRow.restaurant_id);
        const updatedReq = (await tx
          .prepare(
            `UPDATE subscription_requests
             SET status = 'SCHEDULED',
                 requested_plan_id = ?,
                 billing_cycle = ?,
                 requested_standard_paise = ?,
                 approved_amount_paise = ?,
                 discount_paise = ?,
                 tax_paise = ?,
                 final_amount_paise = ?,
                 confirmed_effective_at = ?,
                 admin_response = ?,
                 internal_notes = ?,
                 approved_by_user_id = ?,
                 approved_at = CURRENT_TIMESTAMP::text,
                 updated_at = CURRENT_TIMESTAMP::text
             WHERE id = ? RETURNING *`
          )
          .get(
            targetPlanId,
            billingCycle,
            standardNextPaise,
            nextBillingAmountPaise,
            discountPaise,
            taxPaise,
            nextBillingAmountPaise,
            effectiveAt,
            params.adminResponse ?? '',
            params.internalNotes ?? '',
            params.adminUserId,
            params.requestId
          )) as Record<string, any>;

        await tx
          .prepare(
            `INSERT INTO subscription_request_history
             (id, request_id, restaurant_id, from_status, to_status, actor_type, actor_user_id, actor_email, note)
             VALUES (?, ?, ?, ?, 'SCHEDULED', 'ADMIN', ?, ?, ?)`
          )
          .run(id('srh'), params.requestId, reqRow.restaurant_id, reqRow.status, params.adminUserId, params.adminEmail, params.reason.trim());

        await tx
          .prepare(
            `INSERT INTO subscription_audit_logs
             (id, restaurant_id, request_id, request_ref, admin_user_id, admin_email, action, previous_values_json, new_values_json, reason)
             VALUES (?, ?, ?, ?, ?, ?, 'SCHEDULE_DOWNGRADE', ?, ?, ?)`
          )
          .run(
            id('sal'),
            reqRow.restaurant_id,
            params.requestId,
            reqRow.request_ref,
            params.adminUserId,
            params.adminEmail,
            JSON.stringify({ planId: restaurant.subscription_plan_id, status: restaurant.subscription_status }),
            JSON.stringify({ scheduledPlanId: targetPlanId, effectiveAt }),
            params.reason.trim()
          );

        return { alreadyApproved: false, scheduled: true, restaurantId: reqRow.restaurant_id, request: updatedReq, effectiveAt };
      }

      // Immediate activation / renewal / upgrade / trial conversion / reactivation / complimentary
      let newPeriodStart = activationIso;
      let newExpiresAt: string;

      const currentBillingCycle = restaurant.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY';
      if (params.expiryDate && !Number.isNaN(Date.parse(params.expiryDate))) {
        newExpiresAt = new Date(params.expiryDate).toISOString();
      } else if (
        reqRow.request_type === 'UPGRADE' &&
        billingCycle === currentBillingCycle &&
        computed.isOperational &&
        !computed.isTrial &&
        computed.expiresAtIso
      ) {
        // Same-interval upgrades preserve original expiry date by default
        newPeriodStart = computed.periodStartIso || activationIso;
        newExpiresAt = computed.expiresAtIso;
      } else if (
        reqRow.request_type === 'RENEWAL' &&
        billingCycle === currentBillingCycle &&
        computed.status === 'ACTIVE' &&
        computed.expiresAtMs &&
        computed.expiresAtMs > activationDateObj.getTime()
      ) {
        // Early renewal preserves remaining validity
        newPeriodStart = computed.periodStartIso || activationIso;
        newExpiresAt = addCalendarMonths(new Date(computed.expiresAtMs), months).toISOString();
      } else {
        // Cross-cycle upgrade, billing cycle conversion, late renewal, or trial conversion starts new cycle
        newExpiresAt = addCalendarMonths(activationDateObj, months).toISOString();
      }

      const isComplimentary = Boolean(params.isComplimentary);
      const quoteSnapshot = await calculateAdminApprovalQuote({
        requestId: params.requestId,
        planId: targetPlanId,
        billingCycle,
        months,
        activationDate: activationIso,
        discountPaise: params.discountPaise,
        taxPaise: params.taxPaise,
        isComplimentary,
        scheduleAtPeriodEnd: false,
      });

      const discountPaise = quoteSnapshot.discountPaise;
      const taxPaise = quoteSnapshot.taxPaise;
      const basePaise = params.finalAmountPaise ?? quoteSnapshot.requestedStandardPaise;
      const finalPaise = isComplimentary
        ? 0
        : params.finalAmountPaise !== undefined
          ? Math.max(0, params.finalAmountPaise - discountPaise + taxPaise)
          : quoteSnapshot.amountPayableTodayPaise;

      // For immediate downgrade, supersede old active period and apply/store credit balance idempotently
      if (reqRow.request_type === 'DOWNGRADE') {
        await tx
          .prepare(
            `UPDATE subscription_periods SET status = 'SUPERSEDED', ends_at = ?
             WHERE restaurant_id = ? AND status = 'ACTIVE'`
          )
          .run(activationIso, reqRow.restaurant_id);

        if (quoteSnapshot.remainingUnusedValuePaise > 0) {
          await tx
            .prepare(
              `INSERT INTO subscription_credit_transactions
               (id, restaurant_id, request_id, tx_type, amount_paise, balance_after_paise, description, created_by_user_id)
               VALUES (?, ?, ?, 'CREDIT_EARNED', ?, ?, ?, ?)
               ON CONFLICT (request_id, tx_type) WHERE request_id IS NOT NULL DO NOTHING`
            )
            .run(
              id('sct'),
              reqRow.restaurant_id,
              params.requestId,
              quoteSnapshot.remainingUnusedValuePaise,
              quoteSnapshot.existingAvailableCreditPaise + quoteSnapshot.remainingUnusedValuePaise,
              `Unused credit from ${reqRow.request_ref}`,
              params.adminUserId
            );
        }
        if (quoteSnapshot.creditAppliedPaise > 0) {
          await tx
            .prepare(
              `INSERT INTO subscription_credit_transactions
               (id, restaurant_id, request_id, tx_type, amount_paise, balance_after_paise, description, created_by_user_id)
               VALUES (?, ?, ?, 'CREDIT_APPLIED', ?, ?, ?, ?)
               ON CONFLICT (request_id, tx_type) WHERE request_id IS NOT NULL DO NOTHING`
            )
            .run(
              id('sct'),
              reqRow.restaurant_id,
              params.requestId,
              quoteSnapshot.creditAppliedPaise,
              quoteSnapshot.remainingCreditBalancePaise,
              `Credit applied toward ${plan.name} (${billingCycle})`,
              params.adminUserId
            );
        }
      }

      await tx
        .prepare(
          `UPDATE restaurants
           SET subscription_plan_id = ?,
               subscription_status = 'ACTIVE',
               billing_cycle = ?,
               is_active = 1,
               subscription_activated_at = COALESCE(subscription_activated_at, ?),
               current_period_start = ?,
               subscription_ends_at = ?,
               subscription_credit_paise = ?,
               cancel_at_period_end = 0
           WHERE id = ?`
        )
        .run(
          targetPlanId,
          billingCycle,
          activationIso,
          newPeriodStart,
          newExpiresAt,
          reqRow.request_type === 'DOWNGRADE' ? quoteSnapshot.remainingCreditBalancePaise : Math.max(0, Number(restaurant.subscription_credit_paise ?? 0) - quoteSnapshot.creditAppliedPaise),
          reqRow.restaurant_id
        );

      const subId = id('sub');
      const periodId = id('sper');
      await tx
        .prepare(
          `INSERT INTO subscriptions (id, restaurant_id, plan_id, billing_cycle, status, amount, started_at, expires_at)
           VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`
        )
        .run(subId, reqRow.restaurant_id, targetPlanId, billingCycle, finalPaise / 100, newPeriodStart, newExpiresAt);

      await tx
        .prepare(
          `INSERT INTO subscription_periods
           (id, restaurant_id, plan_id, billing_cycle, status, started_at, ends_at, amount_paise, is_trial, source)
           VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?, 0, ?)`
        )
        .run(periodId, reqRow.restaurant_id, targetPlanId, billingCycle, newPeriodStart, newExpiresAt, finalPaise, isComplimentary ? 'COMPLIMENTARY' : reqRow.request_type);

      // Update or create invoice transaction if verified payment exists or complimentary
      const existingTx = (await tx
        .prepare('SELECT * FROM subscription_transactions WHERE request_id = ? ORDER BY created_at DESC LIMIT 1 FOR UPDATE')
        .get(params.requestId)) as Record<string, any> | undefined;

      let invoiceNumber = existingTx?.invoice_number || null;
      if (existingTx) {
        invoiceNumber = invoiceNumber || (isComplimentary ? null : generateSubscriptionInvoiceNumber(now));
        await tx
          .prepare(
            `UPDATE subscription_transactions
             SET subscription_id = ?, period_id = ?, validity_start = ?, validity_end = ?,
                 payment_status = CASE WHEN ? THEN 'PAID' ELSE payment_status END,
                 payment_verification_status = CASE WHEN ? THEN 'COMPLIMENTARY' WHEN payment_verification_status = 'UNVERIFIED' AND payment_status = 'PAID' THEN 'VERIFIED' ELSE payment_verification_status END,
                 invoice_number = COALESCE(invoice_number, ?)
             WHERE id = ?`
          )
          .run(subId, periodId, newPeriodStart, newExpiresAt, isComplimentary ? 1 : 0, isComplimentary ? 1 : 0, invoiceNumber, existingTx.id);
      } else if (isComplimentary) {
        await tx
          .prepare(
            `INSERT INTO subscription_transactions
             (id, restaurant_id, request_id, subscription_id, period_id, plan_id, previous_plan_id,
              payment_type, billing_cycle, amount_paise, tax_paise, total_paise, currency,
              payment_method, payment_status, payment_verification_status, is_complimentary,
              validity_start, validity_end, notes, created_by_user_id, verified_by_user_id, verified_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'COMPLIMENTARY', ?, 0, 0, 0, 'INR', 'COMPLIMENTARY', 'PAID', 'COMPLIMENTARY', 1, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id('stx'),
            reqRow.restaurant_id,
            params.requestId,
            subId,
            periodId,
            targetPlanId,
            restaurant.subscription_plan_id ?? null,
            billingCycle,
            newPeriodStart,
            newExpiresAt,
            params.reason.trim(),
            params.adminUserId,
            params.adminUserId,
            now.toISOString()
          );
      }

      const updatedReq = (await tx
        .prepare(
          `UPDATE subscription_requests
           SET status = 'COMPLETED',
               approved_amount_paise = ?,
               discount_paise = ?,
               tax_paise = ?,
               final_amount_paise = ?,
               payment_status = CASE WHEN ? THEN 'COMPLIMENTARY' ELSE payment_status END,
               confirmed_effective_at = ?,
               confirmed_expires_at = ?,
               admin_response = ?,
               internal_notes = ?,
               approved_by_user_id = ?,
               approved_at = CURRENT_TIMESTAMP::text,
               updated_at = CURRENT_TIMESTAMP::text
           WHERE id = ? RETURNING *`
        )
        .get(
          basePaise,
          discountPaise,
          taxPaise,
          finalPaise,
          isComplimentary ? 1 : 0,
          newPeriodStart,
          newExpiresAt,
          params.adminResponse ?? '',
          params.internalNotes ?? '',
          params.adminUserId,
          params.requestId
        )) as Record<string, any>;

      await tx
        .prepare(
          `INSERT INTO subscription_request_history
           (id, request_id, restaurant_id, from_status, to_status, actor_type, actor_user_id, actor_email, note)
           VALUES (?, ?, ?, ?, 'COMPLETED', 'ADMIN', ?, ?, ?)`
        )
        .run(id('srh'), params.requestId, reqRow.restaurant_id, reqRow.status, params.adminUserId, params.adminEmail, params.reason.trim());

      await tx
        .prepare(
          `INSERT INTO subscription_audit_logs
           (id, restaurant_id, request_id, request_ref, admin_user_id, admin_email, action, payment_reference, previous_values_json, new_values_json, reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id('sal'),
          reqRow.restaurant_id,
          params.requestId,
          reqRow.request_ref,
          params.adminUserId,
          params.adminEmail,
          isComplimentary ? 'APPROVE_COMPLIMENTARY' : 'APPROVE_AND_ACTIVATE',
          invoiceNumber || '',
          JSON.stringify({ planId: restaurant.subscription_plan_id, status: restaurant.subscription_status, expiresAt: restaurant.subscription_ends_at }),
          JSON.stringify({ planId: targetPlanId, status: 'ACTIVE', expiresAt: newExpiresAt, finalPaise }),
          params.reason.trim()
        );

      return {
        alreadyApproved: false,
        scheduled: false,
        restaurantId: reqRow.restaurant_id,
        request: updatedReq,
        planName: plan.name,
        expiresAt: newExpiresAt,
        invoiceNumber,
      };
    });
  });

  await invalidateSubscriptionCache(result.restaurantId);
  if (!result.alreadyApproved) {
    await notifySubscriptionEvent(result.restaurantId, `REQ_DONE_${params.requestId}`, params.requestId, {
      title: result.scheduled ? 'Plan change scheduled' : 'SoftDine subscription activated',
      message: result.scheduled
        ? `Your plan change request (${result.request.request_ref}) has been scheduled for ${formatInTimezone(result.effectiveAt)}.`
        : `Your ${result.planName} subscription is now active until ${formatInTimezone(result.expiresAt)}.`,
    });
  }

  return result;
}

export async function calculateAdminApprovalQuote(params: {
  requestId: string;
  planId?: string;
  billingCycle?: BillingInterval;
  months?: number;
  activationDate?: string;
  discountPaise?: number;
  taxPaise?: number;
  isComplimentary?: boolean;
  scheduleAtPeriodEnd?: boolean;
}) {
  const db = getDb();
  const reqRow = (await db.prepare('SELECT * FROM subscription_requests WHERE id = ?').get(params.requestId)) as Record<string, any> | undefined;
  if (!reqRow) throw new Error('Subscription request not found');

  const restaurant = (await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(reqRow.restaurant_id)) as Record<string, any> | undefined;
  if (!restaurant) throw new Error('Restaurant not found');

  const targetPlanId = params.planId || reqRow.requested_plan_id;
  const plan = (await db.prepare('SELECT * FROM plans WHERE id = ?').get(targetPlanId)) as Record<string, any> | undefined;
  if (!plan) throw new Error('Selected plan not found');

  const billingCycle: BillingInterval = params.billingCycle || (reqRow.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY');
  const months = params.months && params.months > 0 ? Math.min(36, Math.floor(params.months)) : billingIntervalMonths(billingCycle);
  const computed = computeSubscriptionState(restaurant);
  const requestedStandardPaise = rupeesToPaise(billingCycle === 'YEARLY' ? Number(plan.annual_price) : Number(plan.monthly_price));
  const discountPaise = Math.max(0, Math.round(params.discountPaise ?? 0));
  const taxPaise = Math.max(0, Math.round(params.taxPaise ?? 0));
  const isComplimentary = Boolean(params.isComplimentary);
  const scheduleAtPeriodEnd = params.scheduleAtPeriodEnd ?? (reqRow.request_type === 'DOWNGRADE');
  const existingAvailableCreditPaise = Number(restaurant.subscription_credit_paise ?? 0);

  if (scheduleAtPeriodEnd) {
    const nextBillingPeriodAmountPaise = isComplimentary ? 0 : Math.max(0, requestedStandardPaise - discountPaise + taxPaise);
    return {
      scheduleAtPeriodEnd: true,
      requestType: reqRow.request_type,
      existingPlanId: restaurant.subscription_plan_id,
      existingBillingCycle: restaurant.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY',
      existingStartAt: computed.periodStartIso,
      existingExpiresAt: computed.expiresAtIso,
      targetPlanId,
      targetPlanName: plan.name,
      billingCycle,
      months,
      eligiblePaidValuePaise: 0,
      consumedValuePaise: 0,
      remainingUnusedValuePaise: 0,
      existingAvailableCreditPaise,
      creditAppliedPaise: 0,
      remainingCreditBalancePaise: existingAvailableCreditPaise,
      requestedStandardPaise,
      discountPaise: isComplimentary ? 0 : discountPaise,
      taxPaise: isComplimentary ? 0 : taxPaise,
      amountPayableTodayPaise: 0,
      nextBillingPeriodAmountPaise,
      newActivationAt: computed.expiresAtIso,
      newExpiryAt: computed.expiresAtIso ? addCalendarMonths(new Date(computed.expiresAtIso), months).toISOString() : null,
    };
  }

  const activationDateObj =
    params.activationDate && !Number.isNaN(Date.parse(params.activationDate))
      ? new Date(params.activationDate)
      : new Date();
  const activationIso = activationDateObj.toISOString();

  // Determine actual verified paid value of the current active subscription period
  let eligiblePaidValuePaise = 0;
  if (computed.isOperational && !computed.isTrial) {
    const verifiedTx = (await db
      .prepare(
        `SELECT total_paise FROM subscription_transactions
         WHERE restaurant_id = ? AND payment_status = 'PAID' AND is_complimentary = 0
         ORDER BY verified_at DESC NULLS LAST, created_at DESC LIMIT 1`
      )
      .get(reqRow.restaurant_id)) as { total_paise?: number } | undefined;
    const activePeriod = (await db
      .prepare(
        `SELECT amount_paise FROM subscription_periods
         WHERE restaurant_id = ? AND status = 'ACTIVE' AND is_trial = 0
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(reqRow.restaurant_id)) as { amount_paise?: number } | undefined;
    eligiblePaidValuePaise = Number(verifiedTx?.total_paise ?? activePeriod?.amount_paise ?? 0);
  }

  if (reqRow.request_type === 'DOWNGRADE') {
    const periodStartMs = computed.periodStartIso ? Date.parse(computed.periodStartIso) : activationDateObj.getTime();
    const periodEndMs = computed.expiresAtMs ?? activationDateObj.getTime();
    const creditQuote = computeImmediateDowngradeCreditQuote({
      eligiblePaidValuePaise,
      existingAvailableCreditPaise,
      requestedStandardPaise,
      periodStartMs,
      periodEndMs,
      activationMs: activationDateObj.getTime(),
      discountPaise,
      taxPaise,
      isComplimentary,
    });

    return {
      scheduleAtPeriodEnd: false,
      requestType: reqRow.request_type,
      existingPlanId: restaurant.subscription_plan_id,
      existingBillingCycle: restaurant.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY',
      existingStartAt: computed.periodStartIso,
      existingExpiresAt: computed.expiresAtIso,
      targetPlanId,
      targetPlanName: plan.name,
      billingCycle,
      months,
      ...creditQuote,
      nextBillingPeriodAmountPaise: isComplimentary ? 0 : requestedStandardPaise,
      newActivationAt: activationIso,
      newExpiryAt: addCalendarMonths(activationDateObj, months).toISOString(),
    };
  }

  // Non-downgrade immediate quote (Upgrade / Renewal / Billing Cycle Change / Trial Conversion / Reactivation)
  const quote = await buildPlanChangeQuote({
    restaurantId: reqRow.restaurant_id,
    targetPlanIdOrCode: targetPlanId,
    actionType: reqRow.request_type as SubscriptionActionType,
    billingCycle,
    nowMs: activationDateObj.getTime(),
  });
  const baseBeforeCredit = isComplimentary ? 0 : Math.max(0, quote.payload.amountPaise - discountPaise + taxPaise);
  const creditAppliedPaise = isComplimentary ? 0 : Math.min(existingAvailableCreditPaise, baseBeforeCredit);
  const amountPayableTodayPaise = isComplimentary ? 0 : Math.max(0, baseBeforeCredit - creditAppliedPaise);
  const remainingCreditBalancePaise = existingAvailableCreditPaise - creditAppliedPaise;

  return {
    scheduleAtPeriodEnd: false,
    requestType: reqRow.request_type,
    existingPlanId: restaurant.subscription_plan_id,
    existingBillingCycle: restaurant.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY',
    existingStartAt: computed.periodStartIso,
    existingExpiresAt: computed.expiresAtIso,
    targetPlanId,
    targetPlanName: plan.name,
    billingCycle,
    months,
    eligiblePaidValuePaise,
    consumedValuePaise: 0,
    remainingUnusedValuePaise: quote.summary.unusedCreditPaise ?? 0,
    existingAvailableCreditPaise,
    creditAppliedPaise,
    remainingCreditBalancePaise,
    requestedStandardPaise,
    discountPaise: isComplimentary ? 0 : discountPaise,
    taxPaise: isComplimentary ? 0 : taxPaise,
    amountPayableTodayPaise,
    nextBillingPeriodAmountPaise: isComplimentary ? 0 : requestedStandardPaise,
    newActivationAt: activationIso,
    newExpiryAt:
      reqRow.request_type === 'UPGRADE' && billingCycle === (restaurant.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY') && computed.expiresAtIso
        ? computed.expiresAtIso
        : addCalendarMonths(activationDateObj, months).toISOString(),
  };
}

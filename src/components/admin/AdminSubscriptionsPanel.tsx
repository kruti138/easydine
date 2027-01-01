import { useState } from 'react';
import { CheckCircle2, CreditCard, Eye, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { notifyMessage } from '../../lib/action-feedback';
import { EdBadge, EdButton, EdCard, EdDialog } from '../ui/Primitives';

interface AdminSubscriptionsPanelProps {
  data: any;
  onRefresh: () => void;
}

function statusTone(status: string): 'green' | 'orange' | 'danger' | 'neutral' {
  if (['ACTIVE', 'COMPLETED', 'APPROVED', 'PAID', 'VERIFIED'].includes(status)) return 'green';
  if (['PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT', 'SCHEDULED'].includes(status)) return 'orange';
  if (['EXPIRED', 'SUSPENDED', 'REJECTED', 'FAILED'].includes(status)) return 'danger';
  return 'neutral';
}

export function getAdminApprovalMeta(requestType: string, scheduleAtPeriodEnd: boolean): { title: string; buttonLabel: string } {
  if (scheduleAtPeriodEnd) {
    return { title: 'Schedule Subscription Change', buttonLabel: 'Confirm & Schedule' };
  }
  if (requestType === 'DOWNGRADE') {
    return { title: 'Approve Immediate Downgrade', buttonLabel: 'Confirm Immediate Downgrade' };
  }
  if (requestType === 'UPGRADE') {
    return { title: 'Approve & Upgrade Subscription', buttonLabel: 'Confirm & Upgrade' };
  }
  if (requestType === 'RENEWAL') {
    return { title: 'Approve & Renew Subscription', buttonLabel: 'Confirm & Renew' };
  }
  return { title: 'Approve & Activate Subscription', buttonLabel: 'Confirm & Activate' };
}

export function AdminSubscriptionsPanel({ data, onRefresh }: AdminSubscriptionsPanelProps) {
  const [subTab, setSubTab] = useState<'REQUESTS' | 'RESTAURANTS'>('REQUESTS');
  const [reqSearch, setReqSearch] = useState('');
  const [reqStatusFilter, setReqStatusFilter] = useState('');
  const [restSearch, setRestSearch] = useState('');
  const [restStatusFilter, setRestStatusFilter] = useState('');
  const [busy, setBusy] = useState(false);

  // Modals
  const [detailReq, setDetailReq] = useState<any>(null);
  const [paymentModal, setPaymentModal] = useState<{ request?: any; restaurantId: string; restaurantName: string; planId?: string; amountRupees: string } | null>(null);
  const [approveModal, setApproveModal] = useState<any>(null);
  const [rejectModal, setRejectModal] = useState<{ request: any; nextStatus: 'REJECTED' | 'CANCELLED' } | null>(null);
  const [manageRest, setManageRest] = useState<any>(null);

  // Payment form state
  const [payMethod, setPayMethod] = useState<'UPI' | 'BANK_TRANSFER' | 'CASH' | 'CHEQUE' | 'OTHER'>('UPI');
  const [payRef, setPayRef] = useState('');
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [payVerify, setPayVerify] = useState(true);
  const [payNotes, setPayNotes] = useState('');
  const [payProof, setPayProof] = useState('');
  const [payError, setPayError] = useState('');

  // Approve form state
  const [appPlanId, setAppPlanId] = useState('');
  const [appCycle, setAppCycle] = useState<'MONTHLY' | 'YEARLY'>('MONTHLY');
  const [appMonths, setAppMonths] = useState('1');
  const [appActivationDate, setAppActivationDate] = useState(new Date().toISOString().slice(0, 10));
  const [appExpiryDate, setAppExpiryDate] = useState('');
  const [appFinalRupees, setAppFinalRupees] = useState('0');
  const [appDiscountRupees, setAppDiscountRupees] = useState('0');
  const [appTaxRupees, setAppTaxRupees] = useState('0');
  const [appComplimentary, setAppComplimentary] = useState(false);
  const [appScheduleEnd, setAppScheduleEnd] = useState(false);
  const [appReason, setAppReason] = useState('');
  const [appResponse, setAppResponse] = useState('');
  const [appNotes, setAppNotes] = useState('');
  const [appQuote, setAppQuote] = useState<any>(null);
  const [appQuoteLoading, setAppQuoteLoading] = useState(false);
  const [appQuoteError, setAppQuoteError] = useState('');

  // Reject form state
  const [rejectReason, setRejectReason] = useState('');

  // Direct manage restaurant state
  const [mgrPlanId, setMgrPlanId] = useState('');
  const [mgrMonths, setMgrMonths] = useState('1');
  const [mgrDays, setMgrDays] = useState('30');
  const [mgrReason, setMgrReason] = useState('');

  const metrics = data?.metrics || {};
  const requests: any[] = data?.requests || [];
  const subscriptions: any[] = data?.subscriptions || [];
  const plans: any[] = data?.plans || [];

  const filteredRequests = requests.filter((r) => {
    if (reqStatusFilter && r.status !== reqStatusFilter) return false;
    if (reqSearch) {
      const hay = `${r.restaurant_name} ${r.owner_name || ''} ${r.owner_email || ''} ${r.request_ref}`.toLowerCase();
      if (!hay.includes(reqSearch.toLowerCase())) return false;
    }
    return true;
  });

  const filteredRestaurants = subscriptions.filter((s) => {
    if (restStatusFilter && s.effectiveStatus !== restStatusFilter) return false;
    if (restSearch && !`${s.name} ${s.slug} ${s.email}`.toLowerCase().includes(restSearch.toLowerCase())) return false;
    return true;
  });

  const openDetails = async (reqItem: any) => {
    try {
      const res = await apiFetch(`/api/admin/subscriptions/requests/${reqItem.id}`);
      setDetailReq(res);
    } catch (error: any) {
      notifyMessage(error.message || 'Unable to load request details');
    }
  };

  const handleStatusStep = async (reqItem: any, nextStatus: 'UNDER_REVIEW' | 'AWAITING_PAYMENT') => {
    setBusy(true);
    try {
      await apiFetch(`/api/admin/subscriptions/requests/${reqItem.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      notifyMessage(`Request ${reqItem.request_ref} marked ${nextStatus.replace('_', ' ')}.`);
      onRefresh();
    } catch (error: any) {
      notifyMessage(error.message || 'Unable to update request status');
    } finally {
      setBusy(false);
    }
  };

  const recalculateApprove = async (overrides: {
    requestId?: string;
    planId?: string;
    billingCycle?: 'MONTHLY' | 'YEARLY';
    months?: string;
    activationDate?: string;
    discountRupees?: string;
    taxRupees?: string;
    isComplimentary?: boolean;
    scheduleAtPeriodEnd?: boolean;
  } = {}) => {
    const reqId = overrides.requestId ?? approveModal?.id;
    if (!reqId) return;
    setAppQuoteLoading(true);
    setAppQuoteError('');
    try {
      const { quote } = await apiFetch<{ quote: any }>(`/api/admin/subscriptions/requests/${reqId}/recalculate`, {
        method: 'POST',
        body: JSON.stringify({
          planId: overrides.planId ?? appPlanId,
          billingCycle: overrides.billingCycle ?? appCycle,
          months: Number(overrides.months ?? appMonths) || 1,
          activationDate: overrides.activationDate ?? appActivationDate,
          discountRupees: Number(overrides.discountRupees ?? appDiscountRupees) || 0,
          taxRupees: Number(overrides.taxRupees ?? appTaxRupees) || 0,
          isComplimentary: overrides.isComplimentary ?? appComplimentary,
          scheduleAtPeriodEnd: overrides.scheduleAtPeriodEnd ?? appScheduleEnd,
        }),
      });
      setAppQuote(quote);
      setAppFinalRupees((Number(quote.amountPayableTodayPaise ?? 0) / 100).toFixed(2));
    } catch (error: any) {
      setAppQuoteError(error.message || 'Unable to recalculate quote');
      setAppQuote(null);
    } finally {
      setAppQuoteLoading(false);
    }
  };

  const openApprove = (reqItem: any) => {
    const cycle = reqItem.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY';
    const isDowngrade = reqItem.request_type === 'DOWNGRADE';
    const initMonths = cycle === 'YEARLY' ? '12' : '1';
    const initDate = new Date().toISOString().slice(0, 10);

    setAppPlanId(reqItem.requested_plan_id);
    setAppCycle(cycle);
    setAppMonths(initMonths);
    setAppActivationDate(initDate);
    setAppExpiryDate('');
    setAppFinalRupees('0.00');
    setAppDiscountRupees('0');
    setAppTaxRupees('0');
    setAppComplimentary(false);
    setAppScheduleEnd(isDowngrade);
    setAppReason(isDowngrade ? `Scheduled downgrade for ${reqItem.request_ref}` : `Approved request ${reqItem.request_ref}`);
    setAppResponse(
      isDowngrade
        ? 'Your downgrade has been scheduled for the end of your current billing period.'
        : 'Your subscription request has been approved.'
    );
    setAppNotes('');
    setAppQuote(null);
    setAppQuoteError('');
    setApproveModal(reqItem);
    void recalculateApprove({
      requestId: reqItem.id,
      planId: reqItem.requested_plan_id,
      billingCycle: cycle,
      months: initMonths,
      activationDate: initDate,
      discountRupees: '0',
      taxRupees: '0',
      isComplimentary: false,
      scheduleAtPeriodEnd: isDowngrade,
    });
  };

  const submitApprove = async () => {
    if (!approveModal || busy) return;
    setBusy(true);
    try {
      await apiFetch(`/api/admin/subscriptions/requests/${approveModal.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          planId: appPlanId,
          billingCycle: appCycle,
          months: Number(appMonths),
          activationDate: appActivationDate || undefined,
          expiryDate: appExpiryDate || undefined,
          finalAmountRupees: Number(appFinalRupees),
          discountRupees: Number(appDiscountRupees),
          taxRupees: Number(appTaxRupees),
          isComplimentary: appComplimentary,
          scheduleAtPeriodEnd: appScheduleEnd,
          reason: appReason,
          adminResponse: appResponse,
          internalNotes: appNotes,
        }),
      });
      notifyMessage(`Request ${approveModal.request_ref} approved and applied.`);
      setApproveModal(null);
      onRefresh();
    } catch (error: any) {
      notifyMessage(error.message || 'Unable to approve request');
    } finally {
      setBusy(false);
    }
  };

  const submitManualPayment = async () => {
    if (!paymentModal || busy) return;
    setPayError('');
    const amount = Number(paymentModal.amountRupees);
    if (!Number.isFinite(amount) || amount <= 0) {
      setPayError('Enter a payment amount greater than ₹0.');
      return;
    }
    if (['UPI', 'BANK_TRANSFER', 'CHEQUE'].includes(payMethod) && !payRef.trim()) {
      setPayError('Transaction Reference / UTR is required for UPI, Bank Transfer, or Cheque.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/admin/subscriptions/payments', {
        method: 'POST',
        body: JSON.stringify({
          requestId: paymentModal.request?.id || null,
          restaurantId: paymentModal.restaurantId,
          planId: paymentModal.planId,
          amountRupees: amount,
          paymentMethod: payMethod,
          transactionReference: payRef.trim(),
          paymentDate: payDate,
          verifyImmediately: payVerify,
          internalNotes: payNotes,
          paymentProofUrl: payProof,
        }),
      });
      notifyMessage('Offline payment recorded.');
      setPaymentModal(null);
      setPayRef('');
      setPayNotes('');
      setPayProof('');
      setPayError('');
      onRefresh();
    } catch (error: any) {
      const msg = error.message || 'Unable to record payment';
      setPayError(msg);
      notifyMessage(msg);
    } finally {
      setBusy(false);
    }
  };

  const submitReject = async () => {
    if (!rejectModal || busy) return;
    setBusy(true);
    try {
      await apiFetch(`/api/admin/subscriptions/requests/${rejectModal.request.id}/status`, {
        method: 'POST',
        body: JSON.stringify({
          status: rejectModal.nextStatus,
          rejectionReason: rejectReason,
        }),
      });
      notifyMessage(`Request ${rejectModal.request.request_ref} ${rejectModal.nextStatus.toLowerCase()}.`);
      setRejectModal(null);
      setRejectReason('');
      onRefresh();
    } catch (error: any) {
      notifyMessage(error.message || 'Unable to update request');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Overview Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <EdCard className="p-3.5">
          <div className="text-[11px] text-[#686B78]">Total Requests</div>
          <div className="text-xl font-bold font-mono text-[#202124] mt-0.5">{metrics.totalRequests ?? 0}</div>
        </EdCard>
        <EdCard className="p-3.5">
          <div className="text-[11px] text-[#686B78]">Pending / Review</div>
          <div className="text-xl font-bold font-mono text-[#FC8019] mt-0.5">{metrics.pendingRequests ?? 0}</div>
        </EdCard>
        <EdCard className="p-3.5">
          <div className="text-[11px] text-[#686B78]">Awaiting Payment</div>
          <div className="text-xl font-bold font-mono text-[#B45309] mt-0.5">{metrics.awaitingPayment ?? 0}</div>
        </EdCard>
        <EdCard className="p-3.5">
          <div className="text-[11px] text-[#686B78]">Active Paid / Trials</div>
          <div className="text-xl font-bold font-mono text-[#16803C] mt-0.5">
            {metrics.activePaid ?? 0} <span className="text-xs text-[#686B78]">/ {metrics.activeTrials ?? 0}</span>
          </div>
        </EdCard>
        <EdCard className="p-3.5">
          <div className="text-[11px] text-[#686B78]">Collected Revenue</div>
          <div className="text-xl font-bold font-mono text-[#202124] mt-0.5">
            ₹{Number(metrics.collectedRevenueRupees ?? 0).toLocaleString('en-IN')}
          </div>
        </EdCard>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex bg-white border border-[#E5E7EB] rounded-xl p-1 gap-1">
          <EdButton size="sm" variant={subTab === 'REQUESTS' ? 'primary' : 'ghost'} onClick={() => setSubTab('REQUESTS')}>
            Subscription Requests ({requests.length})
          </EdButton>
          <EdButton size="sm" variant={subTab === 'RESTAURANTS' ? 'primary' : 'ghost'} onClick={() => setSubTab('RESTAURANTS')}>
            All Restaurant Subscriptions ({subscriptions.length})
          </EdButton>
        </div>
        <EdButton size="sm" variant="secondary" onClick={onRefresh}>
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </EdButton>
      </div>

      {subTab === 'REQUESTS' && (
        <div className="space-y-3">
          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-3.5 flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={reqSearch}
              onChange={(e) => setReqSearch(e.target.value)}
              placeholder="Search restaurant, owner, email, or SD-REQ ref..."
              className="ed-surface-subtle ed-ink px-3 py-2 rounded-xl border border-[#E5E7EB] text-xs w-72"
            />
            <select
              value={reqStatusFilter}
              onChange={(e) => setReqStatusFilter(e.target.value)}
              className="ed-surface-subtle ed-ink px-3 py-2 rounded-xl border border-[#E5E7EB] text-xs bg-white"
            >
              <option value="">All Request Statuses</option>
              {['PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT', 'SCHEDULED', 'COMPLETED', 'REJECTED', 'CANCELLED'].map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
          </div>

          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl overflow-x-auto shadow-xs">
            <table className="w-full text-left text-xs">
              <thead className="ed-surface-subtle border-b border-[#E5E7EB] bg-[#F9FAFB] ed-muted text-[#686B78]">
                <tr>
                  <th className="p-3 whitespace-nowrap">Ref &amp; Date</th>
                  <th className="p-3 whitespace-nowrap">Restaurant &amp; Owner</th>
                  <th className="p-3">Change</th>
                  <th className="p-3 whitespace-nowrap">Estimated</th>
                  <th className="p-3 whitespace-nowrap">Payment</th>
                  <th className="p-3 whitespace-nowrap">Status</th>
                  <th className="p-3 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRequests.length === 0 ? (
                  <tr><td colSpan={7} className="p-6 text-center ed-muted text-[#686B78]">No subscription requests found.</td></tr>
                ) : filteredRequests.map((r) => (
                  <tr key={r.id} className="border-b border-[#E5E7EB]/40">
                    <td className="p-3 whitespace-nowrap">
                      <div className="font-mono font-bold ed-ink text-[#202124]">{r.request_ref}</div>
                      <div className="ed-muted text-[#686B78]">{new Date(r.created_at).toLocaleDateString('en-IN')}</div>
                    </td>
                    <td className="p-3">
                      <div className="font-bold ed-ink text-[#202124]">{r.restaurant_name}</div>
                      <div className="ed-muted text-[#686B78]">{r.owner_name || 'Owner'} · {r.owner_phone || r.restaurant_phone || r.owner_email || r.restaurant_email}</div>
                    </td>
                    <td className="p-3">
                      <div className="font-semibold ed-ink text-[#202124]">{r.request_type.replace(/_/g, ' ')}</div>
                      <div className="ed-muted text-[#686B78]">
                        {r.current_plan_name || 'None'} ({r.current_billing_cycle || r.live_billing_cycle || 'MONTHLY'}) → {r.requested_plan_name} ({r.billing_cycle || 'MONTHLY'})
                      </div>
                    </td>
                    <td className="p-3 font-mono font-semibold ed-ink text-[#202124] whitespace-nowrap">
                      ₹{(Number(r.estimated_total_paise) / 100).toFixed(2)}
                    </td>
                    <td className="p-3 whitespace-nowrap">
                      <EdBadge tone={statusTone(r.payment_status)}>{r.payment_status}</EdBadge>
                    </td>
                    <td className="p-3 whitespace-nowrap">
                      <EdBadge tone={statusTone(r.status)}>{r.status}</EdBadge>
                    </td>
                    <td className="p-3 text-right space-x-1 whitespace-nowrap">
                      <EdButton size="sm" variant="ghost" onClick={() => openDetails(r)}>
                        <Eye className="w-3.5 h-3.5" /> View
                      </EdButton>
                      {['PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT'].includes(r.status) && (
                        <>
                          {r.status === 'PENDING' && (
                            <EdButton size="sm" variant="ghost" disabled={busy} onClick={() => handleStatusStep(r, 'UNDER_REVIEW')}>
                              Review
                            </EdButton>
                          )}
                          {r.status !== 'AWAITING_PAYMENT' && (
                            <EdButton size="sm" variant="ghost" disabled={busy} onClick={() => handleStatusStep(r, 'AWAITING_PAYMENT')}>
                              Await Pay
                            </EdButton>
                          )}
                          <EdButton
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => {
                              setPayError('');
                              const est = Number(r.estimated_total_paise || 0);
                              const fallbackRupees = est > 0 ? (est / 100).toFixed(2) : String(Number(r.requested_monthly_price || 0).toFixed(2));
                              setPaymentModal({
                                request: r,
                                restaurantId: r.restaurant_id,
                                restaurantName: r.restaurant_name,
                                planId: r.requested_plan_id,
                                amountRupees: fallbackRupees,
                              });
                            }}
                          >
                            <CreditCard className="w-3.5 h-3.5" /> Record Pay
                          </EdButton>
                          <EdButton size="sm" disabled={busy} onClick={() => openApprove(r)}>
                            <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                          </EdButton>
                          <EdButton size="sm" variant="danger" disabled={busy} onClick={() => setRejectModal({ request: r, nextStatus: 'REJECTED' })}>
                            <XCircle className="w-3.5 h-3.5" /> Reject
                          </EdButton>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'RESTAURANTS' && (
        <div className="space-y-3">
          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-3.5 flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={restSearch}
              onChange={(e) => setRestSearch(e.target.value)}
              placeholder="Search restaurant or email..."
              className="ed-surface-subtle ed-ink px-3 py-2 rounded-xl border border-[#E5E7EB] text-xs w-64"
            />
            <select
              value={restStatusFilter}
              onChange={(e) => setRestStatusFilter(e.target.value)}
              className="ed-surface-subtle ed-ink px-3 py-2 rounded-xl border border-[#E5E7EB] text-xs bg-white"
            >
              <option value="">All Statuses</option>
              {['TRIAL', 'ACTIVE', 'EXPIRED', 'SUSPENDED'].map((st) => <option key={st} value={st}>{st}</option>)}
            </select>
          </div>

          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl overflow-x-auto shadow-xs">
            <table className="w-full text-left text-xs">
              <thead className="ed-surface-subtle border-b border-[#E5E7EB] bg-[#F9FAFB] ed-muted text-[#686B78]">
                <tr>
                  <th className="p-3 whitespace-nowrap">Restaurant</th>
                  <th className="p-3 whitespace-nowrap">Plan</th>
                  <th className="p-3 whitespace-nowrap">Status</th>
                  <th className="p-3 whitespace-nowrap">Expires</th>
                  <th className="p-3 whitespace-nowrap">Pending Req</th>
                  <th className="p-3 text-right whitespace-nowrap">Manage</th>
                </tr>
              </thead>
              <tbody>
                {filteredRestaurants.map((s) => (
                  <tr key={s.id} className="border-b border-[#E5E7EB]/40">
                    <td className="p-3">
                      <div className="font-bold ed-ink text-[#202124]">{s.name}</div>
                      <div className="ed-muted text-[#686B78]">/{s.slug} · {s.email}</div>
                    </td>
                    <td className="p-3 font-semibold ed-ink text-[#202124] whitespace-nowrap">{s.plan_name || 'None'} ({s.billing_cycle || 'MONTHLY'})</td>
                    <td className="p-3 whitespace-nowrap"><EdBadge tone={statusTone(s.effectiveStatus)}>{s.effectiveStatus}</EdBadge></td>
                    <td className="p-3 ed-muted text-[#686B78] whitespace-nowrap">
                      {s.expiresAtIso ? `${new Date(s.expiresAtIso).toLocaleDateString('en-IN')} (${s.remainingDays}d)` : '—'}
                    </td>
                    <td className="p-3 ed-ink text-[#202124]">{s.pendingRequestCount || 0}</td>
                    <td className="p-3 text-right">
                      <EdButton
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setMgrPlanId(s.subscription_plan_id || plans[0]?.id || '');
                          setMgrMonths('1');
                          setMgrDays('30');
                          setMgrReason('');
                          setManageRest(s);
                        }}
                      >
                        Manage Subscription
                      </EdButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Request Details Modal */}
      <EdDialog open={Boolean(detailReq)} onClose={() => setDetailReq(null)} title={`Request ${detailReq?.request?.request_ref || ''}`} maxWidth="max-w-xl">
        {detailReq && (
          <div className="space-y-4 text-xs text-[#202124]">
            <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
              <div><span className="text-[#686B78]">Restaurant:</span> <strong>{detailReq.request.restaurant_name}</strong></div>
              <div><span className="text-[#686B78]">Owner:</span> <strong>{detailReq.request.owner_name || detailReq.request.owner_email}</strong></div>
              <div><span className="text-[#686B78]">Type:</span> <strong>{detailReq.request.request_type}</strong></div>
              <div><span className="text-[#686B78]">Status:</span> <strong>{detailReq.request.status}</strong></div>
              <div><span className="text-[#686B78]">Plan:</span> <strong>{detailReq.request.current_plan_name || 'None'} → {detailReq.request.requested_plan_name}</strong></div>
              <div><span className="text-[#686B78]">Estimated:</span> <strong>₹{(Number(detailReq.request.estimated_total_paise) / 100).toFixed(2)}</strong></div>
            </div>
            {detailReq.request.owner_note && (
              <div className="p-3 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/20">
                <strong>Owner Note:</strong> {detailReq.request.owner_note}
              </div>
            )}
            <div>
              <div className="font-bold mb-1.5">Status History</div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {(detailReq.history || []).map((h: any) => (
                  <div key={h.id} className="p-2 rounded-lg bg-[#F9FAFB] border border-[#E5E7EB] flex justify-between">
                    <span>{h.from_status ? `${h.from_status} → ` : ''}{h.to_status} ({h.actor_type}) — {h.note}</span>
                    <span className="text-[#686B78]">{new Date(h.created_at).toLocaleString('en-IN')}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </EdDialog>

      {/* Record Offline Payment Modal */}
      <EdDialog open={Boolean(paymentModal)} onClose={() => !busy && setPaymentModal(null)} title="Record Offline Payment" subtitle={paymentModal?.restaurantName} maxWidth="max-w-md">
        {paymentModal && (
          <div className="space-y-3 text-xs text-[#202124]">
            {payError && (
              <div role="alert" className="p-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B42318] font-medium">
                {payError}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#4B5563] mb-1">Amount (₹)</label>
                <input type="number" min="0.01" step="0.01" value={paymentModal.amountRupees} onChange={(e) => { setPayError(''); setPaymentModal({ ...paymentModal, amountRupees: e.target.value }); }} className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]" />
              </div>
              <div>
                <label className="block text-[#4B5563] mb-1">Method</label>
                <select value={payMethod} onChange={(e) => { setPayError(''); setPayMethod(e.target.value as any); }} className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]">
                  <option value="UPI">UPI</option>
                  <option value="BANK_TRANSFER">Bank Transfer</option>
                  <option value="CASH">Cash</option>
                  <option value="CHEQUE">Cheque</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#4B5563] mb-1">Transaction Ref / UTR {['UPI', 'BANK_TRANSFER', 'CHEQUE'].includes(payMethod) ? '*' : '(Optional)'}</label>
                <input value={payRef} onChange={(e) => { setPayError(''); setPayRef(e.target.value); }} placeholder="UTR / Receipt #" className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]" />
              </div>
              <div>
                <label className="block text-[#4B5563] mb-1">Payment Date</label>
                <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]" />
              </div>
            </div>
            <div>
              <label className="block text-[#4B5563] mb-1">Payment Proof URL (Admin-only, optional)</label>
              <input value={payProof} onChange={(e) => setPayProof(e.target.value)} placeholder="https://..." className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]" />
            </div>
            <div>
              <label className="block text-[#4B5563] mb-1">Internal Notes (Admin-only)</label>
              <textarea rows={2} value={payNotes} onChange={(e) => setPayNotes(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]" />
            </div>
            <label className="flex items-center gap-2 font-semibold">
              <input type="checkbox" checked={payVerify} onChange={(e) => setPayVerify(e.target.checked)} />
              Mark payment as verified by Super Admin
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <EdButton variant="ghost" disabled={busy} onClick={() => setPaymentModal(null)}>Cancel</EdButton>
              <EdButton disabled={busy} onClick={submitManualPayment}>{busy ? 'Saving...' : 'Save Payment'}</EdButton>
            </div>
          </div>
        )}
      </EdDialog>

      {/* Approve & Activate / Schedule Modal */}
      {(() => {
        const meta = approveModal ? getAdminApprovalMeta(approveModal.request_type, appScheduleEnd) : { title: '', buttonLabel: '' };
        const selectedPlan = plans.find((p) => p.id === appPlanId);
        const standardRupees = appQuote
          ? Number(appQuote.requestedStandardPaise ?? 0) / 100
          : selectedPlan
            ? Number(appCycle === 'YEARLY' ? selectedPlan.annual_price : selectedPlan.monthly_price)
            : 0;
        const liveCycle = approveModal?.live_billing_cycle || approveModal?.current_billing_cycle || 'MONTHLY';
        const scheduledExpiryIso = appQuote?.existingExpiresAt || approveModal?.live_expires_at || approveModal?.current_expiry_snapshot || null;
        const payableToday = appQuote ? Number(appQuote.amountPayableTodayPaise ?? 0) / 100 : 0;
        const nextCycleAmount = appQuote ? Number(appQuote.nextBillingPeriodAmountPaise ?? 0) / 100 : standardRupees;

        return (
          <EdDialog open={Boolean(approveModal)} onClose={() => !busy && setApproveModal(null)} title={meta.title} subtitle={approveModal?.request_ref} maxWidth="max-w-lg">
            {approveModal && (
              <div className="space-y-3 text-xs text-[#202124]">
                {appQuoteError && (
                  <div role="alert" className="p-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B42318] font-medium">
                    {appQuoteError}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
                  <div><span className="text-[#4B5563]">Existing Subscription:</span> <strong>{approveModal.current_plan_name || 'None'} ({liveCycle})</strong></div>
                  <div><span className="text-[#4B5563]">Requested Subscription:</span> <strong>{selectedPlan?.name || approveModal.requested_plan_name} ({appCycle})</strong></div>
                  <div><span className="text-[#4B5563]">Standard Plan Price:</span> <strong>₹{standardRupees.toLocaleString('en-IN')}/{appCycle === 'YEARLY' ? 'yr' : 'mo'}</strong></div>
                  <div><span className="text-[#4B5563]">Next Billing Amount:</span> <strong>₹{nextCycleAmount.toFixed(2)}</strong></div>

                  {!appScheduleEnd && appQuote && (
                    <>
                      <div><span className="text-[#4B5563]">Eligible Paid Value:</span> <strong>₹{(Number(appQuote.eligiblePaidValuePaise ?? 0) / 100).toFixed(2)}</strong></div>
                      <div><span className="text-[#4B5563]">Consumed Value:</span> <strong>₹{(Number(appQuote.consumedValuePaise ?? 0) / 100).toFixed(2)}</strong></div>
                      <div><span className="text-[#4B5563]">Unused Subscription Value:</span> <strong className="text-[#15803D]">₹{(Number(appQuote.remainingUnusedValuePaise ?? 0) / 100).toFixed(2)}</strong></div>
                      <div><span className="text-[#4B5563]">Existing Credit Balance:</span> <strong>₹{(Number(appQuote.existingAvailableCreditPaise ?? 0) / 100).toFixed(2)}</strong></div>
                      <div><span className="text-[#4B5563]">Credit Applied:</span> <strong className="text-[#15803D]">-₹{(Number(appQuote.creditAppliedPaise ?? 0) / 100).toFixed(2)}</strong></div>
                      <div><span className="text-[#4B5563]">Remaining Credit After:</span> <strong>₹{(Number(appQuote.remainingCreditBalancePaise ?? 0) / 100).toFixed(2)}</strong></div>
                    </>
                  )}

                  {appScheduleEnd && (
                    <>
                      <div><span className="text-[#4B5563]">Downgrade Credit:</span> <strong>₹0.00 (active until expiry)</strong></div>
                      <div><span className="text-[#4B5563]">Scheduled Effective Date:</span> <strong>{scheduledExpiryIso ? new Date(scheduledExpiryIso).toLocaleDateString('en-IN') : '—'}</strong></div>
                    </>
                  )}

                  <div className="col-span-2 pt-1 border-t border-[#E5E7EB] flex items-center justify-between">
                    <span className="text-[#4B5563] font-semibold">Amount Payable Today:</span>
                    <strong className="text-sm text-[#C45100]">
                      {appQuoteLoading ? 'Calculating...' : `₹${payableToday.toFixed(2)}`}
                    </strong>
                  </div>
                  {!appScheduleEnd && appQuote?.newExpiryAt && (
                    <div className="col-span-2 text-[#4B5563]">
                      New Validity: <strong>{new Date(appQuote.newActivationAt).toLocaleDateString('en-IN')}</strong> → <strong>{new Date(appQuote.newExpiryAt).toLocaleDateString('en-IN')}</strong>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[#4B5563] mb-1">Plan</label>
                    <select
                      value={appPlanId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setAppPlanId(nextId);
                        void recalculateApprove({ planId: nextId });
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]"
                    >
                      {plans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} (₹{appCycle === 'YEARLY' ? `${p.annual_price}/yr` : `${p.monthly_price}/mo`})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[#4B5563] mb-1">Billing Interval</label>
                    <select
                      value={appCycle}
                      onChange={(e) => {
                        const c = e.target.value as 'MONTHLY' | 'YEARLY';
                        const m = c === 'YEARLY' ? '12' : '1';
                        setAppCycle(c);
                        setAppMonths(m);
                        void recalculateApprove({ billingCycle: c, months: m });
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]"
                    >
                      <option value="MONTHLY">MONTHLY</option>
                      <option value="YEARLY">YEARLY</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[#4B5563] mb-1">Duration (Months)</label>
                    <input
                      type="number"
                      min={1}
                      max={36}
                      value={appMonths}
                      onChange={(e) => {
                        const m = e.target.value;
                        setAppMonths(m);
                        void recalculateApprove({ months: m });
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[#4B5563] mb-1">{appScheduleEnd ? 'Scheduled Effective Date' : 'Activation Date'}</label>
                    <input
                      type="date"
                      disabled={appScheduleEnd}
                      value={appScheduleEnd && scheduledExpiryIso ? scheduledExpiryIso.slice(0, 10) : appActivationDate}
                      onChange={(e) => {
                        const d = e.target.value;
                        setAppActivationDate(d);
                        void recalculateApprove({ activationDate: d });
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124] disabled:bg-[#F3F4F6] disabled:text-[#686B78]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#4B5563] mb-1">Expiry Date (Optional override)</label>
                    <input
                      type="date"
                      disabled={appScheduleEnd}
                      value={appExpiryDate}
                      onChange={(e) => setAppExpiryDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124] disabled:bg-[#F3F4F6] disabled:text-[#686B78]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[#4B5563] mb-1">Amount Payable (₹)</label>
                    <input type="number" step="0.01" disabled={appComplimentary || appScheduleEnd} value={appFinalRupees} onChange={(e) => setAppFinalRupees(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124] disabled:bg-[#F3F4F6]" />
                  </div>
                  <div>
                    <label className="block text-[#4B5563] mb-1">Discount (₹)</label>
                    <input
                      type="number"
                      step="0.01"
                      disabled={appComplimentary}
                      value={appDiscountRupees}
                      onChange={(e) => {
                        const v = e.target.value;
                        setAppDiscountRupees(v);
                        void recalculateApprove({ discountRupees: v });
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#4B5563] mb-1">Tax (₹)</label>
                    <input
                      type="number"
                      step="0.01"
                      disabled={appComplimentary}
                      value={appTaxRupees}
                      onChange={(e) => {
                        const v = e.target.value;
                        setAppTaxRupees(v);
                        void recalculateApprove({ taxRupees: v });
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-4">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={appComplimentary}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setAppComplimentary(checked);
                        void recalculateApprove({ isComplimentary: checked });
                      }}
                    />
                    Complimentary access (₹0, tracked separately)
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={appScheduleEnd}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setAppScheduleEnd(checked);
                        void recalculateApprove({ scheduleAtPeriodEnd: checked });
                      }}
                    />
                    Schedule change at current period end
                  </label>
                </div>

                <div>
                  <label className="block text-[#4B5563] mb-1">Activation Reason (Required for Audit Log)</label>
                  <input value={appReason} onChange={(e) => setAppReason(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]" />
                </div>
                <div>
                  <label className="block text-[#4B5563] mb-1">Response Visible to Owner</label>
                  <input value={appResponse} onChange={(e) => setAppResponse(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]" />
                </div>
                <div>
                  <label className="block text-[#4B5563] mb-1">Internal Notes (Admin-only)</label>
                  <textarea rows={2} value={appNotes} onChange={(e) => setAppNotes(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-[#202124]" />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <EdButton variant="ghost" disabled={busy} onClick={() => setApproveModal(null)}>Cancel</EdButton>
                  <EdButton disabled={busy || appQuoteLoading || Boolean(appQuoteError) || !appQuote || appReason.trim().length < 3} onClick={submitApprove}>
                    {busy ? 'Processing...' : meta.buttonLabel}
                  </EdButton>
                </div>
              </div>
            )}
          </EdDialog>
        );
      })()}

      {/* Reject / Cancel Modal */}
      <EdDialog open={Boolean(rejectModal)} onClose={() => !busy && setRejectModal(null)} title={`${rejectModal?.nextStatus === 'REJECTED' ? 'Reject' : 'Cancel'} Request`} subtitle={rejectModal?.request?.request_ref} maxWidth="max-w-md">
        {rejectModal && (
          <div className="space-y-3 text-xs text-[#202124]">
            <label className="block text-[#686B78]">Reason (Required)</label>
            <textarea rows={3} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Explain why this request is being declined..." className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]" />
            <div className="flex justify-end gap-2">
              <EdButton variant="ghost" disabled={busy} onClick={() => setRejectModal(null)}>Back</EdButton>
              <EdButton variant="danger" disabled={busy || rejectReason.trim().length < 3} onClick={submitReject}>
                {busy ? 'Saving...' : 'Confirm'}
              </EdButton>
            </div>
          </div>
        )}
      </EdDialog>

      {/* Direct Manage Restaurant Subscription Modal */}
      <EdDialog open={Boolean(manageRest)} onClose={() => !busy && setManageRest(null)} title={`Manage Subscription — ${manageRest?.name || ''}`} maxWidth="max-w-lg">
        {manageRest && (
          <div className="space-y-4 text-xs text-[#202124]">
            <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
              <div><span className="text-[#686B78]">Current Plan:</span> <strong>{manageRest.plan_name || 'None'}</strong></div>
              <div><span className="text-[#686B78]">Status:</span> <EdBadge tone={statusTone(manageRest.effectiveStatus)}>{manageRest.effectiveStatus}</EdBadge></div>
              <div><span className="text-[#686B78]">Expiry:</span> <strong>{manageRest.expiresAtIso ? new Date(manageRest.expiresAtIso).toLocaleDateString('en-IN') : '—'}</strong></div>
              <div><span className="text-[#686B78]">Remaining:</span> <strong>{manageRest.remainingDays} days</strong></div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#686B78] mb-1">Plan</label>
                <select value={mgrPlanId} onChange={(e) => setMgrPlanId(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white">
                  {plans.map((p) => <option key={p.id} value={p.id}>{p.name} (₹{p.monthly_price}/mo)</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[#686B78] mb-1">Activate Months / Extend Days</label>
                <div className="flex gap-2">
                  <input type="number" min={1} max={36} value={mgrMonths} onChange={(e) => setMgrMonths(e.target.value)} className="w-1/2 px-2 py-2 rounded-xl border border-[#E5E7EB]" title="Months" />
                  <input type="number" min={1} max={365} value={mgrDays} onChange={(e) => setMgrDays(e.target.value)} className="w-1/2 px-2 py-2 rounded-xl border border-[#E5E7EB]" title="Days" />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-[#686B78] mb-1">Administrative Reason (Required)</label>
              <input value={mgrReason} onChange={(e) => setMgrReason(e.target.value)} placeholder="e.g., Offline UPI verified, support extension..." className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]" />
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <EdButton
                size="sm"
                disabled={busy || mgrReason.trim().length < 3}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apiFetch(`/api/admin/subscriptions/${manageRest.id}/manual-activate`, {
                      method: 'POST',
                      body: JSON.stringify({ planId: mgrPlanId, billingCycle: 'MONTHLY', months: Number(mgrMonths), reason: mgrReason }),
                    });
                    notifyMessage('Subscription manually activated.');
                    setManageRest(null);
                    onRefresh();
                  } catch (e: any) { notifyMessage(e.message || 'Failed'); } finally { setBusy(false); }
                }}
              >
                Activate ({mgrMonths}m)
              </EdButton>
              <EdButton
                size="sm"
                variant="secondary"
                disabled={busy || mgrReason.trim().length < 3}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apiFetch(`/api/admin/subscriptions/${manageRest.id}/extend`, {
                      method: 'POST',
                      body: JSON.stringify({ days: Number(mgrDays), reason: mgrReason }),
                    });
                    notifyMessage(`Extended by ${mgrDays} days.`);
                    setManageRest(null);
                    onRefresh();
                  } catch (e: any) { notifyMessage(e.message || 'Failed'); } finally { setBusy(false); }
                }}
              >
                Extend +{mgrDays}d
              </EdButton>
              {manageRest.effectiveStatus !== 'SUSPENDED' ? (
                <EdButton
                  size="sm"
                  variant="danger"
                  disabled={busy || mgrReason.trim().length < 3}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await apiFetch(`/api/admin/subscriptions/${manageRest.id}/suspend`, {
                        method: 'POST',
                        body: JSON.stringify({ reason: mgrReason }),
                      });
                      notifyMessage('Subscription suspended.');
                      setManageRest(null);
                      onRefresh();
                    } catch (e: any) { notifyMessage(e.message || 'Failed'); } finally { setBusy(false); }
                  }}
                >
                  <ShieldAlert className="w-3.5 h-3.5" /> Suspend
                </EdButton>
              ) : (
                <EdButton
                  size="sm"
                  disabled={busy || mgrReason.trim().length < 3}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await apiFetch(`/api/admin/subscriptions/${manageRest.id}/reactivate`, {
                        method: 'POST',
                        body: JSON.stringify({ reason: mgrReason }),
                      });
                      notifyMessage('Subscription reactivated.');
                      setManageRest(null);
                      onRefresh();
                    } catch (e: any) { notifyMessage(e.message || 'Failed'); } finally { setBusy(false); }
                  }}
                >
                  Reactivate
                </EdButton>
              )}
            </div>
          </div>
        )}
      </EdDialog>
    </div>
  );
}

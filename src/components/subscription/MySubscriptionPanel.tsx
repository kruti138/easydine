import { useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  ClipboardList,
  Download,
  History,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { notifyMessage } from '../../lib/action-feedback';
import { classifyPlanCard, type BillingCycle } from '../../lib/subscription-ui';
import { confirmAction } from '../ui/ConfirmAction';
import { EdBadge, EdButton, EdCard, EdDialog } from '../ui/Primitives';

interface MySubscriptionPanelProps {
  subData: any;
  currencySymbol?: string;
  onUpdated: () => void;
}

function statusTone(status: string, remainingDays: number): 'green' | 'orange' | 'danger' | 'neutral' {
  if (status === 'EXPIRED' || status === 'SUSPENDED' || status === 'REJECTED') return 'danger';
  if (status === 'TRIAL' || status === 'CANCELLED') return 'neutral';
  if (status === 'PENDING' || status === 'UNDER_REVIEW' || status === 'AWAITING_PAYMENT' || status === 'SCHEDULED') return 'orange';
  if (status === 'COMPLETED' || status === 'APPROVED') return 'green';
  if (remainingDays <= 7) return 'orange';
  return 'green';
}

function formatLimit(limit: number): string {
  return limit === -1 ? 'Unlimited' : String(limit);
}

export function MySubscriptionPanel({ subData, currencySymbol = '₹', onUpdated }: MySubscriptionPanelProps) {
  const [showHistory, setShowHistory] = useState(false);
  const [quoteData, setQuoteData] = useState<any>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [ownerNote, setOwnerNote] = useState('');
  const [displayCycle, setDisplayCycle] = useState<BillingCycle>(
    subData?.subscription?.billingCycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY'
  );

  const sub = subData?.subscription;
  const plans: any[] = subData?.plans || [];
  const transactions: any[] = subData?.transactions || [];
  const requests: any[] = subData?.requests || [];
  const usage = subData?.usage || { tables: 0, menuItems: 0, staff: 0 };

  const activeBillingCycle: BillingCycle = sub?.billingCycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY';
  const activeCyclePrice = activeBillingCycle === 'YEARLY' ? Number(sub?.annualPrice ?? 0) : Number(sub?.monthlyPrice ?? 0);

  const requestQuote = async (targetPlanId: string, actionType: string) => {
    setQuoteLoading(true);
    try {
      const data = await apiFetch('/api/owner/subscription/quote', {
        method: 'POST',
        body: JSON.stringify({ targetPlanId, actionType, billingCycle: displayCycle }),
      });
      setOwnerNote('');
      setQuoteData(data);
    } catch (error: any) {
      notifyMessage(error.message || 'Unable to calculate subscription estimate');
    } finally {
      setQuoteLoading(false);
    }
  };

  const handleSubmitPlanRequest = async () => {
    if (!quoteData || submitting) return;
    const { payload } = quoteData;
    setSubmitting(true);
    try {
      const idempotencyKey = `req_${payload.restaurantId}_${payload.actionType}_${payload.targetPlanId}_${payload.billingCycle}_${Date.now()}`;
      const result = await apiFetch<{ message?: string }>('/api/owner/subscription/requests', {
        method: 'POST',
        body: JSON.stringify({
          targetPlanId: payload.targetPlanId,
          actionType: payload.actionType,
          billingCycle: payload.billingCycle,
          ownerNote: ownerNote.trim() || undefined,
          idempotencyKey,
        }),
      });
      notifyMessage(result.message || 'Your subscription request has been submitted successfully. Our team will contact you shortly.');
      setQuoteData(null);
      setOwnerNote('');
      onUpdated();
    } catch (error: any) {
      notifyMessage(error.message || 'Unable to submit subscription request');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelRequest = async (reqItem: any) => {
    const ok = await confirmAction({
      title: `Cancel request ${reqItem.request_ref}?`,
      description: 'Your current active subscription will remain unchanged.',
      confirmLabel: 'Cancel Request',
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/owner/subscription/requests/${reqItem.id}/cancel`, { method: 'POST' });
      notifyMessage(`Request ${reqItem.request_ref} cancelled.`);
      onUpdated();
    } catch (error: any) {
      notifyMessage(error.message || 'Unable to cancel request');
    }
  };

  const handleDownloadInvoice = async (txId: string, invoiceNumber: string) => {
    try {
      const { invoice } = await apiFetch<{ invoice: any }>(`/api/owner/subscription/transactions/${txId}/invoice`);
      const lines = [
        'SOFTDINE BY NIRVAAN TECH — SUBSCRIPTION INVOICE',
        '==================================================',
        `Invoice Number : ${invoice.invoice_number || invoice.id}`,
        `Restaurant     : ${invoice.restaurant_name}`,
        `GSTIN          : ${invoice.gst_number || 'N/A'}`,
        `Plan           : ${invoice.plan_name} (${invoice.billing_cycle})`,
        `Payment Type   : ${invoice.payment_type}`,
        `Payment Method : ${invoice.payment_method}`,
        `Payment Status : ${invoice.payment_status}`,
        `Base Amount    : ${currencySymbol}${(Number(invoice.amount_paise) / 100).toFixed(2)}`,
        `Tax            : ${currencySymbol}${(Number(invoice.tax_paise) / 100).toFixed(2)}`,
        `Total Paid     : ${currencySymbol}${(Number(invoice.total_paise) / 100).toFixed(2)}`,
        `Validity       : ${invoice.validity_start || '—'} to ${invoice.validity_end || '—'}`,
        `Transaction ID : ${invoice.transaction_reference || invoice.razorpay_payment_id || invoice.id}`,
        `Date           : ${invoice.verified_at || invoice.created_at}`,
        '==================================================',
        'https://softdine.nirvaantech.in',
      ];
      const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${invoiceNumber || txId}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error: any) {
      notifyMessage(error.message || 'Unable to download invoice');
    }
  };

  if (!sub) return null;

  const renewActionType = sub.isTrial ? 'TRIAL_CONVERSION' : sub.isExpired ? 'REACTIVATION' : 'RENEWAL';
  const activePendingCount = requests.filter((r) => ['PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT'].includes(r.status)).length;

  return (
    <div className="space-y-5">
      {/* My Subscription Summary Card (reflects actual active subscription only) */}
      <EdCard className="p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-base sm:text-lg font-extrabold text-[#202124] ed-ink">My Subscription</h3>
              <EdBadge tone={statusTone(sub.status, sub.remainingDays)}>{sub.status}</EdBadge>
              {activePendingCount > 0 && (
                <EdBadge tone="orange">{activePendingCount} Pending Request</EdBadge>
              )}
              {sub.scheduledChange && (
                <EdBadge tone="orange">Scheduled: {sub.scheduledChange.target_plan_name}</EdBadge>
              )}
            </div>
            <p className="text-xs ed-muted text-[#4B5563]">
              Current Plan: <strong className="ed-ink text-[#202124]">{sub.planName || 'None'} ({activeBillingCycle})</strong> ·{' '}
              {currencySymbol}
              {activeCyclePrice}/{activeBillingCycle === 'YEARLY' ? 'yr' : 'mo'} · Timezone: {sub.timezone}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {sub.planId && (
              <EdButton
                size="sm"
                disabled={quoteLoading}
                onClick={() => requestQuote(sub.planId, renewActionType)}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {sub.isTrial ? 'Request Activation' : sub.isExpired ? 'Request Renewal' : 'Renew Plan'}
              </EdButton>
            )}
            <EdButton
              size="sm"
              variant="secondary"
              onClick={() => setShowHistory((prev) => !prev)}
            >
              <History className="w-3.5 h-3.5" />
              {showHistory ? 'Hide Payments' : `Payment History (${transactions.length})`}
            </EdButton>
          </div>
        </div>

        {/* Validity Progress Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold ed-ink text-[#202124]">
              {sub.isExpired
                ? 'Subscription expired'
                : sub.isSuspended
                  ? 'Subscription suspended'
                  : `${sub.remainingDays} day${sub.remainingDays === 1 ? '' : 's'} remaining`}
            </span>
            <span className="ed-muted text-[#4B5563]">{sub.progressPercent}% validity remaining</span>
          </div>
          <div className="w-full h-2.5 rounded-full bg-[#F3F4F6] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                sub.isExpired || sub.isSuspended
                  ? 'bg-[#D92D20]'
                  : sub.isTrial
                    ? 'bg-[#2563EB]'
                    : sub.remainingDays <= 7
                      ? 'bg-[#F59E0B]'
                      : 'bg-[#16803C]'
              }`}
              style={{ width: `${sub.isExpired || sub.isSuspended ? 0 : Math.max(4, sub.progressPercent)}%` }}
            />
          </div>
        </div>

        {/* Key Metadata Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-3 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB]">
            <div className="ed-muted text-[#4B5563]">Activated On</div>
            <div className="font-semibold ed-ink text-[#202124] mt-0.5">{sub.activatedAtFormatted}</div>
          </div>
          <div className="p-3 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB]">
            <div className="ed-muted text-[#4B5563]">Current Period Start</div>
            <div className="font-semibold ed-ink text-[#202124] mt-0.5">{sub.currentPeriodStartFormatted}</div>
          </div>
          <div className="p-3 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB]">
            <div className="ed-muted text-[#4B5563]">Expires On</div>
            <div className="font-semibold ed-ink text-[#202124] mt-0.5">{sub.expiresAtFormatted}</div>
          </div>
          <div className="p-3 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB]">
            <div className="ed-muted text-[#4B5563]">Next Renewal</div>
            <div className="font-semibold ed-ink text-[#202124] mt-0.5">
              {sub.nextRenewalDateFormatted} · {currencySymbol}
              {sub.nextRenewalAmount}
            </div>
          </div>
          <div className="p-3 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB]">
            <div className="ed-muted text-[#4B5563]">Billing Mode</div>
            <div className="font-semibold ed-ink text-[#202124] mt-0.5">Request &amp; Admin Approval</div>
          </div>
          <div className="p-3 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB]">
            <div className="ed-muted text-[#4B5563]">Last Payment</div>
            <div className="font-semibold ed-ink text-[#202124] mt-0.5">
              {sub.lastPayment
                ? `${currencySymbol}${(Number(sub.lastPayment.total_paise) / 100).toFixed(2)} (${sub.lastPayment.invoice_number || 'Verified'})`
                : 'No payments yet'}
            </div>
          </div>
        </div>

        {/* Scheduled Plan Change Banner */}
        {sub.scheduledChange && (
          <div className="p-3.5 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/30 text-xs text-[#202124]">
            <strong>Scheduled Plan Change:</strong> Your plan is scheduled to change to{' '}
            <strong>{sub.scheduledChange.target_plan_name}</strong> ({currencySymbol}
            {sub.scheduledChange.target_monthly_price}/mo) on{' '}
            <strong>{new Date(sub.scheduledChange.effective_at).toLocaleDateString('en-IN')}</strong>.
          </div>
        )}

        {/* Current Usage */}
        <div className="flex flex-wrap gap-4 text-xs text-[#4B5563] pt-1 border-t border-[#E5E7EB]">
          <span>Tables: <strong className="text-[#202124]">{usage.tables}</strong></span>
          <span>Menu Items: <strong className="text-[#202124]">{usage.menuItems}</strong></span>
          <span>Active Staff: <strong className="text-[#202124]">{usage.staff}</strong></span>
        </div>
      </EdCard>

      {/* Plan Catalog */}
      <div id="subscription-plans" className="scroll-mt-20">
      <EdCard className="p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-bold ed-ink text-[#202124]">SoftDine Subscription Plans</h3>
            <p className="text-xs ed-muted text-[#4B5563]">
              Previewing <strong>{displayCycle === 'YEARLY' ? 'Yearly' : 'Monthly'}</strong> pricing. Toggling only changes available options below.
            </p>
          </div>
          <div className="inline-flex rounded-xl border border-[#E5E7EB] ed-surface-subtle bg-[#F9FAFB] p-1 text-xs">
            <EdButton
              size="sm"
              variant={displayCycle === 'MONTHLY' ? 'primary' : 'ghost'}
              onClick={() => setDisplayCycle('MONTHLY')}
            >
              Monthly
            </EdButton>
            <EdButton
              size="sm"
              variant={displayCycle === 'YEARLY' ? 'primary' : 'ghost'}
              onClick={() => setDisplayCycle('YEARLY')}
            >
              Yearly
            </EdButton>
          </div>
        </div>

        <div className="grid md:grid-cols-3 gap-4 items-stretch">
          {plans.map((p) => {
            const price = displayCycle === 'YEARLY' ? Number(p.annual_price) : Number(p.monthly_price);
            const classified = classifyPlanCard({
              currentPlanId: sub.planId,
              currentMonthlyPrice: Number(sub.monthlyPrice ?? 0),
              currentBillingCycle: activeBillingCycle,
              targetPlanId: p.id,
              targetMonthlyPrice: Number(p.monthly_price),
              displayCycle,
              scheduledPlanId: sub.scheduledChange?.target_plan_id ?? null,
              isTrial: Boolean(sub.isTrial),
              isExpired: Boolean(sub.isExpired),
            });

            return (
              <div
                key={`${p.id}-${displayCycle}`}
                className={`h-full p-4 rounded-2xl border flex flex-col justify-between gap-4 ${
                  classified.isCurrent
                    ? 'ed-surface-subtle bg-[#FFF8F1] border-[#FC8019] shadow-xs'
                    : 'ed-surface-subtle bg-white border-[#E5E7EB]'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-bold ed-ink text-[#202124] text-sm leading-snug whitespace-nowrap">
                      {p.name}
                    </div>
                    <span className="shrink-0">
                      <EdBadge tone={classified.badgeTone}>{classified.badgeLabel}</EdBadge>
                    </span>
                  </div>
                  <div className="font-mono text-lg font-extrabold text-[#FC8019]">
                    {currencySymbol}
                    {price.toLocaleString('en-IN')}
                    <span className="text-xs font-medium ed-muted text-[#4B5563]">
                      /{displayCycle === 'YEARLY' ? 'yr' : 'mo'}
                    </span>
                  </div>
                  <p className="text-xs ed-muted text-[#374151] leading-relaxed min-h-[2.5rem]">{p.description}</p>
                  <ul className="text-xs ed-ink text-[#202124] space-y-1.5 pt-1 border-t border-[#E5E7EB]/50">
                    <li>Tables: <strong>{formatLimit(Number(p.max_tables))}</strong></li>
                    <li>Menu Items: <strong>{formatLimit(Number(p.max_menu_items))}</strong></li>
                    <li>Staff Accounts: <strong>{formatLimit(Number(p.max_staff))}</strong></li>
                    <li>Wait &amp; Play Games: <strong>{Number(p.games_enabled) === 1 ? 'Included' : 'Not included'}</strong></li>
                    <li>Analytics &amp; Inventory: <strong>{Number(p.analytics_enabled) === 1 ? 'Included' : 'Basic'}</strong></li>
                  </ul>
                </div>

                <EdButton
                  size="sm"
                  variant={classified.isCurrent ? 'secondary' : classified.relation === 'DOWNGRADE' ? 'ghost' : 'primary'}
                  disabled={quoteLoading || classified.isScheduled}
                  onClick={() => requestQuote(p.id, classified.actionType)}
                  className="w-full"
                >
                  {classified.relation === 'CURRENT' && <RefreshCw className="w-3.5 h-3.5" />}
                  {classified.relation === 'SWITCH_BILLING' && <ArrowLeftRight className="w-3.5 h-3.5" />}
                  {classified.relation === 'UPGRADE' && <ArrowUpRight className="w-3.5 h-3.5" />}
                  {classified.relation === 'DOWNGRADE' && <ArrowDownRight className="w-3.5 h-3.5" />}
                  {classified.buttonLabel}
                </EdButton>
              </div>
            );
          })}
        </div>
      </EdCard>
      </div>

      {/* Subscription Requests History */}
      <EdCard className="p-5 sm:p-6 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ClipboardList className="w-4 h-4 text-[#FC8019]" />
            <h3 className="text-sm font-bold ed-ink text-[#202124]">Subscription Requests</h3>
          </div>
          <span className="text-xs ed-muted text-[#4B5563]">{requests.length} total</span>
        </div>

        {requests.length === 0 ? (
          <p className="text-xs ed-muted text-[#4B5563]">No subscription requests submitted yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#E5E7EB]/60 ed-muted text-[#4B5563]">
                  <th className="py-2 pr-4 whitespace-nowrap">Reference</th>
                  <th className="py-2 pr-4 whitespace-nowrap">Type</th>
                  <th className="py-2 pr-4 whitespace-nowrap">Requested Plan</th>
                  <th className="py-2 pr-4 whitespace-nowrap">Estimated</th>
                  <th className="py-2 pr-4 whitespace-nowrap">Approved</th>
                  <th className="py-2 pr-4 whitespace-nowrap">Status</th>
                  <th className="py-2 pr-4 whitespace-nowrap">Effective Date</th>
                  <th className="py-2 pr-4 whitespace-nowrap">Admin Response</th>
                  <th className="py-2 text-right whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => (
                  <tr key={r.id} className="border-b border-[#E5E7EB]/30">
                    <td className="py-2.5 pr-4 font-mono font-semibold ed-ink text-[#202124] whitespace-nowrap">{r.request_ref}</td>
                    <td className="py-2.5 pr-4 ed-ink text-[#202124] whitespace-nowrap">{r.request_type.replace(/_/g, ' ')}</td>
                    <td className="py-2.5 pr-4 font-medium ed-ink text-[#202124] whitespace-nowrap">
                      {r.requested_plan_name} ({r.billing_cycle})
                    </td>
                    <td className="py-2.5 pr-4 font-mono ed-ink text-[#202124] whitespace-nowrap">
                      {currencySymbol}
                      {(Number(r.estimated_total_paise) / 100).toFixed(2)}
                    </td>
                    <td className="py-2.5 pr-4 font-mono ed-ink text-[#202124] whitespace-nowrap">
                      {r.final_amount_paise !== null && r.final_amount_paise !== undefined
                        ? `${currencySymbol}${(Number(r.final_amount_paise) / 100).toFixed(2)}`
                        : '—'}
                    </td>
                    <td className="py-2.5 pr-4 whitespace-nowrap">
                      <EdBadge tone={statusTone(r.status, 30)}>{r.status}</EdBadge>
                    </td>
                    <td className="py-2.5 pr-4 ed-muted text-[#4B5563] whitespace-nowrap">
                      {r.confirmed_effective_at
                        ? new Date(r.confirmed_effective_at).toLocaleDateString('en-IN')
                        : 'After admin approval'}
                    </td>
                    <td className="py-2.5 pr-4 ed-muted text-[#4B5563] min-w-[180px]">
                      {r.rejection_reason || r.admin_response || '—'}
                    </td>
                    <td className="py-2.5 text-right whitespace-nowrap">
                      {['PENDING', 'UNDER_REVIEW', 'AWAITING_PAYMENT'].includes(r.status) && (
                        <EdButton size="sm" variant="ghost" onClick={() => handleCancelRequest(r)}>
                          <XCircle className="w-3.5 h-3.5" /> Cancel
                        </EdButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </EdCard>

      {/* Payment History */}
      {showHistory && (
        <EdCard className="p-5 sm:p-6 space-y-3">
          <h3 className="text-sm font-bold ed-ink text-[#202124]">Subscription Payment History &amp; Invoices</h3>
          {transactions.length === 0 ? (
            <p className="text-xs ed-muted text-[#4B5563]">No subscription payments recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB]/60 ed-muted text-[#4B5563]">
                    <th className="py-2 pr-3 whitespace-nowrap">Invoice</th>
                    <th className="py-2 pr-3 whitespace-nowrap">Plan</th>
                    <th className="py-2 pr-3 whitespace-nowrap">Type</th>
                    <th className="py-2 pr-3 whitespace-nowrap">Method</th>
                    <th className="py-2 pr-3 whitespace-nowrap">Amount</th>
                    <th className="py-2 pr-3 whitespace-nowrap">Status</th>
                    <th className="py-2 pr-3 whitespace-nowrap">Date</th>
                    <th className="py-2 text-right whitespace-nowrap">Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.map((tx) => (
                    <tr key={tx.id} className="border-b border-[#E5E7EB]/30">
                      <td className="py-2.5 pr-3 font-mono font-semibold ed-ink text-[#202124] whitespace-nowrap">
                        {tx.invoice_number || tx.id.slice(0, 12)}
                      </td>
                      <td className="py-2.5 pr-3 ed-ink text-[#202124] whitespace-nowrap">{tx.plan_name}</td>
                      <td className="py-2.5 pr-3 ed-ink text-[#202124] whitespace-nowrap">{tx.payment_type}</td>
                      <td className="py-2.5 pr-3 ed-ink text-[#202124] whitespace-nowrap">{tx.payment_method}</td>
                      <td className="py-2.5 pr-3 font-mono ed-ink text-[#202124] whitespace-nowrap">
                        {currencySymbol}
                        {(Number(tx.total_paise) / 100).toFixed(2)}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <EdBadge tone={tx.payment_status === 'PAID' ? 'green' : tx.payment_status === 'PENDING' ? 'orange' : 'danger'}>
                          {tx.payment_status}
                        </EdBadge>
                      </td>
                      <td className="py-2.5 pr-3 ed-muted text-[#4B5563] whitespace-nowrap">
                        {new Date(tx.verified_at || tx.created_at).toLocaleDateString('en-IN')}
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        {tx.payment_status === 'PAID' && (
                          <EdButton
                            size="sm"
                            variant="ghost"
                            onClick={() => handleDownloadInvoice(tx.id, tx.invoice_number)}
                          >
                            <Download className="w-3.5 h-3.5" /> Invoice
                          </EdButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </EdCard>
      )}

      {/* Confirm Subscription Request Modal */}
      <EdDialog
        open={Boolean(quoteData)}
        onClose={() => !submitting && setQuoteData(null)}
        title="Confirm Subscription Request"
        subtitle={quoteData?.payload?.actionType?.replace(/_/g, ' ')}
        maxWidth="max-w-lg"
      >
        {quoteData && (
          <div className="space-y-4 text-xs text-[#202124]">
            <div className="grid grid-cols-2 gap-2.5 p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
              <div>
                <span className="text-[#4B5563]">Existing Subscription:</span>{' '}
                <strong>{quoteData.summary.currentPlanName} ({quoteData.summary.currentBillingCycle})</strong>
              </div>
              <div>
                <span className="text-[#4B5563]">Requested Subscription:</span>{' '}
                <strong>{quoteData.summary.targetPlanName} ({quoteData.summary.requestedBillingCycle})</strong>
              </div>
              <div>
                <span className="text-[#4B5563]">Current Price:</span>{' '}
                <strong>{currencySymbol}{Number(quoteData.summary.currentPlanPrice).toLocaleString('en-IN')}</strong>
              </div>
              <div>
                <span className="text-[#4B5563]">Requested Standard Price:</span>{' '}
                <strong>{currencySymbol}{Number(quoteData.summary.requestedStandardPrice ?? quoteData.summary.newPlanPrice).toLocaleString('en-IN')}</strong>
              </div>
              <div>
                <span className="text-[#4B5563]">Request Type:</span>{' '}
                <strong>{quoteData.payload.actionType.replace(/_/g, ' ')}</strong>
              </div>
              <div>
                <span className="text-[#4B5563]">Requested Duration:</span>{' '}
                <strong>{quoteData.summary.requestedDurationMonths ?? 1} month{(quoteData.summary.requestedDurationMonths ?? 1) === 1 ? '' : 's'}</strong>
              </div>
              <div>
                <span className="text-[#4B5563]">Remaining Validity:</span>{' '}
                <strong>{quoteData.summary.remainingDays} days</strong>
              </div>
              <div>
                <span className="text-[#4B5563]">Activation / Expiry Date:</span>{' '}
                <strong>After admin approval</strong>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/30 space-y-1.5">
              <div className="flex justify-between text-[#202124]">
                <span>Requested Plan Standard Price</span>
                <span className="font-mono font-semibold">
                  {currencySymbol}{Number(quoteData.summary.requestedStandardPrice ?? quoteData.summary.newPlanPrice).toFixed(2)}
                </span>
              </div>
              {Number(quoteData.summary.unusedCreditAmount ?? 0) > 0 && (
                <div className="flex justify-between text-[#15803D]">
                  <span>Unused Credit ({quoteData.summary.currentPlanName} {quoteData.summary.currentBillingCycle})</span>
                  <span className="font-mono font-semibold">
                    -{currencySymbol}{Number(quoteData.summary.unusedCreditAmount).toFixed(2)}
                  </span>
                </div>
              )}
              {quoteData.summary.taxAmount > 0 && (
                <div className="flex justify-between text-[#4B5563]">
                  <span>Estimated Taxes</span>
                  <span className="font-mono">{currencySymbol}{quoteData.summary.taxAmount.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between text-sm font-bold text-[#202124] pt-1.5 border-t border-[#FC8019]/20">
                <span>Estimated Final Amount</span>
                <span className="font-mono text-[#C45100]">{currencySymbol}{quoteData.summary.totalPayable.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-[11px] text-[#4B5563]">
                <span>Expected Renewal Amount</span>
                <span className="font-mono">{currencySymbol}{Number(quoteData.summary.nextRenewalAmount).toLocaleString('en-IN')}</span>
              </div>
            </div>

            <p className="p-3 rounded-xl bg-[#EFF6FF] border border-[#2563EB]/20 text-[#1E40AF] font-medium">
              Our team will review your request and contact you regarding payment and subscription activation.
            </p>

            {quoteData.summary.featuresGained.length > 0 && (
              <div className="text-[#15803D] space-y-1">
                <div className="font-semibold flex items-center gap-1"><Sparkles className="w-3.5 h-3.5" /> Features Gained After Approval</div>
                <ul className="list-disc list-inside">{quoteData.summary.featuresGained.map((f: string) => <li key={f}>{f}</li>)}</ul>
              </div>
            )}

            {quoteData.summary.featuresLost.length > 0 && (
              <div className="text-[#B45309] space-y-1">
                <div className="font-semibold flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> Features Lost on Next Cycle</div>
                <ul className="list-disc list-inside">{quoteData.summary.featuresLost.map((f: string) => <li key={f}>{f}</li>)}</ul>
              </div>
            )}

            {quoteData.summary.exceededLimits.length > 0 && (
              <div className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/30 text-[#B42318] space-y-1">
                <div className="font-bold flex items-center gap-1"><ShieldAlert className="w-3.5 h-3.5" /> Resource Limit Warning</div>
                <p>Your restaurant currently exceeds the requested plan limits. Existing resources and history will be preserved, but adding beyond limits will be restricted once the downgrade takes effect:</p>
                <ul className="list-disc list-inside">
                  {quoteData.summary.exceededLimits.map((lim: any) => (
                    <li key={lim.resource}>{lim.resource}: {lim.current} active / {lim.limit} allowed</li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <label className="block text-[#4B5563] mb-1">Optional Note for SoftDine Team</label>
              <textarea
                rows={2}
                maxLength={500}
                value={ownerNote}
                onChange={(e) => setOwnerNote(e.target.value)}
                placeholder="Preferred contact time, billing details, or questions..."
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white text-xs text-[#202124]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <EdButton variant="ghost" disabled={submitting} onClick={() => setQuoteData(null)}>Cancel</EdButton>
              <EdButton disabled={submitting} onClick={handleSubmitPlanRequest}>
                <Send className="w-3.5 h-3.5" />
                {submitting ? 'Submitting...' : 'Submit Plan Request'}
              </EdButton>
            </div>
          </div>
        )}
      </EdDialog>
    </div>
  );
}

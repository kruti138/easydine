import { formAction as globalFormAction } from '../../lib/async-action';
import { EdButton as GlobalButton } from '../ui/Primitives';
import { CheckCircle2, CreditCard, FileText, Receipt, Star } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { EdBadge, EdButton, EdCard, EdEmptyState } from '../ui/Primitives';
import { apiFetch } from '../../lib/api';
import { t, type LanguageCode } from '../../lib/i18n';
import { soundFx } from '../../lib/sound';

import { loadRazorpaySdk } from '../../lib/razorpay-checkout';

interface CustomerBillTabProps {
  slug: string;
  lang: LanguageCode;
  sym: string;
  restaurant: any;
  table: any;
  tableSession: { id: string; customerSessionId: string };
  orders: any[];
  bill: any;
  payments: any[];
  reviews: any[];
  onBillUpdated: (bill: any) => void;
  onPaymentAdded: (payment: any) => void;
  onReviewAdded: (review: any) => void;
  onGenerateOrRefreshBill: () => void;
  showToast: (msg: string) => void;
}

export function CustomerBillTab({
  slug,
  lang,
  sym,
  restaurant,
  table,
  tableSession,
  orders,
  bill,
  payments,
  reviews,
  onBillUpdated,
  onPaymentAdded,
  onReviewAdded,
  onGenerateOrRefreshBill,
  showToast,
}: CustomerBillTabProps) {
  const [tipAmount, setTipAmount] = useState<number|null>(null);
  const [payMethod, setPayMethod] = useState<'CASH' | 'RAZORPAY'>('CASH');
  const pendingOnline = payments.some(p=>p.status==='PENDING_ONLINE');
  const pendingCash = payments.some(p=>p.status==='PENDING_COLLECTION');
  const currentTip = pendingOnline ? Number(bill?.tip_amount || 0) : tipAmount ?? Number(bill?.tip_amount || 0);
  const displayAmount = Number(bill?.total_amount || 0) - Number(bill?.tip_amount || 0) + currentTip;
  const [paying, setPaying] = useState(false);
  const [paymentError, setPaymentError] = useState('');
  const [receiptEmail, setReceiptEmail] = useState('');
  const [sendingReceipt, setSendingReceipt] = useState(false);
  const [emailedBillId, setEmailedBillId] = useState<string>();

  const [revName, setRevName] = useState('');
  const [revFood, setRevFood] = useState(5);
  const [revService, setRevService] = useState(5);
  const [revClean, setRevClean] = useState(5);
  const [revOverall, setRevOverall] = useState(5);
  const [revComment, setRevComment] = useState('');
  const [revSubmitted, setRevSubmitted] = useState(false);

  const receiptLabels = {
    en: ['Receipt email address (optional)', 'Email receipt', 'Receipt queued for delivery'],
    gu: ['રસીદ માટે ઈમેલ સરનામું', 'રસીદ ઈમેલ કરો', 'રસીદ મોકલવા માટે તૈયાર છે'],
    hi: ['रसीद के लिए ईमेल पता', 'रसीद ईमेल करें', 'रसीद भेजने के लिए तैयार है'],
  }[lang];

  const emailReceipt = async () => {
    if (!tableSession || !bill || bill.status !== 'PAID' || sendingReceipt || emailedBillId === bill.id) return;
    setSendingReceipt(true);
    try {
      await apiFetch(`/api/public/r/${encodeURIComponent(slug)}/bill/receipt-email`, {
        method: 'POST',
        body: JSON.stringify({ billId: bill.id, tableSessionId: tableSession.id, email: receiptEmail, language: lang }),
      });
      setEmailedBillId(bill.id);
      setReceiptEmail('');
      showToast(receiptLabels[2]);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to request a receipt');
    } finally {
      setSendingReceipt(false);
    }
  };

  const payBill = async () => {
    if (!tableSession || !bill || paying) return;
    setPaying(true);
    setPaymentError('');
    try {
      if (payMethod === 'RAZORPAY') {
        const checkout = await apiFetch<{
          checkoutRequired: boolean;
          keyId: string;
          razorpayOrderId: string;
          amount: number;
          currency: string;
        }>(`/api/public/r/${slug}/bill/pay`, {
          method: 'POST',
          body: JSON.stringify({
            tableSessionId: tableSession.id,
            billId: bill.id,
            method: 'RAZORPAY',
            tipAmount:currentTip,
          }),
        });
        if (!checkout.checkoutRequired) throw new Error('Unable to initialize Razorpay checkout');
        await loadRazorpaySdk();
        const RazorpayConstructor = (window as any).Razorpay;
        if (!RazorpayConstructor) throw new Error('Razorpay checkout is unavailable');
        await new Promise<void>((resolve, reject) => {
          const rzp = new RazorpayConstructor({
            key: checkout.keyId,
            amount: checkout.amount,
            currency: checkout.currency,
            name: restaurant?.name || 'EasyDine',
            description: `Bill ${bill.bill_number}`,
            order_id: checkout.razorpayOrderId,
            handler: async (response: {
              razorpay_order_id: string;
              razorpay_payment_id: string;
              razorpay_signature: string;
            }) => {
              try {
                const verified = await apiFetch<{ bill: any; payment: any }>(`/api/public/r/${slug}/bill/pay`, {
                  method: 'POST',
                  body: JSON.stringify({
                    tableSessionId: tableSession.id,
                    billId: bill.id,
                    method: 'RAZORPAY',
                    tipAmount:currentTip,
                    razorpayOrderId: response.razorpay_order_id,
                    razorpayPaymentId: response.razorpay_payment_id,
                    razorpaySignature: response.razorpay_signature,
                  }),
                });
                onBillUpdated(verified.bill);
                onPaymentAdded(verified.payment);
                soundFx.win();
                showToast('Razorpay Test payment verified!');
                resolve();
              } catch (err) {
                reject(err);
              }
            },
            modal: { ondismiss: () => reject(new Error('Checkout closed. Verify payment status before trying another payment')) },
            theme: { color: restaurant?.primaryColor || '#FC8019' },
          });
          rzp.open();
        });
        return;
      }
      const res = await apiFetch<{ bill: any; payment: any }>(`/api/public/r/${slug}/bill/pay`, {
        method: 'POST',
        body: JSON.stringify({
          tableSessionId: tableSession.id,
          billId: bill.id,
          method: payMethod,
          tipAmount:currentTip,
        }),
      });
      onBillUpdated(res.bill);
      onPaymentAdded(res.payment);
      soundFx.win();
      showToast('Cash collection requested. Please pay the cashier.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Payment error';
      setPaymentError(msg);
      showToast(msg);
    } finally {
      setPaying(false);
    }
  };

  const submitReview = async (e: FormEvent) => {
    e.preventDefault();
    if (!tableSession) return;
    try {
      const res = await apiFetch<{ review: any }>(`/api/public/r/${slug}/reviews`, {
        method: 'POST',
        body: JSON.stringify({
          tableSessionId: tableSession.id,
          customerName: revName.trim() || `Table ${table.tableNumber} Guest`,
          foodRating: revFood,
          serviceRating: revService,
          cleanlinessRating: revClean,
          overallRating: revOverall,
          comment: revComment,
        }),
      });
      onReviewAdded(res.review);
      setRevSubmitted(true);
      soundFx.correct();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit review');
    }
  };

  return (
    <div className="space-y-6 max-w-2xl mx-auto">
      <EdCard className="p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-[#C45100]">{restaurant.name} · Table {table.tableNumber}</div>
            <h2 className="text-xl font-extrabold text-[#202124]">Table Bill &amp; Checkout</h2>
            <p className="text-xs text-[#686B78] font-mono mt-0.5">
              {bill ? `Reference: ${bill.bill_number}` : 'Generate your authoritative GST bill from placed orders'}
            </p>
          </div>
          <EdButton variant="outline" size="sm" onClick={onGenerateOrRefreshBill}>
            {bill ? 'Refresh Bill' : 'Generate Bill'}
          </EdButton>
        </div>

        {!bill ? (
          <EdEmptyState
            icon={<Receipt className="w-6 h-6" />}
            title="No bill generated yet"
            description="Place an order first, then click Generate Bill when you are ready to review and settle your check."
          />
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#686B78]">Payment Status</span>
              <EdBadge
                tone={
                  bill.status === 'PAID'
                    ? 'green'
                    : payments.some((p) => p.status === 'PENDING')
                    ? 'warning'
                    : 'orange'
                }
              >
                {bill.status}
              </EdBadge>
            </div>

            {orders.length > 0 && (
              <div className="rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] p-3.5 space-y-2 text-xs">
                {orders.flatMap((o) => o.items || []).map((oi: any, idx: number) => (
                  <div key={oi.id || idx} className="flex justify-between gap-2 text-[#202124]">
                    <span>
                      {oi.quantity}× {oi.item_name} {oi.variant_name ? `(${oi.variant_name})` : ''}
                    </span>
                    <span className="font-mono text-[#686B78]">{oi.status}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2 text-sm border-y border-[#E5E7EB] py-4 font-mono">
              <div className="flex justify-between text-[#686B78]">
                <span>Subtotal</span>
                <span>
                  {sym}
                  {Number(bill.subtotal).toFixed(2)}
                </span>
              </div>
              {bill.discount_amount > 0 && (
                <div className="flex justify-between text-[#15803D]">
                  <span>Discount</span>
                  <span>
                    -{sym}
                    {Number(bill.discount_amount).toFixed(2)}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-[#686B78]">
                <span>GST ({restaurant.taxRate}%)</span>
                <span>
                  {sym}
                  {Number(bill.gst_amount).toFixed(2)}
                </span>
              </div>
              {bill.service_charge > 0 && (
                <div className="flex justify-between text-[#686B78]">
                  <span>Service Charge</span>
                  <span>
                    {sym}
                    {Number(bill.service_charge).toFixed(2)}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-[#202124] font-extrabold text-base pt-2 border-t border-[#E5E7EB]">
                <span>Authoritative Total</span>
                <span>
                  {sym}
                  {(bill.status==='PAID' ? Number(bill.total_amount) : displayAmount).toFixed(2)}
                </span>
              </div>
            </div>

            {paymentError && (
              <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-xs text-[#D92D20] font-medium">
                {paymentError}
              </div>
            )}

            {bill.status === 'PAID' ? (
              <div className="p-4 rounded-2xl bg-[#ECFDF5] border border-[#16803C]/25 space-y-3">
                <div className="flex items-center gap-2 text-[#15803D] font-bold text-sm">
                  <CheckCircle2 className="w-5 h-5" /> Payment Verified · Receipt Ready
                </div>
                <EdButton
                  variant="success"
                  size="sm"
                  onClick={async () => {
                    const flatItems = orders.flatMap((o) => o.items || []);
                    try {
                      const { downloadPdfReceipt } = await import('../../lib/receipt');
                      downloadPdfReceipt({
                        restaurantName: restaurant.name,
                        address: restaurant.address,
                        billNumber: bill.bill_number,
                        tableNumber: table.tableNumber,
                        items: flatItems,
                        subtotal: bill.subtotal,
                        discount: bill.discount_amount,
                        gst: bill.gst_amount,
                        serviceCharge: bill.service_charge,
                        tip: bill.tip_amount,
                        total: bill.total_amount,
                        currencySymbol: sym,
                        paymentMethod: payments[0]?.method || 'PAID',
                        receiptNumber: payments[0]?.receipt_number,
                      });
                    } catch {
                      showToast('Unable to download receipt. Please retry.');
                    }
                  }}
                >
                  <FileText className="w-4 h-4" /> {t(lang, 'downloadPdf')}
                </EdButton>

                {restaurant.receiptEmailEnabled !== false && emailedBillId !== bill.id && (
                  <form
                    className="flex flex-wrap items-center gap-2 pt-1"
                    onSubmit={globalFormAction((event) => {
                      event.preventDefault();
                      return emailReceipt();
                    })}
                  >
                    <input
                      type="email"
                      required
                      maxLength={254}
                      autoComplete="email"
                      aria-label={receiptLabels[0]}
                      placeholder={receiptLabels[0]}
                      value={receiptEmail}
                      onChange={(event) => setReceiptEmail(event.target.value)}
                      className="flex-1 min-w-[200px] px-3 py-2 rounded-xl bg-white border border-[#E5E7EB] text-xs text-[#202124]"
                    />
                    <EdButton type="submit" variant="outline" size="sm" disabled={sendingReceipt}>
                      {receiptLabels[1]}
                    </EdButton>
                  </form>
                )}
              </div>
            ) : bill.status==='PARTIAL' || pendingCash || bill.settlement?.status==='REVIEW_REQUIRED' ? (
              <p>{pendingCash ? 'Cash collection requested.' : 'Please see the cashier.'} Outstanding {sym}{Number(bill.settlement?.outstanding ?? bill.total_amount).toFixed(2)}</p>
            ) : (
              <div className="space-y-4">
                {pendingOnline && <p>Online payment pending. Use the original checkout or contact the cashier.</p>}
                <div>
                  <span className="block text-xs font-semibold text-[#686B78] mb-2">Add Optional Tip</span>
                  <div className="flex flex-wrap gap-2">
                    {[0, 30, 50, 100].map((amt) => (
                      <GlobalButton unstyled
                        key={amt}
                        type="button"
                        disabled={pendingOnline || paying}
                        onClick={() => setTipAmount(amt)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-mono font-bold border cursor-pointer ${
                          currentTip === amt
                            ? 'bg-[#FC8019] border-[#FC8019] text-white'
                            : 'bg-white border-[#E5E7EB] text-[#202124]'
                        }`}
                      >
                        {amt === 0 ? 'No Tip' : `+${sym}${amt}`}
                      </GlobalButton>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="block text-xs font-semibold text-[#686B78] mb-2">Payment Method</span>
                  <div className="grid grid-cols-2 gap-2.5">
                    {(['CASH', 'RAZORPAY'] as const).map((m) => (
                      <GlobalButton unstyled
                        key={m}
                        type="button"
                        disabled={paying || (pendingOnline && m==='CASH') || (m==='RAZORPAY' && bill.razorpayEnabled===false)}
                        onClick={() => setPayMethod(m)}
                        className={`py-3 px-3 rounded-xl text-xs font-bold border flex items-center justify-center gap-1.5 cursor-pointer ${
                          payMethod === m
                            ? 'bg-[#FFF3E8] border-[#FC8019] text-[#C45100]'
                            : 'bg-white border-[#E5E7EB] text-[#202124]'
                        }`}
                      >
                        <CreditCard className="w-4 h-4" />
                        {m === 'RAZORPAY' ? 'Razorpay (Test)' : 'Cash at Table'}
                      </GlobalButton>
                    ))}
                  </div>
                </div>

                <EdButton disabled={paying || (pendingOnline && payMethod==='CASH') || (bill.razorpayEnabled===false && payMethod==='RAZORPAY')} onClick={payBill} className="w-full" size="lg">
                  {paying
                    ? 'Processing Payment...'
                    : payMethod === 'CASH'
                    ? 'Request Cash Collection'
                    : `Pay ${sym}${(displayAmount).toFixed(2)} via Razorpay`}
                </EdButton>
              </div>
            )}
          </div>
        )}
      </EdCard>

      <EdCard className="p-5 sm:p-6 space-y-4">
        <div>
          <h3 className="text-base font-bold text-[#202124]">{t(lang, 'feedbackTitle')}</h3>
          <p className="text-xs text-[#686B78] mt-0.5">Share your dine-in feedback directly with {restaurant.name}.</p>
        </div>

        {revSubmitted ? (
          <div className="p-4 rounded-xl bg-[#ECFDF5] border border-[#16803C]/25 text-[#15803D] text-sm font-medium">
            Thank you for rating your experience!
          </div>
        ) : (
          <form onSubmit={globalFormAction(submitReview)} className="space-y-4">
            <input
              type="text"
              value={revName}
              onChange={(e) => setRevName(e.target.value)}
              placeholder="Your Name (optional)"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-sm text-[#202124]"
            />
            <div className="grid grid-cols-2 gap-3">
              {[
                { label: 'Food Quality', val: revFood, set: setRevFood },
                { label: 'Service', val: revService, set: setRevService },
                { label: 'Cleanliness', val: revClean, set: setRevClean },
                { label: 'Overall', val: revOverall, set: setRevOverall },
              ].map((r) => (
                <div key={r.label} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
                  <div className="text-xs font-semibold text-[#686B78] mb-1.5">{r.label}</div>
                  <div className="flex gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <GlobalButton unstyled
                        key={n}
                        type="button"
                        onClick={() => r.set(n)}
                        className="p-0.5 cursor-pointer"
                        aria-label={`${r.label} ${n} stars`}
                      >
                        <Star className={`w-4 h-4 ${n <= r.val ? 'text-[#FC8019] fill-[#FC8019]' : 'text-[#D1D5DB]'}`} />
                      </GlobalButton>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <textarea
              rows={3}
              value={revComment}
              onChange={(e) => setRevComment(e.target.value)}
              placeholder="Share what you loved or how we can improve..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-sm text-[#202124]"
            />
            <EdButton type="submit" className="w-full">
              Submit Feedback
            </EdButton>
          </form>
        )}

        {reviews.length > 0 && (
          <div className="pt-4 border-t border-[#E5E7EB] space-y-2.5">
            <div className="text-xs font-bold text-[#686B78]">Recent Guest Reviews</div>
            {reviews.slice(0, 3).map((rv) => (
              <div key={rv.id} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs">
                <div className="flex justify-between font-bold text-[#202124]">
                  <span>{rv.customer_name}</span>
                  <span className="text-[#C45100]">★ {rv.overall_rating}/5</span>
                </div>
                {rv.comment && <p className="text-[#686B78] mt-1">{rv.comment}</p>}
                {rv.owner_reply && <p className="text-[#15803D] font-medium mt-1.5">Owner reply: {rv.owner_reply}</p>}
              </div>
            ))}
          </div>
        )}
      </EdCard>
    </div>
  );
}

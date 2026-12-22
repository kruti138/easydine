import { EdButton as GlobalButton } from '../components/ui/Primitives';
import { confirmAction } from '../components/ui/ConfirmAction';
import { CreditCard, FileText, LogOut, Printer, Receipt, Settings, Split } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { EdBadge, EdButton, EdCard, EdEmptyState, EdSearchBar } from '../components/ui/Primitives';
import { apiFetch, getSocket } from '../lib/api';
import { loadRazorpaySdk } from '../lib/razorpay-checkout';

interface CashierWorkspaceProps {
  user: { id?: string; name: string; email?: string; phone?: string; role: string; preferences?: UserPreferences };
  onUserUpdated?: (updated: { name?: string; phone?: string; preferences?: UserPreferences }) => void;
  onLogout: () => void;
  onNavigateHome: () => void;
}

export function CashierWorkspace({ user, onUserUpdated, onLogout, onNavigateHome }: CashierWorkspaceProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [restaurant, setRestaurant] = useState<any>(null);
  const [activeSessions, setActiveSessions] = useState<any[]>([]);
  const [bills, setBills] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [collectionStats, setCollectionStats] = useState<any[]>([]);
  const [selectedBill, setSelectedBill] = useState<any | null>(null);
  const [billSearch, setBillSearch] = useState('');
  const [splitCount, setSplitCount] = useState(2);
  const [discountInput, setDiscountInput] = useState(0);
  const [tipInput, setTipInput] = useState(0);
  const [payMethod, setPayMethod] = useState<'CASH' | 'UPI' | 'CARD' | 'RAZORPAY'>('CASH');
  const [feedback, setFeedback] = useState('');

  const [failure,setFailure]=useState('');
  const [busy,setBusy]=useState(false);
  const [fresh,setFresh]=useState(false);
  const [onlineEnabled,setOnlineEnabled]=useState(false);
  const lock=useRef(false);
  const snapshot=useRef<AbortController | null>(null);
  const requestedBill=useRef<string | null>(null);
  const loadData = async () => {
    snapshot.current?.abort();
    const controller=new AbortController();
    snapshot.current=controller;
    try {
      const data=await apiFetch<any>('/api/cashier/overview',{signal:controller.signal});
      if(controller.signal.aborted) return;
      setRestaurant(data.restaurant);
      setActiveSessions(data.activeSessions);
      setBills(data.bills);
      setPayments(data.payments);
      setCollectionStats(data.collectionStats);
      setOnlineEnabled(data.razorpayEnabled===true);
      const wanted=requestedBill.current;
      requestedBill.current=null;
      setSelectedBill((current:any)=> wanted || current
        ? data.bills.find((b:any)=>b.id===(wanted ?? current.id)) ?? null : data.bills[0] ?? null);
      setFresh(true);
    } catch {
      if(controller.signal.aborted) return;
      setFresh(false);
      setFailure('Could not refresh payments. Check your connection and refresh before collecting.');
    }
  };
  useEffect(()=>{
    loadData();
    const socket=getSocket();
    let timer:ReturnType<typeof setTimeout>;
    const refresh=()=>{clearTimeout(timer);timer=setTimeout(loadData,80);};
    const events=['connect','table:changed','bill:updated','bill:paid','service:created'];
    events.forEach(name=>socket.on(name,refresh));
    return ()=>{
      clearTimeout(timer);
      snapshot.current?.abort();
      events.forEach(name=>socket.off(name,refresh));
    };
  },[]);
  useEffect(()=>{
    setDiscountInput(Number(selectedBill?.discount_amount || 0));
    setTipInput(Number(selectedBill?.tip_amount || 0));
    setSplitCount(Number(selectedBill?.split_count || 1));
  },[selectedBill?.id,selectedBill?.discount_amount,selectedBill?.tip_amount,selectedBill?.split_count]);

  const state=selectedBill?.settlement;
  const nextShare=state?.splits.find((share:any)=>share.remaining>0);
  const dirty=state?.canAdjust && (discountInput!==Number(selectedBill.discount_amount) || tipInput!==Number(selectedBill.tip_amount));
  const receipt=selectedBill?.payments?.find((p:any)=>['PAID','PARTIALLY_REFUND_PROCESSED','REFUND_PROCESSED'].includes(p.status));
  const run = async (operation:()=>Promise<string>)=>{
    if(lock.current) return;
    lock.current=true;
    setBusy(true);
    setFailure('');
    setFeedback('');
    try { setFeedback(await operation()); }
    catch(err:any) {
      setFailure(err.status && err.status<500 ? err.message : 'Unable to confirm this operation. Check payment history before retrying.');
    } finally {
      setFresh(false);
      await loadData();
      lock.current=false;
      setBusy(false);
    }
  };
  const post=(action:string,body:object={})=>apiFetch<any>('/api/cashier/bills/'+selectedBill.id+'/'+action,{
    method:'POST',body:JSON.stringify(body),
  });
  const generateBill=(tableSessionId:string)=>run(async()=>{
    const result=await apiFetch<any>('/api/cashier/bills/generate',{method:'POST',body:JSON.stringify({tableSessionId})});
    requestedBill.current=result.bill.id;
    return 'Bill opened.';
  });
  const applySplit=()=>run(async()=>{
    await post('split',{splitCount});
    return 'Split updated.';
  });
  const applyDiscountTip=()=>run(async()=>{
    await post('discount',{discountAmount:discountInput,tipAmount:tipInput});
    return 'Discount and tip updated.';
  });
  const reconcile=async()=>{
    const result=await post('reconcile');
    if(!result.settled) { setFailure(result.message); return ''; }
    return result.message;
  };
  const checkout=()=>run(async()=>{
    await loadRazorpaySdk();
    const order=await post('checkout',{expectedOutstanding:state.outstanding});
    await new Promise<void>((resolve)=>{
      const form=new (window as any).Razorpay({
        key:order.keyId,order_id:order.orderId,amount:order.amount,currency:'INR',
        name:restaurant.name,description:selectedBill.bill_number,handler:()=>resolve(),
        modal:{ondismiss:()=>resolve()},
      });
      form.on('payment.failed',()=>{ form.close(); resolve(); });
      form.open();
    });
    return reconcile();
  });
  const settleBill=async (amount?:number)=>{
    if(!state?.canCollect || !fresh || dirty || lock.current) return;
    if(payMethod==='RAZORPAY') return checkout();
    const total=amount ?? state.outstanding;
    if(!await confirmAction({ title: 'Confirm payment received?', description: 'Confirm you received '+sym+total.toFixed(2)+' via '+payMethod+' for '+selectedBill.bill_number+'?', confirmLabel: 'Confirm payment' })) return;
    return run(async()=>{
      const result=await post('pay',{method:payMethod,amount,confirmed:true,expectedOutstanding:state.outstanding});
      if(result.payment?.status!=='PAID') throw new Error('Receipt missing');
      return 'Received '+sym+Number(result.payment.amount).toFixed(2)+' via '+payMethod+' · '+result.payment.receipt_number;
    });
  };

  const filteredBills = useMemo(() => {
    const q = billSearch.trim().toLowerCase();
    if (!q) return bills;
    return bills.filter(
      (b) =>
        String(b.bill_number || '').toLowerCase().includes(q) ||
        String(b.table_number || '').toLowerCase().includes(q) ||
        String(b.settlement?.status || b.status || '').toLowerCase().includes(q)
    );
  }, [bills, billSearch]);

  const sym = restaurant?.currency_symbol || '₹';
  const themeProps = getDashboardThemeProps(user.preferences);

  return (
    <div {...themeProps} className={`staff-shell min-h-screen bg-[#F7F8FA] text-[#202124] ${themeProps.className}`}>
      <header className="ed-surface sticky top-0 z-20 bg-white border-b border-[#E5E7EB] px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-4 no-print">
        <div className="flex items-center gap-3">
          <img
            src="/ED_logo_mark.png"
            alt="EasyDine"
            width={256}
            height={256}
            decoding="async"
            className="w-10 h-10 object-contain shrink-0 bg-transparent"
          />
          <div>
            <h1 className="text-base sm:text-lg font-extrabold text-[#202124] ed-ink">Cashier &amp; POS Billing</h1>
            <p className="text-xs text-[#686B78] ed-muted">
              {restaurant?.name || 'EasyDine'} · {user.name}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <GlobalButton unstyled
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="p-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-[#686B78] hover:text-[#202124]"
            title="Personal Settings"
            aria-label="Personal Settings"
          >
            <Settings className="w-4 h-4" />
          </GlobalButton>
          <EdButton variant="outline" size="sm" onClick={onNavigateHome}>
            Hub
          </EdButton>
          <EdButton variant="danger" size="sm" onClick={onLogout}>
            <LogOut className="w-3.5 h-3.5" /> Sign Out
          </EdButton>
        </div>
      </header>

      <main className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
        <div className="no-print flex items-center gap-3 flex-wrap">
          <EdButton variant="outline" size="sm" disabled={busy} onClick={()=>{setFailure(''); setFeedback(''); void loadData();}}>Refresh bills</EdButton>
          {busy && <span role="status">Checking bill…</span>}
          {failure && <p role="alert" className="text-sm text-red-600">{failure}</p>}
          {feedback && <p role="status" className="text-sm text-green-700">{feedback}</p>}
        </div>
        {/* Daily Collection Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 no-print">
          {['CASH', 'UPI', 'CARD', 'RAZORPAY'].map((m) => {
            const stat = collectionStats.find((c) => c.method === m);
            return (
              <EdCard key={m} className="p-4">
                <div className="text-xs font-semibold text-[#686B78] ed-muted">Today {m}</div>
                <div className="text-xl font-extrabold font-mono text-[#202124] ed-ink mt-1">
                  {sym}
                  {Number(stat?.total || 0).toFixed(0)}
                </div>
                <div className="text-[11px] font-medium text-[#15803D] mt-0.5">{stat?.count || 0} transactions</div>
              </EdCard>
            );
          })}
        </div>

        <div className="grid lg:grid-cols-12 gap-6">
          {/* Left POS Panel: Active Tables & Bills Queue */}
          <div className="lg:col-span-5 space-y-5 no-print">
            <EdCard className="p-4 space-y-3">
              <h2 className="text-sm font-extrabold text-[#202124] ed-ink">Active Table Sessions</h2>
              {activeSessions.length === 0 ? (
                <p className="text-xs text-[#686B78] py-2">No active table sessions right now.</p>
              ) : (
                <div className="space-y-2">
                  {activeSessions.map((s) => (
                    <div key={s.table_session_id} className="ed-surface-subtle p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-[#202124] ed-ink flex items-center gap-2">
                          <span>Table {s.table_number}</span>
                          <EdBadge tone="orange">{s.table_status}</EdBadge>
                        </div>
                        <div className="text-xs font-mono text-[#686B78] ed-muted mt-0.5">
                          {s.orders_count} order(s) · {sym}
                          {Number(s.orders_total).toFixed(0)}
                        </div>
                      </div>
                      {s.orders_total > 0 && (
                        <EdButton size="sm" disabled={busy || !fresh} onClick={() => generateBill(s.table_session_id)}>
                          Open Bill
                        </EdButton>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </EdCard>

            <EdCard className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-extrabold text-[#202124] ed-ink">Bills Queue ({filteredBills.length})</h2>
              </div>
              <EdSearchBar
                value={billSearch}
                onChange={setBillSearch}
                placeholder="Search bill # or table..."
                ariaLabel="Search bills"
              />
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {filteredBills.length === 0 ? (
                  <p className="text-xs text-[#686B78] py-4 text-center">No matching bills in queue.</p>
                ) : (
                  filteredBills.map((b) => {
                    const active = selectedBill?.id === b.id;
                    return (
                      <GlobalButton unstyled
                        key={b.id}
                        type="button"
                        onClick={() => {
                          if (busy) return;
                          setFailure(''); setFeedback(''); setPayMethod('CASH');
                          setSelectedBill(b);
                          setDiscountInput(b.discount_amount || 0);
                          setTipInput(b.tip_amount || 0);
                        }}
                        className={`w-full text-left p-3.5 rounded-xl border flex items-center justify-between cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#FFF3E8] border-[#FC8019]'
                            : 'ed-surface-subtle bg-[#F9FAFB] border-[#E5E7EB] hover:border-[#FC8019]/50'
                        }`}
                      >
                        <div>
                          <div className={`font-mono text-xs font-bold ${active ? 'text-[#202124]' : 'text-[#202124] ed-ink'}`}>
                            {b.bill_number} · Table {b.table_number}
                          </div>
                          <div className="mt-1">
                            <EdBadge tone={b.status === 'PAID' ? 'green' : 'warning'}>{b.settlement?.status || b.status}</EdBadge>
                          </div>
                        </div>
                        <div className="font-mono text-sm font-extrabold text-[#C45100]">
                          {sym}
                          {Number(b.total_amount).toFixed(2)}
                        </div>
                      </GlobalButton>
                    );
                  })
                )}
              </div>
            </EdCard>
          </div>

          {/* Right POS Panel: Active Bill Workstation */}
          <div className="lg:col-span-7 space-y-5">
            {selectedBill ? (
              <EdCard className="p-5 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E7EB] pb-4">
                  <div>
                    <span className="font-mono text-xs font-bold text-[#C45100]">{selectedBill.bill_number}</span>
                    <h2 className="text-xl font-extrabold text-[#202124] ed-ink">Table {selectedBill.table_number} Invoice</h2>
                  </div>
                  <div className="flex items-center gap-2 no-print">
                    <EdButton variant="outline" size="sm" onClick={() => window.print()}>
                      <Printer className="w-3.5 h-3.5" /> Print
                    </EdButton>
                    <EdButton
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        try {
                          const { downloadPdfReceipt } = await import('../lib/receipt');
                          downloadPdfReceipt({
                            restaurantName: restaurant?.name || 'EasyDine',
                            address: restaurant?.address,
                            gstNumber: restaurant?.gst_number,
                            billNumber: selectedBill.bill_number,
                            tableNumber: selectedBill.table_number,
                            items: selectedBill.items || [],
                            subtotal: selectedBill.subtotal,
                            discount: selectedBill.discount_amount,
                            gst: selectedBill.gst_amount,
                            serviceCharge: selectedBill.service_charge,
                            tip: selectedBill.tip_amount,
                            total: selectedBill.total_amount,
                            currencySymbol: sym,
                            paymentMethod: state?.status === "PAID" ? receipt?.method : state?.status || selectedBill.status,
                            receiptNumber: receipt?.receipt_number,
                          });
                        } catch {
                          setFailure('Unable to download receipt. Please retry.');
                        }
                      }}
                    >
                      <FileText className="w-3.5 h-3.5" /> PDF
                    </EdButton>
                  </div>
                </div>

                {/* Line Items */}
                <div className="divide-y divide-[#E5E7EB] text-xs">
                  {(selectedBill.items || []).map((it: any, i: number) => (
                    <div key={i} className="py-2.5 flex justify-between">
                      <span className="font-semibold text-[#202124] ed-ink">
                        {it.quantity}× {it.item_name} {it.variant_name ? `(${it.variant_name})` : ''}
                      </span>
                      <span className="font-mono font-bold text-[#202124] ed-ink">
                        {sym}
                        {Number(it.total_price).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="ed-surface-subtle bg-[#FFF9F3] border border-[#E5E7EB] rounded-2xl p-4 space-y-1.5 text-xs font-mono">
                  <div className="flex justify-between text-[#686B78]">
                    <span>Subtotal</span>
                    <span>
                      {sym}
                      {Number(selectedBill.subtotal).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#15803D]">
                    <span>Discount</span>
                    <span>
                      -{sym}
                      {Number(selectedBill.discount_amount).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#686B78]">
                    <span>GST</span>
                    <span>
                      {sym}
                      {Number(selectedBill.gst_amount).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#686B78]">
                    <span>Service Charge + Tip</span>
                    <span>
                      {sym}
                      {(Number(selectedBill.service_charge) + Number(selectedBill.tip_amount)).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#202124] ed-ink font-extrabold text-base pt-2 border-t border-[#E5E7EB]">
                    <span>Total Amount ({state?.status || selectedBill.status})</span>
                    <span>
                      {sym}
                      {Number(selectedBill.total_amount).toFixed(2)}
                    </span>
                  </div>
                </div>

                {!state && <p role="alert">Payment details unavailable. Refresh after the cashier server is updated.</p>}
                {state && <div className="text-sm space-y-2 ed-ink">
                  <p>Received {sym}{state.paid.toFixed(2)} · Outstanding {sym}{state.outstanding.toFixed(2)}</p>
                  {state.refunded>0 && <p>Refunded {sym}{state.refunded.toFixed(2)}</p>}
                  {state.pending>0 && <p>Pending {sym}{state.pending.toFixed(2)}</p>}
                  {state.status==='REVIEW_REQUIRED' && <p role="alert">Payment records need review. Do not collect again.</p>}
                  {state.hasOnline && <div className="space-y-2 no-print">
                    <p>Razorpay verification pending. Do not take another payment.</p>
                    {onlineEnabled ? <>
                      <EdButton disabled={busy} onClick={()=>run(reconcile)}>Check Razorpay status</EdButton>
                      {state.status==='PENDING_ONLINE' && <EdButton disabled={busy || !fresh} onClick={checkout}>Resume original checkout (Test)</EdButton>}
                    </> : <p>Razorpay is disabled. Ask the manager to verify the original order with the provider.</p>}
                  </div>}
                </div>}

                {state?.canCollect && (
                  <div className="space-y-4 no-print">
                    <fieldset disabled={busy || !fresh || !state.canAdjust} className="grid sm:grid-cols-2 gap-3">
                      <div className="ed-surface-subtle p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] space-y-2">
                        <div className="text-xs font-bold text-[#202124] ed-ink flex items-center gap-1.5">
                          <Split className="w-3.5 h-3.5 text-[#FC8019]" /> Split Bill Equally
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="number"
                            min={1}
                            max={12}
                            value={splitCount}
                            onChange={(e) => setSplitCount(Number(e.target.value))}
                            className="w-20 px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs font-mono text-[#202124]"
                          />
                          <EdButton variant="outline" size="sm" onClick={applySplit}>
                            Split
                          </EdButton>
                        </div>
                        {state.splits?.length > 1 && (
                          <div className="text-[11px] font-mono font-bold text-[#C45100]">
                            {state.splits.map((part:any)=>'#'+part.part+' '+(part.paid?'paid':sym+part.remaining.toFixed(2))).join(' · ')}
                          </div>
                        )}
                      </div>

                      <div className="ed-surface-subtle p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] space-y-2">
                        <div className="text-xs font-bold text-[#202124] ed-ink">Authorized Discount &amp; Tip</div>
                        <div className="flex gap-2">
                          <input
                            type="number"
                            min={0}
                            value={discountInput}
                            onChange={(e) => setDiscountInput(Number(e.target.value))}
                            placeholder="Disc ₹"
                            className="w-20 px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs font-mono text-[#202124]"
                          />
                          <input
                            type="number"
                            min={0}
                            value={tipInput}
                            onChange={(e) => setTipInput(Number(e.target.value))}
                            placeholder="Tip ₹"
                            className="w-20 px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs font-mono text-[#202124]"
                          />
                          <EdButton variant="outline" size="sm" onClick={applyDiscountTip}>
                            Apply
                          </EdButton>
                        </div>
                      </div>
                    </fieldset>
                    {dirty && <p>Apply the discount and tip before collecting.</p>}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(['CASH', 'UPI', 'CARD', 'RAZORPAY'] as const).map((m) => (
                        <GlobalButton unstyled
                          key={m}
                          type="button"
                          disabled={busy || (m==='RAZORPAY' && (!onlineEnabled || !state.canAdjust))}
                          onClick={() => setPayMethod(m)}
                          className={`py-2.5 rounded-xl text-xs font-bold border flex items-center justify-center gap-1 cursor-pointer ${
                            payMethod === m
                              ? 'bg-[#FFF3E8] border-[#FC8019] text-[#C45100]'
                              : 'bg-white border-[#E5E7EB] text-[#686B78]'
                          }`}
                        >
                          <CreditCard className="w-3.5 h-3.5" /> {m === 'RAZORPAY' ? (onlineEnabled ? 'Razorpay (Test)' : 'Razorpay disabled') : m}
                        </GlobalButton>
                      ))}
                    </div>

                    <div className="flex flex-wrap gap-3">
                      <EdButton variant="success" size="lg" disabled={busy || !fresh || dirty || (payMethod==='RAZORPAY' && (!onlineEnabled || !state.canAdjust))} onClick={() => settleBill()} className="flex-1">
                        {state.paid ? 'Collect Remaining Balance' : 'Collect Full Bill'} ({sym}{state.outstanding.toFixed(2)}) via {payMethod}
                      </EdButton>
                      {state.splits.length>1 && nextShare && payMethod!=='RAZORPAY' && (
                        <EdButton variant="outline" size="lg" disabled={busy || !fresh || dirty} onClick={()=>settleBill(nextShare.remaining)}>
                          Collect share {nextShare.part} ({sym}{nextShare.remaining.toFixed(2)})
                        </EdButton>
                      )}
                    </div>
                  </div>
                )}
              </EdCard>
            ) : (
              <EdEmptyState
                icon={<Receipt className="w-6 h-6" />}
                title="No bill selected"
                description="Select an active bill from the queue or open a bill from an active table session."
              />
            )}

            {/* Payment History */}
            <EdCard className="p-5 no-print space-y-3">
              <h3 className="text-sm font-extrabold text-[#202124] ed-ink">Recent Payment History</h3>
              <div className="space-y-2 max-h-60 overflow-y-auto text-xs">
                {payments.map((p) => (
                  <div key={p.id} className="ed-surface-subtle flex items-center justify-between p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
                    <div>
                      <div className="font-mono font-bold text-[#202124] ed-ink">
                        {p.receipt_number || 'No receipt'} · {p.bill_number}
                      </div>
                      <div className="text-[#686B78] ed-muted">
                        Table {p.table_number} · {p.method} · {p.status}
                      </div>
                    </div>
                    <div className={p.status==='PAID' ? 'font-mono font-extrabold text-[#15803D]' : 'font-mono ed-muted'}>
                      {sym}
                      {Number(p.amount).toFixed(2)}
                    </div>
                  </div>
                ))}
              </div>
            </EdCard>
          </div>
        </div>
      </main>

      <PersonalSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        user={user}
        onUserUpdated={(upd) => onUserUpdated?.(upd)}
      />
    </div>
  );
}

import { CreditCard, FileText, LogOut, Printer, Receipt, Settings, Split } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { EdBadge, EdButton, EdCard, EdEmptyState, EdSearchBar } from '../components/ui/Primitives';
import { apiFetch, getSocket } from '../lib/api';
import { soundFx } from '../lib/sound';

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

  const loadData = async () => {
    try {
      const data = await apiFetch<any>('/api/cashier/overview');
      setRestaurant(data.restaurant);
      setActiveSessions(data.activeSessions);
      setBills(data.bills);
      setPayments(data.payments);
      setCollectionStats(data.collectionStats);
      setSelectedBill((current: any) =>
        current ? data.bills.find((bill: any) => bill.id === current.id) ?? current : data.bills[0] ?? null
      );
    } catch {
      // handled
    }
  };

  useEffect(() => {
    loadData();
    const socket = getSocket();
    socket.on('connect', loadData);
    socket.on('bill:updated', loadData);
    socket.on('bill:paid', loadData);
    socket.on('service:created', loadData);
    return () => {
      socket.off('connect', loadData);
      socket.off('bill:updated', loadData);
      socket.off('bill:paid', loadData);
      socket.off('service:created', loadData);
    };
  }, []);

  const generateBill = async (tableSessionId: string) => {
    setFeedback('');
    try {
      const res = await apiFetch<{ bill: any }>('/api/cashier/bills/generate', {
        method: 'POST',
        body: JSON.stringify({ tableSessionId }),
      });
      setSelectedBill(res.bill);
      loadData();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to generate bill');
    }
  };

  const applySplit = async () => {
    if (!selectedBill) return;
    await apiFetch(`/api/cashier/bills/${selectedBill.id}/split`, {
      method: 'POST',
      body: JSON.stringify({ splitCount }),
    });
    setFeedback(`Bill split into ${splitCount} equal parts`);
    loadData();
  };

  const applyDiscountTip = async () => {
    if (!selectedBill) return;
    await apiFetch(`/api/cashier/bills/${selectedBill.id}/discount`, {
      method: 'POST',
      body: JSON.stringify({ discountAmount: discountInput, tipAmount: tipInput }),
    });
    setFeedback('Discount & tip updated');
    loadData();
  };

  const settleBill = async (amountOverride?: number) => {
    if (!selectedBill) return;
    try {
      await apiFetch(`/api/cashier/bills/${selectedBill.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({ method: payMethod, tipAmount: tipInput, amount: amountOverride }),
      });
      soundFx.win();
      setFeedback(`Payment recorded via ${payMethod}`);
      loadData();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Payment error');
    }
  };

  const filteredBills = useMemo(() => {
    const q = billSearch.trim().toLowerCase();
    if (!q) return bills;
    return bills.filter(
      (b) =>
        String(b.bill_number || '').toLowerCase().includes(q) ||
        String(b.table_number || '').toLowerCase().includes(q) ||
        String(b.status || '').toLowerCase().includes(q)
    );
  }, [bills, billSearch]);

  const sym = restaurant?.currency_symbol || '₹';
  const themeProps = getDashboardThemeProps(user.preferences);

  return (
    <div {...themeProps} className={`staff-shell min-h-screen bg-[#F7F8FA] text-[#202124] ${themeProps.className}`}>
      <header className="ed-surface sticky top-0 z-20 bg-white border-b border-[#E5E7EB] px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-4 no-print">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/25 flex items-center justify-center text-[#FC8019]">
            <Receipt className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base sm:text-lg font-extrabold text-[#202124] ed-ink">Cashier &amp; POS Billing</h1>
            <p className="text-xs text-[#686B78] ed-muted">
              {restaurant?.name || 'EasyDine'} · {user.name}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="p-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-[#686B78] hover:text-[#202124]"
            title="Personal Settings"
            aria-label="Personal Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
          <EdButton variant="outline" size="sm" onClick={onNavigateHome}>
            Hub
          </EdButton>
          <EdButton variant="danger" size="sm" onClick={onLogout}>
            <LogOut className="w-3.5 h-3.5" /> Sign Out
          </EdButton>
        </div>
      </header>

      <main className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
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
                        <EdButton size="sm" onClick={() => generateBill(s.table_session_id)}>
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
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => {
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
                            <EdBadge tone={b.status === 'PAID' ? 'green' : 'warning'}>{b.status}</EdBadge>
                          </div>
                        </div>
                        <div className="font-mono text-sm font-extrabold text-[#C45100]">
                          {sym}
                          {Number(b.total_amount).toFixed(2)}
                        </div>
                      </button>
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
                            paymentMethod: selectedBill.payments?.[0]?.method || selectedBill.status,
                            receiptNumber: selectedBill.payments?.[0]?.receipt_number,
                          });
                        } catch {
                          setFeedback('Unable to download receipt. Please retry.');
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
                    <span>Total Amount ({selectedBill.status})</span>
                    <span>
                      {sym}
                      {Number(selectedBill.total_amount).toFixed(2)}
                    </span>
                  </div>
                </div>

                {feedback && <p role="status" className="text-xs font-semibold text-[#15803D] no-print">{feedback}</p>}

                {selectedBill.status !== 'PAID' && (
                  <div className="space-y-4 no-print">
                    <div className="grid sm:grid-cols-2 gap-3">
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
                        {selectedBill.splits?.length > 1 && (
                          <div className="text-[11px] font-mono font-bold text-[#C45100]">
                            {selectedBill.splits.length} shares × {sym}
                            {selectedBill.splits[0]?.amount}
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
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(['CASH', 'UPI', 'CARD', 'RAZORPAY'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setPayMethod(m)}
                          className={`py-2.5 rounded-xl text-xs font-bold border flex items-center justify-center gap-1 cursor-pointer ${
                            payMethod === m
                              ? 'bg-[#FFF3E8] border-[#FC8019] text-[#C45100]'
                              : 'bg-white border-[#E5E7EB] text-[#686B78]'
                          }`}
                        >
                          <CreditCard className="w-3.5 h-3.5" /> {m}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap gap-3">
                      <EdButton variant="success" size="lg" onClick={() => settleBill()} className="flex-1">
                        Collect Full Bill ({sym}
                        {Number(selectedBill.total_amount).toFixed(2)}) via {payMethod}
                      </EdButton>
                      {selectedBill.splits?.length > 1 && (
                        <EdButton variant="outline" size="lg" onClick={() => settleBill(selectedBill.splits[0].amount)}>
                          Collect 1 Split ({sym}
                          {selectedBill.splits[0].amount})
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
                        {p.receipt_number} · {p.bill_number}
                      </div>
                      <div className="text-[#686B78] ed-muted">
                        Table {p.table_number} · {p.method}
                      </div>
                    </div>
                    <div className="font-mono font-extrabold text-[#15803D]">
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

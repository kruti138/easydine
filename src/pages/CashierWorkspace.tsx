import { CreditCard, FileText, LogOut, Printer, Receipt, Settings, Split } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { apiFetch, downloadPdfReceipt, getSocket } from '../lib/api';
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
      if (selectedBill) {
        const refreshed = data.bills.find((b: any) => b.id === selectedBill.id);
        if (refreshed) setSelectedBill(refreshed);
      } else if (data.bills.length > 0) {
        setSelectedBill(data.bills[0]);
      }
    } catch {
      // handled
    }
  };

  useEffect(() => {
    loadData();
    const socket = getSocket();
    socket.on('bill:updated', loadData);
    socket.on('bill:paid', loadData);
    socket.on('service:created', loadData);
    return () => {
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

  const sym = restaurant?.currency_symbol || '₹';
  const themeProps = getDashboardThemeProps(user.preferences);

  return (
    <div {...themeProps} className={`min-h-screen bg-zinc-950 text-zinc-100 ${themeProps.className}`}>
      <header className="border-b border-zinc-800 px-6 py-3.5 flex flex-wrap items-center justify-between gap-4 no-print">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
            <Receipt className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-white">Cashier &amp; Billing Terminal</h1>
            <p className="text-xs text-zinc-400">
              {restaurant?.name || 'RestaurantOS'} · {user.name}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setSettingsOpen(true)}
            className="p-2 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white"
            title="Personal Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button onClick={onNavigateHome} className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-300">
            Hub
          </button>
          <button onClick={onLogout} className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-rose-400 flex items-center gap-1">
            <LogOut className="w-3.5 h-3.5" /> Sign Out
          </button>
        </div>
      </header>

      <main className="p-6 max-w-7xl mx-auto space-y-6">
        {/* Daily Collection Strip */}
        <div className="grid sm:grid-cols-4 gap-3 no-print">
          {['CASH', 'UPI', 'CARD', 'RAZORPAY'].map((m) => {
            const stat = collectionStats.find((c) => c.method === m);
            return (
              <div key={m} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
                <div className="text-xs text-zinc-400">Today {m}</div>
                <div className="text-xl font-bold font-mono text-white mt-1">
                  {sym}
                  {Number(stat?.total || 0).toFixed(0)}
                </div>
                <div className="text-[11px] text-zinc-500 mt-0.5">{stat?.count || 0} transactions</div>
              </div>
            );
          })}
        </div>

        <div className="grid lg:grid-cols-12 gap-6">
          {/* Left: Active Tables & Bills List */}
          <div className="lg:col-span-5 space-y-5 no-print">
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
              <h2 className="text-sm font-bold text-white mb-3">Active Table Sessions</h2>
              <div className="space-y-2">
                {activeSessions.map((s) => (
                  <div key={s.table_session_id} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between">
                    <div>
                      <div className="text-sm font-bold text-white">
                        Table {s.table_number} · <span className="text-xs text-orange-400">{s.table_status}</span>
                      </div>
                      <div className="text-xs font-mono text-zinc-400">
                        {s.orders_count} order(s) · {sym}
                        {Number(s.orders_total).toFixed(0)}
                      </div>
                    </div>
                    {s.orders_total > 0 && (
                      <button
                        onClick={() => generateBill(s.table_session_id)}
                        className="px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold"
                      >
                        Open Bill
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
              <h2 className="text-sm font-bold text-white mb-3">Bills Queue</h2>
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {bills.map((b) => (
                  <button
                    key={b.id}
                    onClick={() => {
                      setSelectedBill(b);
                      setDiscountInput(b.discount_amount || 0);
                      setTipInput(b.tip_amount || 0);
                    }}
                    className={`w-full text-left p-3 rounded-xl border flex items-center justify-between ${
                      selectedBill?.id === b.id
                        ? 'bg-orange-500/15 border-orange-500'
                        : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    <div>
                      <div className="font-mono text-xs font-bold text-white">
                        {b.bill_number} · Table {b.table_number}
                      </div>
                      <div className="text-[11px] text-zinc-400">{b.status}</div>
                    </div>
                    <div className="font-mono text-sm font-bold text-orange-400">
                      {sym}
                      {Number(b.total_amount).toFixed(2)}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right: Active Bill Workstation */}
          <div className="lg:col-span-7 space-y-5">
            {selectedBill ? (
              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
                  <div>
                    <span className="font-mono text-xs text-orange-400">{selectedBill.bill_number}</span>
                    <h2 className="text-xl font-bold text-white">Table {selectedBill.table_number} Invoice</h2>
                  </div>
                  <div className="flex items-center gap-2 no-print">
                    <button
                      onClick={() => window.print()}
                      className="px-3 py-2 rounded-xl bg-zinc-800 text-xs text-zinc-200 flex items-center gap-1.5"
                    >
                      <Printer className="w-3.5 h-3.5" /> Print
                    </button>
                    <button
                      onClick={() =>
                        downloadPdfReceipt({
                          restaurantName: restaurant?.name || 'RestaurantOS',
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
                        })
                      }
                      className="px-3 py-2 rounded-xl bg-zinc-800 text-xs text-zinc-200 flex items-center gap-1.5"
                    >
                      <FileText className="w-3.5 h-3.5" /> PDF
                    </button>
                  </div>
                </div>

                {/* Line Items */}
                <div className="divide-y divide-zinc-800 text-xs">
                  {(selectedBill.items || []).map((it: any, i: number) => (
                    <div key={i} className="py-2 flex justify-between">
                      <span className="text-zinc-200">
                        {it.quantity}× {it.item_name} {it.variant_name ? `(${it.variant_name})` : ''}
                      </span>
                      <span className="font-mono text-zinc-300">
                        {sym}
                        {Number(it.total_price).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-1.5 text-xs font-mono">
                  <div className="flex justify-between text-zinc-400">
                    <span>Subtotal</span>
                    <span>
                      {sym}
                      {Number(selectedBill.subtotal).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-emerald-400">
                    <span>Discount</span>
                    <span>
                      -{sym}
                      {Number(selectedBill.discount_amount).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-zinc-400">
                    <span>GST</span>
                    <span>
                      {sym}
                      {Number(selectedBill.gst_amount).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-zinc-400">
                    <span>Service Charge + Tip</span>
                    <span>
                      {sym}
                      {(Number(selectedBill.service_charge) + Number(selectedBill.tip_amount)).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-white font-bold text-base pt-2 border-t border-zinc-800">
                    <span>Total Amount ({selectedBill.status})</span>
                    <span>
                      {sym}
                      {Number(selectedBill.total_amount).toFixed(2)}
                    </span>
                  </div>
                </div>

                {feedback && <p className="text-xs text-emerald-400 no-print">{feedback}</p>}

                {selectedBill.status !== 'PAID' && (
                  <div className="space-y-4 no-print">
                    {/* Split & Adjustments */}
                    <div className="grid sm:grid-cols-2 gap-3">
                      <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2">
                        <div className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
                          <Split className="w-3.5 h-3.5 text-orange-400" /> Split Bill Equally
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="number"
                            min={1}
                            max={12}
                            value={splitCount}
                            onChange={(e) => setSplitCount(Number(e.target.value))}
                            className="w-20 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-white"
                          />
                          <button onClick={applySplit} className="px-3 py-1.5 rounded-lg bg-zinc-800 text-xs font-semibold text-white">
                            Split
                          </button>
                        </div>
                        {selectedBill.splits?.length > 1 && (
                          <div className="text-[11px] font-mono text-orange-300">
                            {selectedBill.splits.length} shares × {sym}
                            {selectedBill.splits[0]?.amount}
                          </div>
                        )}
                      </div>

                      <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2">
                        <div className="text-xs font-semibold text-zinc-300">Authorized Discount &amp; Tip</div>
                        <div className="flex gap-2">
                          <input
                            type="number"
                            min={0}
                            value={discountInput}
                            onChange={(e) => setDiscountInput(Number(e.target.value))}
                            placeholder="Disc ₹"
                            className="w-24 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-white"
                          />
                          <input
                            type="number"
                            min={0}
                            value={tipInput}
                            onChange={(e) => setTipInput(Number(e.target.value))}
                            placeholder="Tip ₹"
                            className="w-24 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-white"
                          />
                          <button onClick={applyDiscountTip} className="px-3 py-1.5 rounded-lg bg-zinc-800 text-xs font-semibold text-white">
                            Apply
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Collect Payment */}
                    <div className="grid grid-cols-4 gap-2">
                      {(['CASH', 'UPI', 'CARD', 'RAZORPAY'] as const).map((m) => (
                        <button
                          key={m}
                          onClick={() => setPayMethod(m)}
                          className={`py-2.5 rounded-xl text-xs font-semibold border flex items-center justify-center gap-1 ${
                            payMethod === m
                              ? 'bg-orange-500 border-orange-400 text-white'
                              : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                          }`}
                        >
                          <CreditCard className="w-3.5 h-3.5" /> {m}
                        </button>
                      ))}
                    </div>

                    <div className="flex gap-3">
                      <button
                        onClick={() => settleBill()}
                        className="flex-1 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm"
                      >
                        Collect Full Bill ({sym}
                        {Number(selectedBill.total_amount).toFixed(2)}) via {payMethod}
                      </button>
                      {selectedBill.splits?.length > 1 && (
                        <button
                          onClick={() => settleBill(selectedBill.splits[0].amount)}
                          className="px-4 py-3.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white font-semibold text-xs"
                        >
                          Collect 1 Split ({sym}
                          {selectedBill.splits[0].amount})
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-10 rounded-2xl bg-zinc-900 border border-zinc-800 text-center text-sm text-zinc-400">
                Select an active bill or generate one from an active table session.
              </div>
            )}

            {/* Payment History */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 no-print">
              <h3 className="text-sm font-bold text-white mb-3">Recent Payment History</h3>
              <div className="space-y-2 max-h-60 overflow-y-auto text-xs">
                {payments.map((p) => (
                  <div key={p.id} className="flex items-center justify-between p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                    <div>
                      <div className="font-mono font-bold text-white">
                        {p.receipt_number} · {p.bill_number}
                      </div>
                      <div className="text-zinc-400">
                        Table {p.table_number} · {p.method}
                      </div>
                    </div>
                    <div className="font-mono font-bold text-emerald-400">
                      {sym}
                      {Number(p.amount).toFixed(2)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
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

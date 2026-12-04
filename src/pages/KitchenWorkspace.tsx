import { AlertTriangle, Check, CheckCircle2, ChefHat, Clock, LogOut, Settings, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { apiFetch, getSocket } from '../lib/api';
import { soundFx } from '../lib/sound';

interface KitchenWorkspaceProps {
  user: { id?: string; name: string; email?: string; phone?: string; role: string; preferences?: UserPreferences };
  onUserUpdated?: (updated: { name?: string; phone?: string; preferences?: UserPreferences }) => void;
  onLogout: () => void;
  onNavigateHome: () => void;
}

export function KitchenWorkspace({ user, onUserUpdated, onLogout, onNavigateHome }: KitchenWorkspaceProps) {
  const [stations, setStations] = useState<Array<{ id: string; name: string; code: string }>>([]);
  const [selectedStation, setSelectedStation] = useState('');
  const [orders, setOrders] = useState<any[]>([]);
  const [completed, setCompleted] = useState<any[]>([]);
  const [rejectModalOrder, setRejectModalOrder] = useState<any | null>(null);
  const [rejectReason, setRejectReason] = useState('Ingredient unavailable');
  const [nowTick, setNowTick] = useState(Date.now());
  const [settingsOpen, setSettingsOpen] = useState(false);

  const loadQueue = async (stationId = selectedStation) => {
    try {
      const q = stationId ? `?stationId=${encodeURIComponent(stationId)}` : '';
      const data = await apiFetch<{ stations: any[]; orders: any[]; completed: any[] }>(`/api/kitchen/queue${q}`);
      setStations(data.stations);
      setOrders(data.orders);
      setCompleted(data.completed);
    } catch {
      // handled
    }
  };

  useEffect(() => {
    loadQueue();
    const timer = setInterval(() => setNowTick(Date.now()), 15000);
    const socket = getSocket();

    const onCreated = () => {
      soundFx.orderAlert();
      loadQueue(selectedStation);
    };
    const onUpdated = () => {
      loadQueue(selectedStation);
    };

    socket.on('order:created', onCreated);
    socket.on('order:updated', onUpdated);
    return () => {
      clearInterval(timer);
      socket.off('order:created', onCreated);
      socket.off('order:updated', onUpdated);
    };
  }, [selectedStation]);

  const act = async (url: string, body?: Record<string, unknown>) => {
    await apiFetch(url, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
    await loadQueue(selectedStation);
    soundFx.tap();
  };

  const newOrders = orders.filter((o) => o.status === 'PENDING' || o.status === 'ACCEPTED');
  const preparingOrders = orders.filter((o) => o.status === 'PREPARING' || o.status === 'PARTIALLY_READY');
  const readyOrders = orders.filter((o) => o.status === 'READY');

  const elapsedMins = (iso: string) => Math.max(0, Math.floor((nowTick - new Date(iso + 'Z').getTime()) / 60000));

  const renderOrderCard = (ord: any) => {
    const mins = elapsedMins(ord.created_at);
    const isDelayed = mins >= (ord.estimated_prep_mins || 18);

    return (
      <div
        key={ord.id}
        className={`rounded-2xl border p-4 space-y-3 bg-zinc-900 ${
          isDelayed ? 'border-rose-500/70' : 'border-zinc-800'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-base font-bold text-white">{ord.order_number}</span>
              <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-orange-500/20 text-orange-300">
                Table {ord.table_number}
              </span>
            </div>
            <div className="text-xs text-zinc-400 mt-0.5 font-mono flex items-center gap-2">
              <span className={`flex items-center gap-1 ${isDelayed ? 'text-rose-400 font-bold' : ''}`}>
                <Clock className="w-3.5 h-3.5" /> {mins}m elapsed
              </span>
              {isDelayed && (
                <span className="text-rose-400 flex items-center gap-1 font-semibold">
                  <AlertTriangle className="w-3.5 h-3.5" /> DELAYED
                </span>
              )}
            </div>
          </div>
          <span className="text-[11px] font-mono text-zinc-400">{ord.status}</span>
        </div>

        {ord.special_instructions && (
          <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
            Note: {ord.special_instructions}
          </div>
        )}

        <div className="space-y-2 border-t border-zinc-800 pt-3">
          {ord.items.map((item: any) => (
            <div
              key={item.id}
              className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                item.status === 'READY'
                  ? 'bg-emerald-500/10 border-emerald-500/30'
                  : 'bg-zinc-950 border-zinc-800'
              }`}
            >
              <div className="min-w-0">
                <div className="text-sm font-bold text-white">
                  {item.quantity}× {item.item_name}
                </div>
                <div className="text-[11px] text-zinc-400">
                  {item.variant_name && `${item.variant_name} · `}
                  {item.spice_level} · {item.station_name || 'Main Kitchen'}
                </div>
                {item.special_instructions && (
                  <div className="text-[11px] text-amber-300 mt-0.5">{item.special_instructions}</div>
                )}
              </div>
              {item.status !== 'READY' && (ord.status === 'PREPARING' || ord.status === 'PARTIALLY_READY') && (
                <button
                  onClick={() => act(`/api/kitchen/items/${item.id}/ready`)}
                  className="px-2.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold shrink-0 min-h-[38px]"
                >
                  Item Ready
                </button>
              )}
              {item.status === 'READY' && <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />}
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 pt-2">
          {ord.status === 'PENDING' && (
            <>
              <button
                onClick={() => act(`/api/kitchen/orders/${ord.id}/accept`)}
                className="flex-1 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
              >
                ACCEPT ORDER
              </button>
              <button
                onClick={() => setRejectModalOrder(ord)}
                className="px-4 py-3 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 text-xs font-bold"
              >
                REJECT
              </button>
            </>
          )}
          {ord.status === 'ACCEPTED' && (
            <button
              onClick={() => act(`/api/kitchen/orders/${ord.id}/start-prep`)}
              className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold"
            >
              START PREPARATION
            </button>
          )}
          {(ord.status === 'PREPARING' || ord.status === 'PARTIALLY_READY') && (
            <button
              onClick={() => act(`/api/kitchen/orders/${ord.id}/ready`)}
              className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4" /> MARK ORDER READY
            </button>
          )}
        </div>
      </div>
    );
  };

  const themeProps = getDashboardThemeProps(user.preferences);

  return (
    <div {...themeProps} className={`min-h-screen bg-zinc-950 text-zinc-100 ${themeProps.className}`}>
      <header className="border-b border-zinc-800 bg-zinc-950 px-6 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
            <ChefHat className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-white">Kitchen Display System</h1>
            <p className="text-xs text-zinc-400">{user.name} · Real-time station queue</p>
          </div>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto">
          <button
            onClick={() => setSelectedStation('')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap ${
              selectedStation === '' ? 'bg-orange-500 text-white' : 'bg-zinc-900 border border-zinc-800 text-zinc-300'
            }`}
          >
            All Stations
          </button>
          {stations.map((st) => (
            <button
              key={st.id}
              onClick={() => setSelectedStation(st.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap ${
                selectedStation === st.id ? 'bg-orange-500 text-white' : 'bg-zinc-900 border border-zinc-800 text-zinc-300'
              }`}
            >
              {st.name}
            </button>
          ))}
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

      <main className="p-5 grid lg:grid-cols-3 gap-5">
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-bold text-orange-400 tracking-wide">NEW ORDERS</h2>
            <span className="font-mono text-xs text-zinc-400">{newOrders.length}</span>
          </div>
          {newOrders.length === 0 ? (
            <div className="p-8 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
              No incoming tickets
            </div>
          ) : (
            newOrders.map(renderOrderCard)
          )}
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-bold text-amber-400 tracking-wide">PREPARING</h2>
            <span className="font-mono text-xs text-zinc-400">{preparingOrders.length}</span>
          </div>
          {preparingOrders.length === 0 ? (
            <div className="p-8 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
              No orders on the pass
            </div>
          ) : (
            preparingOrders.map(renderOrderCard)
          )}
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-bold text-emerald-400 tracking-wide">READY FOR PICKUP</h2>
            <span className="font-mono text-xs text-zinc-400">{readyOrders.length}</span>
          </div>
          {readyOrders.length === 0 ? (
            <div className="p-8 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
              No orders waiting for server
            </div>
          ) : (
            readyOrders.map(renderOrderCard)
          )}

          {completed.length > 0 && (
            <div className="pt-4">
              <h3 className="text-xs font-semibold text-zinc-400 mb-2">Recently Completed</h3>
              <div className="space-y-1.5">
                {completed.slice(0, 6).map((c) => (
                  <div key={c.id} className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 flex justify-between text-xs">
                    <span className="font-mono text-zinc-300">
                      {c.order_number} · Table {c.table_number}
                    </span>
                    <span className={c.status === 'REJECTED' ? 'text-rose-400' : 'text-emerald-400'}>{c.status}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </main>

      {rejectModalOrder && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-sm w-full space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="text-base font-bold text-white">Reject {rejectModalOrder.order_number}</h3>
              <button onClick={() => setRejectModalOrder(null)} className="text-zinc-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Reason for rejection"
              className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
            />
            <button
              onClick={async () => {
                await act(`/api/kitchen/orders/${rejectModalOrder.id}/reject`, { reason: rejectReason });
                setRejectModalOrder(null);
              }}
              className="w-full py-3 rounded-xl bg-rose-600 text-white text-xs font-bold"
            >
              Confirm Rejection
            </button>
          </div>
        </div>
      )}
      <PersonalSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        user={user}
        onUserUpdated={(upd) => onUserUpdated?.(upd)}
      />
    </div>
  );
}

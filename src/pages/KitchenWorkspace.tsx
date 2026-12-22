import { EdButton as GlobalButton } from '../components/ui/Primitives';
import { useDashboardActions } from '../lib/use-dashboard-actions';
import { AlertTriangle, Check, CheckCircle2, ChefHat, Clock, LogOut, Settings } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { EdBadge, EdButton, EdCard, EdDialog, EdEmptyState } from '../components/ui/Primitives';
import { apiFetch, getSocket } from '../lib/api';
import { soundFx } from '../lib/sound';

interface KitchenWorkspaceProps {
  user: { id?: string; name: string; email?: string; phone?: string; role: string; preferences?: UserPreferences };
  onUserUpdated?: (updated: { name?: string; phone?: string; preferences?: UserPreferences }) => void;
  onLogout: () => void;
  onNavigateHome: () => void;
}

export function KitchenWorkspace({ user, onUserUpdated, onLogout, onNavigateHome }: KitchenWorkspaceProps) {
  const {guard,actionFailure}=useDashboardActions();
  const [stations, setStations] = useState<Array<{ id: string; name: string; code: string }>>([]);
  const [selectedStation, setSelectedStation] = useState('');
  const [orders, setOrders] = useState<any[]>([]);
  const [completed, setCompleted] = useState<any[]>([]);
  const [rejectModalOrder, setRejectModalOrder] = useState<any | null>(null);
  const [rejectReason, setRejectReason] = useState('Ingredient unavailable');
  const [nowTick, setNowTick] = useState(Date.now());
  const [settingsOpen, setSettingsOpen] = useState(false);

  const selectedStationRef = useRef('');
  const selectStation = (stationId: string) => {
    selectedStationRef.current = stationId;
    setSelectedStation(stationId);
  };

  const loadQueue = async (stationId = selectedStation, includeCompleted = true) => {
    try {
      const params = new URLSearchParams();
      if (stationId) params.set('stationId', stationId);
      if (!includeCompleted) params.set('includeCompleted', 'false');
      const data = await apiFetch<{ stations: any[]; orders: any[]; completed: any[] }>(`/api/kitchen/queue?${params}`);
      if (stationId !== selectedStationRef.current) return;
      setStations(data.stations);
      setOrders(data.orders);
      if (includeCompleted) setCompleted(data.completed);
    } catch {
      // handled
    }
  };

  useEffect(() => {
    loadQueue();
    const timer = setInterval(() => setNowTick(Date.now()), 15000);
    const socket = getSocket();
    let queueRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshIncludesCompleted = false;
    const scheduleQueueRefresh = (includeCompleted = true) => {
      refreshIncludesCompleted ||= includeCompleted;
      clearTimeout(queueRefreshTimer);
      queueRefreshTimer = setTimeout(() => {
        const include = refreshIncludesCompleted;
        refreshIncludesCompleted = false;
        void loadQueue(selectedStation, include);
      }, 80);
    };

    const onCreated = () => {
      soundFx.orderAlert();
      scheduleQueueRefresh(false);
    };
    const onUpdated = (order?: { status?: string }) => {
      const changesCompleted = !order?.status || ['SERVED', 'COMPLETED', 'REJECTED'].includes(order.status);
      scheduleQueueRefresh(changesCompleted);
    };
    const onConnect = () => scheduleQueueRefresh();

    socket.on('connect', onConnect);
    socket.on('order:created', onCreated);
    socket.on('order:updated', onUpdated);
    return () => {
      clearInterval(timer);
      clearTimeout(queueRefreshTimer);
      socket.off('connect', onConnect);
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

  const elapsedMins = (iso: string) => Math.max(0, Math.floor((nowTick - new Date(iso + (iso.endsWith('Z') ? '' : 'Z')).getTime()) / 60000));

  const renderOrderCard = (ord: any) => {
    const mins = elapsedMins(ord.created_at);
    const isActiveTicket = ord.status !== 'READY' && ord.status !== 'SERVED' && ord.status !== 'COMPLETED';
    const isDelayed = isActiveTicket && mins >= (ord.estimated_prep_mins || 18);
    const isPending = ord.status === 'PENDING';

    return (
      <EdCard
        key={ord.id}
        className={`p-4 space-y-3 border-t-4 ${
          isDelayed
            ? 'border-t-[#D92D20] border-[#D92D20]/40'
            : isPending
            ? 'border-t-[#FC8019] bg-[#FFF9F3]/40'
            : ord.status === 'READY'
            ? 'border-t-[#16803C]'
            : 'border-t-[#B45309]'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-base font-extrabold text-[#202124] ed-ink">{ord.order_number}</span>
              <EdBadge tone="orange">Table {ord.table_number}</EdBadge>
            </div>
            <div className="text-xs text-[#686B78] ed-muted mt-1 font-mono flex items-center gap-2">
              <span className={`flex items-center gap-1 ${isDelayed ? 'text-[#D92D20] font-bold' : ''}`}>
                <Clock className="w-3.5 h-3.5" /> {mins}m elapsed
              </span>
              {isDelayed && (
                <span className="text-[#D92D20] flex items-center gap-1 font-bold">
                  <AlertTriangle className="w-3.5 h-3.5" /> DELAYED
                </span>
              )}
            </div>
          </div>
          <EdBadge tone={ord.status === 'READY' ? 'green' : isPending ? 'orange' : 'warning'}>
            {ord.status.replace(/_/g, ' ')}
          </EdBadge>
        </div>

        {ord.special_instructions && (
          <div className="p-2.5 rounded-xl bg-[#FFFBEB] border border-[#B45309]/25 text-xs text-[#B45309] font-medium">
            Note: {ord.special_instructions}
          </div>
        )}

        <div className="space-y-2 border-t border-[#E5E7EB] pt-3">
          {ord.items.map((item: any) => (
            <div
              key={item.id}
              className={`p-3 rounded-xl border flex items-center justify-between gap-2 ${
                item.status === 'READY'
                  ? 'bg-[#ECFDF5] border-[#16803C]/25'
                  : 'ed-surface-subtle bg-[#F9FAFB] border-[#E5E7EB]'
              }`}
            >
              <div className="min-w-0">
                <div className="text-sm font-bold text-[#202124] ed-ink">
                  {item.quantity}× {item.item_name}
                </div>
                <div className="text-[11px] text-[#686B78] ed-muted">
                  {item.variant_name && `${item.variant_name} · `}
                  {item.spice_level} · {item.station_name || 'Main Kitchen'}
                </div>
                {item.special_instructions && (
                  <div className="text-[11px] text-[#C45100] font-medium mt-0.5">{item.special_instructions}</div>
                )}
              </div>
              {item.status !== 'READY' && (ord.status === 'PREPARING' || ord.status === 'PARTIALLY_READY') && (
                <EdButton
                  variant="success"
                  size="sm"
                  onClick={guard(() => act(`/api/kitchen/items/${item.id}/ready`))}
                  className="shrink-0 min-h-[40px]"
                >
                  Item Ready
                </EdButton>
              )}
              {item.status === 'READY' && <CheckCircle2 className="w-5 h-5 text-[#16803C] shrink-0" />}
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          {ord.status === 'PENDING' && (
            <>
              <EdButton
                variant="success"
                onClick={guard(() => act(`/api/kitchen/orders/${ord.id}/accept`))}
                className="flex-1 min-h-[44px]"
              >
                ACCEPT ORDER
              </EdButton>
              <EdButton
                variant="danger"
                onClick={() => setRejectModalOrder(ord)}
                className="min-h-[44px]"
              >
                REJECT
              </EdButton>
            </>
          )}
          {ord.status === 'ACCEPTED' && (
            <EdButton
              onClick={guard(() => act(`/api/kitchen/orders/${ord.id}/start-prep`))}
              className="w-full min-h-[44px]"
            >
              START PREPARATION
            </EdButton>
          )}
          {(ord.status === 'PREPARING' || ord.status === 'PARTIALLY_READY') && (
            <EdButton
              variant="success"
              onClick={guard(() => act(`/api/kitchen/orders/${ord.id}/ready`))}
              className="w-full min-h-[44px]"
            >
              <Check className="w-4 h-4" /> MARK ORDER READY
            </EdButton>
          )}
        </div>
      </EdCard>
    );
  };

  const themeProps = getDashboardThemeProps(user.preferences);

  return (
    <div {...themeProps} className={`staff-shell min-h-screen bg-[#F7F8FA] text-[#202124] ${themeProps.className}`}>
      <header className="ed-surface sticky top-0 z-20 border-b border-[#E5E7EB] bg-white px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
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
            <h1 className="text-base sm:text-lg font-extrabold text-[#202124] ed-ink">Kitchen Display System</h1>
            <p className="text-xs text-[#686B78] ed-muted">{user.name} · Real-time KOT queue</p>
          </div>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar max-w-full">
          <GlobalButton unstyled
            type="button"
            onClick={() => selectStation('')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer border ${
              selectedStation === '' ? 'bg-[#FC8019] border-[#FC8019] text-white' : 'bg-[#F7F8FA] border-[#E5E7EB] text-[#686B78]'
            }`}
          >
            All Stations
          </GlobalButton>
          {stations.map((st) => (
            <GlobalButton unstyled
              key={st.id}
              type="button"
              onClick={() => selectStation(st.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer border ${
                selectedStation === st.id ? 'bg-[#FC8019] border-[#FC8019] text-white' : 'bg-[#F7F8FA] border-[#E5E7EB] text-[#686B78]'
              }`}
            >
              {st.name}
            </GlobalButton>
          ))}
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

      <main className="p-4 sm:p-6 max-w-[1600px] mx-auto grid lg:grid-cols-3 gap-5">
        {actionFailure && <p className="col-span-full text-red-600" role="alert">{actionFailure}</p>}
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-extrabold text-[#C45100] tracking-wide">NEW ORDERS</h2>
            <EdBadge tone="orange">{newOrders.length}</EdBadge>
          </div>
          {newOrders.length === 0 ? (
            <EdEmptyState icon={<ChefHat className="w-5 h-5" />} title="No incoming tickets" description="New table orders will appear here automatically." />
          ) : (
            newOrders.map(renderOrderCard)
          )}
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-extrabold text-[#B45309] tracking-wide">PREPARING</h2>
            <EdBadge tone="warning">{preparingOrders.length}</EdBadge>
          </div>
          {preparingOrders.length === 0 ? (
            <EdEmptyState icon={<Clock className="w-5 h-5" />} title="No orders on the pass" description="Accepted tickets move here when cooking begins." />
          ) : (
            preparingOrders.map(renderOrderCard)
          )}
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-extrabold text-[#15803D] tracking-wide">READY FOR PICKUP</h2>
            <EdBadge tone="green">{readyOrders.length}</EdBadge>
          </div>
          {readyOrders.length === 0 ? (
            <EdEmptyState icon={<CheckCircle2 className="w-5 h-5" />} title="No orders waiting for waiter" description="Orders marked ready will alert floor waiters." />
          ) : (
            readyOrders.map(renderOrderCard)
          )}

          {completed.length > 0 && (
            <div className="pt-4">
              <h3 className="text-xs font-bold text-[#686B78] ed-muted mb-2">Recently Completed</h3>
              <div className="space-y-1.5">
                {completed.slice(0, 6).map((c) => (
                  <div key={c.id} className="ed-surface px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E7EB] flex justify-between text-xs">
                    <span className="font-mono font-semibold text-[#202124] ed-ink">
                      {c.order_number} · Table {c.table_number}
                    </span>
                    <EdBadge tone={c.status === 'REJECTED' ? 'danger' : 'green'}>{c.status}</EdBadge>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </main>

      <EdDialog
        open={Boolean(rejectModalOrder)}
        onClose={() => setRejectModalOrder(null)}
        title={`Reject ${rejectModalOrder?.order_number || ''}`}
        subtitle="Provide a clear reason for rejecting this ticket"
        maxWidth="max-w-sm"
      >
        <div className="space-y-4">
          <input
            type="text"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Reason for rejection"
            className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E7EB] text-sm text-[#202124]"
          />
          {actionFailure && <p role="alert">{actionFailure}</p>}
          <EdButton
            variant="danger"
            onClick={guard(async () => {
              await act(`/api/kitchen/orders/${rejectModalOrder.id}/reject`, { reason: rejectReason });
              setRejectModalOrder(null);
            })}
            className="w-full"
          >
            Confirm Rejection
          </EdButton>
        </div>
      </EdDialog>

      <PersonalSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        user={user}
        onUserUpdated={(upd) => onUserUpdated?.(upd)}
      />
    </div>
  );
}

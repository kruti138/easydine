import { Bell, CheckCircle2, HandPlatter, LogOut, Settings, Utensils } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { apiFetch, getSocket } from '../lib/api';
import { soundFx } from '../lib/sound';

interface WaiterWorkspaceProps {
  user: { id?: string; name: string; email?: string; phone?: string; role: string; preferences?: UserPreferences };
  onUserUpdated?: (updated: { name?: string; phone?: string; preferences?: UserPreferences }) => void;
  onLogout: () => void;
  onNavigateHome: () => void;
}

export function WaiterWorkspace({ user, onUserUpdated, onLogout, onNavigateHome }: WaiterWorkspaceProps) {
  const [tables, setTables] = useState<any[]>([]);
  const [readyOrders, setReadyOrders] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [tab, setTab] = useState<'SERVE' | 'REQUESTS' | 'TABLES'>('SERVE');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [actionError, setActionError] = useState('');

  const loadData = async () => {
    try {
      const data = await apiFetch<{ tables: any[]; readyOrders: any[]; serviceRequests: any[] }>('/api/waiter/overview');
      setTables(data.tables);
      setReadyOrders(data.readyOrders);
      setRequests(data.serviceRequests);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadData();
    const socket = getSocket();

    const onUpdate = () => {
      soundFx.orderAlert();
      loadData();
    };
    socket.on('order:updated', onUpdate);
    socket.on('service:created', onUpdate);
    socket.on('service:updated', loadData);
    return () => {
      socket.off('order:updated', onUpdate);
      socket.off('service:created', onUpdate);
      socket.off('service:updated', loadData);
    };
  }, []);

  const serveOrder = async (orderId: string) => {
    await apiFetch(`/api/waiter/orders/${orderId}/serve`, { method: 'POST' });
    soundFx.correct();
    loadData();
  };

  const handleRequest = async (id: string, action: 'accept' | 'in-progress' | 'complete') => {
    setActionError('');
    try {
      await apiFetch(`/api/waiter/requests/${id}/${action}`, { method: 'POST' });
      soundFx.tap();
      loadData();
    } catch (err: any) {
      setActionError(err.message || 'Unable to update request');
      loadData();
    }
  };

  const updateRequestStatus = async (id: string, status: string) => {
    setActionError('');
    try {
      await apiFetch(`/api/waiter/requests/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      soundFx.tap();
      loadData();
    } catch (err: any) {
      setActionError(err.message || 'Unable to update status');
      loadData();
    }
  };

  const updateTableStatus = async (tableId: string, status: string) => {
    await apiFetch(`/api/waiter/tables/${tableId}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
    loadData();
  };

  const pendingReqs = requests.filter((r) => r.status !== 'COMPLETED');
  const completedReqs = requests.filter((r) => r.status === 'COMPLETED');
  const themeProps = getDashboardThemeProps(user.preferences);

  return (
    <div {...themeProps} className={`min-h-screen bg-zinc-950 text-zinc-100 pb-20 ${themeProps.className}`}>
      <header className="sticky top-0 z-20 bg-zinc-950/95 backdrop-blur border-b border-zinc-800 px-4 py-3.5 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
            <HandPlatter className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-white">Waiter Service</h1>
            <p className="text-[11px] text-zinc-400">{user.name}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setSettingsOpen(true)}
            className="p-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white"
            title="Personal Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button onClick={onNavigateHome} className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-300">
            Hub
          </button>
          <button onClick={onLogout} className="p-2 rounded-lg bg-zinc-900 border border-zinc-800 text-rose-400" title="Sign Out">
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="max-w-4xl mx-auto p-4 space-y-5">
        <div className="grid grid-cols-3 gap-2.5">
          <button
            onClick={() => setTab('SERVE')}
            className={`p-3 rounded-xl border text-left ${
              tab === 'SERVE' ? 'bg-orange-500 text-white border-orange-400' : 'bg-zinc-900 border-zinc-800 text-zinc-300'
            }`}
          >
            <div className="text-xl font-bold font-mono">{readyOrders.length}</div>
            <div className="text-xs font-medium">Ready Orders</div>
          </button>
          <button
            onClick={() => setTab('REQUESTS')}
            className={`p-3 rounded-xl border text-left ${
              tab === 'REQUESTS' ? 'bg-orange-500 text-white border-orange-400' : 'bg-zinc-900 border-zinc-800 text-zinc-300'
            }`}
          >
            <div className="text-xl font-bold font-mono">{pendingReqs.length}</div>
            <div className="text-xs font-medium">Guest Requests</div>
          </button>
          <button
            onClick={() => setTab('TABLES')}
            className={`p-3 rounded-xl border text-left ${
              tab === 'TABLES' ? 'bg-orange-500 text-white border-orange-400' : 'bg-zinc-900 border-zinc-800 text-zinc-300'
            }`}
          >
            <div className="text-xl font-bold font-mono">{tables.length}</div>
            <div className="text-xs font-medium">Floor Tables</div>
          </button>
        </div>

        {tab === 'SERVE' && (
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-zinc-300">Ready at Kitchen Pass</h2>
            {readyOrders.length === 0 ? (
              <div className="p-8 rounded-2xl bg-zinc-900 border border-zinc-800 text-center text-xs text-zinc-500">
                No orders currently waiting to be served.
              </div>
            ) : (
              readyOrders.map((ord) => (
                <div key={ord.id} className="bg-zinc-900 border border-emerald-500/40 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-mono text-base font-bold text-white">Table {ord.table_number}</span>
                      <div className="text-xs text-zinc-400">
                        {ord.order_number} · {ord.status.replace(/_/g, ' ')}
                      </div>
                    </div>
                    <button
                      onClick={() => serveOrder(ord.id)}
                      className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 min-h-[44px]"
                    >
                      <CheckCircle2 className="w-4 h-4" /> Mark Served
                    </button>
                  </div>
                  <div className="space-y-1 border-t border-zinc-800 pt-2 text-xs text-zinc-300">
                    {ord.items.map((i: any) => (
                      <div key={i.id} className="flex justify-between">
                        <span>
                          {i.quantity}× {i.item_name}
                        </span>
                        <span className="font-mono text-emerald-400">{i.status}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'REQUESTS' && (
          <div className="space-y-4">
            <h2 className="text-sm font-bold text-zinc-300">Active Customer &amp; Help Requests</h2>
            {actionError && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">
                {actionError}
              </div>
            )}
            {pendingReqs.length === 0 ? (
              <div className="p-8 rounded-2xl bg-zinc-900 border border-zinc-800 text-center text-xs text-zinc-500">
                All table requests are cleared!
              </div>
            ) : (
              pendingReqs.map((sr) => {
                const acceptedByOther = Boolean(sr.accepted_by_user_id && user.id && sr.accepted_by_user_id !== user.id);
                const statusLabel =
                  sr.status === 'IN_PROGRESS'
                    ? 'In Progress'
                    : sr.status === 'ACCEPTED'
                    ? 'Accepted'
                    : sr.status === 'COMPLETED'
                    ? 'Completed'
                    : 'Pending';

                return (
                  <div key={sr.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <Bell className="w-4 h-4 text-orange-400" />
                        <span className="font-bold text-white text-sm">
                          Table {sr.table_number} · {sr.type === 'ASSISTANCE' ? 'HELP REQUEST' : sr.type.replace(/_/g, ' ')}
                        </span>
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-orange-300">
                          {statusLabel}
                        </span>
                      </div>
                      {sr.note && <p className="text-xs text-zinc-400 mt-1">{sr.note}</p>}
                      {sr.accepted_by_name && (
                        <div className="text-[11px] text-emerald-400 mt-1">
                          {acceptedByOther ? `Already accepted by ${sr.accepted_by_name}` : `Assigned to you (${sr.accepted_by_name})`}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {sr.status === 'PENDING' && (
                        <button
                          onClick={() => handleRequest(sr.id, 'accept')}
                          className="px-3.5 py-2.5 rounded-xl bg-orange-500 text-white text-xs font-bold min-h-[40px]"
                        >
                          Accept
                        </button>
                      )}
                      {!acceptedByOther && sr.status === 'ACCEPTED' && (
                        <button
                          onClick={() => handleRequest(sr.id, 'in-progress')}
                          className="px-3.5 py-2.5 rounded-xl bg-sky-600 text-white text-xs font-bold min-h-[40px]"
                        >
                          In Progress
                        </button>
                      )}
                      {!acceptedByOther && sr.status !== 'PENDING' && (
                        <button
                          onClick={() => handleRequest(sr.id, 'complete')}
                          className="px-3.5 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold min-h-[40px]"
                        >
                          Completed
                        </button>
                      )}
                      {!acceptedByOther && (
                        <select
                          aria-label="Update Request Status"
                          value={sr.status}
                          onChange={(e) => updateRequestStatus(sr.id, e.target.value)}
                          className="px-2.5 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
                        >
                          <option value="PENDING">Pending</option>
                          <option value="ACCEPTED">Accepted</option>
                          <option value="IN_PROGRESS">In Progress</option>
                          <option value="COMPLETED">Completed</option>
                        </select>
                      )}
                      {acceptedByOther && (
                        <span className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-400">
                          Already Accepted
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {completedReqs.length > 0 && (
              <div className="pt-2 space-y-2">
                <h3 className="text-xs font-semibold text-zinc-500">Completed Tasks</h3>
                {completedReqs.slice(0, 6).map((sr) => (
                  <div key={sr.id} className="px-3.5 py-2.5 rounded-xl bg-zinc-900/60 border border-zinc-800/80 flex justify-between text-xs text-zinc-400">
                    <span>
                      Table {sr.table_number} · {sr.type.replace(/_/g, ' ')}
                    </span>
                    <span className="text-emerald-400">Completed</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'TABLES' && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {tables.map((tbl) => (
              <div key={tbl.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold text-white text-base">{tbl.table_number}</span>
                  <Utensils className="w-4 h-4 text-zinc-500" />
                </div>
                <div className="text-xs text-zinc-400">
                  {tbl.label} · {tbl.capacity} seats
                </div>
                <div className="text-xs font-semibold text-orange-400">{tbl.status}</div>
                {tbl.status === 'CLEANING' && (
                  <button
                    onClick={() => updateTableStatus(tbl.id, 'AVAILABLE')}
                    className="w-full py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold mt-2"
                  >
                    Mark Available
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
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

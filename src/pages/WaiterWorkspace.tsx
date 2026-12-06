import { Bell, CheckCircle2, HandPlatter, LogOut, Settings, Utensils } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { EdBadge, EdButton, EdCard, EdEmptyState } from '../components/ui/Primitives';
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
    socket.on('connect', loadData);
    socket.on('order:updated', onUpdate);
    socket.on('service:created', onUpdate);
    socket.on('service:updated', loadData);
    return () => {
      socket.off('connect', loadData);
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
    <div {...themeProps} className={`staff-shell min-h-screen bg-[#F7F8FA] text-[#202124] pb-20 ${themeProps.className}`}>
      <header className="ed-surface sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-[#E5E7EB] px-4 py-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/25 flex items-center justify-center text-[#FC8019] shrink-0">
            <HandPlatter className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-extrabold text-[#202124] ed-ink truncate">Waiter Service</h1>
            <p className="text-[11px] text-[#686B78] ed-muted truncate">{user.name}</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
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
          <button
            type="button"
            onClick={onLogout}
            className="p-2 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/20 text-[#D92D20]"
            title="Sign Out"
            aria-label="Sign Out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="max-w-4xl mx-auto p-4 space-y-5">
        <div className="grid grid-cols-3 gap-2.5">
          {[
            { id: 'SERVE', count: readyOrders.length, label: 'Ready Orders' },
            { id: 'REQUESTS', count: pendingReqs.length, label: 'Guest Requests' },
            { id: 'TABLES', count: tables.length, label: 'Floor Tables' },
          ].map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as any)}
                className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-[#FC8019] text-white border-[#FC8019] shadow-sm'
                    : 'ed-surface bg-white border-[#E5E7EB] text-[#202124]'
                }`}
              >
                <div className="text-xl font-extrabold font-mono">{item.count}</div>
                <div className={`text-xs font-semibold mt-0.5 ${active ? 'text-white/95' : 'text-[#686B78] ed-muted'}`}>
                  {item.label}
                </div>
              </button>
            );
          })}
        </div>

        {tab === 'SERVE' && (
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#202124] ed-ink">Ready at Kitchen Pass</h2>
            {readyOrders.length === 0 ? (
              <EdEmptyState
                icon={<HandPlatter className="w-5 h-5" />}
                title="No orders waiting to be served"
                description="When the kitchen marks an order ready, it appears here for table delivery."
              />
            ) : (
              readyOrders.map((ord) => (
                <EdCard key={ord.id} className="p-4 space-y-3 border-l-4 border-l-[#16803C]">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-base font-extrabold text-[#202124] ed-ink">Table {ord.table_number}</span>
                        <EdBadge tone="green">READY</EdBadge>
                      </div>
                      <div className="text-xs text-[#686B78] ed-muted mt-0.5 font-mono">{ord.order_number}</div>
                    </div>
                    {ord.status === 'READY' && (
                      <EdButton variant="success" onClick={() => serveOrder(ord.id)} className="min-h-[44px]">
                        <CheckCircle2 className="w-4 h-4" /> Mark Served
                      </EdButton>
                    )}
                  </div>
                  <div className="space-y-1.5 border-t border-[#E5E7EB] pt-2.5 text-xs">
                    {ord.items.map((i: any) => (
                      <div key={i.id} className="flex justify-between text-[#202124] ed-ink">
                        <span className="font-semibold">
                          {i.quantity}× {i.item_name}
                        </span>
                        <EdBadge tone="green">{i.status}</EdBadge>
                      </div>
                    ))}
                  </div>
                </EdCard>
              ))
            )}
          </div>
        )}

        {tab === 'REQUESTS' && (
          <div className="space-y-4">
            <h2 className="text-sm font-bold text-[#202124] ed-ink">Active Customer &amp; Help Requests</h2>
            {actionError && (
              <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs font-medium">
                {actionError}
              </div>
            )}
            {pendingReqs.length === 0 ? (
              <EdEmptyState
                icon={<Bell className="w-5 h-5" />}
                title="All table requests are cleared"
                description="Incoming water, help, or bill requests from tables will appear here."
              />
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
                  <EdCard key={sr.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Bell className="w-4 h-4 text-[#FC8019]" />
                        <span className="font-bold text-[#202124] ed-ink text-sm">
                          Table {sr.table_number} · {sr.type === 'ASSISTANCE' ? 'HELP REQUEST' : sr.type.replace(/_/g, ' ')}
                        </span>
                        <EdBadge tone={sr.status === 'PENDING' ? 'orange' : 'info'}>{statusLabel}</EdBadge>
                      </div>
                      {sr.note && <p className="text-xs text-[#686B78] ed-muted mt-1">{sr.note}</p>}
                      <div className="text-[11px] text-[#686B78] mt-1">
                        {sr.created_at ? new Date(sr.created_at).toLocaleTimeString() : ''}
                        {sr.accepted_by_name && (
                          <span className="text-[#15803D] font-semibold ml-1.5">
                            · {acceptedByOther ? `Accepted by ${sr.accepted_by_name}` : `Assigned to you (${sr.accepted_by_name})`}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {sr.status === 'PENDING' && (
                        <EdButton onClick={() => handleRequest(sr.id, 'accept')} className="min-h-[42px]">
                          Accept
                        </EdButton>
                      )}
                      {!acceptedByOther && sr.status === 'ACCEPTED' && (
                        <EdButton variant="secondary" onClick={() => handleRequest(sr.id, 'in-progress')} className="min-h-[42px]">
                          In Progress
                        </EdButton>
                      )}
                      {!acceptedByOther && sr.status !== 'PENDING' && (
                        <EdButton variant="success" onClick={() => handleRequest(sr.id, 'complete')} className="min-h-[42px]">
                          Complete
                        </EdButton>
                      )}
                      {!acceptedByOther && (
                        <select
                          aria-label="Update Request Status"
                          value={sr.status}
                          onChange={(e) => updateRequestStatus(sr.id, e.target.value)}
                          className="px-2.5 py-2 rounded-xl bg-white border border-[#E5E7EB] text-xs font-semibold text-[#202124]"
                        >
                          <option value="PENDING">Pending</option>
                          <option value="ACCEPTED">Accepted</option>
                          <option value="IN_PROGRESS">In Progress</option>
                          <option value="COMPLETED">Completed</option>
                        </select>
                      )}
                      {acceptedByOther && <EdBadge>Already Accepted</EdBadge>}
                    </div>
                  </EdCard>
                );
              })
            )}

            {completedReqs.length > 0 && (
              <div className="pt-2 space-y-2">
                <h3 className="text-xs font-bold text-[#686B78] ed-muted">Completed Tasks</h3>
                {completedReqs.slice(0, 6).map((sr) => (
                  <div key={sr.id} className="ed-surface px-4 py-2.5 rounded-xl bg-white border border-[#E5E7EB] flex justify-between text-xs">
                    <span className="font-semibold text-[#202124] ed-ink">
                      Table {sr.table_number} · {sr.type.replace(/_/g, ' ')}
                    </span>
                    <EdBadge tone="green">Completed</EdBadge>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'TABLES' && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {tables.map((tbl) => (
              <EdCard key={tbl.id} className="p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-extrabold text-[#202124] ed-ink text-base">{tbl.table_number}</span>
                  <Utensils className="w-4 h-4 text-[#686B78]" />
                </div>
                <div className="text-xs text-[#686B78] ed-muted">
                  {tbl.label} · {tbl.capacity} seats
                </div>
                <EdBadge tone={tbl.status === 'AVAILABLE' ? 'green' : tbl.status === 'CLEANING' ? 'warning' : 'orange'}>
                  {tbl.status}
                </EdBadge>
                {tbl.status === 'CLEANING' && (
                  <EdButton variant="success" size="sm" onClick={() => updateTableStatus(tbl.id, 'AVAILABLE')} className="w-full mt-2">
                    Mark Available
                  </EdButton>
                )}
              </EdCard>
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

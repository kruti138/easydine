import {
  Bell,
  ChefHat,
  ClipboardList,
  CreditCard,
  HandPlatter,
  LayoutDashboard,
  LogOut,
  Package,
  QrCode,
  Settings,
  Shield,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { apiFetch, getSocket } from '../lib/api';

interface ManagerDashboardProps {
  user: { id?: string; name: string; role: string; email: string; phone?: string; preferences?: UserPreferences };
  onUserUpdated?: (updated: { name?: string; phone?: string; preferences?: UserPreferences }) => void;
  onLogout: () => void;
  onNavigateHome: () => void;
}

type ManagerSection = 'OVERVIEW' | 'ORDERS' | 'TABLES' | 'REQUESTS' | 'INVENTORY' | 'STAFF';

export function ManagerDashboard({ user, onUserUpdated, onLogout, onNavigateHome }: ManagerDashboardProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [section, setSection] = useState<ManagerSection>('OVERVIEW');
  const [overview, setOverview] = useState<any>(null);
  const [tablesData, setTablesData] = useState<any>(null);
  const [waiterData, setWaiterData] = useState<any>(null);
  const [kitchenData, setKitchenData] = useState<any>(null);
  const [invData, setInvData] = useState<any>(null);
  const [staffData, setStaffData] = useState<any[]>([]);
  const [toast, setToast] = useState('');

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3000);
  };

  const loadAll = async () => {
    try {
      const [ov, tb, wt, kt, inv, st] = await Promise.all([
        apiFetch<any>('/api/owner/overview'),
        apiFetch<any>('/api/owner/tables'),
        apiFetch<any>('/api/waiter/overview'),
        apiFetch<any>('/api/kitchen/queue'),
        apiFetch<any>('/api/owner/inventory'),
        apiFetch<any>('/api/owner/staff'),
      ]);
      setOverview(ov);
      setTablesData(tb);
      setWaiterData(wt);
      setKitchenData(kt);
      setInvData(inv);
      setStaffData(st.staff || []);
    } catch {
      // handled gracefully
    }
  };

  useEffect(() => {
    loadAll();
    const socket = getSocket();
    socket.on('order:created', loadAll);
    socket.on('order:updated', loadAll);
    socket.on('service:created', loadAll);
    socket.on('bill:paid', loadAll);
    return () => {
      socket.off('order:created', loadAll);
      socket.off('order:updated', loadAll);
      socket.off('service:created', loadAll);
      socket.off('bill:paid', loadAll);
    };
  }, []);

  if (!overview) {
    return (
      <div className="min-h-screen bg-[#09090b] flex items-center justify-center text-zinc-400 text-sm">
        Loading Manager Operations Workspace...
      </div>
    );
  }

  const sym = overview.restaurant?.currency_symbol || '₹';
  const themeProps = getDashboardThemeProps(user.preferences);

  const navItems: Array<{ id: ManagerSection; label: string; icon: any }> = [
    { id: 'OVERVIEW', label: 'Shift Overview', icon: LayoutDashboard },
    { id: 'ORDERS', label: 'Live Orders & Kitchen', icon: ChefHat },
    { id: 'TABLES', label: 'Tables & Floor', icon: QrCode },
    { id: 'REQUESTS', label: 'Service Alerts', icon: Bell },
    { id: 'INVENTORY', label: 'Stock & Restock', icon: Package },
    { id: 'STAFF', label: 'Shift Roster', icon: Users },
  ];

  return (
    <div {...themeProps} className={`min-h-screen bg-[#09090b] text-zinc-100 flex ${themeProps.className}`}>
      {/* Manager Sidebar (Authorized Operations Only) */}
      <aside className="w-64 shrink-0 border-r border-zinc-800 bg-zinc-950 hidden md:flex flex-col justify-between p-4">
        <div className="space-y-6">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
              <Shield className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-white truncate">Manager Desk</div>
              <div className="text-[11px] text-orange-400 truncate">{overview.restaurant.name}</div>
            </div>
          </div>

          <nav className="space-y-1">
            {navItems.map((n) => {
              const Icon = n.icon;
              return (
                <button
                  key={n.id}
                  onClick={() => setSection(n.id)}
                  className={`w-full px-3 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2.5 transition-colors ${
                    section === n.id
                      ? 'bg-orange-500 text-zinc-950'
                      : 'text-zinc-400 hover:text-white hover:bg-zinc-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{n.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="pt-4 border-t border-zinc-800 space-y-2">
          <div className="text-xs text-zinc-400 truncate">
            {user.name} · <span className="text-orange-400 font-mono">MANAGER</span>
          </div>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="w-full py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 flex items-center justify-center gap-1.5"
          >
            <Settings className="w-3.5 h-3.5 text-orange-400" /> Personal Settings
          </button>
          <div className="flex gap-2">
            <button onClick={onNavigateHome} className="flex-1 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-300">
              Home
            </button>
            <button onClick={onLogout} className="flex-1 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-rose-400">
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="border-b border-zinc-800 px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-white">{navItems.find((n) => n.id === section)?.label}</h1>
            <p className="text-xs text-zinc-400">{overview.restaurant.name} · Manager Operational View</p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="Manager Section Switcher"
              value={section}
              onChange={(e) => setSection(e.target.value as ManagerSection)}
              className="md:hidden bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-2 text-xs text-white"
            >
              {navItems.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
            <button
              onClick={() => setSettingsOpen(true)}
              className="md:hidden p-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300"
              title="Personal Settings"
            >
              <Settings className="w-4 h-4" />
            </button>
            <button onClick={onLogout} className="md:hidden p-2 rounded-lg bg-zinc-900 border border-zinc-800 text-rose-400">
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {toast && (
          <div className="mx-6 mt-4 p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs">
            {toast}
          </div>
        )}

        <main className="p-6 space-y-6">
          {section === 'OVERVIEW' && (
            <>
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Today Revenue</div>
                  <div className="text-2xl font-bold font-mono text-white mt-1">
                    {sym}
                    {Number(overview.kpis.today_revenue).toFixed(0)}
                  </div>
                </div>
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Active Kitchen Queue</div>
                  <div className="text-2xl font-bold font-mono text-orange-400 mt-1">
                    {kitchenData?.orders?.length || 0}
                  </div>
                </div>
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Tables Occupied</div>
                  <div className="text-2xl font-bold font-mono text-white mt-1">
                    {overview.kpis.occupied_tables}/{overview.kpis.total_tables}
                  </div>
                </div>
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Pending Service Alerts</div>
                  <div className="text-2xl font-bold font-mono text-amber-400 mt-1">
                    {(waiterData?.serviceRequests || []).filter((r: any) => r.status !== 'COMPLETED').length}
                  </div>
                </div>
              </div>

              <div className="grid lg:grid-cols-2 gap-6">
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <ClipboardList className="w-4 h-4 text-orange-400" /> Recent Orders
                  </h3>
                  <div className="space-y-2">
                    {overview.activeOrders.slice(0, 8).map((o: any) => (
                      <div key={o.id} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between text-xs">
                        <div>
                          <span className="font-mono font-bold text-white">{o.order_number}</span>
                          <span className="text-zinc-400 ml-2">Table {o.table_number}</span>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="text-orange-400 font-semibold">{o.status}</span>
                          <span className="font-mono text-white">
                            {sym}
                            {Number(o.total_amount).toFixed(0)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <CreditCard className="w-4 h-4 text-emerald-400" /> Payment Collection Summary
                  </h3>
                  <div className="space-y-2">
                    {(overview.paymentBreakdown || []).map((pb: any) => (
                      <div key={pb.method} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex justify-between text-xs">
                        <span className="font-semibold text-white">{pb.method}</span>
                        <span className="font-mono text-emerald-400">
                          {pb.count} txns · {sym}
                          {Number(pb.total).toFixed(0)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}

          {section === 'ORDERS' && kitchenData && (
            <div className="space-y-4">
              <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
                {kitchenData.orders.length === 0 ? (
                  <div className="col-span-full p-8 rounded-2xl bg-zinc-900 border border-zinc-800 text-center text-xs text-zinc-400">
                    No active orders in the kitchen queue right now.
                  </div>
                ) : (
                  kitchenData.orders.map((ord: any) => (
                    <div key={ord.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-mono font-bold text-white">{ord.order_number}</div>
                          <div className="text-xs text-orange-400">Table {ord.table_number}</div>
                        </div>
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-300">
                          {ord.status}
                        </span>
                      </div>
                      <div className="space-y-1 text-xs text-zinc-300 border-t border-zinc-800 pt-2">
                        {ord.items.map((it: any) => (
                          <div key={it.id} className="flex justify-between">
                            <span>
                              {it.quantity}× {it.item_name}
                            </span>
                            <span className="font-mono text-zinc-400">{it.status}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {section === 'TABLES' && tablesData && (
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {tablesData.tables.map((tbl: any) => (
                <div key={tbl.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="font-mono font-bold text-white">{tbl.table_number}</div>
                    <span className="text-[11px] font-semibold text-orange-400">{tbl.status}</span>
                  </div>
                  <div className="text-xs text-zinc-400">
                    {tbl.floor_name} · {tbl.capacity} seats
                  </div>
                  <div>
                    <label className="block text-[10px] text-zinc-500 mb-1">Assigned Waiter</label>
                    <select
                      value={tbl.assigned_waiter_id || ''}
                      onChange={async (e) => {
                        await apiFetch(`/api/owner/tables/${tbl.id}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ assignedWaiterId: e.target.value || null }),
                        });
                        notify(`Assigned waiter for ${tbl.table_number}`);
                        loadAll();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-white"
                    >
                      <option value="">Unassigned</option>
                      {tablesData.waiters.map((w: any) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ))}
            </div>
          )}

          {section === 'REQUESTS' && waiterData && (
            <div className="space-y-3">
              {(waiterData.serviceRequests || []).map((sr: any) => (
                <div key={sr.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <HandPlatter className="w-4 h-4 text-orange-400" />
                    <div>
                      <div className="text-sm font-bold text-white">
                        Table {sr.table_number} · {sr.type.replace(/_/g, ' ')}
                      </div>
                      <div className="text-xs text-zinc-400">{sr.note || sr.status}</div>
                    </div>
                  </div>
                  <span className="text-xs font-mono text-orange-400">{sr.status}</span>
                </div>
              ))}
            </div>
          )}

          {section === 'INVENTORY' && invData && (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {invData.ingredients.map((ing: any) => {
                const isLow = ing.stock_qty <= ing.min_threshold;
                return (
                  <div
                    key={ing.id}
                    className={`p-4 rounded-2xl border bg-zinc-900 ${isLow ? 'border-rose-500/60' : 'border-zinc-800'}`}
                  >
                    <div className="flex justify-between">
                      <div className="text-sm font-bold text-white">{ing.name}</div>
                      {isLow && <span className="text-[11px] font-bold text-rose-400">LOW</span>}
                    </div>
                    <div className="text-xl font-bold font-mono text-white my-2">
                      {Number(ing.stock_qty).toFixed(2)} {ing.unit}
                    </div>
                    <button
                      onClick={async () => {
                        await apiFetch(`/api/owner/ingredients/${ing.id}/adjust`, {
                          method: 'POST',
                          body: JSON.stringify({ qtyDelta: 5, type: 'PURCHASE', note: 'Manager restock' }),
                        });
                        notify(`Restocked ${ing.name}`);
                        loadAll();
                      }}
                      className="w-full py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/30 text-emerald-300 text-xs font-semibold"
                    >
                      +5 Restock
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {section === 'STAFF' && (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {staffData.map((s) => (
                <div key={s.id} className="p-4 rounded-2xl bg-zinc-900 border border-zinc-800">
                  <div className="text-sm font-bold text-white">{s.name}</div>
                  <div className="text-xs text-zinc-400">{s.email}</div>
                  <div className="mt-2 flex items-center justify-between text-xs font-mono">
                    <span className="text-orange-400">{s.department_name || s.role}</span>
                    <span className={s.is_active === 1 ? 'text-emerald-400' : 'text-zinc-500'}>
                      {s.is_active === 1 ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </main>
      </div>
      <PersonalSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        user={user}
        onUserUpdated={(upd) => onUserUpdated?.(upd)}
      />
    </div>
  );
}

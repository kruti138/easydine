import { notifyMessage as setToast } from '../lib/action-feedback';
import { EdButton as GlobalButton } from '../components/ui/Primitives';
import { useDashboardActions } from '../lib/use-dashboard-actions';
import { OperatingControls } from '../components/owner/OperatingControls';
import {
  Bell,
  ChefHat,
  ClipboardList,
  CreditCard,
  HandPlatter,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Package,
  QrCode,
  Settings,
  Shield,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { BrandLogo } from '../components/ui/BrandLogo';
import { FeatureLocked } from '../components/ui/FeatureLocked';
import { EdBadge, EdButton, EdCard, EdEmptyState, EdSkeleton } from '../components/ui/Primitives';
import { apiFetch, getSocket } from '../lib/api';
import { classifySubscriptionError } from '../lib/subscription-restrictions';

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
  const [lockedInventory, setLockedInventory] = useState<string | null>(null);
  const [staffData, setStaffData] = useState<any[]>([]);
  const { guard, actionFailure } = useDashboardActions();


  const notify = (msg: string) => {
    setToast(msg);
  };

  const loadOverview = useCallback(() => apiFetch('/api/owner/overview?view=manager').then(setOverview), []);
  const loadKitchen = useCallback(() => apiFetch('/api/kitchen/queue?includeCompleted=false').then(setKitchenData), []);
  const loadWaiter = useCallback(() => apiFetch('/api/waiter/overview').then(setWaiterData), []);

  const loadSection = useCallback(async (target: ManagerSection) => {
    try {
      switch (target) {
        case 'OVERVIEW':
          await Promise.all([loadOverview(), loadKitchen(), loadWaiter()]);
          break;
        case 'ORDERS':
          await loadKitchen();
          break;
        case 'REQUESTS':
          await loadWaiter();
          break;
        case 'TABLES':
          setTablesData(await apiFetch('/api/owner/tables'));
          break;
        case 'INVENTORY':
          setInvData(await apiFetch('/api/owner/inventory'));
          setLockedInventory(null);
          break;
        case 'STAFF': {
          const staff = await apiFetch('/api/owner/staff');
          setStaffData(staff.staff || []);
          break;
        }
      }
    } catch (error) {
      if (target === 'INVENTORY') {
        const classified = classifySubscriptionError(error, 'inventory_enabled', user.preferences?.language);
        if (classified.kind === 'FEATURE_LOCKED') {
          setLockedInventory(classified.featureKey || classified.featureName);
        }
      }
      // Keep the current section visible if a refresh fails.
    }
  }, [loadKitchen, loadOverview, loadWaiter, user.preferences?.language]);

  useEffect(() => {
    void loadSection(section);
  }, [section, loadSection]);

  useEffect(() => {
    const socket = getSocket();
    let sectionRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    let requestRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshSection = () => {
      clearTimeout(sectionRefreshTimer);
      sectionRefreshTimer = setTimeout(() => void loadSection(section), 80);
    };
    const refreshOrders = () => {
      if (section !== 'STAFF') refreshSection();
    };
    const refreshRequests = () => {
      if (section === 'REQUESTS' || section === 'OVERVIEW') {
        clearTimeout(requestRefreshTimer);
        requestRefreshTimer = setTimeout(() => void loadWaiter().catch(() => undefined), 80);
      }
    };
    const onNotification = (event: { title: string }) => {
      setToast(event.title);
    };
    socket.on('notification:new', onNotification);
    socket.on('table:changed', refreshSection);
    socket.on('connect', refreshSection);
    socket.on('order:created', refreshOrders);
    socket.on('order:updated', refreshOrders);
    socket.on('service:created', refreshRequests);
    socket.on('service:updated', refreshRequests);
    socket.on('bill:updated', refreshOrders);
    socket.on('bill:paid', refreshOrders);
    return () => {
      clearTimeout(sectionRefreshTimer);
      clearTimeout(requestRefreshTimer);
      socket.off('notification:new', onNotification);
      socket.off('table:changed', refreshSection);
      socket.off('connect', refreshSection);
      socket.off('order:created', refreshOrders);
      socket.off('order:updated', refreshOrders);
      socket.off('service:created', refreshRequests);
      socket.off('service:updated', refreshRequests);
      socket.off('bill:updated', refreshOrders);
      socket.off('bill:paid', refreshOrders);
    };
  }, [section, loadSection, loadWaiter]);

  if (!overview) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] p-6 max-w-6xl mx-auto space-y-4">
        <EdSkeleton className="h-16" />
        <div className="grid sm:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => <EdSkeleton key={i} className="h-24" />)}
        </div>
      </div>
    );
  }

  const sym = overview.restaurant?.currency_symbol || '₹';
  const themeProps = getDashboardThemeProps(user.preferences);

  const navItems: Array<{ id: ManagerSection; label: string; icon: any }> = [
    { id: 'OVERVIEW', label: 'Shift Overview', icon: LayoutDashboard },
    { id: 'ORDERS', label: 'Live Kitchen', icon: ChefHat },
    { id: 'TABLES', label: 'Tables & Floor', icon: QrCode },
    { id: 'REQUESTS', label: 'Service Alerts', icon: Bell },
    { id: 'INVENTORY', label: 'Stock & Restock', icon: Package },
    { id: 'STAFF', label: 'Shift Roster', icon: Users },
  ];

  return (
    <div {...themeProps} className={`staff-shell min-h-screen bg-[#F7F8FA] text-[#202124] flex ${themeProps.className}`}>
      {/* Manager Sidebar */}
      <aside className="ed-surface w-64 shrink-0 border-r border-[#E5E7EB] bg-white hidden lg:flex flex-col justify-between p-4">
        <div className="space-y-6">
          <div className="space-y-2">
            <BrandLogo size="sm" subtitle="Manager Desk" showTagline={false} />
            <div className="px-2.5 py-1.5 rounded-xl bg-[#FFF3E8] text-xs font-bold text-[#C45100] truncate">
              {overview.restaurant.name}
            </div>
          </div>

          <nav aria-label="Manager sections" className="space-y-1">
            {navItems.map((n) => {
              const Icon = n.icon;
              const active = section === n.id;
              const isLocked = n.id === 'INVENTORY' && (overview.entitlement?.inventoryEnabled === false || Boolean(lockedInventory));
              return (
                <GlobalButton unstyled
                  key={n.id}
                  type="button"
                  onClick={() => setSection(n.id)}
                  className={`w-full px-3 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2.5 transition-colors cursor-pointer ${
                    active ? 'bg-[#FC8019] text-white' : 'text-[#686B78] hover:text-[#202124] hover:bg-[#F7F8FA]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{n.label}</span>
                  {isLocked && <LockKeyhole className="w-3.5 h-3.5 ml-auto opacity-65 shrink-0" aria-hidden="true" />}
                </GlobalButton>
              );
            })}
          </nav>
        </div>

        <div className="pt-4 border-t border-[#E5E7EB] space-y-2">
          <div className="text-xs font-semibold text-[#686B78] ed-muted truncate flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-[#FC8019]" /> {user.name}
          </div>
          <EdButton type="button" variant="outline" size="sm" className="w-full" onClick={() => setSettingsOpen(true)}>
            <Settings className="w-3.5 h-3.5 text-[#FC8019]" /> Personal Settings
          </EdButton>
          <div className="grid grid-cols-2 gap-2">
            <EdButton variant="outline" size="sm" onClick={onNavigateHome}>Home</EdButton>
            <EdButton variant="danger" size="sm" onClick={onLogout}>Sign Out</EdButton>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="ed-surface sticky top-0 z-20 bg-white border-b border-[#E5E7EB] px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/SD_logo_mark.png"
              alt="SoftDine"
              width={256}
              height={256}
              decoding="async"
              className="lg:hidden w-8 h-8 object-contain shrink-0 bg-transparent"
            />
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-extrabold text-[#202124] ed-ink">
                {navItems.find((n) => n.id === section)?.label}
              </h1>
              <p className="text-xs text-[#686B78] ed-muted">{overview.restaurant.name} · Manager Operations</p>
            </div>
          </div>
          <div className="flex items-center gap-2 w-full min-w-0 lg:w-auto">
            <select
              aria-label="Manager Section Switcher"
              value={section}
              onChange={({ target: { value } }) => {
                if (value === 'home') return onNavigateHome();
                setSection(value as ManagerSection);
              }}
              className="lg:hidden min-w-0 flex-1 bg-white border border-[#E5E7EB] rounded-xl px-2.5 py-2 text-xs font-semibold text-[#202124]"
            >
              {navItems.map((n) => (
                <option key={n.id} value={n.id}>{n.label}</option>
              ))}
              <option value="home">Home</option>
            </select>
            <GlobalButton unstyled
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="lg:hidden shrink-0 p-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-[#686B78]"
              title="Personal Settings"
              aria-label="Personal Settings"
            >
              <Settings className="w-4 h-4" />
            </GlobalButton>
            <GlobalButton unstyled
              type="button"
              onClick={onLogout}
              className="lg:hidden shrink-0 p-2 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/20 text-[#D92D20]"
              aria-label="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </GlobalButton>
          </div>
        </header>

        {actionFailure && <div role="alert" className="p-3 text-sm text-red-600">{actionFailure}</div>}


        <main className="p-4 sm:p-6 space-y-6">
          {section === 'OVERVIEW' && <OperatingControls restaurant={overview.restaurant} />}
          {section === 'OVERVIEW' && (
            <>
              <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <EdCard className="p-4">
                  <div className="text-xs font-semibold text-[#686B78] ed-muted">Verified Today Revenue</div>
                  <div className="text-2xl font-extrabold font-mono text-[#202124] ed-ink mt-1">
                    {sym}
                    {Number(overview.kpis.today_revenue).toFixed(0)}
                  </div>
                </EdCard>
                <EdCard className="p-4">
                  <div className="text-xs font-semibold text-[#686B78] ed-muted">Active Kitchen Queue</div>
                  <div className="text-2xl font-extrabold font-mono text-[#C45100] mt-1">
                    {kitchenData?.orders?.length || 0}
                  </div>
                </EdCard>
                <EdCard className="p-4">
                  <div className="text-xs font-semibold text-[#686B78] ed-muted">Tables Occupied</div>
                  <div className="text-2xl font-extrabold font-mono text-[#202124] ed-ink mt-1">
                    {overview.kpis.occupied_tables}/{overview.kpis.total_tables}
                  </div>
                </EdCard>
                <EdCard className="p-4">
                  <div className="text-xs font-semibold text-[#686B78] ed-muted">Pending Service Alerts</div>
                  <div className="text-2xl font-extrabold font-mono text-[#B45309] mt-1">
                    {(waiterData?.serviceRequests || []).filter((r: any) => r.status !== 'COMPLETED').length}
                  </div>
                </EdCard>
              </div>

              <div className="grid lg:grid-cols-2 gap-6">
                <EdCard className="p-5 space-y-3">
                  <h3 className="text-sm font-extrabold text-[#202124] ed-ink flex items-center gap-2">
                    <ClipboardList className="w-4 h-4 text-[#FC8019]" /> Recent Orders
                  </h3>
                  <div className="space-y-2">
                    {overview.activeOrders.slice(0, 8).map((o: any) => (
                      <div key={o.id} className="ed-surface-subtle p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex flex-wrap items-center justify-between text-xs">
                        <div>
                          <span className="font-mono font-bold text-[#202124] ed-ink">{o.order_number}</span>
                          <span className="text-[#686B78] ml-2">Table {o.table_number}</span>
                        </div>
                        <div className="flex items-center gap-2.5">
                          <EdBadge tone="orange">{o.status}</EdBadge>
                          <span className="font-mono font-bold text-[#202124] ed-ink">
                            {sym}
                            {Number(o.total_amount).toFixed(0)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </EdCard>

                <EdCard className="p-5 space-y-3">
                  <h3 className="text-sm font-extrabold text-[#202124] ed-ink flex items-center gap-2">
                    <CreditCard className="w-4 h-4 text-[#16803C]" /> Payment Collection Summary
                  </h3>
                  <div className="space-y-2">
                    {(overview.paymentBreakdown || []).map((pb: any) => (
                      <div key={pb.method} className="ed-surface-subtle p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex justify-between text-xs">
                        <span className="font-bold text-[#202124] ed-ink">{pb.method}</span>
                        <span className="font-mono font-bold text-[#15803D]">
                          {pb.count} txns · {sym}
                          {Number(pb.total).toFixed(0)}
                        </span>
                      </div>
                    ))}
                  </div>
                </EdCard>
              </div>
            </>
          )}

          {section === 'ORDERS' && kitchenData && (
            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
              {kitchenData.orders.length === 0 ? (
                <div className="col-span-full">
                  <EdEmptyState icon={<ChefHat className="w-5 h-5" />} title="No active orders" description="No active tickets in the kitchen queue right now." />
                </div>
              ) : (
                kitchenData.orders.map((ord: any) => (
                  <EdCard key={ord.id} className="p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between">
                      <div>
                        <div className="font-mono font-bold text-[#202124] ed-ink">{ord.order_number}</div>
                        <div className="text-xs font-semibold text-[#C45100]">Table {ord.table_number}</div>
                      </div>
                      <EdBadge tone="orange">{ord.status}</EdBadge>
                    </div>
                    <div className="space-y-1 text-xs border-t border-[#E5E7EB] pt-2">
                      {ord.items.map((it: any) => (
                        <div key={it.id} className="flex justify-between text-[#202124] ed-ink">
                          <span>{it.quantity}× {it.item_name}</span>
                          <span className="font-mono text-[#686B78]">{it.status}</span>
                        </div>
                      ))}
                    </div>
                  </EdCard>
                ))
              )}
            </div>
          )}

          {section === 'TABLES' && tablesData && (
            <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
              {tablesData.tables.map((tbl: any) => (
                <EdCard key={tbl.id} className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between">
                    <div className="font-mono font-extrabold text-[#202124] ed-ink">{tbl.table_number}</div>
                    <EdBadge tone={tbl.status === 'AVAILABLE' ? 'green' : 'orange'}>{tbl.status}</EdBadge>
                  </div>
                  <div className="text-xs text-[#686B78] ed-muted">
                    {tbl.floor_name} · {tbl.capacity} seats
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-[#686B78] mb-1">Assigned Waiter</label>
                    <select
                      value={tbl.assigned_waiter_id || ''}
                      onChange={guard(async (e) => {
                        await apiFetch(`/api/owner/tables/${tbl.id}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ assignedWaiterId: e.target.value || null }),
                        });
                        notify(`Assigned waiter for ${tbl.table_number}`);
                        void loadSection(section);
                      })}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs text-[#202124]"
                    >
                      <option value="">Unassigned</option>
                      {tablesData.waiters.map((w: any) => (
                        <option key={w.id} value={w.id}>{w.name}</option>
                      ))}
                    </select>
                  </div>
                </EdCard>
              ))}
            </div>
          )}

          {section === 'REQUESTS' && waiterData && (
            <div className="space-y-3">
              {(waiterData.serviceRequests || []).map((sr: any) => (
                <EdCard key={sr.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <HandPlatter className="w-4 h-4 text-[#FC8019]" />
                    <div>
                      <div className="text-sm font-bold text-[#202124] ed-ink">
                        Table {sr.table_number} · {sr.type.replace(/_/g, ' ')}
                      </div>
                      <div className="text-xs text-[#686B78] ed-muted">{sr.note || sr.status}</div>
                    </div>
                  </div>
                  <EdBadge tone={sr.status === 'COMPLETED' ? 'green' : 'orange'}>{sr.status}</EdBadge>
                </EdCard>
              ))}
            </div>
          )}

          {section === 'INVENTORY' && (overview.entitlement?.inventoryEnabled === false || lockedInventory) && (
            <FeatureLocked
              feature={lockedInventory || 'inventory_enabled'}
              role="MANAGER"
              lang={user.preferences?.language}
            />
          )}

          {section === 'INVENTORY' && overview.entitlement?.inventoryEnabled !== false && !lockedInventory && invData && (
            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {invData.ingredients.map((ing: any) => {
                const isLow = ing.stock_qty <= ing.min_threshold;
                return (
                  <EdCard key={ing.id} className={`p-4 space-y-2 ${isLow ? 'border-[#D92D20]/40 bg-[#FEF2F2]/40' : ''}`}>
                    <div className="flex flex-wrap gap-2 justify-between items-start">
                      <div className="text-sm font-bold text-[#202124] ed-ink">{ing.name}</div>
                      {isLow && <EdBadge tone="danger">LOW STOCK</EdBadge>}
                    </div>
                    <div className="text-xl font-extrabold font-mono text-[#202124] ed-ink">
                      {Number(ing.stock_qty).toFixed(2)} {ing.unit}
                    </div>
                    <EdButton
                      variant="secondary"
                      size="sm"
                      onClick={guard(async () => {
                        await apiFetch(`/api/owner/ingredients/${ing.id}/adjust`, {
                          method: 'POST',
                          body: JSON.stringify({ qtyDelta: 5, type: 'PURCHASE', note: 'Manager restock' }),
                        });
                        notify(`Restocked ${ing.name}`);
                        void loadSection(section);
                      })}
                      className="w-full"
                    >
                      +5 Restock
                    </EdButton>
                  </EdCard>
                );
              })}
            </div>
          )}

          {section === 'STAFF' && (
            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {staffData.map((s) => (
                <EdCard key={s.id} className="p-4">
                  <div className="text-sm font-bold text-[#202124] ed-ink">{s.name}</div>
                  <div className="text-xs text-[#686B78] ed-muted">{s.email}</div>
                  <div className="mt-2 flex flex-wrap items-center justify-between text-xs font-mono">
                    <EdBadge tone="orange">{s.department_name || s.role}</EdBadge>
                    <EdBadge tone={s.is_active === 1 ? 'green' : 'neutral'}>{s.is_active === 1 ? 'Active' : 'Inactive'}</EdBadge>
                  </div>
                </EdCard>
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

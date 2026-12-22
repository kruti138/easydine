import { notifyMessage as setToast } from '../lib/action-feedback';
import { EdButton as GlobalButton } from '../components/ui/Primitives';
import { useDashboardActions } from '../lib/use-dashboard-actions';
import { Building2, LogOut, Settings, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import { apiFetch } from '../lib/api';

interface SuperAdminProps {
  user: { id?: string; name: string; email: string; phone?: string; role: string; preferences?: UserPreferences };
  onUserUpdated?: (updated: { name?: string; phone?: string; preferences?: UserPreferences }) => void;
  onLogout: () => void;
  onNavigateHome: () => void;
}

export function SuperAdminDashboard({ user, onUserUpdated, onLogout, onNavigateHome }: SuperAdminProps) {
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<'RESTAURANTS' | 'PLANS' | 'USERS' | 'LOGS'>('RESTAURANTS');
  const [planPrices, setPlanPrices] = useState<Record<string, number>>({});
  const { guard, actionFailure } = useDashboardActions();

  const [settingsOpen, setSettingsOpen] = useState(false);

  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState('');

  const loadRestaurants = useCallback(async (offset = 0) => {
    try {
      setPageError('');
      const result = await apiFetch('/api/admin/overview?view=restaurants&offset=' + offset);
      setData((current: any) => ({
        ...current,
        ...result,
        restaurants: offset && current
          ? [...current.restaurants, ...result.restaurants.filter(
            (restaurant: any) => !current.restaurants.some((existing: any) => existing.id === restaurant.id),
          )]
          : result.restaurants,
      }));
    } catch {
      setPageError('Unable to load restaurants. Please retry.');
    }
  }, []);

  const loadTab = useCallback(async (view: 'PLANS' | 'USERS' | 'LOGS') => {
    try {
      const result = await apiFetch('/api/admin/overview?view=' + view.toLowerCase());
      setData((current: any) => ({ ...current, ...result }));
      if (view === 'PLANS') {
        setPlanPrices(Object.fromEntries(result.plans.map((plan: any) => [plan.id, plan.monthly_price])));
      }
    } catch {
      setToast('Unable to load this section. Please retry.');
    }
  }, []);

  useEffect(() => {
    void loadRestaurants();
  }, [loadRestaurants]);

  useEffect(() => {
    if (tab !== 'RESTAURANTS') void loadTab(tab);
  }, [tab, loadTab]);

  if (!data?.metrics) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center text-[#686B78] text-sm">
        {pageError ? (
          <GlobalButton unstyled onClick={() => void loadRestaurants()} className="px-4 py-2 rounded-xl bg-white border border-[#E5E7EB] text-[#202124] font-semibold">
            {pageError}
          </GlobalButton>
        ) : (
          'Loading Nirvaan Tech Admin...'
        )}
      </div>
    );
  }

  const themeProps = getDashboardThemeProps(user.preferences);

  return (
    <div {...themeProps} className={`staff-shell min-h-screen bg-[#F7F8FA] text-[#202124] ${themeProps.className}`}>
      <header className="ed-surface sticky top-0 z-20 bg-white border-b border-[#E5E7EB] px-6 py-4 flex flex-wrap items-center justify-between gap-4">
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
            <h1 className="text-lg font-extrabold text-[#202124] ed-ink">Nirvaan Tech · Platform Super Admin</h1>
            <p className="text-xs text-[#686B78] ed-muted">{user.name} · Multi-Tenant SaaS Control Plane</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <GlobalButton unstyled
            onClick={() => setSettingsOpen(true)}
            className="ed-surface-subtle p-2 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-[#686B78] hover:text-[#202124] transition-colors cursor-pointer"
            title="Personal Settings"
          >
            <Settings className="w-4 h-4" />
          </GlobalButton>
          <GlobalButton unstyled onClick={onNavigateHome} className="ed-surface-subtle px-3 py-2 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-semibold text-[#202124] hover:bg-[#F3F4F6] transition-colors cursor-pointer">
            Hub
          </GlobalButton>
          <GlobalButton unstyled onClick={onLogout} className="px-3 py-2 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs font-semibold text-[#D92D20] hover:bg-[#FEE2E2] flex items-center gap-1 transition-colors cursor-pointer">
            <LogOut className="w-3.5 h-3.5" /> Sign Out
          </GlobalButton>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-6 space-y-6">
        {actionFailure && <div role="alert" className="p-3 text-sm text-red-600">{actionFailure}</div>}
        

        <div className="grid sm:grid-cols-4 gap-4">
          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 shadow-xs">
            <div className="text-xs font-medium text-[#686B78] ed-muted">Registered Restaurants</div>
            <div className="text-2xl font-bold font-mono text-[#202124] ed-ink mt-1">{data.metrics.totalRestaurants}</div>
          </div>
          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 shadow-xs">
            <div className="text-xs font-medium text-[#686B78] ed-muted">Active / Inactive</div>
            <div className="text-2xl font-bold font-mono text-[#16803C] mt-1">
              {data.metrics.activeRestaurants} <span className="text-[#8A8D98]">/ {data.metrics.inactiveRestaurants}</span>
            </div>
          </div>
          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 shadow-xs">
            <div className="text-xs font-medium text-[#686B78] ed-muted">Subscription Revenue</div>
            <div className="text-2xl font-bold font-mono text-[#FC8019] mt-1">
              ₹{Number(data.metrics.subscriptionRevenue).toLocaleString()}
            </div>
          </div>
          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 shadow-xs">
            <div className="text-xs font-medium text-[#686B78] ed-muted">Platform Users</div>
            <div className="text-2xl font-bold font-mono text-[#202124] ed-ink mt-1">{data.metrics.totalUsers}</div>
          </div>
        </div>

        <div className="ed-surface flex gap-1.5 bg-white p-1.5 rounded-xl border border-[#E5E7EB] w-fit shadow-xs">
          {(['RESTAURANTS', 'PLANS', 'USERS', 'LOGS'] as const).map((t) => (
            <GlobalButton unstyled
              key={t}
              onClick={() => setTab(t)}
              className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                tab === t ? 'bg-[#FC8019] text-white' : 'text-[#686B78] hover:text-[#202124] hover:bg-[#F7F8FA]'
              }`}
            >
              {t}
            </GlobalButton>
          ))}
        </div>

        {tab === 'RESTAURANTS' && (
          <div className="grid sm:grid-cols-2 gap-4">
            {data.restaurants.map((r: any) => (
              <div key={r.id} className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 flex items-center justify-between gap-4 shadow-xs">
                <div>
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-[#FC8019]" />
                    <span className="font-bold text-[#202124] ed-ink">{r.name}</span>
                  </div>
                  <div className="text-xs text-[#686B78] ed-muted mt-1">
                    /r/{r.slug} · Plan: {r.plan_name} · Orders: {r.order_count} · GMV: ₹{Number(r.gmv).toFixed(0)}
                  </div>
                </div>
                <GlobalButton unstyled
                  onClick={guard(async () => {
                    await apiFetch(`/api/admin/restaurants/${r.id}/status`, {
                      method: 'PATCH',
                      body: JSON.stringify({ isActive: r.is_active !== 1 }),
                    });
                    setToast(`Updated ${r.name} status`);
                    setData((current: any) => {
                      const delta = r.is_active === 1 ? -1 : 1;
                      return {
                        ...current,
                        restaurants: current.restaurants.map((restaurant: any) => restaurant.id === r.id
                          ? { ...restaurant, is_active: r.is_active === 1 ? 0 : 1 }
                          : restaurant),
                        metrics: {
                          ...current.metrics,
                          activeRestaurants: current.metrics.activeRestaurants + delta,
                          inactiveRestaurants: current.metrics.inactiveRestaurants - delta,
                        },
                      };
                    });
                  })}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold shrink-0 border cursor-pointer transition-colors ${
                    r.is_active === 1
                      ? 'bg-[#ECFDF5] text-[#15803D] border-[#BBF7D0]'
                      : 'bg-[#FEF2F2] text-[#D92D20] border-[#FECACA]'
                  }`}
                >
                  {r.is_active === 1 ? 'Active' : 'Suspended'}
                </GlobalButton>
              </div>
            ))}
          </div>
        )}

        {tab === 'RESTAURANTS' && (data.nextOffset !== null || pageError) && (
          <div className="flex items-center gap-3">
            {data.nextOffset !== null && (
              <GlobalButton unstyled
                disabled={loadingMore}
                onClick={guard(async () => {
                  setLoadingMore(true);
                  try { await loadRestaurants(data.nextOffset); }
                  finally { setLoadingMore(false); }
                })}
                className="ed-surface px-3.5 py-2 rounded-xl bg-white border border-[#E5E7EB] text-xs font-semibold text-[#202124] hover:bg-[#F9FAFB] disabled:opacity-50 cursor-pointer"
              >
                {loadingMore ? 'Loading…' : 'Load more restaurants'}
              </GlobalButton>
            )}
            {pageError && <p role="alert" className="text-xs text-[#D92D20] font-medium">{pageError}</p>}
          </div>
        )}

        {tab === 'PLANS' && (
          <div className="grid sm:grid-cols-3 gap-4">
            {(data.plans ?? []).map((p: any) => (
              <div key={p.id} className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-3 shadow-xs">
                <div className="text-base font-bold text-[#202124] ed-ink">{p.name}</div>
                <p className="text-xs text-[#686B78] ed-muted">{p.description}</p>
                <div className="text-xs text-[#202124] ed-ink font-mono font-medium">
                  Max Tables: {p.max_tables} · Max Items: {p.max_menu_items}
                </div>
                <div className="flex items-center gap-2 pt-2">
                  <input
                    type="number"
                    value={planPrices[p.id] ?? p.monthly_price}
                    onChange={(e) => setPlanPrices({ ...planPrices, [p.id]: Number(e.target.value) })}
                    className="w-28 px-3 py-2 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono text-[#202124]"
                  />
                  <GlobalButton unstyled
                    onClick={guard(async () => {
                      await apiFetch(`/api/admin/plans/${p.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ monthlyPrice: planPrices[p.id] }),
                      });
                      setToast(`Updated ${p.name} monthly pricing`);
                      void loadTab('PLANS');
                    })}
                    className="px-3.5 py-2 rounded-xl bg-[#FC8019] hover:bg-[#E86D0C] text-white text-xs font-bold transition-colors cursor-pointer"
                  >
                    Save Price
                  </GlobalButton>
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'USERS' && (
          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl overflow-hidden shadow-xs">
            <table className="w-full text-xs text-left">
              <thead className="ed-surface-subtle bg-[#F9FAFB] text-[#686B78] border-b border-[#E5E7EB]">
                <tr>
                  <th className="py-3 px-4 font-semibold">User</th>
                  <th className="py-3 px-4 font-semibold">Role</th>
                  <th className="py-3 px-4 font-semibold">Tenant</th>
                  <th className="py-3 px-4 font-semibold text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {(data.users ?? []).map((u: any) => (
                  <tr key={u.id}>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-[#202124] ed-ink flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-[#8A8D98]" /> {u.name}
                      </div>
                      <div className="text-[#686B78] ed-muted">{u.email}</div>
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold text-[#FC8019]">{u.role}</td>
                    <td className="py-3 px-4 text-[#202124] ed-ink">{u.restaurant_name || 'Nirvaan Tech Platform'}</td>
                    <td className="py-3 px-4 text-right font-semibold">
                      <span className={u.is_active === 1 ? 'text-[#15803D]' : 'text-[#D92D20]'}>
                        {u.is_active === 1 ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'LOGS' && (
          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-2 shadow-xs">
            {(data.auditLogs ?? []).map((l: any) => (
              <div key={l.id} className="ed-surface-subtle p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex justify-between text-xs font-mono">
                <span className="text-[#202124] ed-ink">
                  {l.action} · {l.resource}{l.actor_email ? ` (${l.actor_email})` : ''}
                </span>
                <span className="text-[#686B78] ed-muted">{l.created_at}</span>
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

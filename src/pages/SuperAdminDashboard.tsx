import { Building2, LogOut, Settings, ShieldCheck, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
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
  const [toast, setToast] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const load = async () => {
    const res = await apiFetch<any>('/api/admin/overview');
    setData(res);
    const map: Record<string, number> = {};
    for (const p of res.plans) map[p.id] = p.monthly_price;
    setPlanPrices(map);
  };

  useEffect(() => {
    load();
  }, []);

  if (!data) {
    return <div className="min-h-screen bg-zinc-950 flex items-center justify-center text-zinc-400 text-sm">Loading Nirvaan Tech Admin...</div>;
  }

  const themeProps = getDashboardThemeProps(user.preferences);

  return (
    <div {...themeProps} className={`min-h-screen bg-zinc-950 text-zinc-100 ${themeProps.className}`}>
      <header className="border-b border-zinc-800 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-white">Nirvaan Tech · Platform Super Admin</h1>
            <p className="text-xs text-zinc-400">{user.name} · Multi-Tenant SaaS Control Plane</p>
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

      <main className="max-w-7xl mx-auto p-6 space-y-6">
        {toast && <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs">{toast}</div>}

        <div className="grid sm:grid-cols-4 gap-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
            <div className="text-xs text-zinc-400">Registered Restaurants</div>
            <div className="text-2xl font-bold font-mono text-white mt-1">{data.metrics.totalRestaurants}</div>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
            <div className="text-xs text-zinc-400">Active / Inactive</div>
            <div className="text-2xl font-bold font-mono text-emerald-400 mt-1">
              {data.metrics.activeRestaurants} <span className="text-zinc-500">/ {data.metrics.inactiveRestaurants}</span>
            </div>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
            <div className="text-xs text-zinc-400">Subscription Revenue</div>
            <div className="text-2xl font-bold font-mono text-orange-400 mt-1">
              ₹{Number(data.metrics.subscriptionRevenue).toLocaleString()}
            </div>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
            <div className="text-xs text-zinc-400">Platform Users</div>
            <div className="text-2xl font-bold font-mono text-white mt-1">{data.metrics.totalUsers}</div>
          </div>
        </div>

        <div className="flex gap-2 bg-zinc-900 p-1 rounded-xl border border-zinc-800 w-fit">
          {(['RESTAURANTS', 'PLANS', 'USERS', 'LOGS'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-4 py-2 rounded-lg text-xs font-semibold ${
                tab === t ? 'bg-orange-500 text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        {tab === 'RESTAURANTS' && (
          <div className="grid sm:grid-cols-2 gap-4">
            {data.restaurants.map((r: any) => (
              <div key={r.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 flex items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-orange-400" />
                    <span className="font-bold text-white">{r.name}</span>
                  </div>
                  <div className="text-xs text-zinc-400 mt-1">
                    /r/{r.slug} · Plan: {r.plan_name} · Orders: {r.order_count} · GMV: ₹{Number(r.gmv).toFixed(0)}
                  </div>
                </div>
                <button
                  onClick={async () => {
                    await apiFetch(`/api/admin/restaurants/${r.id}/status`, {
                      method: 'PATCH',
                      body: JSON.stringify({ isActive: r.is_active !== 1 }),
                    });
                    setToast(`Updated ${r.name} status`);
                    load();
                  }}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold shrink-0 ${
                    r.is_active === 1 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
                  }`}
                >
                  {r.is_active === 1 ? 'Active' : 'Suspended'}
                </button>
              </div>
            ))}
          </div>
        )}

        {tab === 'PLANS' && (
          <div className="grid sm:grid-cols-3 gap-4">
            {data.plans.map((p: any) => (
              <div key={p.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
                <div className="text-base font-bold text-white">{p.name}</div>
                <p className="text-xs text-zinc-400">{p.description}</p>
                <div className="text-xs text-zinc-300 font-mono">
                  Max Tables: {p.max_tables} · Max Items: {p.max_menu_items}
                </div>
                <div className="flex items-center gap-2 pt-2">
                  <input
                    type="number"
                    value={planPrices[p.id] ?? p.monthly_price}
                    onChange={(e) => setPlanPrices({ ...planPrices, [p.id]: Number(e.target.value) })}
                    className="w-28 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                  />
                  <button
                    onClick={async () => {
                      await apiFetch(`/api/admin/plans/${p.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ monthlyPrice: planPrices[p.id] }),
                      });
                      setToast(`Updated ${p.name} monthly pricing`);
                      load();
                    }}
                    className="px-3.5 py-2 rounded-xl bg-orange-500 text-white text-xs font-bold"
                  >
                    Save Price
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'USERS' && (
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-zinc-950 text-zinc-400 border-b border-zinc-800">
                <tr>
                  <th className="py-3 px-4">User</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Tenant</th>
                  <th className="py-3 px-4 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {data.users.map((u: any) => (
                  <tr key={u.id}>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-white flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-zinc-500" /> {u.name}
                      </div>
                      <div className="text-zinc-400">{u.email}</div>
                    </td>
                    <td className="py-3 px-4 font-mono text-orange-400">{u.role}</td>
                    <td className="py-3 px-4 text-zinc-300">{u.restaurant_name || 'Nirvaan Tech Platform'}</td>
                    <td className="py-3 px-4 text-right">{u.is_active === 1 ? 'Active' : 'Disabled'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'LOGS' && (
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-2">
            {data.auditLogs.map((l: any) => (
              <div key={l.id} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex justify-between text-xs font-mono">
                <span className="text-zinc-200">
                  {l.action} · {l.resource} ({l.actor_email})
                </span>
                <span className="text-zinc-500">{l.created_at}</span>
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

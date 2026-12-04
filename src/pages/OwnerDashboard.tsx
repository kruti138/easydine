import {
  BarChart3,
  ClipboardList,
  CreditCard,
  Download,
  Edit2,
  Gamepad2,
  LayoutDashboard,
  LogOut,
  Package,
  Plus,
  QrCode,
  Settings,
  Sparkles,
  Star,
  Trash2,
  Upload,
  UserCog,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  getDashboardThemeProps,
  PersonalSettingsModal,
  type UserPreferences,
} from '../components/PersonalSettingsModal';
import {
  StaffManagementPanel,
  type StaffInvitation,
  type StaffMember,
  type StaffSection,
} from '../components/owner/StaffManagementPanel';
import { apiFetch, uploadManagedImage, getSocket } from '../lib/api';
import {
  VEGETARIAN_CUISINES,
  VEGETARIAN_DIETARY_TAGS,
  VEGETARIAN_RESTAURANT_TYPES,
  extractItemDietaryTags,
  formatDietaryTagLabel,
} from '../lib/vegetarian';

interface OwnerDashboardProps {
  user: { id?: string; name: string; role: string; email: string; phone?: string; preferences?: UserPreferences };
  onUserUpdated?: (updated: { name?: string; phone?: string; preferences?: UserPreferences }) => void;
  onLogout: () => void;
  onNavigateHome: () => void;
  onOpenCustomerTable: (slug: string, tableNumber: string, qrToken?: string) => void;
  onOpenSetupWizard: () => void;
}

type Section = 'OVERVIEW' | 'ORDERS' | 'TABLES' | 'MENU' | 'INVENTORY' | 'STAFF' | 'PAYMENTS' | 'CRM' | 'GAMES' | 'SETTINGS';

export function OwnerDashboard({
  user,
  onUserUpdated,
  onLogout,
  onNavigateHome,
  onOpenCustomerTable,
  onOpenSetupWizard,
}: OwnerDashboardProps) {
  const [section, setSection] = useState<Section>('OVERVIEW');
  const [overview, setOverview] = useState<any>(null);
  const [tablesData, setTablesData] = useState<any>(null);
  const [menuData, setMenuData] = useState<any>(null);
  const [invData, setInvData] = useState<any>(null);
  const [staffData, setStaffData] = useState<StaffMember[]>([]);
  const [staffSections, setStaffSections] = useState<StaffSection[]>([]);
  const [staffInvitations, setStaffInvitations] = useState<StaffInvitation[]>([]);
  const [crmData, setCrmData] = useState<any>(null);
  const [gamesData, setGamesData] = useState<any>(null);
  const [subData, setSubData] = useState<any>(null);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryDietary, setNewCategoryDietary] = useState('VEGETARIAN');
  const [editingCat, setEditingCat] = useState<{ id: string; name: string; dietaryType: string } | null>(null);
  const [editingItem, setEditingItem] = useState<any | null>(null);
  const [personalSettingsOpen, setPersonalSettingsOpen] = useState(false);
  const [pendingNewMenuFile, setPendingNewMenuFile] = useState<File | null>(null);

  // Forms & Modals
  const [qrModal, setQrModal] = useState<{
    tableNumber: string;
    targetUrl: string;
    pngDataUrl: string;
    restaurantName: string;
  } | null>(null);
  const [newTableNum, setNewTableNum] = useState('');
  const [newTableCap, setNewTableCap] = useState(4);
  const [newItemForm, setNewItemForm] = useState({
    name: '',
    categoryId: '',
    price: 250,
    dietaryTags: ['VEGETARIAN'] as string[],
    description: '',
    imageUrl: '',
    isAvailable: true,
    spiceLevel: 'MEDIUM',
    prepTimeMins: 15,
  });
  const [newIngForm, setNewIngForm] = useState({ name: '', unit: 'kg', stockQty: 10, minThreshold: 3, costPerUnit: 120 });
  const [newCouponForm, setNewCouponForm] = useState({ code: '', title: '', rewardType: 'PERCENT_DISCOUNT', value: 15, minOrderAmount: 300 });
  const [newRewardForm, setNewRewardForm] = useState({ title: '', rewardType: 'PERCENT_DISCOUNT', value: 10, pointsCost: 150 });
  const [newQuestionForm, setNewQuestionForm] = useState({
    gameCode: 'SPICE_QUIZ',
    category: 'Spices',
    prompt: '',
    opt0: '',
    opt1: '',
    opt2: '',
    opt3: '',
    correctIndex: 0,
    explanation: '',
  });
  const [newCampaignForm, setNewCampaignForm] = useState({ title: '', targetGameCode: 'FOOD_TRIVIA', rewardText: '' });
  const [settingsForm, setSettingsForm] = useState<any>({});
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [toast, setToast] = useState('');
  const [revealedPins, setRevealedPins] = useState<Record<string, string>>({});

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3500);
  };

  const loadAll = async () => {
    try {
      const [ov, tb, mn, inv, st, crm, gm, sub] = await Promise.all([
        apiFetch<any>('/api/owner/overview'),
        apiFetch<any>('/api/owner/tables'),
        apiFetch<any>('/api/owner/menu'),
        apiFetch<any>('/api/owner/inventory'),
        apiFetch<any>('/api/owner/staff'),
        apiFetch<any>('/api/owner/crm'),
        apiFetch<any>('/api/owner/games'),
        apiFetch<any>('/api/owner/subscription'),
      ]);
      setOverview(ov);
      setTablesData(tb);
      setMenuData(mn);
      setInvData(inv);
      setStaffData(st.staff || []);
      setStaffSections(st.sections || []);
      setStaffInvitations(st.invitations || []);
      setCrmData(crm);
      setGamesData(gm);
      setSubData(sub);
      if (mn.categories?.[0] && !newItemForm.categoryId) {
        setNewItemForm((f) => ({ ...f, categoryId: mn.categories[0].id }));
      }
      if (ov.restaurant) {
        setSettingsForm({
          name: ov.restaurant.name,
          tagline: ov.restaurant.tagline,
          address: ov.restaurant.address,
          phone: ov.restaurant.phone,
          openingHours: ov.restaurant.opening_hours,
          gstNumber: ov.restaurant.gst_number,
          taxRate: ov.restaurant.tax_rate,
          serviceChargeRate: ov.restaurant.service_charge_rate,
          wifiSsid: ov.restaurant.wifi_ssid,
          wifiPassword: ov.restaurant.wifi_password,
          restaurantType:
            ov.restaurant.restaurant_type && ov.restaurant.restaurant_type !== 'BOTH' && ov.restaurant.restaurant_type !== 'PURE_NON_VEG'
              ? ov.restaurant.restaurant_type
              : 'PURE_VEG',
          foodCategory: ov.restaurant.food_category || 'Multi-Cuisine',
        });
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadAll();
    const socket = getSocket();
    socket.on('order:created', loadAll);
    socket.on('order:updated', loadAll);
    socket.on('bill:paid', loadAll);
    return () => {
      socket.off('order:created', loadAll);
      socket.off('order:updated', loadAll);
      socket.off('bill:paid', loadAll);
    };
  }, []);

  if (!overview) {
    return <div className="min-h-screen bg-zinc-950 flex items-center justify-center text-zinc-400 text-sm">Loading Owner Console...</div>;
  }

  const sym = overview.restaurant?.currency_symbol || '₹';

  const openQrForTable = async (tableId: string) => {
    const data = await apiFetch<any>(`/api/owner/tables/${tableId}/qr`);
    setQrModal(data);
  };

  const downloadCsv = async () => {
    const csv = await apiFetch<string>('/api/owner/reports/csv');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${overview.restaurant.slug}-orders-report.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const navItems: Array<{ id: Section; label: string; icon: any }> = [
    { id: 'OVERVIEW', label: 'Analytics & Reports', icon: LayoutDashboard },
    { id: 'ORDERS', label: 'Orders Management', icon: ClipboardList },
    { id: 'TABLES', label: 'Tables & QR Codes', icon: QrCode },
    { id: 'MENU', label: 'Menu & Categories', icon: UtensilsCrossed },
    { id: 'INVENTORY', label: 'Inventory & Recipes', icon: Package },
    { id: 'STAFF', label: 'Staff Management', icon: Users },
    { id: 'PAYMENTS', label: 'Payments & Billing', icon: CreditCard },
    { id: 'CRM', label: 'Offers, CRM & Reviews', icon: Star },
    { id: 'GAMES', label: 'Games & Rewards', icon: Gamepad2 },
    { id: 'SETTINGS', label: 'Restaurant & Plan', icon: Settings },
  ];

  const themeProps = getDashboardThemeProps(user.preferences);

  return (
    <div {...themeProps} className={`min-h-screen bg-zinc-950 text-zinc-100 flex ${themeProps.className}`}>
      {/* Sidebar */}
      <aside className="w-64 shrink-0 border-r border-zinc-800 bg-zinc-950 hidden md:flex flex-col justify-between p-4">
        <div className="space-y-6">
          <div>
            <div className="text-base font-extrabold text-white tracking-tight">RestaurantOS</div>
            <div className="text-xs text-orange-400 font-medium truncate mt-0.5">{overview.restaurant.name}</div>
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
                      ? 'bg-orange-500 text-white'
                      : 'text-zinc-400 hover:text-white hover:bg-zinc-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{n.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="pt-4 border-t border-zinc-800 space-y-1.5">
            <div className="text-[11px] text-zinc-500 px-2">Restaurant Tools</div>
            <button
              onClick={onOpenSetupWizard}
              className="w-full px-3 py-2 rounded-lg text-xs text-zinc-300 hover:bg-zinc-900 text-left flex items-center gap-2"
            >
              <Sparkles className="w-3.5 h-3.5 text-orange-400" /> Restaurant Setup Wizard
            </button>
            <button
              onClick={() => onOpenCustomerTable(overview.restaurant.slug, 'T01')}
              className="w-full px-3 py-2 rounded-lg text-xs text-zinc-300 hover:bg-zinc-900 text-left flex items-center gap-2"
            >
              <QrCode className="w-3.5 h-3.5 text-emerald-400" /> Preview Customer Menu
            </button>
          </div>
        </div>

          <div className="pt-4 border-t border-zinc-800 space-y-2">
          <div className="text-xs text-zinc-400 truncate">{user.name} (OWNER)</div>
          <button
            type="button"
            onClick={() => setPersonalSettingsOpen(true)}
            className="w-full py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 flex items-center justify-center gap-1.5 hover:border-orange-500/40"
          >
            <UserCog className="w-3.5 h-3.5 text-orange-400" /> Personal Settings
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
            <p className="text-xs text-zinc-400">
              Plan: {overview.plan?.name || 'Enterprise'} · {overview.restaurant.subscription_status}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="Mobile Section Switcher"
              value={section}
              onChange={(e) => setSection(e.target.value as Section)}
              className="md:hidden bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-2 text-xs text-white"
            >
              {navItems.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
            <button
              onClick={downloadCsv}
              className="px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs font-semibold text-zinc-200 flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Export Orders CSV
            </button>
            <button
              onClick={() => setPersonalSettingsOpen(true)}
              className="md:hidden p-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300"
              title="Personal Settings"
            >
              <UserCog className="w-4 h-4" />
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
                  <div className="text-xs text-zinc-400">Today / Monthly Revenue</div>
                  <div className="text-2xl font-bold font-mono text-white mt-1">
                    {sym}
                    {Number(overview.kpis.today_revenue).toFixed(0)}{' '}
                    <span className="text-xs text-zinc-400">/ {sym}{Number(overview.kpis.monthly_revenue).toFixed(0)}</span>
                  </div>
                </div>
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Total Orders · Avg Order</div>
                  <div className="text-2xl font-bold font-mono text-orange-400 mt-1">
                    {overview.kpis.total_orders}{' '}
                    <span className="text-xs text-zinc-400">· {sym}{Number(overview.kpis.avg_order_value).toFixed(0)}</span>
                  </div>
                </div>
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Tables Occupied · Avg Prep</div>
                  <div className="text-2xl font-bold font-mono text-white mt-1">
                    {overview.kpis.occupied_tables}/{overview.kpis.total_tables}{' '}
                    <span className="text-xs text-zinc-400">· {Math.round(overview.kpis.avg_prep_mins)}m</span>
                  </div>
                </div>
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Wait &amp; Play Plays · Low Stock</div>
                  <div className="text-2xl font-bold font-mono text-emerald-400 mt-1">
                    {overview.kpis.gameMetrics?.total_plays || 0}{' '}
                    <span className="text-xs text-rose-400">· {overview.kpis.lowStockCount} alerts</span>
                  </div>
                </div>
              </div>

              <div className="grid lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-zinc-900 border border-zinc-800 rounded-2xl p-5">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-sm font-bold text-white flex items-center gap-2">
                      <BarChart3 className="w-4 h-4 text-orange-400" /> Bestselling Dishes (Revenue)
                    </h3>
                  </div>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={overview.bestselling}>
                        <XAxis dataKey="item_name" stroke="#71717a" fontSize={11} tickFormatter={(v) => String(v).slice(0, 14)} />
                        <YAxis stroke="#71717a" fontSize={11} />
                        <Tooltip
                          contentStyle={{ backgroundColor: '#18181b', borderColor: '#27272a', fontSize: 12 }}
                        />
                        <Bar dataKey="revenue" fill="#f97316" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="lg:col-span-5 bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white">Live Notifications &amp; Alerts</h3>
                  <div className="space-y-2 max-h-60 overflow-y-auto">
                    {overview.notifications.map((n: any) => (
                      <div key={n.id} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 text-xs">
                        <div className="font-semibold text-white">{n.title}</div>
                        <div className="text-zinc-400 mt-0.5">{n.message}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5">
                <h3 className="text-sm font-bold text-white mb-3">Recent Orders Ledger</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-zinc-400 border-b border-zinc-800">
                      <tr>
                        <th className="py-2 pr-4">Order</th>
                        <th className="py-2 pr-4">Table</th>
                        <th className="py-2 pr-4">Status</th>
                        <th className="py-2 pr-4">Items</th>
                        <th className="py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {overview.activeOrders.slice(0, 10).map((o: any) => (
                        <tr key={o.id}>
                          <td className="py-2.5 pr-4 font-mono font-bold text-white">{o.order_number}</td>
                          <td className="py-2.5 pr-4 font-mono">{o.table_number}</td>
                          <td className="py-2.5 pr-4 text-orange-400 font-semibold">{o.status}</td>
                          <td className="py-2.5 pr-4 text-zinc-400">{o.items?.length || 0} items</td>
                          <td className="py-2.5 text-right font-mono font-bold text-white">
                            {sym}
                            {Number(o.total_amount).toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {section === 'ORDERS' && (
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">All Restaurant Orders ({overview.activeOrders.length})</h3>
                <button
                  onClick={downloadCsv}
                  className="px-3 py-1.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Export CSV
                </button>
              </div>
              <div className="space-y-3">
                {overview.activeOrders.map((o: any) => (
                  <div key={o.id} className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono text-sm font-bold text-white">{o.order_number}</span>
                        <span className="ml-2 text-xs text-orange-400 font-semibold">Table {o.table_number}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-xs font-mono px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-orange-300">
                          {o.status}
                        </span>
                        <span className="font-mono text-sm font-bold text-white">
                          {sym}
                          {Number(o.total_amount).toFixed(2)}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs text-zinc-400">
                      {(o.items || []).map((it: any) => (
                        <span key={it.id} className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800">
                          {it.quantity}× {it.item_name} ({it.status})
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'TABLES' && tablesData && (
            <div className="space-y-6">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newTableNum.trim()) return;
                  const result = await apiFetch<{ table: { id: string; dining_pin: string } }>('/api/owner/tables', {
                    method: 'POST',
                    body: JSON.stringify({
                      tableNumber: newTableNum.trim(),
                      capacity: newTableCap,
                      floorId: tablesData.floors?.[0]?.id,
                    }),
                  });
                  setRevealedPins((pins) => ({ ...pins, [result.table.id]: result.table.dining_pin }));
                  setNewTableNum('');
                  notify(`Table added. Record its one-time dining PIN: ${result.table.dining_pin}`);
                  loadAll();
                }}
                className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 flex flex-wrap items-end gap-3"
              >
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Table Number</label>
                  <input
                    type="text"
                    value={newTableNum}
                    onChange={(e) => setNewTableNum(e.target.value)}
                    placeholder="e.g. T11"
                    className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Seats</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={newTableCap}
                    onChange={(e) => setNewTableCap(Number(e.target.value))}
                    className="w-24 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                </div>
                <button type="submit" className="px-4 py-2 rounded-xl bg-orange-500 text-white text-xs font-bold flex items-center gap-1">
                  <Plus className="w-3.5 h-3.5" /> Add Table
                </button>
              </form>

              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {tablesData.tables.map((tbl: any) => (
                  <div key={tbl.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-mono text-base font-bold text-white">{tbl.table_number}</div>
                        <div className="text-[11px] text-zinc-400">
                          {tbl.floor_name} · {tbl.capacity} seats
                        </div>
                      </div>
                      <span className="text-[11px] font-semibold text-orange-400">{tbl.status}</span>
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
                          notify(`Updated waiter for ${tbl.table_number}`);
                          loadAll();
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
                      >
                        <option value="">Unassigned</option>
                        {tablesData.waiters.map((w: any) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center justify-between text-xs bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-1.5">
                      <div>
                        <span className="text-[10px] text-zinc-500 uppercase tracking-wider mr-1.5">Dining PIN</span>
                        <span className="font-mono font-bold text-emerald-400">{revealedPins[tbl.id] || '••••'}</span>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          const result = await apiFetch<{ table: { dining_pin: string } }>(
                            `/api/owner/tables/${tbl.id}/regenerate-pin`,
                            { method: 'POST' }
                          );
                          setRevealedPins((pins) => ({ ...pins, [tbl.id]: result.table.dining_pin }));
                          notify(`New one-time PIN for ${tbl.table_number}: ${result.table.dining_pin}`);
                          loadAll();
                        }}
                        className="text-[11px] font-semibold text-orange-400 hover:text-orange-300"
                      >
                        Regenerate PIN
                      </button>
                    </div>

                    <div className="flex gap-2 pt-1">
                      <button
                        onClick={() => openQrForTable(tbl.id)}
                        className="flex-1 py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs font-semibold text-white flex items-center justify-center gap-1"
                      >
                        <QrCode className="w-3.5 h-3.5 text-orange-400" /> QR Code
                      </button>
                      <button
                        onClick={async () => {
                          await apiFetch(`/api/owner/tables/${tbl.id}/regenerate-qr`, { method: 'POST' });
                          await openQrForTable(tbl.id);
                        }}
                        className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-300 text-xs font-semibold"
                      >
                        Rotate QR
                      </button>
                      <button
                        onClick={() => onOpenCustomerTable(tablesData.restaurant.slug, tbl.table_number, tbl.qr_token)}
                        className="px-3 py-2 rounded-xl bg-orange-500/15 border border-orange-500/30 text-orange-300 text-xs font-semibold"
                      >
                        Open
                      </button>
                      <button
                        onClick={async () => {
                          await apiFetch(`/api/owner/tables/${tbl.id}`, { method: 'DELETE' });
                          loadAll();
                        }}
                        className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-500 hover:text-rose-400"
                        title="Delete Table"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'MENU' && menuData && (
            <div className="space-y-6">
              {/* Categories Management */}
              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-white">Menu Categories ({menuData.categories.length})</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      placeholder="New category name"
                      className="px-3 py-1.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    />
                    <select
                      value={newCategoryDietary}
                      onChange={(e) => setNewCategoryDietary(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    >
                      {VEGETARIAN_DIETARY_TAGS.map((tag) => (
                        <option key={tag.code} value={tag.code}>
                          {tag.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!newCategoryName.trim()) return;
                        await apiFetch('/api/owner/categories', {
                          method: 'POST',
                          body: JSON.stringify({ name: newCategoryName.trim(), dietaryType: newCategoryDietary }),
                        });
                        setNewCategoryName('');
                        notify('Category added');
                        loadAll();
                      }}
                      className="px-3 py-1.5 rounded-xl bg-orange-500 text-white text-xs font-bold"
                    >
                      + Category
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {menuData.categories.map((c: any) => (
                    <div
                      key={c.id}
                      className="px-3 py-1.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs flex items-center gap-2"
                    >
                      {editingCat && editingCat.id === c.id ? (
                        <>
                          <input
                            value={editingCat.name}
                            onChange={(e) => setEditingCat((prev) => (prev ? { ...prev, name: e.target.value } : prev))}
                            className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-xs text-white w-28"
                          />
                          <select
                            value={editingCat.dietaryType}
                            onChange={(e) => setEditingCat((prev) => (prev ? { ...prev, dietaryType: e.target.value } : prev))}
                            className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[11px] text-white"
                          >
                            {VEGETARIAN_DIETARY_TAGS.map((tag) => (
                              <option key={tag.code} value={tag.code}>
                                {tag.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!editingCat) return;
                              await apiFetch(`/api/owner/categories/${c.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ name: editingCat.name, dietaryType: editingCat.dietaryType }),
                              });
                              setEditingCat(null);
                              notify('Category updated');
                              loadAll();
                            }}
                            className="text-emerald-400 font-semibold"
                          >
                            Save
                          </button>
                          <button type="button" onClick={() => setEditingCat(null)} className="text-zinc-400">
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="font-semibold text-white">{c.name}</span>
                          <span className="text-[10px] text-emerald-400">
                            {c.dietary_type === 'BOTH' || c.dietary_type === 'VEG' ? 'VEGETARIAN' : c.dietary_type || 'VEGETARIAN'}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingCat({
                                id: c.id,
                                name: c.name,
                                dietaryType:
                                  c.dietary_type === 'BOTH' || c.dietary_type === 'NON_VEG' || c.dietary_type === 'VEG'
                                    ? 'VEGETARIAN'
                                    : c.dietary_type || 'VEGETARIAN',
                              })
                            }
                            className="text-zinc-400 hover:text-white"
                            title="Edit Category"
                          >
                            <Edit2 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await apiFetch(`/api/owner/categories/${c.id}`, { method: 'DELETE' });
                              notify('Category deleted');
                              loadAll();
                            }}
                            className="text-zinc-500 hover:text-rose-400"
                            title="Delete Category"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newItemForm.name) return;
                  const created = await apiFetch<{ item: { id: string } }>('/api/owner/menu-items', {
                    method: 'POST',
                    body: JSON.stringify({
                      ...newItemForm,
                      isVeg: true,
                      dietaryTags: newItemForm.dietaryTags.length > 0 ? newItemForm.dietaryTags : ['VEGETARIAN'],
                      kitchenStationId: menuData.stations?.[0]?.id,
                    }),
                  });
                  if (pendingNewMenuFile) {
                    const uploaded = await uploadManagedImage('menu', pendingNewMenuFile, created.item.id);
                    await apiFetch(`/api/owner/menu-items/${created.item.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify({ imageUrl: uploaded.imageUrl }),
                    });
                    setPendingNewMenuFile(null);
                  }
                  setNewItemForm({
                    ...newItemForm,
                    name: '',
                    description: '',
                    imageUrl: '',
                    dietaryTags: ['VEGETARIAN'],
                  });
                  notify('Menu item added — live on customer QR menu');
                  loadAll();
                }}
                className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 space-y-3"
              >
                <div className="grid sm:grid-cols-6 gap-3 items-end">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-zinc-400 mb-1">Dish Name</label>
                    <input
                      type="text"
                      required
                      value={newItemForm.name}
                      onChange={(e) => setNewItemForm({ ...newItemForm, name: e.target.value })}
                      placeholder="e.g. Truffle Dal Khichdi"
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">Section</label>
                    <select
                      value={newItemForm.categoryId}
                      onChange={(e) => setNewItemForm({ ...newItemForm, categoryId: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    >
                      {menuData.categories.map((c: any) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-zinc-400 mb-1">Pure Veg Dietary Tags</label>
                    <div className="flex flex-wrap gap-1.5">
                      {VEGETARIAN_DIETARY_TAGS.map((tag) => {
                        const checked = newItemForm.dietaryTags.includes(tag.code);
                        return (
                          <button
                            key={tag.code}
                            type="button"
                            onClick={() => {
                              setNewItemForm((prev) => {
                                const next = checked
                                  ? prev.dietaryTags.filter((t) => t !== tag.code)
                                  : [...prev.dietaryTags, tag.code];
                                return { ...prev, dietaryTags: next.length > 0 ? next : ['VEGETARIAN'] };
                              });
                            }}
                            className={`px-2 py-1 rounded-lg text-[10px] font-semibold border ${
                              checked
                                ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                                : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                            }`}
                          >
                            {tag.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">Price ({sym})</label>
                    <input
                      type="number"
                      value={newItemForm.price}
                      onChange={(e) => setNewItemForm({ ...newItemForm, price: Number(e.target.value) })}
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button type="submit" className="py-2 px-4 rounded-xl bg-orange-500 text-white text-xs font-bold">
                    + Add Pure Veg Dish
                  </button>
                </div>

                <div className="grid sm:grid-cols-4 gap-3 items-center">
                  <input
                    type="text"
                    value={newItemForm.description}
                    onChange={(e) => setNewItemForm({ ...newItemForm, description: e.target.value })}
                    placeholder="Description..."
                    className="sm:col-span-2 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={newItemForm.imageUrl}
                      onChange={(e) => setNewItemForm({ ...newItemForm, imageUrl: e.target.value })}
                      placeholder="Image URL or upload..."
                      className="flex-1 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    />
                    <label className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-orange-400 cursor-pointer" title="Upload Image">
                      <Upload className="w-3.5 h-3.5" />
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          setPendingNewMenuFile(file);
                          const previewUrl = URL.createObjectURL(file);
                          setNewItemForm((f) => ({ ...f, imageUrl: previewUrl }));
                        }}
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={newItemForm.isAvailable}
                      onChange={(e) => setNewItemForm({ ...newItemForm, isAvailable: e.target.checked })}
                      className="accent-orange-500"
                    />
                    Available on Menu
                  </label>
                </div>
              </form>

              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-zinc-950 text-zinc-400 border-b border-zinc-800">
                    <tr>
                      <th className="py-3 px-4">Dish</th>
                      <th className="py-3 px-4">Section (Move)</th>
                      <th className="py-3 px-4">Type</th>
                      <th className="py-3 px-4">Price</th>
                      <th className="py-3 px-4">Availability</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800">
                    {menuData.items.map((item: any) => (
                      <tr key={item.id}>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-white">{item.name}</div>
                          {item.description && <div className="text-[11px] text-zinc-400 line-clamp-1">{item.description}</div>}
                        </td>
                        <td className="py-3 px-4">
                          <select
                            aria-label={`Move ${item.name} section`}
                            value={item.category_id}
                            onChange={async (e) => {
                              await apiFetch(`/api/owner/menu-items/${item.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ categoryId: e.target.value }),
                              });
                              notify(`Moved ${item.name}`);
                              loadAll();
                            }}
                            className="px-2 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
                          >
                            {menuData.categories.map((c: any) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-3 px-4 text-xs">
                          <div className="flex flex-wrap gap-1">
                            {extractItemDietaryTags(item).map((tag) => (
                              <span
                                key={tag}
                                className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold"
                              >
                                {formatDietaryTagLabel(tag)}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono">
                          {sym}
                          {item.price}
                        </td>
                        <td className="py-3 px-4">
                          <button
                            onClick={async () => {
                              await apiFetch(`/api/owner/menu-items/${item.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ isAvailable: item.is_available !== 1 }),
                              });
                              loadAll();
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                              item.is_available === 1 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {item.is_available === 1 ? 'Available' : 'Sold Out'}
                          </button>
                        </td>
                        <td className="py-3 px-4 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() =>
                              setEditingItem({
                                id: item.id,
                                name: item.name,
                                categoryId: item.category_id,
                                description: item.description || '',
                                price: item.price,
                                imageUrl: item.image_url || '',
                                dietaryTags: extractItemDietaryTags(item),
                                isAvailable: item.is_available === 1,
                                spiceLevel: item.spice_level || 'MEDIUM',
                                prepTimeMins: item.prep_time_mins || 15,
                              })
                            }
                            className="text-zinc-400 hover:text-white"
                            title="Edit Item"
                          >
                            <Edit2 className="w-4 h-4 inline" />
                          </button>
                          <button
                            onClick={async () => {
                              await apiFetch(`/api/owner/menu-items/${item.id}`, { method: 'DELETE' });
                              loadAll();
                            }}
                            className="text-zinc-500 hover:text-rose-400"
                            title="Delete Item"
                          >
                            <Trash2 className="w-4 h-4 inline" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'INVENTORY' && invData && (
            <div className="space-y-6">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newIngForm.name) return;
                  await apiFetch('/api/owner/ingredients', { method: 'POST', body: JSON.stringify(newIngForm) });
                  setNewIngForm({ ...newIngForm, name: '' });
                  notify('Ingredient added');
                  loadAll();
                }}
                className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 grid sm:grid-cols-5 gap-3 items-end"
              >
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Ingredient</label>
                  <input
                    type="text"
                    value={newIngForm.name}
                    onChange={(e) => setNewIngForm({ ...newIngForm, name: e.target.value })}
                    placeholder="e.g. Garam Masala"
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Unit</label>
                  <input
                    type="text"
                    value={newIngForm.unit}
                    onChange={(e) => setNewIngForm({ ...newIngForm, unit: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Stock Qty</label>
                  <input
                    type="number"
                    value={newIngForm.stockQty}
                    onChange={(e) => setNewIngForm({ ...newIngForm, stockQty: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Alert Threshold</label>
                  <input
                    type="number"
                    value={newIngForm.minThreshold}
                    onChange={(e) => setNewIngForm({ ...newIngForm, minThreshold: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                  />
                </div>
                <button type="submit" className="py-2 px-4 rounded-xl bg-orange-500 text-white text-xs font-bold">
                  + Add Stock Item
                </button>
              </form>

              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {invData.ingredients.map((ing: any) => {
                  const isLow = ing.stock_qty <= ing.min_threshold;
                  return (
                    <div
                      key={ing.id}
                      className={`p-4 rounded-2xl border bg-zinc-900 ${isLow ? 'border-rose-500/60' : 'border-zinc-800'}`}
                    >
                      <div className="flex justify-between items-start">
                        <div>
                          <div className="text-sm font-bold text-white">{ing.name}</div>
                          <div className="text-[11px] text-zinc-400">{ing.supplier_name || 'House Supplier'}</div>
                        </div>
                        {isLow && <span className="text-[11px] font-bold text-rose-400">LOW STOCK</span>}
                      </div>
                      <div className="text-xl font-bold font-mono text-white my-2">
                        {Number(ing.stock_qty).toFixed(2)} {ing.unit}
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={async () => {
                            await apiFetch(`/api/owner/ingredients/${ing.id}/adjust`, {
                              method: 'POST',
                              body: JSON.stringify({ qtyDelta: 5, type: 'PURCHASE', note: 'Restock +5' }),
                            });
                            loadAll();
                          }}
                          className="flex-1 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/30 text-emerald-300 text-xs font-semibold"
                        >
                          +5 Restock
                        </button>
                        <button
                          onClick={async () => {
                            await apiFetch(`/api/owner/ingredients/${ing.id}/adjust`, {
                              method: 'POST',
                              body: JSON.stringify({ qtyDelta: -1, type: 'ADJUSTMENT', note: 'Manual waste/prep adj' }),
                            });
                            loadAll();
                          }}
                          className="px-3 py-1.5 rounded-lg bg-zinc-800 text-zinc-300 text-xs"
                        >
                          -1
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {section === 'STAFF' && (
            <StaffManagementPanel
              staff={staffData}
              sections={staffSections}
              invitations={staffInvitations}
              onRefresh={loadAll}
              onNotify={notify}
            />
          )}

          {section === 'PAYMENTS' && (
            <div className="space-y-6">
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {(overview.paymentBreakdown || []).map((pb: any) => (
                  <div key={pb.method} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
                    <div className="text-xs text-zinc-400">{pb.method} Collections</div>
                    <div className="text-2xl font-bold font-mono text-white mt-1">
                      {sym}
                      {Number(pb.total).toFixed(0)}
                    </div>
                    <div className="text-[11px] text-emerald-400 mt-0.5">{pb.count} paid transactions</div>
                  </div>
                ))}
              </div>
              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5">
                <h3 className="text-sm font-bold text-white mb-3">Recent Payments Ledger</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-zinc-400 border-b border-zinc-800">
                      <tr>
                        <th className="py-2 pr-4">Receipt</th>
                        <th className="py-2 pr-4">Bill</th>
                        <th className="py-2 pr-4">Table</th>
                        <th className="py-2 pr-4">Method</th>
                        <th className="py-2 pr-4">Status</th>
                        <th className="py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {(overview.recentPayments || []).map((p: any) => (
                        <tr key={p.id}>
                          <td className="py-2.5 pr-4 font-mono text-white">{p.receipt_number}</td>
                          <td className="py-2.5 pr-4 font-mono text-zinc-300">{p.bill_number}</td>
                          <td className="py-2.5 pr-4 font-mono">{p.table_number}</td>
                          <td className="py-2.5 pr-4 text-orange-400 font-semibold">{p.method}</td>
                          <td className="py-2.5 pr-4 text-emerald-400">{p.status}</td>
                          <td className="py-2.5 text-right font-mono font-bold text-white">
                            {sym}
                            {Number(p.amount).toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {section === 'CRM' && crmData && (
            <div className="space-y-6">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await apiFetch('/api/owner/coupons', { method: 'POST', body: JSON.stringify(newCouponForm) });
                  setNewCouponForm({ ...newCouponForm, code: '', title: '' });
                  notify('Promo coupon published');
                  loadAll();
                }}
                className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 grid sm:grid-cols-5 gap-3 items-end"
              >
                <input
                  type="text"
                  value={newCouponForm.code}
                  onChange={(e) => setNewCouponForm({ ...newCouponForm, code: e.target.value.toUpperCase() })}
                  placeholder="Code (e.g. FEST15)"
                  className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                />
                <input
                  type="text"
                  value={newCouponForm.title}
                  onChange={(e) => setNewCouponForm({ ...newCouponForm, title: e.target.value })}
                  placeholder="Offer Title"
                  className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />
                <select
                  value={newCouponForm.rewardType}
                  onChange={(e) => setNewCouponForm({ ...newCouponForm, rewardType: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                >
                  <option value="PERCENT_DISCOUNT">% Discount</option>
                  <option value="FLAT_DISCOUNT">Flat ₹ Off</option>
                </select>
                <input
                  type="number"
                  value={newCouponForm.value}
                  onChange={(e) => setNewCouponForm({ ...newCouponForm, value: Number(e.target.value) })}
                  placeholder="Value"
                  className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                />
                <button type="submit" className="py-2 px-4 rounded-xl bg-orange-500 text-white text-xs font-bold">
                  Create Coupon
                </button>
              </form>

              <div className="grid lg:grid-cols-2 gap-6">
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white">Customer Profiles</h3>
                  {crmData.customers.map((c: any) => (
                    <div key={c.id} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex justify-between text-xs">
                      <div>
                        <div className="font-semibold text-white">{c.name}</div>
                        <div className="text-zinc-400">
                          {c.phone} · {c.visit_count} visits
                        </div>
                      </div>
                      <div className="font-mono font-bold text-orange-400">
                        {sym}
                        {Number(c.total_spent).toFixed(0)}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white">Guest Reviews &amp; Replies</h3>
                  {crmData.reviews.map((rv: any) => (
                    <div key={rv.id} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 text-xs space-y-2">
                      <div className="flex justify-between font-bold text-white">
                        <span>{rv.customer_name}</span>
                        <span className="text-amber-400">★ {rv.overall_rating}/5</span>
                      </div>
                      <p className="text-zinc-300">{rv.comment}</p>
                      {rv.owner_reply ? (
                        <p className="text-emerald-400">Replied: {rv.owner_reply}</p>
                      ) : (
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={replyDrafts[rv.id] || ''}
                            onChange={(e) => setReplyDrafts({ ...replyDrafts, [rv.id]: e.target.value })}
                            placeholder="Write response..."
                            className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-white"
                          />
                          <button
                            onClick={async () => {
                              await apiFetch(`/api/owner/reviews/${rv.id}/reply`, {
                                method: 'POST',
                                body: JSON.stringify({ reply: replyDrafts[rv.id] || 'Thank you!' }),
                              });
                              loadAll();
                            }}
                            className="px-3 py-1.5 rounded-lg bg-orange-500 text-white font-semibold"
                          >
                            Reply
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {section === 'GAMES' && gamesData && (
            <div className="space-y-6">
              {/* Game Availability & Points Config */}
              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5">
                <h3 className="text-sm font-bold text-white mb-3">Wait &amp; Play Games Configuration (10 Games)</h3>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {gamesData.games.map((g: any) => (
                    <div key={g.id} className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-3">
                      <div>
                        <div className="text-sm font-bold text-white">{g.title}</div>
                        <div className="text-[11px] text-zinc-400 font-mono">
                          {g.base_points} pts · Limit {g.daily_limit}/day
                        </div>
                      </div>
                      <button
                        onClick={async () => {
                          await apiFetch(`/api/owner/games/${g.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ isEnabled: g.is_enabled !== 1 }),
                          });
                          loadAll();
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                          g.is_enabled === 1 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {g.is_enabled === 1 ? 'Enabled' : 'Disabled'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Spin Wheel Probability Editor & Rewards */}
              <div className="grid lg:grid-cols-2 gap-6">
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white">Spin &amp; Win Slice Probabilities</h3>
                  {gamesData.spinSlices.map((s: any) => (
                    <div key={s.id} className="flex items-center justify-between p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs">
                      <span className="font-semibold text-white">{s.label}</span>
                      <div className="flex items-center gap-2">
                        <span className="text-zinc-400">Weight:</span>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          defaultValue={s.weight}
                          onBlur={async (e) => {
                            await apiFetch(`/api/owner/games/spin-slices/${s.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ weight: Number(e.target.value) }),
                            });
                            notify('Spin probability updated');
                          }}
                          className="w-16 px-2 py-1 rounded bg-zinc-900 border border-zinc-800 font-mono text-white"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-4">
                  <h3 className="text-sm font-bold text-white">Add Loyalty Reward</h3>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!newRewardForm.title) return;
                      await apiFetch('/api/owner/games/rewards', { method: 'POST', body: JSON.stringify(newRewardForm) });
                      setNewRewardForm({ ...newRewardForm, title: '' });
                      notify('Reward created');
                      loadAll();
                    }}
                    className="grid grid-cols-2 gap-2"
                  >
                    <input
                      type="text"
                      value={newRewardForm.title}
                      onChange={(e) => setNewRewardForm({ ...newRewardForm, title: e.target.value })}
                      placeholder="Reward Title"
                      className="col-span-2 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    />
                    <input
                      type="number"
                      value={newRewardForm.pointsCost}
                      onChange={(e) => setNewRewardForm({ ...newRewardForm, pointsCost: Number(e.target.value) })}
                      placeholder="Points Cost"
                      className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                    />
                    <button type="submit" className="py-2 rounded-xl bg-orange-500 text-white text-xs font-bold">
                      + Add Reward
                    </button>
                  </form>

                  <h4 className="text-xs font-semibold text-zinc-400">Active Campaigns</h4>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!newCampaignForm.title) return;
                      await apiFetch('/api/owner/games/campaigns', { method: 'POST', body: JSON.stringify(newCampaignForm) });
                      setNewCampaignForm({ title: '', targetGameCode: 'FOOD_TRIVIA', rewardText: '' });
                      notify('Campaign launched');
                      loadAll();
                    }}
                    className="grid grid-cols-2 gap-2"
                  >
                    <input
                      type="text"
                      value={newCampaignForm.title}
                      onChange={(e) => setNewCampaignForm({ ...newCampaignForm, title: e.target.value })}
                      placeholder="Campaign Headline"
                      className="col-span-2 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    />
                    <input
                      type="text"
                      value={newCampaignForm.rewardText}
                      onChange={(e) => setNewCampaignForm({ ...newCampaignForm, rewardText: e.target.value })}
                      placeholder="Reward Badge (e.g. Free Dessert)"
                      className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    />
                    <button type="submit" className="py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-bold">
                      Launch Campaign
                    </button>
                  </form>
                </div>
              </div>

              {/* Add Question Bank */}
              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-bold text-white">Add Quiz / Trivia Question ({gamesData.questions.length} in bank)</h3>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await apiFetch('/api/owner/games/questions', {
                      method: 'POST',
                      body: JSON.stringify({
                        gameCode: newQuestionForm.gameCode,
                        category: newQuestionForm.category,
                        prompt: newQuestionForm.prompt,
                        options: [newQuestionForm.opt0, newQuestionForm.opt1, newQuestionForm.opt2, newQuestionForm.opt3],
                        correctIndex: newQuestionForm.correctIndex,
                        explanation: newQuestionForm.explanation,
                      }),
                    });
                    setNewQuestionForm({ ...newQuestionForm, prompt: '', opt0: '', opt1: '', opt2: '', opt3: '', explanation: '' });
                    notify('Question added to Wait & Play bank');
                    loadAll();
                  }}
                  className="grid sm:grid-cols-2 gap-2.5"
                >
                  <select
                    value={newQuestionForm.gameCode}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, gameCode: e.target.value })}
                    className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  >
                    <option value="SPICE_QUIZ">SPICE_QUIZ</option>
                    <option value="FOOD_TRIVIA">FOOD_TRIVIA</option>
                    <option value="GUESS_THE_DISH">GUESS_THE_DISH</option>
                  </select>
                  <input
                    type="text"
                    value={newQuestionForm.category}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, category: e.target.value })}
                    placeholder="Category"
                    className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.prompt}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, prompt: e.target.value })}
                    placeholder="Question prompt"
                    className="sm:col-span-2 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.opt0}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, opt0: e.target.value })}
                    placeholder="Option A"
                    className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.opt1}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, opt1: e.target.value })}
                    placeholder="Option B"
                    className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.opt2}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, opt2: e.target.value })}
                    placeholder="Option C"
                    className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.opt3}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, opt3: e.target.value })}
                    placeholder="Option D"
                    className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                  <button type="submit" className="sm:col-span-2 py-2.5 rounded-xl bg-orange-500 text-white text-xs font-bold">
                    Add Question to Bank
                  </button>
                </form>
              </div>
            </div>
          )}

          {section === 'SETTINGS' && subData && (
            <div className="grid lg:grid-cols-2 gap-6">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await apiFetch('/api/owner/settings', { method: 'PUT', body: JSON.stringify(settingsForm) });
                  notify('Restaurant branding & tax settings saved');
                  loadAll();
                }}
                className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-white">Restaurant Profile &amp; Taxes</h3>
                  <button
                    type="button"
                    onClick={onOpenSetupWizard}
                    className="px-3 py-1.5 rounded-lg bg-orange-500/15 border border-orange-500/40 text-orange-300 text-xs font-semibold flex items-center gap-1"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> Full 8-Step Setup Wizard
                  </button>
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">Vegetarian Business Type</label>
                    <select
                      value={settingsForm.restaurantType || 'PURE_VEG'}
                      onChange={(e) => setSettingsForm({ ...settingsForm, restaurantType: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    >
                      {VEGETARIAN_RESTAURANT_TYPES.map((rt) => (
                        <option key={rt.code} value={rt.code}>
                          {rt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">Cuisine / Food Category</label>
                    <select
                      value={settingsForm.foodCategory || 'Multi-Cuisine'}
                      onChange={(e) => setSettingsForm({ ...settingsForm, foodCategory: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    >
                      {VEGETARIAN_CUISINES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {[
                  { key: 'name', label: 'Restaurant Name' },
                  { key: 'tagline', label: 'Tagline' },
                  { key: 'address', label: 'Address' },
                  { key: 'phone', label: 'Phone' },
                  { key: 'openingHours', label: 'Opening Hours' },
                  { key: 'gstNumber', label: 'GST Number' },
                  { key: 'wifiSsid', label: 'Wi-Fi SSID' },
                  { key: 'wifiPassword', label: 'Wi-Fi Password' },
                ].map((f) => (
                  <div key={f.key}>
                    <label className="block text-[11px] text-zinc-400 mb-1">{f.label}</label>
                    <input
                      type="text"
                      value={settingsForm[f.key] || ''}
                      onChange={(e) => setSettingsForm({ ...settingsForm, [f.key]: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                    />
                  </div>
                ))}
                <button type="submit" className="w-full py-3 rounded-xl bg-orange-500 text-white text-xs font-bold">
                  Save Restaurant Settings
                </button>
              </form>

              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-4">
                <h3 className="text-sm font-bold text-white">SaaS Subscription Plans</h3>
                <div className="space-y-3">
                  {subData.plans.map((p: any) => {
                    const isCurrent = subData.restaurant?.subscription_plan_id === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`p-4 rounded-xl border ${
                          isCurrent ? 'bg-orange-500/10 border-orange-500' : 'bg-zinc-950 border-zinc-800'
                        }`}
                      >
                        <div className="flex justify-between items-center">
                          <div className="font-bold text-white text-sm">{p.name}</div>
                          <div className="font-mono text-sm font-bold text-orange-400">
                            {sym}
                            {p.monthly_price}/mo
                          </div>
                        </div>
                        <p className="text-xs text-zinc-400 mt-1">{p.description}</p>
                        {!isCurrent && (
                          <button
                            disabled
                            title="Subscription checkout is inactive pending Task 5 review"
                            onClick={async () => {
                              const checkout = await apiFetch<any>('/api/owner/subscription/change', {
                                method: 'POST',
                                body: JSON.stringify({ planId: p.id, billingCycle: 'MONTHLY' }),
                              });
                              if (!checkout.checkoutRequired) throw new Error('Unable to start subscription checkout');
                              await new Promise<void>((resolve, reject) => {
                                if (document.querySelector('script[data-easydine-razorpay]')) return resolve();
                                const script = document.createElement('script');
                                script.src = 'https://checkout.razorpay.com/v1/checkout.js';
                                script.dataset.easydineRazorpay = 'true';
                                script.onload = () => resolve();
                                script.onerror = () => reject(new Error('Unable to load Razorpay checkout'));
                                document.head.appendChild(script);
                              });
                              const RazorpayConstructor = (window as any).Razorpay;
                              if (!RazorpayConstructor) throw new Error('Razorpay checkout is unavailable');
                              const rzp = new RazorpayConstructor({
                                key: checkout.keyId,
                                amount: checkout.amount,
                                currency: checkout.currency,
                                name: 'EasyDine Subscription',
                                description: p.name,
                                order_id: checkout.razorpayOrderId,
                                handler: async (response: any) => {
                                  await apiFetch('/api/owner/subscription/change', {
                                    method: 'POST',
                                    body: JSON.stringify({
                                      planId: p.id,
                                      billingCycle: 'MONTHLY',
                                      razorpayOrderId: response.razorpay_order_id,
                                      razorpayPaymentId: response.razorpay_payment_id,
                                      razorpaySignature: response.razorpay_signature,
                                    }),
                                  });
                                  notify(`Switched plan to ${p.name}`);
                                  loadAll();
                                },
                                theme: { color: '#f97316' },
                              });
                              rzp.open();
                            }}
                            className="mt-3 px-3.5 py-1.5 rounded-lg bg-zinc-700 text-zinc-400 text-xs font-semibold cursor-not-allowed"
                          >
                            Switch to {p.name}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* QR Code Modal */}
      {qrModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-sm w-full text-center space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="text-base font-bold text-white">
                {qrModal.restaurantName} · Table {qrModal.tableNumber}
              </h3>
              <button onClick={() => setQrModal(null)} className="text-zinc-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <img src={qrModal.pngDataUrl} alt={`QR Table ${qrModal.tableNumber}`} className="w-56 h-56 mx-auto rounded-xl bg-white p-2" />
            <p className="text-[11px] font-mono text-zinc-400 break-all">{qrModal.targetUrl}</p>
            <div className="flex gap-2">
              <a
                href={qrModal.pngDataUrl}
                download={`QR-${qrModal.tableNumber}.png`}
                className="flex-1 py-2.5 rounded-xl bg-orange-500 text-white text-xs font-bold"
              >
                Download PNG
              </a>
              <button
                onClick={() => window.print()}
                className="flex-1 py-2.5 rounded-xl bg-zinc-800 text-zinc-200 text-xs font-bold"
              >
                Print QR
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Edit Menu Item Modal */}
      {editingItem && menuData && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await apiFetch(`/api/owner/menu-items/${editingItem.id}`, {
                method: 'PATCH',
                body: JSON.stringify(editingItem),
              });
              setEditingItem(null);
              notify('Menu item updated');
              loadAll();
            }}
            className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-md w-full space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Edit Menu Item</h3>
              <button type="button" onClick={() => setEditingItem(null)} className="text-zinc-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">Dish Name</label>
              <input
                required
                value={editingItem.name}
                onChange={(e) => setEditingItem({ ...editingItem, name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Section</label>
                <select
                  value={editingItem.categoryId}
                  onChange={(e) => setEditingItem({ ...editingItem, categoryId: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                >
                  {menuData.categories.map((c: any) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Pure Veg Tags</label>
                <div className="flex flex-wrap gap-1.5">
                  {VEGETARIAN_DIETARY_TAGS.map((tag) => {
                    const currentTags: string[] = Array.isArray(editingItem.dietaryTags) ? editingItem.dietaryTags : ['VEGETARIAN'];
                    const checked = currentTags.includes(tag.code);
                    return (
                      <button
                        key={tag.code}
                        type="button"
                        onClick={() => {
                          const next = checked ? currentTags.filter((t) => t !== tag.code) : [...currentTags, tag.code];
                          setEditingItem({ ...editingItem, dietaryTags: next.length > 0 ? next : ['VEGETARIAN'] });
                        }}
                        className={`px-2 py-1 rounded-lg text-[10px] font-semibold border ${
                          checked ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300' : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                        }`}
                      >
                        {tag.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Price ({sym})</label>
                <input
                  type="number"
                  value={editingItem.price}
                  onChange={(e) => setEditingItem({ ...editingItem, price: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Spice Level</label>
                <select
                  value={editingItem.spiceLevel}
                  onChange={(e) => setEditingItem({ ...editingItem, spiceLevel: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                >
                  <option value="MILD">MILD</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="SPICY">SPICY</option>
                  <option value="EXTRA_SPICY">EXTRA_SPICY</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">Description</label>
              <textarea
                rows={2}
                value={editingItem.description}
                onChange={(e) => setEditingItem({ ...editingItem, description: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">Image URL or Upload</label>
              <div className="flex gap-2">
                <input
                  value={editingItem.imageUrl}
                  onChange={(e) => setEditingItem({ ...editingItem, imageUrl: e.target.value })}
                  className="flex-1 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />
                <label className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-orange-400 cursor-pointer">
                  Upload
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const uploaded = await uploadManagedImage('menu', file, editingItem.id);
                      setEditingItem((prev: any) => ({ ...prev, imageUrl: uploaded.imageUrl }));
                    }}
                  />
                </label>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={editingItem.isAvailable}
                onChange={(e) => setEditingItem({ ...editingItem, isAvailable: e.target.checked })}
                className="accent-orange-500"
              />
              Available on Menu
            </label>
            <button type="submit" className="w-full py-2.5 rounded-xl bg-orange-500 text-white text-xs font-bold">
              Save Item Changes
            </button>
          </form>
        </div>
      )}

      <PersonalSettingsModal
        open={personalSettingsOpen}
        onClose={() => setPersonalSettingsOpen(false)}
        user={user}
        onUserUpdated={(upd) => onUserUpdated?.(upd)}
      />
    </div>
  );
}

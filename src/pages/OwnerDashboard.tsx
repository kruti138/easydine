import { formAction as globalFormAction } from '../lib/async-action';
import { EdButton as GlobalButton } from '../components/ui/Primitives';
import { notifyMessage } from '../lib/action-feedback';
import { confirmAction } from '../components/ui/ConfirmAction';
import { useDashboardActions } from '../lib/use-dashboard-actions';
import { OperatingControls } from '../components/owner/OperatingControls';
import { BrandLogo } from '../components/ui/BrandLogo';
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
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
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
  RESTAURANT_TYPE_OPTIONS,
  VEGETARIAN_CUISINES,
  VEGETARIAN_DIETARY_TAGS,
  extractItemDietaryTags,
  formatDietaryTagLabel,
} from '../lib/vegetarian';

const BestsellersChart = lazy(() => import('../components/owner/BestsellersChart'));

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
  const [detailedOrders, setDetailedOrders] = useState<any[]>([]);
  const [paymentOverview, setPaymentOverview] = useState<any>(null);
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
    isVeg: true,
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
  const { guard, actionFailure } = useDashboardActions();
  const [revealedPins, setRevealedPins] = useState<Record<string, string>>({});

  const notify = (msg: string) => {
    notifyMessage(msg);
  };

  const loadOverview = useCallback(async (populateSettings = false) => {
    try {
      const ov = await apiFetch<any>('/api/owner/overview?view=summary');
      setOverview(ov);
      if (populateSettings && ov.restaurant) {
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
            ov.restaurant.restaurant_type || 'PURE_VEG',
          receiptEmailEnabled: ov.receiptEmailEnabled !== false,
          foodCategory: ov.restaurant.food_category || 'Multi-Cuisine',
        });
      }
    } catch {
      // Keep the current overview if a refresh fails.
    }
  }, []);

  const loadSection = useCallback(async (target: Section) => {
    try {
      switch (target) {
        case 'ORDERS': {
          const { activeOrders } = await apiFetch('/api/owner/overview?view=orders');
          setDetailedOrders(activeOrders);
          break;
        }
        case 'PAYMENTS':
          setPaymentOverview(await apiFetch('/api/owner/overview?view=payments'));
          break;
        case 'TABLES':
          setTablesData(await apiFetch('/api/owner/tables'));
          break;
        case 'MENU': {
          const menu = await apiFetch<any>('/api/owner/menu');
          setMenuData(menu);
          if (menu.categories?.[0]) {
            setNewItemForm((form) => form.categoryId ? form : { ...form, categoryId: menu.categories[0].id });
          }
          break;
        }
        case 'INVENTORY':
          setInvData(await apiFetch('/api/owner/inventory'));
          break;
        case 'STAFF': {
          const staff = await apiFetch<any>('/api/owner/staff');
          setStaffData(staff.staff || []);
          setStaffSections(staff.sections || []);
          setStaffInvitations(staff.invitations || []);
          break;
        }
        case 'CRM':
          setCrmData(await apiFetch('/api/owner/crm'));
          break;
        case 'GAMES':
          setGamesData(await apiFetch('/api/owner/games'));
          break;
        case 'SETTINGS':
          await Promise.all([
            loadOverview(true),
            apiFetch('/api/owner/subscription').then(setSubData),
          ]);
          break;
      }
    } catch {
      // Keep the current section data if a refresh fails.
    }
  }, [loadOverview]);

  const refreshNotifications = useCallback(async (offset = 0, read?: { id: string } | { all: true }) => {
    try {
      const page = read
        ? await apiFetch('/api/owner/notifications/read', { method: 'POST', body: JSON.stringify(read) })
        : await apiFetch('/api/owner/notifications?offset=' + offset);
      setOverview((current: any) => {
        if (!current) return current;
        const seen = new Set(current.notifications.map((notification: any) => notification.id));
        return { ...current, ...page, notifications: offset
          ? [...current.notifications, ...page.notifications.filter((notification: any) => !seen.has(notification.id))]
          : page.notifications };
      });
    } catch {
      // The existing list remains visible until the next successful refresh.
    }
  }, []);

  useEffect(() => {
    const socket = getSocket();
    const refresh = () => void refreshNotifications();
    socket.on('notification:new', refresh);
    return () => { socket.off('notification:new', refresh); };
  }, [refreshNotifications]);

  const reloadSection = () => loadSection(section);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    void loadSection(section);
  }, [section, loadSection]);

  useEffect(() => {
    const socket = getSocket();
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshOperations = () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void loadOverview();
        if (section === 'ORDERS' || section === 'TABLES' || section === 'PAYMENTS' || section === 'INVENTORY') {
          void loadSection(section);
        }
      }, 80);
    };
    socket.on('table:changed', refreshOperations);
    socket.on('connect', refreshOperations);
    socket.on('order:created', refreshOperations);
    socket.on('order:updated', refreshOperations);
    socket.on('bill:updated', refreshOperations);
    socket.on('bill:paid', refreshOperations);
    return () => {
      clearTimeout(refreshTimer);
      socket.off('table:changed', refreshOperations);
      socket.off('connect', refreshOperations);
      socket.off('order:created', refreshOperations);
      socket.off('order:updated', refreshOperations);
      socket.off('bill:updated', refreshOperations);
      socket.off('bill:paid', refreshOperations);
    };
  }, [section, loadOverview, loadSection]);

  if (!overview) {
    return <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center text-[#686B78] text-sm">Loading Owner Console...</div>;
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
    <div {...themeProps} className={`staff-shell min-h-screen bg-[#F7F8FA] text-[#202124] flex ${themeProps.className}`}>
      {/* Sidebar */}
      <aside className="ed-surface w-64 shrink-0 border-r border-[#E5E7EB] bg-white hidden md:flex flex-col justify-between p-4">
        <div className="space-y-6">
          <BrandLogo size="sm" subtitle={overview.restaurant.name} showTagline={false} />

          <nav className="space-y-1">
            {navItems.map((n) => {
              const Icon = n.icon;
              return (
                <GlobalButton unstyled
                  key={n.id}
                  onClick={() => setSection(n.id)}
                  className={`w-full px-3 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2.5 transition-colors ${
                    section === n.id
                      ? 'bg-[#FC8019] text-white'
                      : 'text-[#686B78] ed-muted hover:text-[#202124] hover:bg-[#F3F4F6]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{n.label}</span>
                </GlobalButton>
              );
            })}
          </nav>

          <div className="pt-4 border-t border-[#E5E7EB] space-y-1.5">
            <div className="text-[11px] text-[#8A8D98] ed-muted px-2">Restaurant Tools</div>
            <GlobalButton unstyled
              onClick={onOpenSetupWizard}
              className="w-full px-3 py-2 rounded-lg text-xs text-[#4B5563] hover:bg-[#F3F4F6] text-left flex items-center gap-2"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#FC8019]" /> Restaurant Setup Wizard
            </GlobalButton>
            <GlobalButton unstyled
              onClick={() => onOpenCustomerTable(overview.restaurant.slug, 'T01')}
              className="w-full px-3 py-2 rounded-lg text-xs text-[#4B5563] hover:bg-[#F3F4F6] text-left flex items-center gap-2"
            >
              <QrCode className="w-3.5 h-3.5 text-[#16803C]" /> Preview Customer Menu
            </GlobalButton>
          </div>
        </div>

          <div className="pt-4 border-t border-[#E5E7EB] space-y-2">
          <div className="text-xs text-[#686B78] ed-muted truncate">{user.name} (OWNER)</div>
          <GlobalButton unstyled
            type="button"
            onClick={() => setPersonalSettingsOpen(true)}
            className="w-full py-2 rounded-lg ed-surface bg-white border border-[#E5E7EB] text-xs text-[#202124] ed-ink flex items-center justify-center gap-1.5 hover:border-orange-500/40"
          >
            <UserCog className="w-3.5 h-3.5 text-[#FC8019]" /> Personal Settings
          </GlobalButton>
          <div className="flex gap-2">
            <GlobalButton unstyled onClick={onNavigateHome} className="flex-1 py-2 rounded-lg ed-surface bg-white border border-[#E5E7EB] text-xs text-[#4B5563]">
              Home
            </GlobalButton>
            <GlobalButton unstyled onClick={onLogout} className="flex-1 py-2 rounded-lg ed-surface bg-white border border-[#E5E7EB] text-xs text-[#D92D20]">
              Sign Out
            </GlobalButton>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="ed-surface sticky top-0 z-20 bg-white border-b border-[#E5E7EB] px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/ED_logo_mark.png"
              alt="EasyDine"
              width={256}
              height={256}
              decoding="async"
              className="md:hidden w-8 h-8 object-contain shrink-0 bg-transparent"
            />
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-[#202124] ed-ink">{navItems.find((n) => n.id === section)?.label}</h1>
              <p className="text-xs text-[#686B78] ed-muted">
                Plan: {overview.plan?.name || 'Enterprise'} · {overview.restaurant.subscription_status}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="Mobile Section Switcher"
              value={section}
              onChange={(e) => setSection(e.target.value as Section)}
              className="md:hidden ed-surface bg-white border border-[#E5E7EB] rounded-lg px-2.5 py-2 text-xs text-[#202124] ed-ink"
            >
              {navItems.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
            <GlobalButton unstyled
              onClick={guard(downloadCsv)}
              className="px-3.5 py-2 rounded-xl ed-surface bg-white border border-[#E5E7EB] hover:border-[#D1D5DB] text-xs font-semibold text-[#202124] ed-ink flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Export Orders CSV
            </GlobalButton>
            <GlobalButton unstyled
              onClick={() => setPersonalSettingsOpen(true)}
              className="md:hidden p-2 rounded-lg ed-surface bg-white border border-[#E5E7EB] text-[#4B5563]"
              title="Personal Settings"
            >
              <UserCog className="w-4 h-4" />
            </GlobalButton>
            <GlobalButton unstyled aria-label="Log out" onClick={onLogout} className="md:hidden p-2 rounded-lg ed-surface bg-white border border-[#E5E7EB] text-[#D92D20]">
              <LogOut className="w-4 h-4" />
            </GlobalButton>
          </div>
        </header>

        {actionFailure && <div role="alert" className="p-3 text-sm text-red-600">{actionFailure}</div>}

        <main className="p-6 space-y-6">
          {section === 'OVERVIEW' && <OperatingControls restaurant={overview.restaurant} />}
          {section === 'OVERVIEW' && (
            <>
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4">
                  <div className="text-xs text-[#686B78] ed-muted">Today / Monthly Revenue</div>
                  <div className="text-2xl font-bold font-mono text-[#202124] ed-ink mt-1">
                    {sym}
                    {Number(overview.kpis.today_revenue).toFixed(0)}{' '}
                    <span className="text-xs text-[#686B78] ed-muted">/ {sym}{Number(overview.kpis.monthly_revenue).toFixed(0)}</span>
                  </div>
                </div>
                <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4">
                  <div className="text-xs text-[#686B78] ed-muted">Total Orders · Avg Order</div>
                  <div className="text-2xl font-bold font-mono text-[#FC8019] mt-1">
                    {overview.kpis.total_orders}{' '}
                    <span className="text-xs text-[#686B78] ed-muted">· {sym}{Number(overview.kpis.avg_order_value).toFixed(0)}</span>
                  </div>
                </div>
                <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4">
                  <div className="text-xs text-[#686B78] ed-muted">Tables Occupied · Avg Prep</div>
                  <div className="text-2xl font-bold font-mono text-[#202124] ed-ink mt-1">
                    {overview.kpis.occupied_tables}/{overview.kpis.total_tables}{' '}
                    <span className="text-xs text-[#686B78] ed-muted">· {Math.round(overview.kpis.avg_prep_mins)}m</span>
                  </div>
                </div>
                <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4">
                  <div className="text-xs text-[#686B78] ed-muted">Wait &amp; Play Plays · Low Stock</div>
                  <div className="text-2xl font-bold font-mono text-[#16803C] mt-1">
                    {overview.kpis.gameMetrics?.total_plays || 0}{' '}
                    <span className="text-xs text-[#D92D20]">· {overview.kpis.lowStockCount} alerts</span>
                  </div>
                </div>
              </div>

              <div className="grid lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-sm font-bold text-[#202124] ed-ink flex items-center gap-2">
                      <BarChart3 className="w-4 h-4 text-[#FC8019]" /> Bestselling Dishes (Revenue)
                    </h3>
                  </div>
                  <div className="h-64">
                    <Suspense fallback={<p role="status" className="text-sm text-[#686B78] ed-muted">Loading chart…</p>}>
                      <BestsellersChart data={overview.bestselling} />
                    </Suspense>
                  </div>
                </div>

                <div className="lg:col-span-5 ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#202124] ed-ink">Live Notifications &amp; Alerts</h3>
                    {!!overview.unreadCount && (
                      <GlobalButton unstyled className="text-xs text-[#C45100]" onClick={() => void refreshNotifications(0, { all: true })}>
                        Mark all as read ({overview.unreadCount})
                      </GlobalButton>
                    )}
                  </div>
                  <div className="space-y-2 max-h-60 overflow-y-auto">
                    {overview.notifications.map((n: any) => (
                      <div key={n.id} className="p-3 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs">
                        <div className="font-semibold text-[#202124] ed-ink">{n.title}</div>
                        <div className="text-[#686B78] ed-muted mt-0.5">{n.message}</div>
                        <div className="flex items-center justify-between gap-2 mt-1 text-[#8A8D98] ed-muted">
                          <time>{new Date(n.created_at).toLocaleString()}</time>
                          {!n.read_at && (
                            <GlobalButton unstyled className="text-[#C45100]" onClick={() => void refreshNotifications(0, { id: n.id })}>
                              Mark as read
                            </GlobalButton>
                          )}
                        </div>
                      </div>
                    ))}
                    {overview.hasMore && (
                      <GlobalButton unstyled className="px-3 py-2 text-xs text-[#C45100]" onClick={() => void refreshNotifications(overview.notifications.length)}>
                        Load more alerts
                      </GlobalButton>
                    )}
                  </div>
                </div>
              </div>

              <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5">
                <h3 className="text-sm font-bold text-[#202124] ed-ink mb-3">Recent Orders Ledger</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-[#686B78] ed-muted border-b border-[#E5E7EB]">
                      <tr>
                        <th className="py-2 pr-4">Order</th>
                        <th className="py-2 pr-4">Table</th>
                        <th className="py-2 pr-4">Status</th>
                        <th className="py-2 pr-4">Items</th>
                        <th className="py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5E7EB]">
                      {overview.activeOrders.slice(0, 10).map((o: any) => (
                        <tr key={o.id}>
                          <td className="py-2.5 pr-4 font-mono font-bold text-[#202124] ed-ink">{o.order_number}</td>
                          <td className="py-2.5 pr-4 font-mono">{o.table_number}</td>
                          <td className="py-2.5 pr-4 text-[#FC8019] font-semibold">{o.status}</td>
                          <td className="py-2.5 pr-4 text-[#686B78] ed-muted">{o.items?.length || 0} items</td>
                          <td className="py-2.5 text-right font-mono font-bold text-[#202124] ed-ink">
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
            <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#202124] ed-ink">All Restaurant Orders ({detailedOrders.length})</h3>
                <GlobalButton unstyled
                  onClick={guard(downloadCsv)}
                  className="px-3 py-1.5 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Export CSV
                </GlobalButton>
              </div>
              <div className="space-y-3">
                {detailedOrders.map((o: any) => (
                  <div key={o.id} className="p-4 rounded-2xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono text-sm font-bold text-[#202124] ed-ink">{o.order_number}</span>
                        <span className="ml-2 text-xs text-[#FC8019] font-semibold">Table {o.table_number}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-xs font-mono px-2.5 py-1 rounded-lg ed-surface bg-white border border-[#E5E7EB] text-[#C45100]">
                          {o.status}
                        </span>
                        <span className="font-mono text-sm font-bold text-[#202124] ed-ink">
                          {sym}
                          {Number(o.total_amount).toFixed(2)}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs text-[#686B78] ed-muted">
                      {(o.items || []).map((it: any) => (
                        <span key={it.id} className="px-2 py-0.5 rounded ed-surface bg-white border border-[#E5E7EB]">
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
                onSubmit={globalFormAction(guard(async (e) => {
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
                  notify('Table added successfully.');
                  await reloadSection();
                }))}
                className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 flex flex-wrap items-end gap-3"
              >
                <div>
                  <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Table Number</label>
                  <input
                    type="text"
                    required
                    maxLength={40}
                    value={newTableNum}
                    onChange={(e) => setNewTableNum(e.target.value)}
                    placeholder="e.g. T11"
                    className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Seats</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={newTableCap}
                    onChange={(e) => setNewTableCap(Number(e.target.value))}
                    className="w-24 px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                </div>
                <GlobalButton unstyled type="submit" className="px-4 py-2 rounded-xl bg-[#FC8019] text-white text-xs font-bold flex items-center gap-1">
                  <Plus className="w-3.5 h-3.5" /> Add Table
                </GlobalButton>
              </form>

              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {tablesData.tables.map((tbl: any) => (
                  <div key={tbl.id} className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-mono text-base font-bold text-[#202124] ed-ink">{tbl.table_number}</div>
                        <div className="text-[11px] text-[#686B78] ed-muted">
                          {tbl.floor_name} · {tbl.capacity} seats
                        </div>
                      </div>
                      <span className="text-[11px] font-semibold text-[#FC8019]">{tbl.status}</span>
                    </div>

                    <div>
                      <label className="block text-[10px] text-[#8A8D98] ed-muted mb-1">Assigned Waiter</label>
                      <select
                        value={tbl.assigned_waiter_id || ''}
                        onChange={guard(async (e) => {
                          await apiFetch(`/api/owner/tables/${tbl.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ assignedWaiterId: e.target.value || null }),
                          });
                          notify(`Updated waiter for ${tbl.table_number}`);
                          reloadSection();
                        })}
                        className="w-full px-2.5 py-1.5 rounded-lg ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                      >
                        <option value="">Unassigned</option>
                        {tablesData.waiters.map((w: any) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center justify-between text-xs ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl px-3 py-1.5">
                      <div>
                        <span className="text-[10px] text-[#8A8D98] ed-muted uppercase tracking-wider mr-1.5">Dining PIN</span>
                        <span className="font-mono font-bold text-[#16803C]">{revealedPins[tbl.id] || '••••'}</span>
                      </div>
                      <GlobalButton unstyled
                        type="button"
                        onClick={guard(async () => {
                          const result = await apiFetch<{ table: { dining_pin: string } }>(
                            `/api/owner/tables/${tbl.id}/regenerate-pin`,
                            { method: 'POST' }
                          );
                          setRevealedPins((pins) => ({ ...pins, [tbl.id]: result.table.dining_pin }));
                          notify(`New one-time PIN for ${tbl.table_number}: ${result.table.dining_pin}`);
                          reloadSection();
                        })}
                        className="text-[11px] font-semibold text-[#FC8019] hover:text-[#C45100]"
                      >
                        Regenerate PIN
                      </GlobalButton>
                    </div>

                    {tbl.status !== 'AVAILABLE' && (
                      <GlobalButton unstyled type="button" className="text-xs text-[#C45100]" onClick={guard(async () => {
                        try {
                          await apiFetch(`/api/owner/tables/${tbl.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'AVAILABLE' }) });
                          reloadSection();
                        } catch (error) {
                          notify(error instanceof Error ? error.message : 'Unable to reset table');
                        }
                      })}>
                        {tbl.status === 'INACTIVE' ? 'Reactivate table' : 'Reset table'}
                      </GlobalButton>
                    )}
                    <div className="flex gap-2 pt-1">
                      <GlobalButton unstyled
                        onClick={guard(() => openQrForTable(tbl.id))}
                        className="flex-1 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] hover:bg-[#F3F4F6] border border-[#E5E7EB] text-xs font-semibold text-[#202124] ed-ink flex items-center justify-center gap-1"
                      >
                        <QrCode className="w-3.5 h-3.5 text-[#FC8019]" /> QR Code
                      </GlobalButton>
                      <GlobalButton unstyled
                        onClick={guard(async () => {
                          await apiFetch(`/api/owner/tables/${tbl.id}/regenerate-qr`, { method: 'POST' });
                          await openQrForTable(tbl.id);
                        })}
                        className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-[#4B5563] text-xs font-semibold"
                      >
                        Rotate QR
                      </GlobalButton>
                      <GlobalButton unstyled
                        onClick={() => onOpenCustomerTable(tablesData.restaurant.slug, tbl.table_number, tbl.qr_token)}
                        className="px-3 py-2 rounded-xl bg-orange-500/15 border border-orange-500/30 text-[#C45100] text-xs font-semibold"
                      >
                        Open
                      </GlobalButton>
                      <GlobalButton unstyled
                        onClick={guard(async () => {
                          if (!await confirmAction({ title: 'Deactivate table?', description: 'This table will no longer be available for new visits.', confirmLabel: 'Deactivate' })) return;
                          await apiFetch(`/api/owner/tables/${tbl.id}`, { method: 'DELETE' });
                          reloadSection();
                        })}
                        className="p-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-[#8A8D98] ed-muted hover:text-[#D92D20]"
                        title="Deactivate Table"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </GlobalButton>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'MENU' && menuData && (
            <div className="space-y-6">
              {/* Categories Management */}
              <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#202124] ed-ink">Menu Categories ({menuData.categories.length})</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      placeholder="New category name"
                      className="px-3 py-1.5 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    />
                    <select
                      value={newCategoryDietary}
                      onChange={(e) => setNewCategoryDietary(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    >
                      {VEGETARIAN_DIETARY_TAGS.map((tag) => (
                        <option key={tag.code} value={tag.code}>
                          {tag.label}
                        </option>
                      ))}
                    </select>
                    <GlobalButton unstyled
                      type="button"
                      onClick={guard(async () => {
                        if (!newCategoryName.trim()) return;
                        await apiFetch('/api/owner/categories', {
                          method: 'POST',
                          body: JSON.stringify({ name: newCategoryName.trim(), dietaryType: newCategoryDietary }),
                        });
                        setNewCategoryName('');
                        notify('Category added');
                        reloadSection();
                      })}
                      className="px-3 py-1.5 rounded-xl bg-[#FC8019] text-white text-xs font-bold"
                    >
                      + Category
                    </GlobalButton>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {menuData.categories.map((c: any) => (
                    <div
                      key={c.id}
                      className="px-3 py-1.5 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs flex items-center gap-2"
                    >
                      {editingCat && editingCat.id === c.id ? (
                        <>
                          <input
                            value={editingCat.name}
                            onChange={(e) => setEditingCat((prev) => (prev ? { ...prev, name: e.target.value } : prev))}
                            className="px-2 py-0.5 rounded ed-surface bg-white border border-[#D1D5DB] text-xs text-[#202124] ed-ink w-28"
                          />
                          <select
                            value={editingCat.dietaryType}
                            onChange={(e) => setEditingCat((prev) => (prev ? { ...prev, dietaryType: e.target.value } : prev))}
                            className="px-1.5 py-0.5 rounded ed-surface bg-white border border-[#D1D5DB] text-[11px] text-[#202124] ed-ink"
                          >
                            {VEGETARIAN_DIETARY_TAGS.map((tag) => (
                              <option key={tag.code} value={tag.code}>
                                {tag.label}
                              </option>
                            ))}
                          </select>
                          <GlobalButton unstyled
                            type="button"
                            onClick={guard(async () => {
                              if (!editingCat) return;
                              await apiFetch(`/api/owner/categories/${c.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ name: editingCat.name, dietaryType: editingCat.dietaryType }),
                              });
                              setEditingCat(null);
                              notify('Category updated');
                              reloadSection();
                            })}
                            className="text-[#16803C] font-semibold"
                          >
                            Save
                          </GlobalButton>
                          <GlobalButton unstyled type="button" onClick={() => setEditingCat(null)} className="text-[#686B78] ed-muted">
                            Cancel
                          </GlobalButton>
                        </>
                      ) : (
                        <>
                          <span className="font-semibold text-[#202124] ed-ink">{c.name}</span>
                          <span className="text-[10px] text-[#16803C]">
                            {c.dietary_type === 'BOTH' || c.dietary_type === 'VEG' ? 'VEGETARIAN' : c.dietary_type || 'VEGETARIAN'}
                          </span>
                          <GlobalButton unstyled
                            type="button"
                            onClick={() =>
                              setEditingCat({
                                id: c.id,
                                name: c.name,
                                dietaryType:
                                  c.dietary_type === 'BOTH' || c.dietary_type === 'VEG'
                                    ? 'VEGETARIAN'
                                    : c.dietary_type || 'VEGETARIAN',
                              })
                            }
                            className="text-[#686B78] ed-muted hover:text-[#202124]"
                            title="Edit Category"
                          >
                            <Edit2 className="w-3 h-3" />
                          </GlobalButton>
                          <GlobalButton unstyled
                            type="button"
                            onClick={guard(async () => {
                              if (!await confirmAction({ title: 'Delete category?', description: 'Review the category and its menu items before deleting.', confirmLabel: 'Delete' })) return;
                              await apiFetch(`/api/owner/categories/${c.id}`, { method: 'DELETE' });
                              notify('Category deleted');
                              reloadSection();
                            })}
                            className="text-[#8A8D98] ed-muted hover:text-[#D92D20]"
                            title="Delete Category"
                          >
                            <X className="w-3 h-3" />
                          </GlobalButton>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <form
                onSubmit={globalFormAction(guard(async (e) => {
                  e.preventDefault();
                  if (!newItemForm.name) return;
                  const created = await apiFetch<{ item: { id: string } }>('/api/owner/menu-items', {
                    method: 'POST',
                    body: JSON.stringify({
                      ...newItemForm,
                      isVeg: newItemForm.isVeg,
                      dietaryTags: newItemForm.isVeg
                        ? newItemForm.dietaryTags.filter((tag) => tag !== 'NON_VEG')
                        : ['NON_VEG'],
                      kitchenStationId: menuData.stations?.[0]?.id,
                    }),
                  });
                  let imageFailed = false;
                  if (pendingNewMenuFile) {
                    try {
                      const uploaded = await uploadManagedImage('menu', pendingNewMenuFile, created.item.id);
                      await apiFetch(`/api/owner/menu-items/${created.item.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ imageUrl: uploaded.imageUrl }),
                      });
                    } catch { imageFailed = true; }
                    setPendingNewMenuFile(null);
                  }
                  setNewItemForm({
                    ...newItemForm,
                    name: '',
                    description: '',
                    imageUrl: '',
                    isVeg: true,
                    dietaryTags: ['VEGETARIAN'],
                  });
                  notify(imageFailed ? 'Item saved. Check its image and retry the upload from Edit.' : 'Menu item added — live on customer QR menu');
                  reloadSection();
                }))}
                className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 space-y-3"
              >
                <div className="grid sm:grid-cols-6 gap-3 items-end">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Dish Name</label>
                    <input
                      type="text"
                      required
                      value={newItemForm.name}
                      onChange={(e) => setNewItemForm({ ...newItemForm, name: e.target.value })}
                      placeholder="e.g. Truffle Dal Khichdi"
                      className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Section</label>
                    <select
                      value={newItemForm.categoryId}
                      onChange={(e) => setNewItemForm({ ...newItemForm, categoryId: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    >
                      {menuData.categories.map((c: any) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Dietary Type</label>
                    <label className="mb-1 inline-flex items-center gap-1.5 text-[11px] text-[#686B78] ed-muted">
                      <input type="checkbox" checked={newItemForm.isVeg} onChange={(e) => setNewItemForm({
                        ...newItemForm,
                        isVeg: e.target.checked,
                        dietaryTags: e.target.checked ? ['VEGETARIAN'] : ['NON_VEG'],
                      })} /> Vegetarian item
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {VEGETARIAN_DIETARY_TAGS.filter((tag) => newItemForm.isVeg ? tag.code !== 'NON_VEG' : tag.code === 'NON_VEG').map((tag) => {
                        const checked = newItemForm.dietaryTags.includes(tag.code);
                        return (
                          <GlobalButton unstyled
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
                                ? 'bg-emerald-500/20 border-emerald-500 text-[#15803D]'
                                : 'ed-surface-subtle bg-[#F9FAFB] border-[#E5E7EB] text-[#686B78] ed-muted'
                            }`}
                          >
                            {tag.shortLabel}
                          </GlobalButton>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Price ({sym})</label>
                    <input
                      type="number"
                      value={newItemForm.price}
                      onChange={(e) => setNewItemForm({ ...newItemForm, price: Number(e.target.value) })}
                      className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono text-[#202124] ed-ink"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <GlobalButton unstyled type="submit" className="py-2 px-4 rounded-xl bg-[#FC8019] text-white text-xs font-bold">
                    + Add Dish
                  </GlobalButton>
                </div>

                <div className="grid sm:grid-cols-4 gap-3 items-center">
                  <input
                    type="text"
                    value={newItemForm.description}
                    onChange={(e) => setNewItemForm({ ...newItemForm, description: e.target.value })}
                    placeholder="Description..."
                    className="sm:col-span-2 px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={newItemForm.imageUrl}
                      onChange={(e) => setNewItemForm({ ...newItemForm, imageUrl: e.target.value })}
                      placeholder="Image URL or upload..."
                      className="flex-1 px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    />
                    <label className="p-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-[#FC8019] cursor-pointer" title="Upload Image">
                      <Upload className="w-3.5 h-3.5" />
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={guard(async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          setPendingNewMenuFile(file);
                          const previewUrl = URL.createObjectURL(file);
                          setNewItemForm((f) => ({ ...f, imageUrl: previewUrl }));
                        })}
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-[#4B5563]">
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

              <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="ed-surface-subtle bg-[#F9FAFB] text-[#686B78] ed-muted border-b border-[#E5E7EB]">
                    <tr>
                      <th className="py-3 px-4">Dish</th>
                      <th className="py-3 px-4">Section (Move)</th>
                      <th className="py-3 px-4">Type</th>
                      <th className="py-3 px-4">Price</th>
                      <th className="py-3 px-4">Availability</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E7EB]">
                    {menuData.items.map((item: any) => (
                      <tr key={item.id}>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#202124] ed-ink">{item.name}</div>
                          {item.description && <div className="text-[11px] text-[#686B78] ed-muted line-clamp-1">{item.description}</div>}
                        </td>
                        <td className="py-3 px-4">
                          <select
                            aria-label={`Move ${item.name} section`}
                            value={item.category_id}
                            onChange={guard(async (e) => {
                              await apiFetch(`/api/owner/menu-items/${item.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ categoryId: e.target.value }),
                              });
                              notify(`Moved ${item.name}`);
                              reloadSection();
                            })}
                            className="px-2 py-1 rounded-lg ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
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
                                className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-[#15803D] text-[10px] font-semibold"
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
                          <GlobalButton unstyled
                            onClick={guard(async () => {
                              await apiFetch(`/api/owner/menu-items/${item.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ isAvailable: item.is_available !== 1 }),
                              });
                              reloadSection();
                            })}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                              item.is_available === 1 ? 'bg-emerald-500/15 text-[#15803D]' : 'bg-rose-500/15 text-[#D92D20]'
                            }`}
                          >
                            {item.is_available === 1 ? 'Available' : 'Sold Out'}
                          </GlobalButton>
                        </td>
                        <td className="py-3 px-4 text-right space-x-2">
                          <GlobalButton unstyled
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
                                isVeg: item.is_veg === 1,
                                spiceLevel: item.spice_level || 'MEDIUM',
                                prepTimeMins: item.prep_time_mins || 15,
                              })
                            }
                            className="text-[#686B78] ed-muted hover:text-[#202124]"
                            title="Edit Item"
                          >
                            <Edit2 className="w-4 h-4 inline" />
                          </GlobalButton>
                          <GlobalButton unstyled
                            onClick={guard(async () => {
                              if (!await confirmAction({ title: 'Delete menu item?', description: 'This item will be removed from the menu.', confirmLabel: 'Delete' })) return;
                              await apiFetch(`/api/owner/menu-items/${item.id}`, { method: 'DELETE' });
                              reloadSection();
                            })}
                            className="text-[#8A8D98] ed-muted hover:text-[#D92D20]"
                            title="Delete Item"
                          >
                            <Trash2 className="w-4 h-4 inline" />
                          </GlobalButton>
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
                onSubmit={globalFormAction(guard(async (e) => {
                  e.preventDefault();
                  if (!newIngForm.name) return;
                  await apiFetch('/api/owner/ingredients', { method: 'POST', body: JSON.stringify(newIngForm) });
                  setNewIngForm({ ...newIngForm, name: '' });
                  notify('Ingredient added');
                  reloadSection();
                }))}
                className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 grid sm:grid-cols-5 gap-3 items-end"
              >
                <div>
                  <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Ingredient</label>
                  <input
                    type="text"
                    value={newIngForm.name}
                    onChange={(e) => setNewIngForm({ ...newIngForm, name: e.target.value })}
                    placeholder="e.g. Garam Masala"
                    className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Unit</label>
                  <input
                    type="text"
                    value={newIngForm.unit}
                    onChange={(e) => setNewIngForm({ ...newIngForm, unit: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Stock Qty</label>
                  <input
                    type="number"
                    value={newIngForm.stockQty}
                    onChange={(e) => setNewIngForm({ ...newIngForm, stockQty: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono text-[#202124] ed-ink"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Alert Threshold</label>
                  <input
                    type="number"
                    value={newIngForm.minThreshold}
                    onChange={(e) => setNewIngForm({ ...newIngForm, minThreshold: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono text-[#202124] ed-ink"
                  />
                </div>
                <GlobalButton unstyled type="submit" className="py-2 px-4 rounded-xl bg-[#FC8019] text-white text-xs font-bold">
                  + Add Stock Item
                </GlobalButton>
              </form>

              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {invData.ingredients.map((ing: any) => {
                  const isLow = ing.stock_qty <= ing.min_threshold;
                  return (
                    <div
                      key={ing.id}
                      className={`p-4 rounded-2xl border ed-surface bg-white ${isLow ? 'border-rose-500/60' : 'border-[#E5E7EB]'}`}
                    >
                      <div className="flex justify-between items-start">
                        <div>
                          <div className="text-sm font-bold text-[#202124] ed-ink">{ing.name}</div>
                          <div className="text-[11px] text-[#686B78] ed-muted">{ing.supplier_name || 'House Supplier'}</div>
                        </div>
                        {isLow && <span className="text-[11px] font-bold text-[#D92D20]">LOW STOCK</span>}
                      </div>
                      <div className="text-xl font-bold font-mono text-[#202124] ed-ink my-2">
                        {Number(ing.stock_qty).toFixed(2)} {ing.unit}
                      </div>
                      <div className="flex gap-2">
                        <GlobalButton unstyled
                          onClick={guard(async () => {
                            await apiFetch(`/api/owner/ingredients/${ing.id}/adjust`, {
                              method: 'POST',
                              body: JSON.stringify({ qtyDelta: 5, type: 'PURCHASE', note: 'Restock +5' }),
                            });
                            reloadSection();
                          })}
                          className="flex-1 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/30 text-[#15803D] text-xs font-semibold"
                        >
                          +5 Restock
                        </GlobalButton>
                        <GlobalButton unstyled
                          onClick={guard(async () => {
                            await apiFetch(`/api/owner/ingredients/${ing.id}/adjust`, {
                              method: 'POST',
                              body: JSON.stringify({ qtyDelta: -1, type: 'ADJUSTMENT', note: 'Manual waste/prep adj' }),
                            });
                            reloadSection();
                          })}
                          className="px-3 py-1.5 rounded-lg bg-[#F3F4F6] text-[#4B5563] text-xs"
                        >
                          -1
                        </GlobalButton>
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
              onRefresh={reloadSection}
              onNotify={notify}
            />
          )}

          {section === 'PAYMENTS' && (
            <div className="space-y-6">
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {(paymentOverview?.paymentBreakdown || []).map((pb: any) => (
                  <div key={pb.method} className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4">
                    <div className="text-xs text-[#686B78] ed-muted">{pb.method} Collections</div>
                    <div className="text-2xl font-bold font-mono text-[#202124] ed-ink mt-1">
                      {sym}
                      {Number(pb.total).toFixed(0)}
                    </div>
                    <div className="text-[11px] text-[#16803C] mt-0.5">{pb.count} paid transactions</div>
                  </div>
                ))}
              </div>
              <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5">
                <h3 className="text-sm font-bold text-[#202124] ed-ink mb-3">Recent Payments Ledger</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-[#686B78] ed-muted border-b border-[#E5E7EB]">
                      <tr>
                        <th className="py-2 pr-4">Receipt</th>
                        <th className="py-2 pr-4">Bill</th>
                        <th className="py-2 pr-4">Table</th>
                        <th className="py-2 pr-4">Method</th>
                        <th className="py-2 pr-4">Status</th>
                        <th className="py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5E7EB]">
                      {(paymentOverview?.recentPayments || []).map((p: any) => (
                        <tr key={p.id}>
                          <td className="py-2.5 pr-4 font-mono text-[#202124] ed-ink">{p.receipt_number}</td>
                          <td className="py-2.5 pr-4 font-mono text-[#4B5563]">{p.bill_number}</td>
                          <td className="py-2.5 pr-4 font-mono">{p.table_number}</td>
                          <td className="py-2.5 pr-4 text-[#FC8019] font-semibold">{p.method}</td>
                          <td className="py-2.5 pr-4 text-[#16803C]">{p.status}</td>
                          <td className="py-2.5 text-right font-mono font-bold text-[#202124] ed-ink">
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
                onSubmit={globalFormAction(guard(async (e) => {
                  e.preventDefault();
                  await apiFetch('/api/owner/coupons', { method: 'POST', body: JSON.stringify(newCouponForm) });
                  setNewCouponForm({ ...newCouponForm, code: '', title: '' });
                  notify('Promo coupon published');
                  reloadSection();
                }))}
                className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 grid sm:grid-cols-5 gap-3 items-end"
              >
                <input
                  type="text"
                  value={newCouponForm.code}
                  onChange={(e) => setNewCouponForm({ ...newCouponForm, code: e.target.value.toUpperCase() })}
                  placeholder="Code (e.g. FEST15)"
                  className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono text-[#202124] ed-ink"
                />
                <input
                  type="text"
                  value={newCouponForm.title}
                  onChange={(e) => setNewCouponForm({ ...newCouponForm, title: e.target.value })}
                  placeholder="Offer Title"
                  className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                />
                <select
                  value={newCouponForm.rewardType}
                  onChange={(e) => setNewCouponForm({ ...newCouponForm, rewardType: e.target.value })}
                  className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                >
                  <option value="PERCENT_DISCOUNT">% Discount</option>
                  <option value="FLAT_DISCOUNT">Flat ₹ Off</option>
                </select>
                <input
                  type="number"
                  value={newCouponForm.value}
                  onChange={(e) => setNewCouponForm({ ...newCouponForm, value: Number(e.target.value) })}
                  placeholder="Value"
                  className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono text-[#202124] ed-ink"
                />
                <GlobalButton unstyled type="submit" className="py-2 px-4 rounded-xl bg-[#FC8019] text-white text-xs font-bold">
                  Create Coupon
                </GlobalButton>
              </form>

              <div className="grid lg:grid-cols-2 gap-6">
                <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#202124] ed-ink">Customer Profiles</h3>
                  {crmData.customers.map((c: any) => (
                    <div key={c.id} className="p-3 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] flex justify-between text-xs">
                      <div>
                        <div className="font-semibold text-[#202124] ed-ink">{c.name}</div>
                        <div className="text-[#686B78] ed-muted">
                          {c.phone} · {c.visit_count} visits
                        </div>
                      </div>
                      <div className="font-mono font-bold text-[#FC8019]">
                        {sym}
                        {Number(c.total_spent).toFixed(0)}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#202124] ed-ink">Guest Reviews &amp; Replies</h3>
                  {crmData.reviews.map((rv: any) => (
                    <div key={rv.id} className="p-3 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs space-y-2">
                      <div className="flex justify-between font-bold text-[#202124] ed-ink">
                        <span>{rv.customer_name}</span>
                        <span className="text-[#B45309]">★ {rv.overall_rating}/5</span>
                      </div>
                      <p className="text-[#4B5563]">{rv.comment}</p>
                      {rv.owner_reply ? (
                        <p className="text-[#16803C]">Replied: {rv.owner_reply}</p>
                      ) : (
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={replyDrafts[rv.id] || ''}
                            onChange={(e) => setReplyDrafts({ ...replyDrafts, [rv.id]: e.target.value })}
                            placeholder="Write response..."
                            className="flex-1 px-2.5 py-1.5 rounded-lg ed-surface bg-white border border-[#E5E7EB] text-[#202124] ed-ink"
                          />
                          <GlobalButton unstyled
                            onClick={guard(async () => {
                              await apiFetch(`/api/owner/reviews/${rv.id}/reply`, {
                                method: 'POST',
                                body: JSON.stringify({ reply: replyDrafts[rv.id] || 'Thank you!' }),
                              });
                              reloadSection();
                            })}
                            className="px-3 py-1.5 rounded-lg bg-[#FC8019] text-white font-semibold"
                          >
                            Reply
                          </GlobalButton>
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
              <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5">
                <h3 className="text-sm font-bold text-[#202124] ed-ink mb-3">Wait &amp; Play Games Configuration (10 Games)</h3>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {gamesData.games.map((g: any) => (
                    <div key={g.id} className="p-3.5 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between gap-3">
                      <div>
                        <div className="text-sm font-bold text-[#202124] ed-ink">{g.title}</div>
                        <div className="text-[11px] text-[#686B78] ed-muted font-mono">
                          {g.base_points} pts · Limit {g.daily_limit}/day
                        </div>
                      </div>
                      <GlobalButton unstyled
                        onClick={guard(async () => {
                          await apiFetch(`/api/owner/games/${g.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ isEnabled: g.is_enabled !== 1 }),
                          });
                          reloadSection();
                        })}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                          g.is_enabled === 1 ? 'bg-emerald-500/15 text-[#15803D]' : 'bg-[#F3F4F6] text-[#686B78] ed-muted'
                        }`}
                      >
                        {g.is_enabled === 1 ? 'Enabled' : 'Disabled'}
                      </GlobalButton>
                    </div>
                  ))}
                </div>
              </div>

              {/* Spin Wheel Probability Editor & Rewards */}
              <div className="grid lg:grid-cols-2 gap-6">
                <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#202124] ed-ink">Spin &amp; Win Slice Probabilities</h3>
                  {gamesData.spinSlices.map((s: any) => (
                    <div key={s.id} className="flex items-center justify-between p-2.5 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs">
                      <span className="font-semibold text-[#202124] ed-ink">{s.label}</span>
                      <div className="flex items-center gap-2">
                        <span className="text-[#686B78] ed-muted">Weight:</span>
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
                          className="w-16 px-2 py-1 rounded ed-surface bg-white border border-[#E5E7EB] font-mono text-[#202124] ed-ink"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-4">
                  <h3 className="text-sm font-bold text-[#202124] ed-ink">Add Loyalty Reward</h3>
                  <form
                    onSubmit={globalFormAction(guard(async (e) => {
                      e.preventDefault();
                      if (!newRewardForm.title) return;
                      await apiFetch('/api/owner/games/rewards', { method: 'POST', body: JSON.stringify(newRewardForm) });
                      setNewRewardForm({ ...newRewardForm, title: '' });
                      notify('Reward created');
                      reloadSection();
                    }))}
                    className="grid grid-cols-2 gap-2"
                  >
                    <input
                      type="text"
                      value={newRewardForm.title}
                      onChange={(e) => setNewRewardForm({ ...newRewardForm, title: e.target.value })}
                      placeholder="Reward Title"
                      className="col-span-2 px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    />
                    <input
                      type="number"
                      value={newRewardForm.pointsCost}
                      onChange={(e) => setNewRewardForm({ ...newRewardForm, pointsCost: Number(e.target.value) })}
                      placeholder="Points Cost"
                      className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono text-[#202124] ed-ink"
                    />
                    <GlobalButton unstyled type="submit" className="py-2 rounded-xl bg-[#FC8019] text-white text-xs font-bold">
                      + Add Reward
                    </GlobalButton>
                  </form>

                  <h4 className="text-xs font-semibold text-[#686B78] ed-muted">Active Campaigns</h4>
                  <form
                    onSubmit={globalFormAction(guard(async (e) => {
                      e.preventDefault();
                      if (!newCampaignForm.title) return;
                      await apiFetch('/api/owner/games/campaigns', { method: 'POST', body: JSON.stringify(newCampaignForm) });
                      setNewCampaignForm({ title: '', targetGameCode: 'FOOD_TRIVIA', rewardText: '' });
                      notify('Campaign launched');
                      reloadSection();
                    }))}
                    className="grid grid-cols-2 gap-2"
                  >
                    <input
                      type="text"
                      value={newCampaignForm.title}
                      onChange={(e) => setNewCampaignForm({ ...newCampaignForm, title: e.target.value })}
                      placeholder="Campaign Headline"
                      className="col-span-2 px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    />
                    <input
                      type="text"
                      value={newCampaignForm.rewardText}
                      onChange={(e) => setNewCampaignForm({ ...newCampaignForm, rewardText: e.target.value })}
                      placeholder="Reward Badge (e.g. Free Dessert)"
                      className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    />
                    <GlobalButton unstyled type="submit" className="py-2 rounded-xl bg-[#F3F4F6] hover:bg-[#E5E7EB] text-[#202124] ed-ink text-xs font-bold">
                      Launch Campaign
                    </GlobalButton>
                  </form>
                </div>
              </div>

              {/* Add Question Bank */}
              <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#202124] ed-ink">Add Quiz / Trivia Question ({gamesData.questions.length} in bank)</h3>
                <form
                  onSubmit={globalFormAction(guard(async (e) => {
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
                    reloadSection();
                  }))}
                  className="grid sm:grid-cols-2 gap-2.5"
                >
                  <select
                    value={newQuestionForm.gameCode}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, gameCode: e.target.value })}
                    className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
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
                    className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.prompt}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, prompt: e.target.value })}
                    placeholder="Question prompt"
                    className="sm:col-span-2 px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.opt0}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, opt0: e.target.value })}
                    placeholder="Option A"
                    className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.opt1}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, opt1: e.target.value })}
                    placeholder="Option B"
                    className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.opt2}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, opt2: e.target.value })}
                    placeholder="Option C"
                    className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                  <input
                    type="text"
                    value={newQuestionForm.opt3}
                    onChange={(e) => setNewQuestionForm({ ...newQuestionForm, opt3: e.target.value })}
                    placeholder="Option D"
                    className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                  />
                  <GlobalButton unstyled type="submit" className="sm:col-span-2 py-2.5 rounded-xl bg-[#FC8019] text-white text-xs font-bold">
                    Add Question to Bank
                  </GlobalButton>
                </form>
              </div>
            </div>
          )}

          {section === 'SETTINGS' && subData && (
            <div className="grid lg:grid-cols-2 gap-6">
              <form
                onSubmit={globalFormAction(guard(async (e) => {
                  e.preventDefault();
                  await apiFetch('/api/owner/settings', { method: 'PUT', body: JSON.stringify(settingsForm) });
                  notify('Restaurant branding & tax settings saved');
                  reloadSection();
                }))}
                className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[#202124] ed-ink">Restaurant Profile &amp; Taxes</h3>
                  <GlobalButton unstyled
                    type="button"
                    onClick={onOpenSetupWizard}
                    className="px-3 py-1.5 rounded-lg bg-orange-500/15 border border-orange-500/40 text-[#C45100] text-xs font-semibold flex items-center gap-1"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> Full 8-Step Setup Wizard
                  </GlobalButton>
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Restaurant Type</label>
                    <select
                      value={settingsForm.restaurantType || 'PURE_VEG'}
                      onChange={(e) => setSettingsForm({ ...settingsForm, restaurantType: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    >
                      {RESTAURANT_TYPE_OPTIONS.map((rt) => (
                        <option key={rt.code} value={rt.code}>
                          {rt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Cuisine / Food Category</label>
                    <select
                      value={settingsForm.foodCategory || 'Multi-Cuisine'}
                      onChange={(e) => setSettingsForm({ ...settingsForm, foodCategory: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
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
                    <label className="block text-[11px] text-[#686B78] ed-muted mb-1">{f.label}</label>
                    <input
                      type="text"
                      value={settingsForm[f.key] || ''}
                      onChange={(e) => setSettingsForm({ ...settingsForm, [f.key]: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                    />
                  </div>
                ))}
                <label className="flex items-center gap-2 text-xs text-[#4B5563]">
                  <input type="checkbox" checked={settingsForm.receiptEmailEnabled !== false}
                    onChange={(event) => setSettingsForm({ ...settingsForm, receiptEmailEnabled: event.target.checked })} />
                  Allow guests to request paid receipts by email
                </label>
                <GlobalButton unstyled type="submit" className="w-full py-3 rounded-xl bg-[#FC8019] text-white text-xs font-bold">
                  Save Restaurant Settings
                </GlobalButton>
              </form>

              <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-5 space-y-4">
                <h3 className="text-sm font-bold text-[#202124] ed-ink">SaaS Subscription Plans</h3>
                <div className="space-y-3">
                  {subData.plans.map((p: any) => {
                    const isCurrent = subData.restaurant?.subscription_plan_id === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`p-4 rounded-xl border ${
                          isCurrent ? 'bg-orange-500/10 border-orange-500' : 'ed-surface-subtle bg-[#F9FAFB] border-[#E5E7EB]'
                        }`}
                      >
                        <div className="flex justify-between items-center">
                          <div className="font-bold text-[#202124] ed-ink text-sm">{p.name}</div>
                          <div className="font-mono text-sm font-bold text-[#FC8019]">
                            {sym}
                            {p.monthly_price}/mo
                          </div>
                        </div>
                        <p className="text-xs text-[#686B78] ed-muted mt-1">{p.description}</p>
                        {!isCurrent && (
                          <GlobalButton unstyled
                            disabled
                            title="Subscription checkout is inactive pending Task 5 review"
                            onClick={guard(async () => {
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
                                  reloadSection();
                                },
                                theme: { color: '#f97316' },
                              });
                              rzp.open();
                            })}
                            className="mt-3 px-3.5 py-1.5 rounded-lg bg-[#E5E7EB] text-[#686B78] ed-muted text-xs font-semibold cursor-not-allowed"
                          >
                            Switch to {p.name}
                          </GlobalButton>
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
        <div role="dialog" aria-modal="true" aria-label={`QR Code Table ${qrModal.tableNumber}`} className="fixed inset-0 z-50 bg-[#202124]/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-sm w-full text-center space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="text-base font-bold text-[#202124] ed-ink">
                {qrModal.restaurantName} · Table {qrModal.tableNumber}
              </h3>
            <GlobalButton unstyled aria-label="Close QR dialog" onClick={() => setQrModal(null)} className="text-[#686B78] ed-muted">
                <X className="w-4 h-4" />
              </GlobalButton>
            </div>
            <img src={qrModal.pngDataUrl} alt={`QR Table ${qrModal.tableNumber}`} className="w-56 h-56 mx-auto rounded-xl bg-white p-2" />
            <p className="text-[11px] font-mono text-[#686B78] ed-muted break-all">{qrModal.targetUrl}</p>
            <div className="flex gap-2">
              <a
                href={qrModal.pngDataUrl}
                download={`QR-${qrModal.tableNumber}.png`}
                className="flex-1 py-2.5 rounded-xl bg-[#FC8019] text-white text-xs font-bold"
              >
                Download PNG
              </a>
              <GlobalButton unstyled
                onClick={() => window.print()}
                className="flex-1 py-2.5 rounded-xl bg-[#F3F4F6] text-[#202124] ed-ink text-xs font-bold"
              >
                Print QR
              </GlobalButton>
            </div>
          </div>
        </div>
      )}
      {/* Edit Menu Item Modal */}
      {editingItem && menuData && (
        <div role="dialog" aria-modal="true" aria-label="Edit Menu Item" className="fixed inset-0 z-50 bg-[#202124]/55 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={globalFormAction(guard(async (e) => {
              e.preventDefault();
              await apiFetch(`/api/owner/menu-items/${editingItem.id}`, {
                method: 'PATCH',
                body: JSON.stringify(editingItem),
              });
              setEditingItem(null);
              notify('Menu item updated');
              reloadSection();
            }))}
            className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-md w-full space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#202124] ed-ink">Edit Menu Item</h3>
            <GlobalButton unstyled aria-label="Close item editor" type="button" onClick={() => setEditingItem(null)} className="text-[#686B78] ed-muted hover:text-[#202124]">
                <X className="w-4 h-4" />
              </GlobalButton>
            </div>
            <div>
              <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Dish Name</label>
              <input
                required
                value={editingItem.name}
                onChange={(e) => setEditingItem({ ...editingItem, name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Section</label>
                <select
                  value={editingItem.categoryId}
                  onChange={(e) => setEditingItem({ ...editingItem, categoryId: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                >
                  {menuData.categories.map((c: any) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 inline-flex items-center gap-1.5 text-[11px] text-[#686B78] ed-muted">
                  <input type="checkbox" checked={editingItem.isVeg} onChange={(e) => setEditingItem({
                    ...editingItem,
                    isVeg: e.target.checked,
                    dietaryTags: e.target.checked ? ['VEGETARIAN'] : ['NON_VEG'],
                  })} /> Vegetarian item
                </label>
                <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Dietary Tags</label>
                <div className="flex flex-wrap gap-1.5">
                  {VEGETARIAN_DIETARY_TAGS.filter((tag) => editingItem.isVeg ? tag.code !== 'NON_VEG' : tag.code === 'NON_VEG').map((tag) => {
                    const currentTags: string[] = Array.isArray(editingItem.dietaryTags) ? editingItem.dietaryTags : ['VEGETARIAN'];
                    const checked = currentTags.includes(tag.code);
                    return (
                      <GlobalButton unstyled
                        key={tag.code}
                        type="button"
                        onClick={() => {
                          const next = checked ? currentTags.filter((t) => t !== tag.code) : [...currentTags, tag.code];
                          setEditingItem({ ...editingItem, dietaryTags: next.length > 0 ? next : ['VEGETARIAN'] });
                        }}
                        className={`px-2 py-1 rounded-lg text-[10px] font-semibold border ${
                          checked ? 'bg-emerald-500/20 border-emerald-500 text-[#15803D]' : 'ed-surface-subtle bg-[#F9FAFB] border-[#E5E7EB] text-[#686B78] ed-muted'
                        }`}
                      >
                        {tag.shortLabel}
                      </GlobalButton>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Price ({sym})</label>
                <input
                  type="number"
                  value={editingItem.price}
                  onChange={(e) => setEditingItem({ ...editingItem, price: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono text-[#202124] ed-ink"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Spice Level</label>
                <select
                  value={editingItem.spiceLevel}
                  onChange={(e) => setEditingItem({ ...editingItem, spiceLevel: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                >
                  <option value="MILD">MILD</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="SPICY">SPICY</option>
                  <option value="EXTRA_SPICY">EXTRA_SPICY</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Description</label>
              <textarea
                rows={2}
                value={editingItem.description}
                onChange={(e) => setEditingItem({ ...editingItem, description: e.target.value })}
                className="w-full px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#686B78] ed-muted mb-1">Image URL or Upload</label>
              <div className="flex gap-2">
                <input
                  value={editingItem.imageUrl}
                  onChange={(e) => setEditingItem({ ...editingItem, imageUrl: e.target.value })}
                  className="flex-1 px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124] ed-ink"
                />
                <label className="px-3 py-2 rounded-xl ed-surface-subtle bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#FC8019] cursor-pointer">
                  Upload
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={guard(async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const uploaded = await uploadManagedImage('menu', file, editingItem.id);
                      setEditingItem((prev: any) => ({ ...prev, imageUrl: uploaded.imageUrl }));
                    })}
                  />
                </label>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-[#4B5563]">
              <input
                type="checkbox"
                checked={editingItem.isAvailable}
                onChange={(e) => setEditingItem({ ...editingItem, isAvailable: e.target.checked })}
                className="accent-orange-500"
              />
              Available on Menu
            </label>
            <GlobalButton unstyled type="submit" className="w-full py-2.5 rounded-xl bg-[#FC8019] text-white text-xs font-bold">
              Save Item Changes
            </GlobalButton>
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

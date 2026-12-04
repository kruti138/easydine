import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  CreditCard,
  Edit2,
  Flame,
  Globe,
  Image as ImageIcon,
  Palette,
  Plus,
  Receipt,
  Sparkles,
  Store,
  Tag,
  Trash2,
  Upload,
  Users,
  Utensils,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { StaffManagementPanel, type StaffInvitation, type StaffMember, type StaffSection } from '../components/owner/StaffManagementPanel';
import { apiFetch, uploadManagedImage } from '../lib/api';
import { VEGETARIAN_CUISINES, VEGETARIAN_DIETARY_TAGS, VEGETARIAN_RESTAURANT_TYPES } from '../lib/vegetarian';

interface OwnerOnboardingWizardProps {
  user: { name: string; email: string; role: string };
  onComplete: () => void;
  onLogout: () => void;
}

const STEPS = [
  { id: 1, title: 'Restaurant Info', icon: Store },
  { id: 2, title: 'Restaurant Type', icon: Utensils },
  { id: 3, title: 'Tax & Business', icon: Receipt },
  { id: 4, title: 'Menu & Branding', icon: Palette },
  { id: 5, title: 'Payments & Wi-Fi', icon: CreditCard },
  { id: 6, title: 'Languages', icon: Globe },
  { id: 7, title: 'Food Categories', icon: Tag },
  { id: 8, title: 'Staff Setup', icon: Users },
];

const SUGGESTED_FOOD_CATEGORIES = [
  { name: 'Starters & Tandoor', dietaryType: 'VEGETARIAN' },
  { name: 'Main Course', dietaryType: 'VEGETARIAN' },
  { name: 'Gujarati Thali', dietaryType: 'VEGETARIAN' },
  { name: 'Jain Specials', dietaryType: 'JAIN' },
  { name: 'Punjabi Delicacies', dietaryType: 'VEGETARIAN' },
  { name: 'South Indian', dietaryType: 'VEGETARIAN' },
  { name: 'Beverages', dietaryType: 'VEGETARIAN' },
  { name: 'Desserts & Mithai', dietaryType: 'VEGETARIAN' },
];

const CURRENCY_OPTIONS = [
  { code: 'INR', symbol: '₹', label: 'INR (₹) Indian Rupee' },
  { code: 'USD', symbol: '$', label: 'USD ($) US Dollar' },
  { code: 'EUR', symbol: '€', label: 'EUR (€) Euro' },
  { code: 'GBP', symbol: '£', label: 'GBP (£) British Pound' },
  { code: 'AED', symbol: 'AED ', label: 'AED UAE Dirham' },
];

export function OwnerOnboardingWizard({ user, onComplete, onLogout }: OwnerOnboardingWizardProps) {
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');

  const [form, setForm] = useState({
    name: '',
    tagline: '',
    logoUrl: '',
    coverImageUrl: '',
    address: '',
    phone: '',
    email: '',
    openingHours: '11:00 AM - 11:00 PM',
    currency: 'INR',
    currencySymbol: '₹',
    restaurantType: 'PURE_VEG',
    foodCategory: 'Multi-Cuisine',
    vegetarianConfirmed: true,
    gstRegistered: false,
    gstNumber: '',
    taxRate: 5,
    taxInclusive: false,
    serviceChargeRate: 0,
    billingPrefs: { autoGenerateBill: false, printHeader: '', showGstBreakdown: true },
    primaryColor: '#f97316',
    secondaryColor: '#f59e0b',
    themeMode: 'dark',
    menuAppearance: 'cards',
    showFoodImages: true,
    paymentMethods: ['CASH', 'UPI', 'CARD', 'RAZORPAY'] as string[],
    upiId: '',
    razorpayKeyId: '',
    wifiSsid: '',
    wifiPassword: '',
    wifiVisible: true,
    notificationPrefs: { inApp: true, whatsapp: false, browserPush: true },
    enabledLanguages: ['en', 'gu', 'hi'] as string[],
  });

  const [categories, setCategories] = useState<any[]>([]);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDietary, setNewCatDietary] = useState('VEGETARIAN');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState('');
  const [editingCatDietary, setEditingCatDietary] = useState('VEGETARIAN');

  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [sections, setSections] = useState<StaffSection[]>([]);
  const [invitations, setInvitations] = useState<StaffInvitation[]>([]);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3000);
  };

  const loadData = async () => {
    try {
      const [ov, mn, st] = await Promise.all([
        apiFetch<any>('/api/owner/overview'),
        apiFetch<any>('/api/owner/menu'),
        apiFetch<any>('/api/owner/staff'),
      ]);
      const r = ov.restaurant;
      const s = ov.settings;
      if (r) {
        const billing = (() => {
          try {
            return JSON.parse(r.billing_prefs_json || '{}');
          } catch {
            return {};
          }
        })();
        setForm({
          name: r.name || '',
          tagline: r.tagline || '',
          logoUrl: r.logo_url || '',
          coverImageUrl: r.cover_image_url || '',
          address: r.address || '',
          phone: r.phone || '',
          email: r.email || '',
          openingHours: r.opening_hours || '11:00 AM - 11:00 PM',
          currency: r.currency || 'INR',
          currencySymbol: r.currency_symbol || '₹',
          restaurantType: r.restaurant_type && r.restaurant_type !== 'BOTH' && r.restaurant_type !== 'PURE_NON_VEG' ? r.restaurant_type : 'PURE_VEG',
          foodCategory: r.food_category || 'Multi-Cuisine',
          vegetarianConfirmed: r.vegetarian_confirmed === 1,
          gstRegistered: r.gst_registered === 1,
          gstNumber: r.gst_number || '',
          taxRate: Number(r.tax_rate ?? 5),
          taxInclusive: r.tax_inclusive === 1,
          serviceChargeRate: Number(r.service_charge_rate ?? 0),
          billingPrefs: {
            autoGenerateBill: Boolean(billing.autoGenerateBill),
            printHeader: billing.printHeader || '',
            showGstBreakdown: billing.showGstBreakdown !== false,
          },
          primaryColor: r.primary_color || '#f97316',
          secondaryColor: r.secondary_color || '#f59e0b',
          themeMode: r.theme_mode || 'dark',
          menuAppearance: r.menu_appearance || 'cards',
          showFoodImages: r.show_food_images !== 0,
          paymentMethods: s ? JSON.parse(s.payment_methods_json || '["CASH","UPI"]') : ['CASH', 'UPI'],
          upiId: r.upi_id || '',
          razorpayKeyId: r.razorpay_key_id || '',
          wifiSsid: r.wifi_ssid || '',
          wifiPassword: r.wifi_password || '',
          wifiVisible: r.wifi_visible !== 0,
          notificationPrefs: s
            ? JSON.parse(s.notification_prefs_json || '{"inApp":true,"whatsapp":false,"browserPush":true}')
            : { inApp: true, whatsapp: false, browserPush: true },
          enabledLanguages: s ? JSON.parse(s.enabled_languages_json || '["en","gu","hi"]') : ['en', 'gu', 'hi'],
        });
        if (r.onboarding_step && Number(r.onboarding_step) >= 1 && Number(r.onboarding_step) <= 8) {
          setStep(Number(r.onboarding_step));
        }
      }
      setCategories(mn.categories || []);
      setStaff(st.staff || []);
      setSections(st.sections || []);
      setInvitations(st.invitations || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const refreshStaff = async () => {
    const st = await apiFetch<any>('/api/owner/staff');
    setStaff(st.staff || []);
    setSections(st.sections || []);
    setInvitations(st.invitations || []);
  };

  const refreshCategories = async () => {
    const mn = await apiFetch<any>('/api/owner/menu');
    setCategories(mn.categories || []);
  };

  const saveProgress = async (nextStep = step, markComplete = false) => {
    if ((step === 2 || markComplete) && !form.vegetarianConfirmed) {
      notify('Please confirm that your restaurant serves exclusively vegetarian food.');
      return;
    }
    setSaving(true);
    try {
      await apiFetch('/api/owner/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ...form,
          onboardingStep: nextStep,
          onboardingCompleted: markComplete ? true : undefined,
        }),
      });
      if (markComplete) {
        notify('Restaurant setup complete! Launching Owner Dashboard...');
        onComplete();
      }
    } catch (err: any) {
      notify(err?.message || 'Unable to save setup progress');
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleNext = async () => {
    if (step === 2 && !form.vegetarianConfirmed) {
      notify('Please check the pure-vegetarian confirmation box before continuing.');
      return;
    }
    const next = Math.min(8, step + 1);
    await saveProgress(next, false);
    setStep(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBack = () => {
    setStep((s) => Math.max(1, s - 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleImageUpload = async (field: 'logoUrl' | 'coverImageUrl', file?: File) => {
    if (!file) return;
    try {
      const result = await uploadManagedImage(field === 'logoUrl' ? 'logo' : 'cover', file);
      setForm((p) => ({ ...p, [field]: result.imageUrl }));
      notify(field === 'logoUrl' ? 'Logo uploaded' : 'Cover image uploaded');
    } catch (err: any) {
      notify(err.message || 'Image upload failed');
    }
  };

  const addCategory = async (name: string, dietaryType: string) => {
    if (!name.trim()) return;
    await apiFetch('/api/owner/categories', {
      method: 'POST',
      body: JSON.stringify({ name: name.trim(), dietaryType }),
    });
    setNewCatName('');
    await refreshCategories();
    notify(`Added category: ${name}`);
  };

  const moveCategory = async (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= categories.length) return;
    const copy = [...categories];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    setCategories(copy);
    await apiFetch('/api/owner/categories/reorder', {
      method: 'POST',
      body: JSON.stringify({ categoryIds: copy.map((c) => c.id) }),
    });
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#09090b] flex items-center justify-center text-zinc-400 text-sm">
        Loading Restaurant Setup Wizard...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 pb-16">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-[#09090b]/95 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-orange-500 flex items-center justify-center text-zinc-950">
              <Flame className="w-5 h-5" />
            </div>
            <div>
              <div className="font-bold text-white text-sm sm:text-base">Restaurant Setup Wizard</div>
              <div className="text-[11px] text-zinc-400">
                {form.name || 'Your Restaurant'} · Step {step} of {STEPS.length} ({user.name})
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => saveProgress(step, true)}
              className="px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-semibold text-zinc-300"
            >
              Skip to Dashboard
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-rose-400"
            >
              Sign Out
            </button>
          </div>
        </div>

        {/* Step Progress Indicator */}
        <div className="border-t border-zinc-900 bg-zinc-950/80">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex items-center gap-2 overflow-x-auto">
            {STEPS.map((s) => {
              const Icon = s.icon;
              const active = step === s.id;
              const done = step > s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStep(s.id)}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap border transition-colors ${
                    active
                      ? 'bg-orange-500 text-zinc-950 border-orange-400'
                      : done
                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                      : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-white'
                  }`}
                >
                  {done ? <Check className="w-3.5 h-3.5" /> : <Icon className="w-3.5 h-3.5" />}
                  <span>
                    {s.id}. {s.title}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-8 space-y-6">
        {toast && (
          <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs">
            {toast}
          </div>
        )}

        {/* STEP 1: RESTAURANT INFORMATION */}
        {step === 1 && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="text-xl font-bold text-white">Step 1: Restaurant Information</h2>
              <p className="text-xs text-zinc-400 mt-1">
                Configure your restaurant identity, contact details, hours, logo, and cover image.
              </p>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Restaurant Name</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Business Email</label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Phone Number</label>
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  placeholder="+91 79 4008 9210"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Opening Hours</label>
                <input
                  value={form.openingHours}
                  onChange={(e) => setForm({ ...form, openingHours: e.target.value })}
                  placeholder="11:00 AM - 11:00 PM"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Currency</label>
                <select
                  value={form.currency}
                  onChange={(e) => {
                    const c = CURRENCY_OPTIONS.find((x) => x.code === e.target.value);
                    setForm({ ...form, currency: e.target.value, currencySymbol: c?.symbol || '₹' });
                  }}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                >
                  {CURRENCY_OPTIONS.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Restaurant Type (Quick Select)</label>
                <select
                  value={form.restaurantType}
                  onChange={(e) => setForm({ ...form, restaurantType: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                >
                  {VEGETARIAN_RESTAURANT_TYPES.map((rt) => (
                    <option key={rt.code} value={rt.code}>
                      {rt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-zinc-400 mb-1">Restaurant Address</label>
                <input
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  placeholder="Street, Area, City, PIN"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-zinc-400 mb-1">Restaurant Description / Tagline</label>
                <textarea
                  rows={2}
                  value={form.tagline}
                  onChange={(e) => setForm({ ...form, tagline: e.target.value })}
                  placeholder="Describe your cuisine, ambiance, and specialties..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
              </div>
            </div>

            {/* Logo & Cover Uploads */}
            <div className="grid sm:grid-cols-2 gap-4 pt-2 border-t border-zinc-800">
              <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <ImageIcon className="w-4 h-4 text-orange-400" /> Restaurant Logo
                  </span>
                  <label className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-[11px] font-semibold text-orange-300 cursor-pointer flex items-center gap-1">
                    <Upload className="w-3 h-3" /> Upload File
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => handleImageUpload('logoUrl', e.target.files?.[0])}
                    />
                  </label>
                </div>
                {form.logoUrl && (
                  <img src={form.logoUrl} alt="Logo preview" className="w-16 h-16 rounded-xl object-cover border border-zinc-800" />
                )}
                <input
                  value={form.logoUrl}
                  onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
                  placeholder="Or paste logo URL..."
                  className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-white"
                />
              </div>

              <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <ImageIcon className="w-4 h-4 text-orange-400" /> Cover Image
                  </span>
                  <label className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-[11px] font-semibold text-orange-300 cursor-pointer flex items-center gap-1">
                    <Upload className="w-3 h-3" /> Upload File
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => handleImageUpload('coverImageUrl', e.target.files?.[0])}
                    />
                  </label>
                </div>
                {form.coverImageUrl && (
                  <img src={form.coverImageUrl} alt="Cover preview" className="w-full h-20 rounded-xl object-cover border border-zinc-800" />
                )}
                <input
                  value={form.coverImageUrl}
                  onChange={(e) => setForm({ ...form, coverImageUrl: e.target.value })}
                  placeholder="Or paste cover image URL..."
                  className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-white"
                />
              </div>
            </div>
          </section>
        )}

        {/* STEP 2: RESTAURANT TYPE & CATEGORY */}
        {step === 2 && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="text-xl font-bold text-white">Step 2: Pure Vegetarian Restaurant Type &amp; Cuisine</h2>
              <p className="text-xs text-zinc-400 mt-1">
                RestaurantOS is exclusively for 100% vegetarian dine-in kitchens and hospitality venues.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-2.5">Select Vegetarian Business Type</label>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {VEGETARIAN_RESTAURANT_TYPES.map((rt) => {
                  const selected = form.restaurantType === rt.code;
                  return (
                    <button
                      key={rt.code}
                      type="button"
                      onClick={() => setForm({ ...form, restaurantType: rt.code })}
                      className={`p-4 rounded-2xl border text-left transition-all ${
                        selected
                          ? 'bg-orange-500/15 border-orange-500 text-white'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                      }`}
                    >
                      <div className="font-bold text-sm">{rt.label}</div>
                      <div className="text-[11px] text-zinc-400 mt-1">{rt.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-zinc-800 space-y-3">
              <label className="block text-xs font-semibold text-zinc-300">Primary Vegetarian Cuisine / Category</label>
              <div className="flex flex-wrap gap-2">
                {VEGETARIAN_CUISINES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setForm({ ...form, foodCategory: cat })}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border ${
                      form.foodCategory === cat
                        ? 'bg-orange-500 border-orange-400 text-zinc-950'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              <input
                value={form.foodCategory}
                onChange={(e) => setForm({ ...form, foodCategory: e.target.value })}
                placeholder="Or type a custom vegetarian cuisine..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
              />
            </div>

            <label className="flex items-start gap-3 p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 cursor-pointer">
              <input
                type="checkbox"
                checked={form.vegetarianConfirmed}
                onChange={(e) => setForm({ ...form, vegetarianConfirmed: e.target.checked })}
                className="mt-0.5 accent-emerald-500 w-4 h-4 shrink-0"
              />
              <span className="text-xs text-emerald-100 leading-relaxed">
                <strong className="block text-emerald-300 mb-0.5">Mandatory Pure-Vegetarian Confirmation</strong>
                I confirm that my restaurant serves exclusively vegetarian food, including no meat, fish, seafood, or eggs.
              </span>
            </label>
          </section>
        )}

        {/* STEP 3: TAX AND BUSINESS SETTINGS */}
        {step === 3 && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="text-xl font-bold text-white">Step 3: Tax &amp; Business Settings</h2>
              <p className="text-xs text-zinc-400 mt-1">
                Configure optional GST registration, tax rates, service charges, currency, and billing preferences.
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-bold text-white">GST Registered Business</div>
                <div className="text-xs text-zinc-400">Optional — leave off if GST registration does not apply to your business.</div>
              </div>
              <input
                type="checkbox"
                checked={form.gstRegistered}
                onChange={(e) =>
                  setForm({
                    ...form,
                    gstRegistered: e.target.checked,
                    taxRate: e.target.checked ? form.taxRate || 5 : 0,
                  })
                }
                className="w-5 h-5 accent-orange-500"
              />
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              {form.gstRegistered && (
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">GST Number (GSTIN)</label>
                  <input
                    value={form.gstNumber}
                    onChange={(e) => setForm({ ...form, gstNumber: e.target.value.toUpperCase() })}
                    placeholder="24AABCS1429B1ZS"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm font-mono text-white"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Tax Percentage (%)</label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.5}
                  value={form.taxRate}
                  onChange={(e) => setForm({ ...form, taxRate: Number(e.target.value) })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Service Charge (%)</label>
                <input
                  type="number"
                  min={0}
                  max={25}
                  step={0.5}
                  value={form.serviceChargeRate}
                  onChange={(e) => setForm({ ...form, serviceChargeRate: Number(e.target.value) })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Currency</label>
                <select
                  value={form.currency}
                  onChange={(e) => {
                    const c = CURRENCY_OPTIONS.find((x) => x.code === e.target.value);
                    setForm({ ...form, currency: e.target.value, currencySymbol: c?.symbol || '₹' });
                  }}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                >
                  {CURRENCY_OPTIONS.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="pt-3 border-t border-zinc-800 space-y-3">
              <div className="text-xs font-semibold text-zinc-300">Billing Preferences</div>
              <div className="grid sm:grid-cols-2 gap-3 text-xs">
                <label className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between">
                  <span>Prices include tax (Tax Inclusive)</span>
                  <input
                    type="checkbox"
                    checked={form.taxInclusive}
                    onChange={(e) => setForm({ ...form, taxInclusive: e.target.checked })}
                    className="accent-orange-500"
                  />
                </label>
                <label className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between">
                  <span>Show itemized GST on receipts</span>
                  <input
                    type="checkbox"
                    checked={form.billingPrefs.showGstBreakdown}
                    onChange={(e) =>
                      setForm({ ...form, billingPrefs: { ...form.billingPrefs, showGstBreakdown: e.target.checked } })
                    }
                    className="accent-orange-500"
                  />
                </label>
              </div>
            </div>
          </section>
        )}

        {/* STEP 4: MENU APPEARANCE AND BRANDING */}
        {step === 4 && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="text-xl font-bold text-white">Step 4: Menu Appearance &amp; Branding</h2>
              <p className="text-xs text-zinc-400 mt-1">Customize how your customer-facing QR menu looks and feels.</p>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-3">
                <label className="block text-xs font-semibold text-zinc-300">Primary Brand Color</label>
                <div className="flex items-center gap-3">
                  <input
                    type="color"
                    value={form.primaryColor}
                    onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                    className="w-12 h-10 rounded-lg bg-transparent cursor-pointer"
                  />
                  <input
                    value={form.primaryColor}
                    onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                    className="flex-1 px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-mono text-white"
                  />
                </div>
                <div className="flex gap-2">
                  {['#f97316', '#ef4444', '#10b981', '#0ea5e9', '#a855f7'].map((col) => (
                    <button
                      key={col}
                      type="button"
                      onClick={() => setForm({ ...form, primaryColor: col })}
                      style={{ backgroundColor: col }}
                      className="w-7 h-7 rounded-full border-2 border-white/20"
                    />
                  ))}
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-3">
                <label className="block text-xs font-semibold text-zinc-300">Secondary Accent Color</label>
                <div className="flex items-center gap-3">
                  <input
                    type="color"
                    value={form.secondaryColor}
                    onChange={(e) => setForm({ ...form, secondaryColor: e.target.value })}
                    className="w-12 h-10 rounded-lg bg-transparent cursor-pointer"
                  />
                  <input
                    value={form.secondaryColor}
                    onChange={(e) => setForm({ ...form, secondaryColor: e.target.value })}
                    className="flex-1 px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-mono text-white"
                  />
                </div>
              </div>
            </div>

            <div className="grid sm:grid-cols-3 gap-4">
              {[
                { id: 'cards', label: 'Photo Cards', desc: 'Rich cards with dish photos & badges' },
                { id: 'grid', label: 'Compact Grid', desc: 'Higher density 3-column menu grid' },
                { id: 'list', label: 'Classic List', desc: 'Fast-scan horizontal dish rows' },
              ].map((layout) => (
                <button
                  key={layout.id}
                  type="button"
                  onClick={() => setForm({ ...form, menuAppearance: layout.id })}
                  className={`p-4 rounded-2xl border text-left ${
                    form.menuAppearance === layout.id
                      ? 'bg-orange-500/15 border-orange-500 text-white'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                  }`}
                >
                  <div className="text-sm font-bold">{layout.label}</div>
                  <div className="text-[11px] text-zinc-400 mt-1">{layout.desc}</div>
                </button>
              ))}
            </div>

            <label className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 flex items-center justify-between text-sm">
              <div>
                <div className="font-bold text-white">Display Food Images on Customer Menu</div>
                <div className="text-xs text-zinc-400">Show dish photography &amp; visual icons in the menu grid</div>
              </div>
              <input
                type="checkbox"
                checked={form.showFoodImages}
                onChange={(e) => setForm({ ...form, showFoodImages: e.target.checked })}
                className="w-5 h-5 accent-orange-500"
              />
            </label>
          </section>
        )}

        {/* STEP 5: PAYMENT AND OTHER SETTINGS */}
        {step === 5 && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="text-xl font-bold text-white">Step 5: Payment, Wi-Fi &amp; Notifications</h2>
              <p className="text-xs text-zinc-400 mt-1">Configure accepted payment modes, guest Wi-Fi, and staff notification channels.</p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-2">Accepted Payment Methods</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { code: 'CASH', label: 'Cash at Table / Desk' },
                  { code: 'UPI', label: 'Direct UPI' },
                  { code: 'CARD', label: 'Credit / Debit Card' },
                  { code: 'RAZORPAY', label: 'Razorpay Online' },
                ].map((pm) => {
                  const enabled = form.paymentMethods.includes(pm.code);
                  return (
                    <button
                      key={pm.code}
                      type="button"
                      onClick={() =>
                        setForm((p) => ({
                          ...p,
                          paymentMethods: enabled
                            ? p.paymentMethods.filter((x) => x !== pm.code)
                            : [...p.paymentMethods, pm.code],
                        }))
                      }
                      className={`p-3.5 rounded-2xl border text-left text-xs font-semibold ${
                        enabled
                          ? 'bg-orange-500/15 border-orange-500 text-white'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                      }`}
                    >
                      {pm.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Merchant UPI ID (Optional)</label>
                <input
                  value={form.upiId}
                  onChange={(e) => setForm({ ...form, upiId: e.target.value })}
                  placeholder="restaurant@okicici"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Razorpay Key ID (Optional)</label>
                <input
                  value={form.razorpayKeyId}
                  onChange={(e) => setForm({ ...form, razorpayKeyId: e.target.value })}
                  placeholder="rzp_live_..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Guest Wi-Fi Network Name (SSID)</label>
                <input
                  value={form.wifiSsid}
                  onChange={(e) => setForm({ ...form, wifiSsid: e.target.value })}
                  placeholder="MyRestaurant_5G"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Guest Wi-Fi Password</label>
                <input
                  value={form.wifiPassword}
                  onChange={(e) => setForm({ ...form, wifiPassword: e.target.value })}
                  placeholder="Guest password"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-3 text-xs">
              <label className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between">
                <span>Show Wi-Fi Password to Guests on QR Menu</span>
                <input
                  type="checkbox"
                  checked={form.wifiVisible}
                  onChange={(e) => setForm({ ...form, wifiVisible: e.target.checked })}
                  className="accent-orange-500"
                />
              </label>
              <label className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between">
                <span>In-App Real-Time Order Alerts</span>
                <input
                  type="checkbox"
                  checked={form.notificationPrefs.inApp}
                  onChange={(e) =>
                    setForm({ ...form, notificationPrefs: { ...form.notificationPrefs, inApp: e.target.checked } })
                  }
                  className="accent-orange-500"
                />
              </label>
            </div>
          </section>
        )}

        {/* STEP 6: CUSTOMER LANGUAGES */}
        {step === 6 && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="text-xl font-bold text-white">Step 6: Customer Menu Languages</h2>
              <p className="text-xs text-zinc-400 mt-1">
                Choose which languages customers can switch between on your restaurant QR menu.
              </p>
            </div>

            <div className="grid sm:grid-cols-3 gap-4">
              {[
                { code: 'en', name: 'English', native: 'English', sample: 'Table · Menu · Place Order' },
                { code: 'gu', name: 'Gujarati', native: 'ગુજરાતી', sample: 'ટેબલ · મેનુ · ઓર્ડર આપો' },
                { code: 'hi', name: 'Hindi', native: 'हिन्दी', sample: 'टेबल · मेनू · ऑर्डर करें' },
              ].map((l) => {
                const enabled = form.enabledLanguages.includes(l.code);
                return (
                  <button
                    key={l.code}
                    type="button"
                    onClick={() => {
                      if (enabled && form.enabledLanguages.length === 1) return;
                      setForm((p) => ({
                        ...p,
                        enabledLanguages: enabled
                          ? p.enabledLanguages.filter((x) => x !== l.code)
                          : [...p.enabledLanguages, l.code],
                      }));
                    }}
                    className={`p-5 rounded-2xl border text-left space-y-2 transition-colors ${
                      enabled
                        ? 'bg-orange-500/15 border-orange-500 text-white'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-base font-bold">{l.native}</span>
                      {enabled && <CheckCircle2 className="w-4 h-4 text-orange-400" />}
                    </div>
                    <div className="text-xs text-zinc-400">{l.name}</div>
                    <div className="text-[11px] text-zinc-300 pt-1">{l.sample}</div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* STEP 7: FOOD CATEGORIES */}
        {step === 7 && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="text-xl font-bold text-white">Step 7: Food Categories</h2>
              <p className="text-xs text-zinc-400 mt-1">
                Create, edit, delete, and reorder your menu categories. Optionally add suggested categories or create your own.
              </p>
            </div>

            {/* Optional quick-add default categories */}
            <div className="space-y-2">
              <div className="text-[11px] text-zinc-400">Optional quick-add categories (click to add):</div>
              <div className="flex flex-wrap gap-2">
                {SUGGESTED_FOOD_CATEGORIES.filter(
                  (sc) => !categories.some((c) => c.name.toLowerCase() === sc.name.toLowerCase())
                ).map((sc) => (
                  <button
                    key={sc.name}
                    type="button"
                    onClick={() => addCategory(sc.name, sc.dietaryType)}
                    className="px-3 py-1.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3 text-orange-400" /> {sc.name}
                  </button>
                ))}
              </div>
            </div>

            {/* Custom Category Form */}
            <div className="flex flex-wrap gap-3 items-end bg-zinc-950 border border-zinc-800 rounded-2xl p-4">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[11px] text-zinc-400 mb-1">Custom Category Name</label>
                <input
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder="e.g. Kathiyawadi Specials"
                  className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Vegetarian Classification</label>
                <select
                  value={newCatDietary}
                  onChange={(e) => setNewCatDietary(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-white"
                >
                  {VEGETARIAN_DIETARY_TAGS.map((tag) => (
                    <option key={tag.code} value={tag.code}>
                      {tag.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => addCategory(newCatName, newCatDietary)}
                className="px-4 py-2 rounded-xl bg-orange-500 text-zinc-950 font-bold text-xs flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add Category
              </button>
            </div>

            {/* Category List with Edit, Delete, Reorder */}
            <div className="space-y-2">
              {categories.map((cat, idx) => (
                <div
                  key={cat.id}
                  className="p-3.5 rounded-2xl bg-zinc-950 border border-zinc-800 flex flex-wrap items-center justify-between gap-3"
                >
                  {editingCatId === cat.id ? (
                    <div className="flex flex-wrap items-center gap-2 flex-1">
                      <input
                        value={editingCatName}
                        onChange={(e) => setEditingCatName(e.target.value)}
                        className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-white"
                      />
                      <select
                        value={editingCatDietary}
                        onChange={(e) => setEditingCatDietary(e.target.value)}
                        className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-white"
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
                          await apiFetch(`/api/owner/categories/${cat.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ name: editingCatName, dietaryType: editingCatDietary }),
                          });
                          setEditingCatId(null);
                          await refreshCategories();
                          notify('Category updated');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-xs text-zinc-500 w-5">{idx + 1}.</span>
                      <div>
                        <div className="text-sm font-bold text-white">{cat.name}</div>
                        <div className="text-[11px] text-emerald-400">
                          {cat.dietary_type === 'BOTH' || cat.dietary_type === 'VEG' ? 'VEGETARIAN' : cat.dietary_type || 'VEGETARIAN'}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveCategory(idx, -1)}
                      className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 disabled:opacity-30"
                      title="Move Up"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === categories.length - 1}
                      onClick={() => moveCategory(idx, 1)}
                      className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 disabled:opacity-30"
                      title="Move Down"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCatId(cat.id);
                        setEditingCatName(cat.name);
                        setEditingCatDietary(cat.dietary_type === 'BOTH' || cat.dietary_type === 'NON_VEG' ? 'VEGETARIAN' : cat.dietary_type || 'VEGETARIAN');
                      }}
                      className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white"
                      title="Edit Category"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/owner/categories/${cat.id}`, { method: 'DELETE' });
                        await refreshCategories();
                        notify('Category removed');
                      }}
                      className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-500 hover:text-rose-400"
                      title="Delete Category"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* STEP 8: STAFF SETUP */}
        {step === 8 && (
          <section className="space-y-4">
            <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6">
              <h2 className="text-xl font-bold text-white">Step 8: Staff &amp; Department Setup</h2>
              <p className="text-xs text-zinc-400 mt-1">
                Add your Managers, Cashiers, Waiters, Kitchen Staff, or custom departments and send invitations.
              </p>
            </div>
            <StaffManagementPanel
              staff={staff}
              sections={sections}
              invitations={invitations}
              onRefresh={refreshStaff}
              onNotify={notify}
            />
          </section>
        )}

        {/* Wizard Navigation Footer */}
        <div className="flex items-center justify-between pt-4 border-t border-zinc-800">
          <button
            type="button"
            disabled={step === 1}
            onClick={handleBack}
            className="px-5 py-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 border border-zinc-800 text-xs font-semibold text-white flex items-center gap-2"
          >
            <ArrowLeft className="w-4 h-4" /> Previous Step
          </button>

          <div className="flex items-center gap-3">
            {step < 8 ? (
              <button
                type="button"
                disabled={saving}
                onClick={handleNext}
                className="px-6 py-3 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-xs flex items-center gap-2"
              >
                {saving ? 'Saving...' : 'Save & Continue'} <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => saveProgress(8, true)}
                className="px-6 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-zinc-950 font-bold text-xs flex items-center gap-2"
              >
                <Sparkles className="w-4 h-4" /> {saving ? 'Finishing...' : 'Finish Setup & Open Owner Dashboard'}
              </button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

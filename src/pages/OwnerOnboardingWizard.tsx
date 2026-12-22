import { notifyMessage as setToast } from '../lib/action-feedback';
import { EdButton as GlobalButton } from '../components/ui/Primitives';
import { confirmAction } from '../components/ui/ConfirmAction';
import { useDashboardActions } from '../lib/use-dashboard-actions';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  CreditCard,
  Edit2,
  Globe,
  Image as ImageIcon,
  LogOut,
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
import { BrandLogo } from '../components/ui/BrandLogo';
import { EdBadge, EdButton, EdCard, EdSkeleton } from '../components/ui/Primitives';
import { apiFetch, uploadManagedImage } from '../lib/api';
import { RESTAURANT_TYPE_OPTIONS, VEGETARIAN_CUISINES, VEGETARIAN_DIETARY_TAGS, isVegetarianOnlyRestaurant } from '../lib/vegetarian';

interface OwnerOnboardingWizardProps {
  user: { name: string; email: string; role: string };
  onComplete: () => void;
  onLogout: () => void;
}

const STEPS = [
  { id: 1, title: 'Restaurant Info', icon: Store },
  { id: 2, title: 'Restaurant Type', icon: Utensils },
  { id: 3, title: 'Tax & Billing', icon: Receipt },
  { id: 4, title: 'Menu & Theme', icon: Palette },
  { id: 5, title: 'Payments & Wi-Fi', icon: CreditCard },
  { id: 6, title: 'Languages', icon: Globe },
  { id: 7, title: 'Categories', icon: Tag },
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

const inputCls =
  'w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E7EB] text-sm text-[#202124] placeholder:text-[#8A8D98] focus:outline-none focus:border-[#FC8019] focus:ring-2 focus:ring-[#FC8019]/15';

export function OwnerOnboardingWizard({ user, onComplete, onLogout }: OwnerOnboardingWizardProps) {
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const { guard, actionFailure } = useDashboardActions();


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
    primaryColor: '#FC8019',
    secondaryColor: '#C45100',
    themeMode: 'light',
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
          restaurantType: r.restaurant_type || 'PURE_VEG',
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
          primaryColor: r.primary_color || '#FC8019',
          secondaryColor: r.secondary_color || '#C45100',
          themeMode: r.theme_mode || 'light',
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
    if ((step === 2 || markComplete) && isVegetarianOnlyRestaurant(form.restaurantType) && !form.vegetarianConfirmed) {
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
    if (step === 2 && isVegetarianOnlyRestaurant(form.restaurantType) && !form.vegetarianConfirmed) {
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
      <div className="min-h-screen bg-[#F7F8FA] p-6 max-w-4xl mx-auto space-y-4">
        <EdSkeleton className="h-16" />
        <EdSkeleton className="h-96" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F8FA] text-[#202124] pb-16">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-[#E5E7EB] bg-white/95 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo
              size="sm"
              subtitle={`${form.name || 'Restaurant Setup'} · Step ${step} of ${STEPS.length} (${user.name})`}
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <EdButton variant="outline" size="sm" onClick={guard(() => saveProgress(step, true))}>
              Skip to Dashboard
            </EdButton>
            <GlobalButton unstyled
              type="button"
              onClick={onLogout}
              className="p-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-[#D92D20] hover:bg-[#FEF2F2]"
              title="Sign Out"
              aria-label="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </GlobalButton>
          </div>
        </div>

        {/* Step Progress Indicator */}
        <div className="border-t border-[#E5E7EB] bg-[#FFF9F3]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex items-center gap-2 overflow-x-auto no-scrollbar">
            {STEPS.map((s) => {
              const Icon = s.icon;
              const active = step === s.id;
              const done = step > s.id;
              return (
                <GlobalButton unstyled
                  key={s.id}
                  type="button"
                  onClick={() => setStep(s.id)}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#FC8019] text-white border-[#FC8019] shadow-xs'
                      : done
                      ? 'bg-[#ECFDF5] text-[#15803D] border-[#16803C]/25'
                      : 'bg-white text-[#686B78] border-[#E5E7EB] hover:text-[#202124]'
                  }`}
                >
                  {done ? <Check className="w-3.5 h-3.5" /> : <Icon className="w-3.5 h-3.5" />}
                  <span>
                    {s.id}. {s.title}
                  </span>
                </GlobalButton>
              );
            })}
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 sm:pt-8 space-y-6">
        {actionFailure && <div role="alert" className="p-3 text-sm text-red-600">{actionFailure}</div>}
        

        {/* STEP 1: RESTAURANT INFORMATION */}
        {step === 1 && (
          <EdCard className="p-6 sm:p-8 space-y-6">
            <div>
              <EdBadge tone="orange">Step 1 of 8</EdBadge>
              <h2 className="text-xl font-extrabold text-[#202124] mt-2">Restaurant Information</h2>
              <p className="text-xs sm:text-sm text-[#686B78] mt-1">
                Configure your restaurant identity, contact details, hours, logo, and cover image.
              </p>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Restaurant Name *</label>
                <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Business Email</label>
                <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Phone Number *</label>
                <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+91 79 4008 9210" className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Opening Hours</label>
                <input value={form.openingHours} onChange={(e) => setForm({ ...form, openingHours: e.target.value })} placeholder="11:00 AM - 11:00 PM" className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Currency</label>
                <select
                  value={form.currency}
                  onChange={(e) => {
                    const c = CURRENCY_OPTIONS.find((x) => x.code === e.target.value);
                    setForm({ ...form, currency: e.target.value, currencySymbol: c?.symbol || '₹' });
                  }}
                  className={inputCls}
                >
                  {CURRENCY_OPTIONS.map((c) => (
                    <option key={c.code} value={c.code}>{c.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Restaurant Type (Quick Select)</label>
                <select value={form.restaurantType} onChange={(e) => setForm({ ...form, restaurantType: e.target.value })} className={inputCls}>
                  {RESTAURANT_TYPE_OPTIONS.map((rt) => (
                    <option key={rt.code} value={rt.code}>{rt.label}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#202124] mb-1">Restaurant Address *</label>
                <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="Street, Area, City, PIN" className={inputCls} />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#202124] mb-1">Restaurant Description / Tagline</label>
                <textarea rows={2} value={form.tagline} onChange={(e) => setForm({ ...form, tagline: e.target.value })} placeholder="Describe your cuisine, ambiance, and specialties..." className={inputCls} />
              </div>
            </div>

            {/* Logo & Cover Uploads */}
            <div className="grid sm:grid-cols-2 gap-4 pt-4 border-t border-[#E5E7EB]">
              <div className="p-4 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#202124] flex items-center gap-1.5">
                    <ImageIcon className="w-4 h-4 text-[#FC8019]" /> Restaurant Logo
                  </span>
                  <label className="px-3 py-1.5 rounded-xl bg-white border border-[#E5E7EB] text-[11px] font-bold text-[#C45100] cursor-pointer flex items-center gap-1 hover:border-[#FC8019]">
                    <Upload className="w-3 h-3" /> Upload File
                    <input type="file" accept="image/*" className="hidden" onChange={guard((e) => handleImageUpload('logoUrl', e.target.files?.[0]))} />
                  </label>
                </div>
                {form.logoUrl && (
                  <img src={form.logoUrl} alt="Logo preview" className="w-16 h-16 rounded-xl object-cover border border-[#E5E7EB] bg-white" />
                )}
                <input value={form.logoUrl} onChange={(e) => setForm({ ...form, logoUrl: e.target.value })} placeholder="Or paste logo URL..." className={inputCls} />
              </div>

              <div className="p-4 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#202124] flex items-center gap-1.5">
                    <ImageIcon className="w-4 h-4 text-[#FC8019]" /> Cover Image
                  </span>
                  <label className="px-3 py-1.5 rounded-xl bg-white border border-[#E5E7EB] text-[11px] font-bold text-[#C45100] cursor-pointer flex items-center gap-1 hover:border-[#FC8019]">
                    <Upload className="w-3 h-3" /> Upload File
                    <input type="file" accept="image/*" className="hidden" onChange={guard((e) => handleImageUpload('coverImageUrl', e.target.files?.[0]))} />
                  </label>
                </div>
                {form.coverImageUrl && (
                  <img src={form.coverImageUrl} alt="Cover preview" className="w-full h-24 rounded-xl object-cover border border-[#E5E7EB]" />
                )}
                <input value={form.coverImageUrl} onChange={(e) => setForm({ ...form, coverImageUrl: e.target.value })} placeholder="Or paste cover image URL..." className={inputCls} />
              </div>
            </div>
          </EdCard>
        )}

        {/* STEP 2: RESTAURANT TYPE & CATEGORY */}
        {step === 2 && (
          <EdCard className="p-6 sm:p-8 space-y-6">
            <div>
              <EdBadge tone="green">Step 2 of 8 · Restaurant Type</EdBadge>
              <h2 className="text-xl font-extrabold text-[#202124] mt-2">Restaurant Type &amp; Cuisine</h2>
              <p className="text-xs sm:text-sm text-[#686B78] mt-1">
                Choose the restaurant type that matches your menu. Vegetarian-only restaurants can confirm their dietary policy below.
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#202124] mb-2.5">Select Restaurant Type</label>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {RESTAURANT_TYPE_OPTIONS.map((rt) => {
                  const selected = form.restaurantType === rt.code;
                  return (
                    <GlobalButton unstyled
                      key={rt.code}
                      type="button"
                      onClick={() => setForm({ ...form, restaurantType: rt.code })}
                      className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                        selected
                          ? 'bg-[#FFF3E8] border-[#FC8019] text-[#202124]'
                          : 'bg-[#F9FAFB] border-[#E5E7EB] text-[#202124] hover:border-[#FC8019]/40'
                      }`}
                    >
                      <div className="font-bold text-sm">{rt.label}</div>
                      <div className="text-[11px] text-[#686B78] mt-1">{rt.desc}</div>
                    </GlobalButton>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-[#E5E7EB] space-y-3">
              <label className="block text-xs font-bold text-[#202124]">Primary Cuisine / Category</label>
              <div className="flex flex-wrap gap-2">
                {VEGETARIAN_CUISINES.map((cat) => (
                  <GlobalButton unstyled
                    key={cat}
                    type="button"
                    onClick={() => setForm({ ...form, foodCategory: cat })}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
                      form.foodCategory === cat
                        ? 'bg-[#FC8019] border-[#FC8019] text-white'
                        : 'bg-white border-[#E5E7EB] text-[#686B78]'
                    }`}
                  >
                    {cat}
                  </GlobalButton>
                ))}
              </div>
              <input value={form.foodCategory} onChange={(e) => setForm({ ...form, foodCategory: e.target.value })} placeholder="Or type a custom cuisine..." className={inputCls} />
            </div>

            {isVegetarianOnlyRestaurant(form.restaurantType) && <label className="flex items-start gap-3 p-4 rounded-2xl bg-[#ECFDF5] border border-[#16803C]/25 cursor-pointer">
              <input
                type="checkbox"
                checked={form.vegetarianConfirmed}
                onChange={(e) => setForm({ ...form, vegetarianConfirmed: e.target.checked })}
                className="mt-0.5 accent-[#16803C] w-4 h-4 shrink-0"
              />
              <span className="text-xs text-[#202124] leading-relaxed">
                <strong className="block text-[#15803D] mb-0.5">Mandatory Pure-Vegetarian Confirmation</strong>
                I confirm that my restaurant serves exclusively vegetarian food, including no meat, fish, seafood, or eggs.
              </span>
            </label>}
          </EdCard>
        )}

        {/* STEP 3: TAX AND BUSINESS SETTINGS */}
        {step === 3 && (
          <EdCard className="p-6 sm:p-8 space-y-6">
            <div>
              <EdBadge tone="orange">Step 3 of 8</EdBadge>
              <h2 className="text-xl font-extrabold text-[#202124] mt-2">Tax &amp; Business Settings</h2>
              <p className="text-xs sm:text-sm text-[#686B78] mt-1">
                Configure optional GST registration, tax rates, service charges, currency, and billing preferences.
              </p>
            </div>

            <label className="p-4 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <div className="text-sm font-bold text-[#202124]">GST Registered Business</div>
                <div className="text-xs text-[#686B78]">Optional — leave off if GST registration does not apply to your business.</div>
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
                className="w-5 h-5 accent-[#FC8019]"
              />
            </label>

            <div className="grid sm:grid-cols-2 gap-4">
              {form.gstRegistered && (
                <div>
                  <label className="block text-xs font-semibold text-[#202124] mb-1">GST Number (GSTIN)</label>
                  <input value={form.gstNumber} onChange={(e) => setForm({ ...form, gstNumber: e.target.value.toUpperCase() })} placeholder="24AABCS1429B1ZS" className={`${inputCls} font-mono`} />
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Tax Percentage (%)</label>
                <input type="number" min={0} max={30} step={0.5} value={form.taxRate} onChange={(e) => setForm({ ...form, taxRate: Number(e.target.value) })} className={`${inputCls} font-mono`} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Service Charge (%)</label>
                <input type="number" min={0} max={25} step={0.5} value={form.serviceChargeRate} onChange={(e) => setForm({ ...form, serviceChargeRate: Number(e.target.value) })} className={`${inputCls} font-mono`} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Currency</label>
                <select
                  value={form.currency}
                  onChange={(e) => {
                    const c = CURRENCY_OPTIONS.find((x) => x.code === e.target.value);
                    setForm({ ...form, currency: e.target.value, currencySymbol: c?.symbol || '₹' });
                  }}
                  className={inputCls}
                >
                  {CURRENCY_OPTIONS.map((c) => (
                    <option key={c.code} value={c.code}>{c.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="pt-4 border-t border-[#E5E7EB] space-y-3">
              <div className="text-xs font-bold text-[#202124]">Billing Preferences</div>
              <div className="grid sm:grid-cols-2 gap-3 text-xs">
                <label className="p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between cursor-pointer">
                  <span className="font-medium text-[#202124]">Prices include tax (Tax Inclusive)</span>
                  <input type="checkbox" checked={form.taxInclusive} onChange={(e) => setForm({ ...form, taxInclusive: e.target.checked })} className="accent-[#FC8019]" />
                </label>
                <label className="p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between cursor-pointer">
                  <span className="font-medium text-[#202124]">Show itemized GST on receipts</span>
                  <input
                    type="checkbox"
                    checked={form.billingPrefs.showGstBreakdown}
                    onChange={(e) => setForm({ ...form, billingPrefs: { ...form.billingPrefs, showGstBreakdown: e.target.checked } })}
                    className="accent-[#FC8019]"
                  />
                </label>
              </div>
            </div>
          </EdCard>
        )}

        {/* STEP 4: MENU APPEARANCE AND BRANDING */}
        {step === 4 && (
          <EdCard className="p-6 sm:p-8 space-y-6">
            <div>
              <EdBadge tone="orange">Step 4 of 8</EdBadge>
              <h2 className="text-xl font-extrabold text-[#202124] mt-2">Menu Appearance &amp; Branding</h2>
              <p className="text-xs sm:text-sm text-[#686B78] mt-1">Customize your restaurant-specific theme colors and customer menu layout.</p>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="p-4 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] space-y-3">
                <label className="block text-xs font-bold text-[#202124]">Primary Brand Color</label>
                <div className="flex items-center gap-3">
                  <input type="color" value={form.primaryColor} onChange={(e) => setForm({ ...form, primaryColor: e.target.value })} className="w-12 h-10 rounded-lg bg-transparent cursor-pointer" />
                  <input value={form.primaryColor} onChange={(e) => setForm({ ...form, primaryColor: e.target.value })} className={`${inputCls} font-mono`} />
                </div>
                <div className="flex gap-2">
                  {['#FC8019', '#16803C', '#0EA5E9', '#8B5CF6', '#D92D20'].map((col) => (
                    <GlobalButton unstyled
                      key={col}
                      type="button"
                      onClick={() => setForm({ ...form, primaryColor: col })}
                      style={{ backgroundColor: col }}
                      aria-label={`Select color ${col}`}
                      className="w-7 h-7 rounded-full border-2 border-white shadow-xs cursor-pointer"
                    />
                  ))}
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] space-y-3">
                <label className="block text-xs font-bold text-[#202124]">Secondary Accent Color</label>
                <div className="flex items-center gap-3">
                  <input type="color" value={form.secondaryColor} onChange={(e) => setForm({ ...form, secondaryColor: e.target.value })} className="w-12 h-10 rounded-lg bg-transparent cursor-pointer" />
                  <input value={form.secondaryColor} onChange={(e) => setForm({ ...form, secondaryColor: e.target.value })} className={`${inputCls} font-mono`} />
                </div>
              </div>
            </div>

            <div className="grid sm:grid-cols-3 gap-4">
              {[
                { id: 'cards', label: 'Photo Cards', desc: 'Rich food cards with photos & dietary badges' },
                { id: 'grid', label: 'Compact Grid', desc: 'Higher density multi-column menu grid' },
                { id: 'list', label: 'Classic List', desc: 'Fast-scan horizontal dish rows' },
              ].map((layout) => (
                <GlobalButton unstyled
                  key={layout.id}
                  type="button"
                  onClick={() => setForm({ ...form, menuAppearance: layout.id })}
                  className={`p-4 rounded-2xl border text-left cursor-pointer ${
                    form.menuAppearance === layout.id ? 'bg-[#FFF3E8] border-[#FC8019] text-[#202124]' : 'bg-[#F9FAFB] border-[#E5E7EB] text-[#202124]'
                  }`}
                >
                  <div className="text-sm font-bold">{layout.label}</div>
                  <div className="text-[11px] text-[#686B78] mt-1">{layout.desc}</div>
                </GlobalButton>
              ))}
            </div>

            <label className="p-4 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between text-sm cursor-pointer">
              <div>
                <div className="font-bold text-[#202124]">Display Food Images on Customer Menu</div>
                <div className="text-xs text-[#686B78]">Show dish photography &amp; visual icons in the menu</div>
              </div>
              <input type="checkbox" checked={form.showFoodImages} onChange={(e) => setForm({ ...form, showFoodImages: e.target.checked })} className="w-5 h-5 accent-[#FC8019]" />
            </label>
          </EdCard>
        )}

        {/* STEP 5: PAYMENT AND OTHER SETTINGS */}
        {step === 5 && (
          <EdCard className="p-6 sm:p-8 space-y-6">
            <div>
              <EdBadge tone="orange">Step 5 of 8</EdBadge>
              <h2 className="text-xl font-extrabold text-[#202124] mt-2">Payment, Wi-Fi &amp; Notifications</h2>
              <p className="text-xs sm:text-sm text-[#686B78] mt-1">Configure accepted payment modes, guest Wi-Fi, and staff notification channels.</p>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#202124] mb-2">Accepted Payment Methods</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { code: 'CASH', label: 'Cash at Table / Desk' },
                  { code: 'UPI', label: 'Direct UPI' },
                  { code: 'CARD', label: 'Credit / Debit Card' },
                  { code: 'RAZORPAY', label: 'Razorpay Online' },
                ].map((pm) => {
                  const enabled = form.paymentMethods.includes(pm.code);
                  return (
                    <GlobalButton unstyled
                      key={pm.code}
                      type="button"
                      onClick={() =>
                        setForm((p) => ({
                          ...p,
                          paymentMethods: enabled ? p.paymentMethods.filter((x) => x !== pm.code) : [...p.paymentMethods, pm.code],
                        }))
                      }
                      className={`p-3.5 rounded-2xl border text-left text-xs font-bold cursor-pointer ${
                        enabled ? 'bg-[#FFF3E8] border-[#FC8019] text-[#C45100]' : 'bg-[#F9FAFB] border-[#E5E7EB] text-[#686B78]'
                      }`}
                    >
                      {pm.label}
                    </GlobalButton>
                  );
                })}
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Merchant UPI ID (Optional)</label>
                <input value={form.upiId} onChange={(e) => setForm({ ...form, upiId: e.target.value })} placeholder="restaurant@okicici" className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Razorpay Key ID (Optional)</label>
                <input value={form.razorpayKeyId} onChange={(e) => setForm({ ...form, razorpayKeyId: e.target.value })} placeholder="rzp_test_..." className={`${inputCls} font-mono`} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Guest Wi-Fi Network Name (SSID)</label>
                <input value={form.wifiSsid} onChange={(e) => setForm({ ...form, wifiSsid: e.target.value })} placeholder="MyRestaurant_5G" className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Guest Wi-Fi Password</label>
                <input value={form.wifiPassword} onChange={(e) => setForm({ ...form, wifiPassword: e.target.value })} placeholder="Guest password" className={inputCls} />
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-3 text-xs">
              <label className="p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between cursor-pointer">
                <span className="font-medium text-[#202124]">Show Wi-Fi Password to Guests on QR Menu</span>
                <input type="checkbox" checked={form.wifiVisible} onChange={(e) => setForm({ ...form, wifiVisible: e.target.checked })} className="accent-[#FC8019]" />
              </label>
              <label className="p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between cursor-pointer">
                <span className="font-medium text-[#202124]">In-App Real-Time Order Alerts</span>
                <input
                  type="checkbox"
                  checked={form.notificationPrefs.inApp}
                  onChange={(e) => setForm({ ...form, notificationPrefs: { ...form.notificationPrefs, inApp: e.target.checked } })}
                  className="accent-[#FC8019]"
                />
              </label>
            </div>
          </EdCard>
        )}

        {/* STEP 6: CUSTOMER LANGUAGES */}
        {step === 6 && (
          <EdCard className="p-6 sm:p-8 space-y-6">
            <div>
              <EdBadge tone="orange">Step 6 of 8</EdBadge>
              <h2 className="text-xl font-extrabold text-[#202124] mt-2">Customer Menu Languages</h2>
              <p className="text-xs sm:text-sm text-[#686B78] mt-1">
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
                  <GlobalButton unstyled
                    key={l.code}
                    type="button"
                    onClick={() => {
                      if (enabled && form.enabledLanguages.length === 1) return;
                      setForm((p) => ({
                        ...p,
                        enabledLanguages: enabled ? p.enabledLanguages.filter((x) => x !== l.code) : [...p.enabledLanguages, l.code],
                      }));
                    }}
                    className={`p-5 rounded-2xl border text-left space-y-2 transition-colors cursor-pointer ${
                      enabled ? 'bg-[#FFF3E8] border-[#FC8019] text-[#202124]' : 'bg-[#F9FAFB] border-[#E5E7EB] text-[#686B78]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-base font-bold text-[#202124]">{l.native}</span>
                      {enabled && <CheckCircle2 className="w-4 h-4 text-[#FC8019]" />}
                    </div>
                    <div className="text-xs text-[#686B78]">{l.name}</div>
                    <div className="text-[11px] text-[#202124] pt-1">{l.sample}</div>
                  </GlobalButton>
                );
              })}
            </div>
          </EdCard>
        )}

        {/* STEP 7: FOOD CATEGORIES */}
        {step === 7 && (
          <EdCard className="p-6 sm:p-8 space-y-6">
            <div>
              <EdBadge tone="orange">Step 7 of 8</EdBadge>
              <h2 className="text-xl font-extrabold text-[#202124] mt-2">Food Categories</h2>
              <p className="text-xs sm:text-sm text-[#686B78] mt-1">
                Create, edit, delete, and reorder your menu categories.
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-[#686B78]">Quick-add suggested categories:</div>
              <div className="flex flex-wrap gap-2">
                {SUGGESTED_FOOD_CATEGORIES.filter(
                  (sc) => !categories.some((c) => c.name.toLowerCase() === sc.name.toLowerCase())
                ).map((sc) => (
                  <GlobalButton unstyled
                    key={sc.name}
                    type="button"
                    onClick={guard(() => addCategory(sc.name, sc.dietaryType))}
                    className="px-3 py-1.5 rounded-xl bg-[#F9FAFB] hover:bg-[#FFF3E8] border border-[#E5E7EB] text-xs font-semibold text-[#202124] flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3 text-[#FC8019]" /> {sc.name}
                  </GlobalButton>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-3 items-end bg-[#F9FAFB] border border-[#E5E7EB] rounded-2xl p-4">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-xs font-semibold text-[#202124] mb-1">Custom Category Name</label>
                <input value={newCatName} onChange={(e) => setNewCatName(e.target.value)} placeholder="e.g. Kathiyawadi Specials" className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Dietary Classification</label>
                <select value={newCatDietary} onChange={(e) => setNewCatDietary(e.target.value)} className={inputCls}>
                  {VEGETARIAN_DIETARY_TAGS.map((tag) => (
                    <option key={tag.code} value={tag.code}>{tag.label}</option>
                  ))}
                </select>
              </div>
              <EdButton type="button" onClick={guard(() => addCategory(newCatName, newCatDietary))}>
                <Plus className="w-3.5 h-3.5" /> Add Category
              </EdButton>
            </div>

            <div className="space-y-2">
              {categories.map((cat, idx) => (
                <div key={cat.id} className="p-3.5 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] flex flex-wrap items-center justify-between gap-3">
                  {editingCatId === cat.id ? (
                    <div className="flex flex-wrap items-center gap-2 flex-1">
                      <input value={editingCatName} onChange={(e) => setEditingCatName(e.target.value)} className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs text-[#202124]" />
                      <select value={editingCatDietary} onChange={(e) => setEditingCatDietary(e.target.value)} className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs text-[#202124]">
                        {VEGETARIAN_DIETARY_TAGS.map((tag) => (
                          <option key={tag.code} value={tag.code}>{tag.label}</option>
                        ))}
                      </select>
                      <EdButton
                        size="sm"
                        variant="success"
                        onClick={guard(async () => {
                          await apiFetch(`/api/owner/categories/${cat.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ name: editingCatName, dietaryType: editingCatDietary }),
                          });
                          setEditingCatId(null);
                          await refreshCategories();
                          notify('Category updated');
                        })}
                      >
                        Save
                      </EdButton>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-xs text-[#686B78] w-5">{idx + 1}.</span>
                      <div>
                        <div className="text-sm font-bold text-[#202124]">{cat.name}</div>
                        <div className="text-[11px] font-semibold text-[#15803D]">
                          {cat.dietary_type === 'BOTH' || cat.dietary_type === 'VEG' ? 'VEGETARIAN' : cat.dietary_type || 'VEGETARIAN'}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <GlobalButton unstyled type="button" disabled={idx === 0} onClick={guard(() => moveCategory(idx, -1))} className="p-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[#686B78] disabled:opacity-30" title="Move Up">
                      <ArrowUp className="w-3.5 h-3.5" />
                    </GlobalButton>
                    <GlobalButton unstyled type="button" disabled={idx === categories.length - 1} onClick={guard(() => moveCategory(idx, 1))} className="p-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[#686B78] disabled:opacity-30" title="Move Down">
                      <ArrowDown className="w-3.5 h-3.5" />
                    </GlobalButton>
                    <GlobalButton unstyled
                      type="button"
                      onClick={() => {
                        setEditingCatId(cat.id);
                        setEditingCatName(cat.name);
                        setEditingCatDietary(cat.dietary_type === 'BOTH' || cat.dietary_type === 'NON_VEG' ? 'VEGETARIAN' : cat.dietary_type || 'VEGETARIAN');
                      }}
                      className="p-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[#686B78] hover:text-[#202124]"
                      title="Edit Category"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </GlobalButton>
                    <GlobalButton unstyled
                      type="button"
                      onClick={guard(async () => {
                        if (!await confirmAction({ title: 'Delete category?', description: 'Review the category and its menu items before deleting.', confirmLabel: 'Delete' })) return;
                        await apiFetch(`/api/owner/categories/${cat.id}`, { method: 'DELETE' });
                        await refreshCategories();
                        notify('Category removed');
                      })}
                      className="p-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[#686B78] hover:text-[#D92D20]"
                      title="Delete Category"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </GlobalButton>
                  </div>
                </div>
              ))}
            </div>
          </EdCard>
        )}

        {/* STEP 8: STAFF SETUP */}
        {step === 8 && (
          <section className="space-y-4">
            <EdCard className="p-6">
              <EdBadge tone="orange">Step 8 of 8</EdBadge>
              <h2 className="text-xl font-extrabold text-[#202124] mt-2">Staff &amp; Department Setup</h2>
              <p className="text-xs sm:text-sm text-[#686B78] mt-1">
                Add your Managers, Cashiers, Waiters, Kitchen Staff, or custom departments and send invitations.
              </p>
            </EdCard>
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
        <div className="flex items-center justify-between pt-4 border-t border-[#E5E7EB]">
          <EdButton variant="outline" disabled={step === 1} onClick={handleBack}>
            <ArrowLeft className="w-4 h-4" /> Previous Step
          </EdButton>

          {step < 8 ? (
            <EdButton disabled={saving} onClick={guard(handleNext)}>
              {saving ? 'Saving...' : 'Save & Continue'} <ArrowRight className="w-4 h-4" />
            </EdButton>
          ) : (
            <EdButton variant="success" disabled={saving} onClick={guard(() => saveProgress(8, true))}>
              <Sparkles className="w-4 h-4" /> {saving ? 'Finishing...' : 'Finish Setup & Open Owner Dashboard'}
            </EdButton>
          )}
        </div>
      </main>
    </div>
  );
}

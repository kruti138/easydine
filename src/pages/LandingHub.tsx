import {
  ArrowRight,
  Building2,
  Camera,
  CheckCircle2,
  ChefHat,
  Clock,
  Flame,
  Gamepad2,
  HandPlatter,
  Leaf,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Menu,
  Phone,
  QrCode,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Store,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { DishVisual } from '../components/DishVisual';
import type { UserPreferences } from '../components/PersonalSettingsModal';
import { QrScannerModal } from '../components/QrScannerModal';
import { apiFetch } from '../lib/api';
import {
  VEGETARIAN_CUISINES,
  VEGETARIAN_RESTAURANT_TYPES,
  extractItemDietaryTags,
  formatDietaryTagLabel,
  formatRestaurantTypeLabel,
} from '../lib/vegetarian';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: 'SUPER_ADMIN' | 'OWNER' | 'MANAGER' | 'WAITER' | 'CASHIER' | 'KITCHEN_STAFF';
  restaurantId: string | null;
  kitchenStationId?: string | null;
  preferences?: UserPreferences;
}

interface PublicRestaurant {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  logo_url?: string;
  cover_image_url?: string;
  rating: number;
  opening_hours?: string;
  currency_symbol?: string;
  address?: string;
  restaurant_type?: string;
  food_category?: string;
  veg_item_count?: number;
  first_table?: string;
}

interface LandingHubProps {
  authUser: AuthUser | null;
  initialAuthMode?: 'LOGIN' | 'REGISTER' | null;
  onAuthSuccess: (payload: { token: string; user: AuthUser; restaurant: any }, redirectTo?: string) => void;
  onLogout: () => void;
  onNavigate: (path: string) => void;
}

export function roleDefaultPath(role: AuthUser['role'], restaurant?: any): string {
  switch (role) {
    case 'SUPER_ADMIN':
      return '/admin';
    case 'KITCHEN_STAFF':
      return '/kitchen';
    case 'WAITER':
      return '/waiter';
    case 'CASHIER':
      return '/cashier';
    case 'MANAGER':
      return '/manager';
    case 'OWNER':
    default:
      if (restaurant && Number(restaurant.onboarding_completed) === 0) {
        return '/onboarding';
      }
      return '/dashboard';
  }
}

export function LandingHub({
  authUser,
  initialAuthMode = null,
  onAuthSuccess,
  onLogout,
  onNavigate,
}: LandingHubProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [authModal, setAuthModal] = useState<'LOGIN' | 'REGISTER' | null>(initialAuthMode);
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);

  // Public Pure Veg Restaurants Directory
  const [restaurants, setRestaurants] = useState<PublicRestaurant[]>([]);
  const [loadingRestaurants, setLoadingRestaurants] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [cuisineFilter, setCuisineFilter] = useState('ALL');

  // Read-only Menu Preview Modal
  const [menuPreviewModal, setMenuPreviewModal] = useState<{
    restaurant: any;
    categories: any[];
    menuItems: any[];
    tablesList: Array<{ table_number: string; label: string; capacity: number; status: string }>;
  } | null>(null);
  const [menuPreviewLoading, setMenuPreviewLoading] = useState(false);

  // Table Verification Modal (for manual Dine-In ordering via Table # + 4-digit Table PIN)
  const [verifyModalRest, setVerifyModalRest] = useState<PublicRestaurant | null>(null);
  const [verifyTables, setVerifyTables] = useState<Array<{ table_number: string; label: string }>>([]);
  const [verifyTableNum, setVerifyTableNum] = useState('');
  const [verifyPin, setVerifyPin] = useState('');
  const [verifyError, setVerifyError] = useState('');
  const [verifyingTable, setVerifyingTable] = useState(false);

  // Auth states
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [mfaFlow, setMfaFlow] = useState<{ challengeToken: string; setup: boolean; secret?: string } | null>(null);
  const [mfaQrCode, setMfaQrCode] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaError, setMfaError] = useState('');
  const [mfaResult, setMfaResult] = useState<any>(null);
  const [passwordRecoveryMode, setPasswordRecoveryMode] = useState<'request' | 'reset' | null>(null);
  const [passwordRecoveryToken, setPasswordRecoveryToken] = useState('');
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [recoveryPasswordConfirm, setRecoveryPasswordConfirm] = useState('');
  const [recoveryError, setRecoveryError] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [recoveryLoading, setRecoveryLoading] = useState(false);

  const [regForm, setRegForm] = useState({
    restaurantName: '',
    slug: '',
    ownerName: '',
    email: '',
    password: '',
    phone: '',
    planCode: 'PROFESSIONAL' as 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE',
    restaurantType: 'PURE_VEG',
    foodCategory: 'Multi-Cuisine',
    vegetarianConfirmed: false,
  });
  const [regLoading, setRegLoading] = useState(false);
  const [regError, setRegError] = useState('');
  const [regNotice, setRegNotice] = useState('');

  const beginMfaSetup = async (challengeToken: string) => {
    const setup = await apiFetch<{ secret: string; otpauthUri: string }>('/api/auth/mfa/setup', {
      method: 'POST',
      body: JSON.stringify({ challengeToken }),
    });
    const qrCode = await QRCode.toDataURL(setup.otpauthUri, { width: 240, margin: 2 });
    setMfaFlow({ challengeToken, setup: true, secret: setup.secret });
    setMfaQrCode(qrCode);
    setMfaCode('');
    setMfaError('');
    setAuthModal('LOGIN');
  };

  useEffect(() => {
    const currentUrl = new URL(window.location.href);
    if (currentUrl.pathname === '/reset-password') {
      const token = currentUrl.searchParams.get('token') || '';
      window.history.replaceState({}, '', '/');
      setAuthModal('LOGIN');
      setPasswordRecoveryToken(token);
      setPasswordRecoveryMode(token ? 'reset' : 'request');
      if (!token) setRecoveryError('Password reset link is invalid or expired.');
      return;
    }
    if (currentUrl.pathname !== '/verify-email') return;
    const token = currentUrl.searchParams.get('token');
    if (!token) {
      setAuthModal('LOGIN');
      setLoginError('Email verification link is invalid or expired.');
      return;
    }
    window.history.replaceState({}, '', '/');
    apiFetch<any>('/api/auth/email/verify', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }).then(async (result) => {
      if (result.mfaSetupRequired) {
        await beginMfaSetup(result.challengeToken);
        return;
      }
      if (result.token && result.user) {
        onAuthSuccess(result, roleDefaultPath(result.user.role, result.restaurant));
      }
    }).catch((error: unknown) => {
      setAuthModal('LOGIN');
      setLoginError(error instanceof Error ? error.message : 'Email verification failed.');
    });
  }, []);

  const [contactForm, setContactForm] = useState({ name: '', email: '', restaurant: '', message: '' });
  const [contactSent, setContactSent] = useState(false);

  useEffect(() => {
    if (initialAuthMode) setAuthModal(initialAuthMode);
  }, [initialAuthMode]);

  useEffect(() => {
    let active = true;
    setLoadingRestaurants(true);
    apiFetch<{ restaurants: PublicRestaurant[] }>('/api/public/restaurants')
      .then((res) => {
        if (!active) return;
        setRestaurants(res.restaurants || []);
      })
      .catch(() => {
        if (!active) return;
        setRestaurants([]);
      })
      .finally(() => {
        if (active) setLoadingRestaurants(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const filteredRestaurants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return restaurants.filter((r) => {
      const rType = String(r.restaurant_type || 'PURE_VEG').toUpperCase();
      if (typeFilter !== 'ALL' && rType !== typeFilter) return false;
      if (cuisineFilter !== 'ALL' && !String(r.food_category || '').toLowerCase().includes(cuisineFilter.toLowerCase())) {
        return false;
      }
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        String(r.food_category || '').toLowerCase().includes(q) ||
        String(r.address || '').toLowerCase().includes(q) ||
        String(r.tagline || '').toLowerCase().includes(q) ||
        formatRestaurantTypeLabel(rType).toLowerCase().includes(q)
      );
    });
  }, [restaurants, searchQuery, typeFilter, cuisineFilter]);

  const openMenuPreview = async (rest: PublicRestaurant) => {
    setMenuPreviewLoading(true);
    try {
      const data = await apiFetch<any>(`/api/public/r/${encodeURIComponent(rest.slug)}/menu`);
      setMenuPreviewModal(data);
    } finally {
      setMenuPreviewLoading(false);
    }
  };

  const openDineInVerifyModal = async (rest: PublicRestaurant) => {
    setVerifyModalRest(rest);
    setVerifyTableNum(rest.first_table || 'T01');
    setVerifyPin('');
    setVerifyError('');
    try {
      const data = await apiFetch<any>(`/api/public/r/${encodeURIComponent(rest.slug)}/menu`);
      const tbls = data.tablesList || [];
      setVerifyTables(tbls);
      if (tbls[0]?.table_number) {
        setVerifyTableNum(tbls[0].table_number);
      }
    } catch {
      setVerifyTables([]);
    }
  };

  const handleVerifyTableSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!verifyModalRest) return;
    setVerifyError('');
    setVerifyingTable(true);
    try {
      const res = await apiFetch<{ redirectUrl: string }>(
        `/api/public/r/${encodeURIComponent(verifyModalRest.slug)}/verify-table`,
        {
          method: 'POST',
          body: JSON.stringify({
            tableNumber: verifyTableNum.trim(),
            diningPin: verifyPin.trim(),
          }),
        }
      );
      setVerifyModalRest(null);
      onNavigate(res.redirectUrl);
    } catch (err: any) {
      setVerifyError(err.message || 'Invalid table number or PIN');
    } finally {
      setVerifyingTable(false);
    }
  };

  const performLogin = async (e: FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoginLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser; restaurant: any }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      if ((res as any).mfaRequired) {
        setMfaFlow({ challengeToken: (res as any).challengeToken, setup: false });
        setMfaCode('');
        setMfaError('');
        return;
      }
      if ((res as any).mfaSetupRequired) {
        await beginMfaSetup((res as any).challengeToken);
        return;
      }
      setAuthModal(null);
      onAuthSuccess(res, roleDefaultPath(res.user.role, res.restaurant));
    } catch (err: any) {
      setLoginError(err.message || 'Invalid email or password');
    } finally {
      setLoginLoading(false);
    }
  };

  const handlePasswordRecovery = async (e: FormEvent) => {
    e.preventDefault();
    setRecoveryError('');
    setRecoveryNotice('');
    setRecoveryLoading(true);
    try {
      if (passwordRecoveryMode === 'request') {
        await apiFetch('/api/auth/password/forgot', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        setRecoveryNotice('If the account exists, password recovery instructions will be sent.');
      } else if (passwordRecoveryMode === 'reset') {
        if (recoveryPassword !== recoveryPasswordConfirm) {
          setRecoveryError('Passwords do not match.');
          return;
        }
        await apiFetch('/api/auth/password/reset', {
          method: 'POST',
          body: JSON.stringify({ token: passwordRecoveryToken, password: recoveryPassword }),
        });
        setPasswordRecoveryMode(null);
        setPassword('');
        setRecoveryPassword('');
        setRecoveryPasswordConfirm('');
        setRecoveryNotice('Password updated. Sign in with your new password.');
      }
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : 'Password recovery could not be completed.');
    } finally {
      setRecoveryLoading(false);
    }
  };

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    setRegError('');
    if (!regForm.vegetarianConfirmed) {
      setRegError('You must confirm that your restaurant serves exclusively vegetarian food.');
      return;
    }
    setRegLoading(true);
    try {
      const res = await apiFetch<{ verificationRequired: boolean }>('/api/auth/register-restaurant', {
        method: 'POST',
        body: JSON.stringify(regForm),
      });
      if (res.verificationRequired) {
        setRegNotice('Registration received. Check your email for a verification link before signing in.');
      }
    } catch (err: any) {
      setRegError(err.message || 'Could not register restaurant');
    } finally {
      setRegLoading(false);
    }
  };

  const submitMfa = async (e: FormEvent) => {
    e.preventDefault();
    if (!mfaFlow) return;
    setMfaError('');
    try {
      const result = await apiFetch<any>(
        mfaFlow.setup ? '/api/auth/mfa/confirm' : '/api/auth/mfa/verify',
        {
          method: 'POST',
          body: JSON.stringify({ challengeToken: mfaFlow.challengeToken, code: mfaCode.trim() }),
        }
      );
      if (mfaFlow.setup) {
        setMfaResult(result);
        setMfaFlow(null);
        setMfaQrCode(null);
        return;
      }
      setMfaFlow(null);
      setAuthModal(null);
      onAuthSuccess(result, roleDefaultPath(result.user.role, result.restaurant));
    } catch (error) {
      setMfaError(error instanceof Error ? error.message : 'MFA verification failed.');
    }
  };

  const continueAfterMfaSetup = () => {
    if (!mfaResult) return;
    const result = mfaResult;
    setMfaResult(null);
    setAuthModal(null);
    onAuthSuccess(result, roleDefaultPath(result.user.role, result.restaurant));
  };

  const handleInviteSubmit = (e: FormEvent) => {
    e.preventDefault();
    const raw = inviteCodeInput.trim();
    if (!raw) return;
    const match = raw.match(/\/invite\/([A-Za-z0-9_-]+)/);
    const token = match ? match[1] : raw;
    setAuthModal(null);
    onNavigate(`/invite/${encodeURIComponent(token)}`);
  };

  const scrollToExplore = () => {
    const el = document.getElementById('explore');
    el?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 selection:bg-orange-500/30">
      {/* Header Navigation */}
      <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-[#09090b]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <a href="#home" className="flex items-center gap-3 shrink-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center text-zinc-950 shadow-lg shadow-orange-500/20">
              <Flame className="w-5 h-5" />
            </div>
            <div>
              <div className="font-bold text-white tracking-tight leading-none text-base flex items-center gap-1.5">
                RestaurantOS
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[10px] font-semibold">
                  Pure Veg
                </span>
              </div>
              <div className="text-[11px] text-zinc-400 mt-0.5">by Nirvaan Tech</div>
            </div>
          </a>

          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-zinc-400">
            <a href="#home" className="hover:text-white transition-colors">Home</a>
            <a href="#explore" className="hover:text-white transition-colors">Explore Restaurants</a>
            <a href="#how-it-works" className="hover:text-white transition-colors">How It Works</a>
          </nav>

          <div className="flex items-center gap-2.5">
            {authUser ? (
              <>
                <button
                  onClick={() => onNavigate(roleDefaultPath(authUser.role))}
                  className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs sm:text-sm font-semibold flex items-center gap-1.5 transition-colors"
                >
                  Open Workspace <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  onClick={onLogout}
                  className="p-2 rounded-xl bg-zinc-900 border border-zinc-800 text-rose-400 hover:border-rose-500/40"
                  title="Sign Out"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => {
                    setLoginError('');
                    setAuthModal('LOGIN');
                  }}
                  className="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold text-zinc-200 hover:text-white hover:bg-zinc-900 transition-colors"
                >
                  Restaurant Login
                </button>
                <button
                  onClick={() => {
                    setRegError('');
                    setAuthModal('REGISTER');
                  }}
                  className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs sm:text-sm font-semibold flex items-center gap-1.5 shadow-lg shadow-orange-500/20 transition-colors"
                >
                  Register Your Restaurant <ArrowRight className="w-4 h-4" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="lg:hidden p-2 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300"
              aria-label="Toggle Menu"
            >
              {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-t border-zinc-800 bg-zinc-950 px-6 py-4 space-y-3 text-sm">
            <div className="flex flex-col gap-2.5 text-zinc-300">
              <a href="#home" onClick={() => setMobileMenuOpen(false)}>Home</a>
              <a href="#explore" onClick={() => setMobileMenuOpen(false)}>Explore Restaurants</a>
              <a href="#how-it-works" onClick={() => setMobileMenuOpen(false)}>How It Works</a>
              <a href="#owners" onClick={() => setMobileMenuOpen(false)}>For Restaurant Owners</a>
            </div>
          </div>
        )}
      </header>

      <main>
        {/* Hero Section — Pure Vegetarian In-Restaurant Dine-In Discovery */}
        <section id="home" className="relative overflow-hidden border-b border-zinc-900">
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(249,115,22,0.16),_transparent_60%)] pointer-events-none" />
          <div className="max-w-4xl mx-auto px-4 sm:px-6 py-16 sm:py-24 text-center space-y-6 relative">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
              <Leaf className="w-3.5 h-3.5" /> Exclusively Vegetarian · In-Restaurant Dine-In Platform
            </div>

            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-white leading-[1.08]">
              Your table. Your menu.{' '}
              <span className="bg-gradient-to-r from-orange-400 to-amber-300 bg-clip-text text-transparent">
                Your experience.
              </span>
            </h1>

            <p className="text-base sm:text-lg text-zinc-300 max-w-2xl mx-auto leading-relaxed">
              Discover verified 100% pure-vegetarian restaurants, browse Vegetarian, Jain, Vegan &amp; Swaminarayan menus,
              scan your dining table QR code to order, and play Wait &amp; Play games while food is prepared fresh.
            </p>

            {/* Primary CTA: Scan Table QR Code */}
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="px-7 py-4 rounded-2xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-extrabold text-sm sm:text-base flex items-center gap-2.5 shadow-xl shadow-orange-500/25 transition-colors"
              >
                <Camera className="w-5 h-5" /> Scan Table QR Code
              </button>
              <button
                type="button"
                onClick={scrollToExplore}
                className="px-6 py-4 rounded-2xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-white font-semibold text-sm transition-colors"
              >
                Browse Pure Veg Restaurants
              </button>
            </div>

            {/* Secondary Search Box: "Or find your restaurant manually" */}
            <div className="max-w-xl mx-auto pt-2 space-y-2">
              <div className="text-xs font-medium text-zinc-400">Or find your restaurant manually</div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  scrollToExplore();
                }}
                className="relative flex items-center"
              >
                <Search className="w-4 h-4 text-zinc-400 absolute left-4 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search vegetarian restaurants by name, cuisine, or city..."
                  className="w-full pl-11 pr-28 py-3.5 rounded-full bg-zinc-900 border border-zinc-800 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500 shadow-lg"
                />
                <button
                  type="submit"
                  className="absolute right-1.5 px-4 py-2 rounded-full bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold transition-colors"
                >
                  Search
                </button>
              </form>
            </div>
          </div>
        </section>

        {/* Explore Pure Veg Restaurants Section */}
        <section id="explore" className="max-w-7xl mx-auto px-4 sm:px-6 py-16 space-y-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-1.5 text-xs uppercase tracking-[0.18em] text-emerald-400 font-semibold">
                <Leaf className="w-3.5 h-3.5" /> 100% Verified Vegetarian Directory
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
                Explore Pure Veg Restaurants
              </h2>
              <p className="text-sm text-zinc-400">
                Preview live dine-in menus anytime or unlock table ordering using your table QR code or Dining PIN.
              </p>
            </div>

            {/* Filter dropdowns for Type & Cuisine */}
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                aria-label="Filter by vegetarian restaurant type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-white"
              >
                <option value="ALL">All Veg Types</option>
                {VEGETARIAN_RESTAURANT_TYPES.map((rt) => (
                  <option key={rt.code} value={rt.code}>
                    {rt.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by cuisine"
                value={cuisineFilter}
                onChange={(e) => setCuisineFilter(e.target.value)}
                className="px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-white"
              >
                <option value="ALL">All Cuisines</option>
                {VEGETARIAN_CUISINES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              {(searchQuery || typeFilter !== 'ALL' || cuisineFilter !== 'ALL') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setTypeFilter('ALL');
                    setCuisineFilter('ALL');
                  }}
                  className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-orange-400 hover:text-orange-300"
                >
                  Clear Filters
                </button>
              )}
            </div>
          </div>

          {loadingRestaurants ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-80 rounded-2xl bg-zinc-900 border border-zinc-800 animate-pulse" />
              ))}
            </div>
          ) : filteredRestaurants.length === 0 ? (
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-10 text-center space-y-2">
              <UtensilsCrossed className="w-8 h-8 text-zinc-500 mx-auto" />
              <h3 className="text-base font-bold text-white">No matching pure-vegetarian restaurants found</h3>
              <p className="text-xs text-zinc-400">
                Try clearing your search or filters to browse all active vegetarian restaurants.
              </p>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredRestaurants.map((rest) => (
                <div
                  key={rest.id}
                  className="bg-zinc-900 border border-zinc-800 hover:border-orange-500/40 rounded-2xl overflow-hidden flex flex-col justify-between transition-all shadow-lg"
                >
                  <div>
                    <div className="relative h-44 bg-zinc-950">
                      <img
                        src={rest.cover_image_url || '/src/assets/images/hero_saffron_bistro_1796100277404.jpg'}
                        alt={rest.name}
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-zinc-900 via-zinc-900/20 to-transparent" />
                      <div className="absolute top-3 left-3 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/90 text-zinc-950 text-[10px] font-bold">
                        <Leaf className="w-3 h-3" /> 100% Pure Veg
                      </div>
                      <div className="absolute top-3 right-3 flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-950/85 border border-zinc-700 text-amber-400 text-xs font-bold">
                        <Star className="w-3 h-3 fill-amber-400" /> {Number(rest.rating || 4.8).toFixed(1)}
                      </div>
                    </div>

                    <div className="p-5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-lg font-bold text-white leading-snug">{rest.name}</h3>
                          <div className="text-xs text-orange-400 font-medium mt-0.5">
                            {formatRestaurantTypeLabel(rest.restaurant_type)} · {rest.food_category || 'Multi-Cuisine'}
                          </div>
                        </div>
                      </div>

                      {rest.tagline && (
                        <p className="text-xs text-zinc-400 line-clamp-2">{rest.tagline}</p>
                      )}

                      <div className="space-y-1 pt-1 text-[11px] text-zinc-400">
                        {rest.address && (
                          <div className="flex items-center gap-1.5 truncate">
                            <MapPin className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                            <span className="truncate">{rest.address}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5 text-zinc-500" />
                            {rest.opening_hours || '11:00 AM – 11:00 PM'}
                          </span>
                          <span className="text-emerald-400 font-semibold">
                            {rest.veg_item_count ?? 0} Veg Dishes
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="px-5 pb-5 pt-3 border-t border-zinc-800/80 flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => openMenuPreview(rest)}
                      disabled={menuPreviewLoading}
                      className="flex-1 py-2.5 px-3 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs font-semibold text-zinc-200 transition-colors"
                    >
                      View Menu
                    </button>
                    <button
                      type="button"
                      onClick={() => openDineInVerifyModal(rest)}
                      className="flex-1 py-2.5 px-3 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <QrCode className="w-3.5 h-3.5" /> Dine-In Order
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* How It Works — 4 Steps */}
        <section id="how-it-works" className="border-y border-zinc-900 bg-zinc-950/60">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-16 sm:py-20 space-y-12">
            <div className="text-center max-w-2xl mx-auto space-y-3">
              <div className="text-xs uppercase tracking-[0.2em] text-orange-400 font-semibold">How Dine-In Works</div>
              <h2 className="text-3xl sm:text-4xl font-bold text-white tracking-tight">
                From table scan to fresh pure-veg checkout in 4 steps
              </h2>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {[
                {
                  step: '01',
                  title: 'Scan Table QR',
                  desc: 'Scan your dining table QR with our built-in camera scanner or verify your table with its 4-digit Dining PIN.',
                },
                {
                  step: '02',
                  title: 'Browse Pure Veg & Jain Filters',
                  desc: 'Filter by Vegetarian, Jain, Vegan, Swaminarayan, or No Onion No Garlic, customize spice & add-ons, and order.',
                },
                {
                  step: '03',
                  title: 'Track & Wait & Play',
                  desc: 'Watch live kitchen status on Track Order while playing 10 interactive games on Wait & Play for table rewards.',
                },
                {
                  step: '04',
                  title: 'Serve & Settle',
                  desc: 'Waiters serve your table hot dishes on cue, and cashiers or diners settle GST bills with instant PDF receipts.',
                },
              ].map((s) => (
                <div key={s.step} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-3">
                  <div className="font-mono text-2xl font-extrabold text-orange-500/80">{s.step}</div>
                  <h3 className="text-base font-bold text-white">{s.title}</h3>
                  <p className="text-xs text-zinc-400 leading-relaxed">{s.desc}</p>
                </div>
              ))}
            </div>

            {/* Wait & Play Highlight */}
            <div className="rounded-3xl bg-gradient-to-br from-zinc-900 via-zinc-900 to-orange-950/30 border border-orange-500/30 p-8 sm:p-10 grid lg:grid-cols-12 gap-8 items-center">
              <div className="lg:col-span-7 space-y-4">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-orange-500/15 text-orange-300 text-xs font-semibold">
                  <Gamepad2 className="w-4 h-4" /> Wait &amp; Play In-Restaurant Arcade
                </div>
                <h3 className="text-2xl sm:text-3xl font-bold text-white">
                  Make every table wait unforgettable.
                </h3>
                <p className="text-sm text-zinc-300 leading-relaxed">
                  After placing a dine-in order, guests unlock <span className="text-orange-300 font-semibold">Track Order</span> and{' '}
                  <span className="text-emerald-300 font-semibold">Wait &amp; Play</span> with 10 pure-veg culinary &amp; table games —
                  Spice Quiz, Guess the Dish, Spin &amp; Win, Memory Match, Food Puzzle, Word Scramble, and live Table Challenge.
                </p>
              </div>
              <div className="lg:col-span-5 grid grid-cols-2 gap-3">
                <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 text-center space-y-1">
                  <div className="text-2xl font-bold font-mono text-emerald-400">100%</div>
                  <div className="text-xs text-zinc-400">Pure Veg Platform</div>
                </div>
                <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 text-center space-y-1">
                  <div className="text-2xl font-bold font-mono text-orange-400">10 Games</div>
                  <div className="text-xs text-zinc-400">Wait &amp; Play Arcade</div>
                </div>
                <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 text-center space-y-1">
                  <div className="text-2xl font-bold font-mono text-amber-400">Live</div>
                  <div className="text-xs text-zinc-400">Kitchen &amp; Waiter Sync</div>
                </div>
                <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 text-center space-y-1">
                  <div className="text-2xl font-bold font-mono text-sky-400">3 Langs</div>
                  <div className="text-xs text-zinc-400">EN · ગુજરાતી · हिन्दी</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* For Vegetarian Restaurant Owners + Contact */}
        <section id="owners" className="max-w-7xl mx-auto px-4 sm:px-6 py-20 grid lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-6 space-y-5">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-orange-500/10 border border-orange-500/30 text-orange-400 text-xs font-semibold">
              <Store className="w-3.5 h-3.5" /> For Vegetarian Hospitality Businesses
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-white tracking-tight">
              Own a Vegetarian Restaurant? Manage It Smarter.
            </h2>
            <p className="text-sm text-zinc-400 leading-relaxed">
              Equip your pure-veg restaurant, thali dining hall, Jain kitchen, cafe, bakery, or sweet shop with dedicated
              Owner, Manager, Kitchen Display, Waiter, and Cashier terminals — all isolated cleanly to your restaurant.
            </p>
            <ul className="space-y-2.5 text-sm text-zinc-300">
              {[
                'Guided 8-step setup wizard with custom branding & Jain/Vegan/Swaminarayan tags',
                'Role-isolated portals for Owner, Manager, Kitchen, Waiter & Cashier staff',
                'Unique Table QR codes + 4-digit Dining PIN security to prevent remote fake orders',
                'GST billing, split checks, recipe inventory deduction & PDF receipts',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setRegError('');
                  setAuthModal('REGISTER');
                }}
                className="px-6 py-3 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-sm flex items-center gap-2 transition-colors"
              >
                Register Your Restaurant <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoginError('');
                  setAuthModal('LOGIN');
                }}
                className="px-6 py-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-white font-semibold text-sm transition-colors"
              >
                Restaurant Login
              </button>
            </div>
          </div>

          <div id="contact" className="lg:col-span-6 bg-zinc-900 border border-zinc-800 rounded-3xl p-7 space-y-5">
            <div>
              <div className="text-xs uppercase tracking-wider text-orange-400 font-semibold">Contact Us</div>
              <h3 className="text-xl font-bold text-white mt-1">Partner With RestaurantOS</h3>
              <p className="text-xs text-zinc-400 mt-1">Questions about onboarding your pure-veg kitchen or multi-branch plans?</p>
            </div>

            {contactSent ? (
              <div className="p-5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-sm space-y-2">
                <div className="font-bold">Thank you for reaching out!</div>
                <p className="text-xs text-emerald-200/80">
                  Our Nirvaan Tech onboarding specialists received your inquiry and will contact you shortly.
                </p>
                <button
                  onClick={() => {
                    setContactSent(false);
                    setContactForm({ name: '', email: '', restaurant: '', message: '' });
                  }}
                  className="text-xs underline underline-offset-4 text-white"
                >
                  Send another message
                </button>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setContactSent(true);
                }}
                className="space-y-3"
              >
                <div className="grid sm:grid-cols-2 gap-3">
                  <input
                    required
                    value={contactForm.name}
                    onChange={(e) => setContactForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="Your Name"
                    className="px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                  <input
                    type="email"
                    required
                    value={contactForm.email}
                    onChange={(e) => setContactForm((p) => ({ ...p, email: e.target.value }))}
                    placeholder="Work Email"
                    className="px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                </div>
                <input
                  value={contactForm.restaurant}
                  onChange={(e) => setContactForm((p) => ({ ...p, restaurant: e.target.value }))}
                  placeholder="Pure Veg Restaurant / Hospitality Name"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />
                <textarea
                  rows={3}
                  required
                  value={contactForm.message}
                  onChange={(e) => setContactForm((p) => ({ ...p, message: e.target.value }))}
                  placeholder="Tell us about your tables, staff roles, or requirements..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />
                <button
                  type="submit"
                  className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs transition-colors"
                >
                  Send Inquiry
                </button>
              </form>
            )}

            <div className="pt-3 border-t border-zinc-800 flex flex-wrap gap-4 text-xs text-zinc-400">
              <span className="flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-orange-400" /> support@nirvaantech.com
              </span>
              <span className="flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-orange-400" /> +91 79 4008 9200
              </span>
              <span className="flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-orange-400" /> Ahmedabad, India
              </span>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-zinc-900 bg-zinc-950 py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-6 text-xs text-zinc-500">
          <div className="flex items-center gap-2.5">
            <Building2 className="w-4 h-4 text-orange-400" />
            <span>RestaurantOS · Exclusively Vegetarian Dine-In &amp; Management Platform by Nirvaan Tech</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <a href="#explore" className="hover:text-zinc-300">Explore Restaurants</a>
            <a href="#how-it-works" className="hover:text-zinc-300">How It Works</a>
            <a href="#owners" className="hover:text-zinc-300">For Owners</a>
            <a href="#contact" className="hover:text-zinc-300">Contact</a>
            <span className="flex items-center gap-1 text-emerald-400">
              <ShieldCheck className="w-3.5 h-3.5" /> 100% Pure Veg Verified
            </span>
          </div>
        </div>
      </footer>

      {/* Live QR Camera Scanner Modal */}
      <QrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(targetUrl) => {
          setScannerOpen(false);
          onNavigate(targetUrl);
        }}
        onFallbackManual={() => {
          setScannerOpen(false);
          scrollToExplore();
        }}
      />

      {/* Read-Only Menu Preview Modal */}
      {menuPreviewModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                    100% Pure Veg Menu Preview
                  </span>
                  <span className="text-xs text-zinc-400">
                    {formatRestaurantTypeLabel(menuPreviewModal.restaurant?.restaurantType)}
                  </span>
                </div>
                <h3 className="text-lg font-bold text-white mt-1">{menuPreviewModal.restaurant?.name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setMenuPreviewModal(null)}
                className="p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-zinc-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="p-3 rounded-2xl bg-orange-500/10 border border-orange-500/30 flex flex-wrap items-center justify-between gap-3 text-xs text-orange-200">
                <span>Menu preview is read-only. To place a dine-in order, scan your table QR code or verify with your 4-digit Table PIN.</span>
                <button
                  type="button"
                  onClick={() => {
                    const matched = restaurants.find((r) => r.slug === menuPreviewModal.restaurant?.slug);
                    setMenuPreviewModal(null);
                    if (matched) openDineInVerifyModal(matched);
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-orange-500 text-zinc-950 font-bold shrink-0"
                >
                  Order From Table
                </button>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                {(menuPreviewModal.menuItems || []).map((item: any) => (
                  <div key={item.id} className="p-3.5 rounded-2xl bg-zinc-950 border border-zinc-800 flex gap-3 items-start">
                    <DishVisual
                      imageUrl={item.image_url}
                      svgIcon={item.svg_icon}
                      name={item.name}
                      isVeg={item.is_veg}
                      className="w-16 h-16 rounded-xl shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="text-sm font-bold text-white truncate">{item.name}</h4>
                        <span className="font-mono text-xs font-bold text-orange-400 shrink-0">
                          {menuPreviewModal.restaurant?.currencySymbol || '₹'}
                          {item.price}
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-400 line-clamp-2">{item.description}</p>
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {extractItemDietaryTags(item).map((tag) => (
                          <span
                            key={tag}
                            className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold"
                          >
                            {formatDietaryTagLabel(tag)}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual Dine-In Table + PIN Verification Modal */}
      {verifyModalRest && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HandPlatter className="w-5 h-5 text-orange-400" />
                <h3 className="text-base font-bold text-white">Verify Table for Dine-In Order</h3>
              </div>
              <button
                type="button"
                onClick={() => setVerifyModalRest(null)}
                className="text-zinc-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 rounded-2xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-300">
              <div className="font-bold text-white">{verifyModalRest.name}</div>
              <div className="text-zinc-400 mt-0.5">
                In-restaurant dining security requires your Table Number and the 4-digit Table PIN displayed on your table stand.
              </div>
            </div>

            {verifyError && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">
                {verifyError}
              </div>
            )}

            <form onSubmit={handleVerifyTableSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Select or Enter Table Number</label>
                {verifyTables.length > 0 ? (
                  <select
                    value={verifyTableNum}
                    onChange={(e) => setVerifyTableNum(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  >
                    {verifyTables.map((tb) => (
                      <option key={tb.table_number} value={tb.table_number}>
                        {tb.table_number} {tb.label ? `· ${tb.label}` : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    required
                    value={verifyTableNum}
                    onChange={(e) => setVerifyTableNum(e.target.value.toUpperCase())}
                    placeholder="e.g. T01"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm font-mono text-white"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">4-Digit Table Dining PIN</label>
                <input
                  required
                  type="text"
                  maxLength={8}
                  value={verifyPin}
                  onChange={(e) => setVerifyPin(e.target.value)}
                  placeholder="Enter 4-digit PIN from table stand"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm font-mono text-white tracking-widest text-center"
                />
              </div>

              <button
                type="submit"
                disabled={verifyingTable}
                className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-sm transition-colors"
              >
                {verifyingTable ? 'Verifying Table...' : 'Unlock Dine-In Menu & Order'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Sign In Modal */}
      {authModal === 'LOGIN' && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl w-full max-w-md p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lock className="w-5 h-5 text-orange-400" />
                <h3 className="text-lg font-bold text-white">Restaurant Staff &amp; Owner Sign In</h3>
              </div>
              <button onClick={() => setAuthModal(null)} className="text-zinc-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            {!mfaFlow && !mfaResult && (
              <p className="text-xs text-zinc-400">
                Sign in with your Owner, Manager, Cashier, Waiter, or Kitchen account. You will be routed directly to your role workspace.
              </p>
            )}

            {loginError && !mfaFlow && !passwordRecoveryMode && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{loginError}</div>
            )}
            {recoveryError && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{recoveryError}</div>
            )}
            {recoveryNotice && (
              <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs">{recoveryNotice}</div>
            )}

            {mfaResult ? (
              <div className="space-y-4">
                <div className="text-sm font-semibold text-white">Save your recovery codes</div>
                <p className="text-xs text-zinc-400">Each code works once if you lose access to your authenticator.</p>
                <div className="grid grid-cols-2 gap-2 rounded-xl bg-zinc-950 border border-zinc-800 p-3 font-mono text-xs text-emerald-300">
                  {(mfaResult.recoveryCodes || []).map((code: string) => <span key={code}>{code}</span>)}
                </div>
                <button type="button" onClick={continueAfterMfaSetup} className="w-full py-3 rounded-xl bg-orange-500 text-zinc-950 font-bold text-sm">
                  I saved these codes
                </button>
              </div>
            ) : mfaFlow ? (
              <form onSubmit={submitMfa} className="space-y-3.5">
                <div className="text-sm font-semibold text-white">
                  {mfaFlow.setup ? 'Set up authenticator two-factor authentication' : 'Enter your authenticator code'}
                </div>
                {mfaFlow.secret && (
                  <div className="space-y-3">
                    {mfaQrCode && (
                      <div className="flex flex-col items-center gap-2 rounded-xl bg-zinc-950 border border-zinc-800 p-4 text-center">
                        <img
                          src={mfaQrCode}
                          alt="Authenticator setup QR code"
                          className="h-60 w-60 rounded-lg bg-white p-2"
                        />
                        <p className="text-xs text-zinc-300">
                          Scan with Google Authenticator. The account will appear under EasyDine.
                        </p>
                      </div>
                    )}
                    <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-300 break-all">
                      Or enter this setup key manually: <span className="font-mono text-orange-300">{mfaFlow.secret}</span>
                    </div>
                  </div>
                )}
                {mfaError && <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{mfaError}</div>}
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  value={mfaCode}
                  onChange={(event) => setMfaCode(event.target.value)}
                  placeholder="Authenticator code or recovery code"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                />
                <button type="submit" className="w-full py-3 rounded-xl bg-orange-500 text-zinc-950 font-bold text-sm">
                  Verify and Continue
                </button>
              </form>
            ) : passwordRecoveryMode ? (
              <form onSubmit={handlePasswordRecovery} className="space-y-3.5">
                <div className="text-sm font-semibold text-white">
                  {passwordRecoveryMode === 'request' ? 'Reset your password' : 'Choose a new password'}
                </div>
                {passwordRecoveryMode === 'request' ? (
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@restaurant.com"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  />
                ) : (
                  <>
                    <input
                      type="password"
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={1024}
                      required
                      value={recoveryPassword}
                      onChange={(event) => setRecoveryPassword(event.target.value)}
                      placeholder="New password (at least 12 characters)"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                    />
                    <input
                      type="password"
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={1024}
                      required
                      value={recoveryPasswordConfirm}
                      onChange={(event) => setRecoveryPasswordConfirm(event.target.value)}
                      placeholder="Confirm new password"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                    />
                  </>
                )}
                <button
                  type="submit"
                  disabled={recoveryLoading}
                  className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-sm"
                >
                  {recoveryLoading ? 'Please wait...' : passwordRecoveryMode === 'request' ? 'Send recovery email' : 'Update password'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPasswordRecoveryMode(null);
                    setRecoveryError('');
                    setRecoveryNotice('');
                  }}
                  className="w-full text-xs text-zinc-400 hover:text-white"
                >
                  Back to sign in
                </button>
              </form>
            ) : (
            <form onSubmit={performLogin} className="space-y-3.5">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Email Address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@restaurant.com"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white focus:outline-none focus:border-orange-500"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white focus:outline-none focus:border-orange-500"
                />
                <button
                  type="button"
                  onClick={() => {
                    setPasswordRecoveryMode('request');
                    setRecoveryError('');
                    setRecoveryNotice('');
                  }}
                  className="text-xs text-orange-400 hover:text-orange-300"
                >
                  Forgot your password?
                </button>
              </div>
              <button
                type="submit"
                disabled={loginLoading}
                className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-sm transition-colors"
              >
                {loginLoading ? 'Signing In...' : 'Sign In'}
              </button>
            </form>
            )}

            {/* Staff Invitation Quick Redeem */}
            {!mfaFlow && !mfaResult && !passwordRecoveryMode && <form onSubmit={handleInviteSubmit} className="pt-4 border-t border-zinc-800 space-y-2">
              <div className="text-[11px] font-semibold text-zinc-400">Received a Staff Invitation?</div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={inviteCodeInput}
                  onChange={(e) => setInviteCodeInput(e.target.value)}
                  placeholder="Paste invite link or token..."
                  className="flex-1 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                />
                <button
                  type="submit"
                  className="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-white shrink-0"
                >
                  Open Invite
                </button>
              </div>
            </form>}

            {!mfaFlow && !mfaResult && !passwordRecoveryMode && <div className="text-center text-xs text-zinc-400">
              Own a vegetarian restaurant?{' '}
              <button
                type="button"
                onClick={() => setAuthModal('REGISTER')}
                className="text-orange-400 hover:text-orange-300 font-semibold"
              >
                Register your restaurant
              </button>
            </div>}
          </div>
        </div>
      )}

      {/* Owner Registration Modal (Pure Veg Only + Mandatory Confirmation) */}
      {authModal === 'REGISTER' && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl w-full max-w-lg p-6 space-y-5 shadow-2xl max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Store className="w-5 h-5 text-orange-400" />
                <h3 className="text-lg font-bold text-white">Register Your Pure Veg Restaurant</h3>
              </div>
              <button onClick={() => setAuthModal(null)} className="text-zinc-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            {regError && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{regError}</div>
            )}
            {regNotice && (
              <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs">{regNotice}</div>
            )}

            <form
              onSubmit={handleRegister}
              onChange={() => setRegError('')}
              className="space-y-3.5"
            >
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Restaurant Name</label>
                  <input
                    required
                    value={regForm.restaurantName}
                    onChange={(e) => {
                      const val = e.target.value;
                      const slug = val
                        .toLowerCase()
                        .replace(/[^a-z0-9]+/g, '-')
                        .replace(/^-|-$/g, '');
                      setRegForm((p) => ({ ...p, restaurantName: val, slug }));
                    }}
                    placeholder="Spice Garden Pure Veg"
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Restaurant URL Slug</label>
                  <input
                    required
                    minLength={2}
                    maxLength={50}
                    pattern="([a-z]|[0-9]|-)+"
                    title="Use 2–50 lowercase letters, numbers, or hyphens; enter a slug, not a full URL."
                    value={regForm.slug}
                    onChange={(e) => setRegForm((p) => ({ ...p, slug: e.target.value.toLowerCase() }))}
                    placeholder="spice-garden"
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm font-mono text-white"
                  />
                  <p className="mt-1 text-[11px] text-zinc-500">Use lowercase letters, numbers, and hyphens only—not a full URL.</p>
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Vegetarian Business Type</label>
                  <select
                    value={regForm.restaurantType}
                    onChange={(e) => setRegForm((p) => ({ ...p, restaurantType: e.target.value }))}
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  >
                    {VEGETARIAN_RESTAURANT_TYPES.map((rt) => (
                      <option key={rt.code} value={rt.code}>
                        {rt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Primary Cuisine</label>
                  <select
                    value={regForm.foodCategory}
                    onChange={(e) => setRegForm((p) => ({ ...p, foodCategory: e.target.value }))}
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  >
                    {VEGETARIAN_CUISINES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Owner Full Name</label>
                  <input
                    required
                    value={regForm.ownerName}
                    onChange={(e) => setRegForm((p) => ({ ...p, ownerName: e.target.value }))}
                    placeholder="Vikram Shah"
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Phone Number</label>
                  <input
                    value={regForm.phone}
                    onChange={(e) => setRegForm((p) => ({ ...p, phone: e.target.value }))}
                    placeholder="+91 98765 43210"
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Owner Email</label>
                  <input
                    type="email"
                    required
                    value={regForm.email}
                    onChange={(e) => setRegForm((p) => ({ ...p, email: e.target.value }))}
                    placeholder="vikram@spicegarden.com"
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Password (min 12 characters)</label>
                  <input
                    type="password"
                    required
                    minLength={12}
                    value={regForm.password}
                    onChange={(e) => setRegForm((p) => ({ ...p, password: e.target.value }))}
                    placeholder="Create password"
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">Subscription Plan (14-Day Free Trial)</label>
                <select
                  value={regForm.planCode}
                  onChange={(e) => setRegForm((p) => ({ ...p, planCode: e.target.value as any }))}
                  className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                >
                  <option value="STARTER">Starter Bistro (₹1,499/mo)</option>
                  <option value="PROFESSIONAL">Professional Growth (₹3,999/mo · Wait &amp; Play Included)</option>
                  <option value="ENTERPRISE">Enterprise Flagship (₹7,999/mo · Full Multi-Station)</option>
                </select>
              </div>

              <label className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 cursor-pointer">
                <input
                  type="checkbox"
                  checked={regForm.vegetarianConfirmed}
                  onChange={(e) => setRegForm((p) => ({ ...p, vegetarianConfirmed: e.target.checked }))}
                  className="mt-0.5 accent-emerald-500 w-4 h-4 shrink-0"
                />
                <span className="text-xs text-emerald-100 leading-relaxed">
                  I confirm that my restaurant serves exclusively vegetarian food, including no meat, fish, seafood, or eggs.
                </span>
              </label>

              <button
                type="submit"
                disabled={regLoading}
                className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4" />
                {regLoading ? 'Creating Restaurant...' : 'Create Account & Start Setup Wizard'}
              </button>
            </form>

            <div className="text-center text-xs text-zinc-400">
              Already have a RestaurantOS account?{' '}
              <button
                type="button"
                onClick={() => setAuthModal('LOGIN')}
                className="text-orange-400 hover:text-orange-300 font-semibold"
              >
                Sign in
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

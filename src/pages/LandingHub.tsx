import {
  ArrowRight,
  BarChart3,
  Bell,
  Camera,
  CheckCircle2,
  ChefHat,
  Clock,
  Eye,
  EyeOff,
  ExternalLink,
  Gamepad2,
  HandPlatter,
  Leaf,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Menu,
  Package,
  QrCode,
  Receipt,
  Search,
  ShieldCheck,
  Sparkles,
  Store,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { DishVisual } from '../components/DishVisual';
import { BrandLogo } from '../components/ui/BrandLogo';
import { EdBadge, EdButton, EdCard, EdDialog, EdEmptyState, EdSearchBar, EdSkeleton } from '../components/ui/Primitives';
import { DietaryBadges, VegIndicator } from '../components/ui/VegIndicator';
import { roleDefaultPath, type AuthUser } from '../lib/auth-user';
import { apiFetch } from '../lib/api';
import {
  VEGETARIAN_CUISINES,
  VEGETARIAN_RESTAURANT_TYPES,
  extractItemDietaryTags,
  formatRestaurantTypeLabel,
} from '../lib/vegetarian';

export type { AuthUser } from '../lib/auth-user';

const QrScannerModal = lazy(() => import('../components/QrScannerModal').then((module) => ({ default: module.QrScannerModal })));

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
  operational_status?: string;
  accepting_orders?: boolean;
}

interface LandingHubProps {
  authUser: AuthUser | null;
  initialAuthMode?: 'LOGIN' | 'REGISTER' | null;
  onAuthSuccess: (payload: { token: string; user: AuthUser; restaurant: any }, redirectTo?: string) => void;
  onLogout: () => void;
  onNavigate: (path: string) => void;
}

const CUISINE_VISUALS: Array<{ name: string; image: string; subtitle: string }> = [
  { name: 'Gujarati', image: '/src/assets/images/dish_gulab_jamun_1796100278277.webp', subtitle: 'Thalis & Farsan' },
  { name: 'North Indian', image: '/src/assets/images/dish_paneer_tikka_1796100277273.webp', subtitle: 'Tandoor & Curries' },
  { name: 'South Indian', image: '/src/assets/images/dish_biryani_pot_1796100277940.webp', subtitle: 'Dosa & Coastal' },
  { name: 'Punjabi', image: '/src/assets/images/hero_saffron_bistro_1796100277404.webp', subtitle: 'Rich Gravies & Naan' },
  { name: 'Beverages', image: '/src/assets/images/dish_mango_lassi_1796100279516.webp', subtitle: 'Lassi & Coolers' },
  { name: 'Desserts', image: '/src/assets/images/dish_gulab_jamun_1796100278277.webp', subtitle: 'Mithai & Sweets' },
];

const inputCls =
  'w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E7EB] text-sm text-[#202124] placeholder:text-[#8A8D98] focus:outline-none focus:border-[#FC8019] focus:ring-2 focus:ring-[#FC8019]/15 transition-colors';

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
  const [showLoginPw, setShowLoginPw] = useState(false);
  const [showRegPw, setShowRegPw] = useState(false);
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
  const [resendWait, setResendWait] = useState(0);
  useEffect(() => {
    if (resendWait <= 0) return;
    const timer = window.setTimeout(() => setResendWait(resendWait - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendWait]);

  const beginMfaSetup = async (challengeToken: string) => {
    const setup = await apiFetch<{ secret: string; otpauthUri: string }>('/api/auth/mfa/setup', {
      method: 'POST',
      body: JSON.stringify({ challengeToken }),
    });
    const { default: QRCode } = await import('qrcode');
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
    })
      .then(async (result) => {
        if (result.mfaSetupRequired) {
          await beginMfaSetup(result.challengeToken);
          return;
        }
        if (result.token && result.user) {
          onAuthSuccess(result, roleDefaultPath(result.user.role, result.restaurant));
        }
      })
      .catch((error: unknown) => {
        setAuthModal('LOGIN');
        setLoginError(error instanceof Error ? error.message : 'Email verification failed.');
      });
  }, []);

  const [contactForm, setContactForm] = useState({ name: '', email: '', restaurant: '', message: '' });
  const [draftRequested, setDraftRequested] = useState(false);

  useEffect(() => {
    if (initialAuthMode) setAuthModal(initialAuthMode);
  }, [initialAuthMode]);

  useEffect(() => {
    let active = true;
    setLoadingRestaurants(true);
    apiFetch<{ restaurants: PublicRestaurant[] }>('/api/public/restaurants')
      .then((res) => {
        if (!active) return;
        setRestaurants(Array.isArray(res?.restaurants) ? res.restaurants : []);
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

  const supportedCuisineCards = useMemo(() => {
    if (restaurants.length === 0) return [];
    const textPool = restaurants.map((r) => String(r.food_category || '').toLowerCase()).join(' ');
    return CUISINE_VISUALS.filter((c) => textPool.includes(c.name.toLowerCase()));
  }, [restaurants]);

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
    if (regLoading || regNotice) return;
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
        setRegNotice('Check your inbox and spam folder for a verification link. If this email already has an account, sign in or use Forgot password.');
        setResendWait(60);
      }
    } catch (err: any) {
      setRegError(err.status === 409
        ? 'This restaurant URL is taken. Choose a different slug or sign in to your existing restaurant.'
        : err.message || 'Could not register restaurant');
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
    <div className="marketing-shell min-h-screen bg-[#FFF9F3] text-[#202124]">
      {/* Sticky Light Navigation Bar */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-[#E5E7EB]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <a href="#home" aria-label="EasyDine Home" className="shrink-0">
            <BrandLogo />
          </a>

          <nav aria-label="Primary navigation" className="hidden lg:flex items-center gap-7 text-sm font-semibold text-[#686B78]">
            <a href="#home" className="hover:text-[#FC8019] transition-colors">Home</a>
            <a href="#explore" className="hover:text-[#FC8019] transition-colors">Explore Restaurants</a>
            <a href="#how-it-works" className="hover:text-[#FC8019] transition-colors">How It Works</a>
            <a href="#owners" className="hover:text-[#FC8019] transition-colors">For Restaurants</a>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {authUser ? (
              <>
                <EdButton
                  size="sm"
                  onClick={() => onNavigate(roleDefaultPath(authUser.role))}
                >
                  <span className="hidden sm:inline">Open Workspace</span>
                  <span className="sm:hidden">Workspace</span>
                  <ArrowRight className="w-4 h-4" />
                </EdButton>
                <button
                  type="button"
                  onClick={onLogout}
                  className="p-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-[#D92D20] hover:bg-[#FEF2F2] min-h-[36px] min-w-[36px] flex items-center justify-center"
                  title="Sign Out"
                  aria-label="Sign Out"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </>
            ) : (
              <>
                <div className="hidden sm:flex items-center gap-2">
                  <EdButton
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setLoginError('');
                      setAuthModal('LOGIN');
                    }}
                  >
                    Restaurant Login
                  </EdButton>
                  <EdButton
                    size="sm"
                    onClick={() => {
                      setRegError('');
                      setAuthModal('REGISTER');
                    }}
                  >
                    Register Your Restaurant
                    <ArrowRight className="w-4 h-4" />
                  </EdButton>
                </div>
                <div className="sm:hidden">
                  <EdButton
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setLoginError('');
                      setAuthModal('LOGIN');
                    }}
                  >
                    Login
                  </EdButton>
                </div>
              </>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="lg:hidden p-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-[#202124] min-h-[38px] min-w-[38px] flex items-center justify-center"
              aria-label="Toggle Menu"
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Navigation Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-t border-[#E5E7EB] bg-white px-4 py-4 space-y-3 shadow-md">
            <nav className="flex flex-col gap-1 text-sm font-semibold text-[#202124]">
              <a href="#home" onClick={() => setMobileMenuOpen(false)} className="px-3 py-2.5 rounded-xl hover:bg-[#FFF9F3]">Home</a>
              <a href="#explore" onClick={() => setMobileMenuOpen(false)} className="px-3 py-2.5 rounded-xl hover:bg-[#FFF9F3]">Explore Restaurants</a>
              <a href="#how-it-works" onClick={() => setMobileMenuOpen(false)} className="px-3 py-2.5 rounded-xl hover:bg-[#FFF9F3]">How It Works</a>
              <a href="#owners" onClick={() => setMobileMenuOpen(false)} className="px-3 py-2.5 rounded-xl hover:bg-[#FFF9F3]">For Restaurant Owners</a>
            </nav>
            {!authUser && (
              <div className="pt-2 border-t border-[#E5E7EB] grid grid-cols-2 gap-2">
                <EdButton
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setLoginError('');
                    setAuthModal('LOGIN');
                  }}
                >
                  Restaurant Login
                </EdButton>
                <EdButton
                  size="sm"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setRegError('');
                    setAuthModal('REGISTER');
                  }}
                >
                  Register
                </EdButton>
              </div>
            )}
          </div>
        )}
      </header>

      <main>
        {/* Hero Section — Two-Column Food-Focused Discovery */}
        <section id="home" className="bg-gradient-to-b from-[#FFF3E8]/70 via-[#FFF9F3] to-white border-b border-[#E5E7EB]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 sm:py-16 lg:py-20 grid lg:grid-cols-12 gap-8 lg:gap-12 items-center">
            <div className="lg:col-span-6 space-y-5">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#ECFDF5] border border-[#16803C]/25 text-[#16803C] text-xs font-bold">
                <VegIndicator size="sm" />
                <span>100% Pure Vegetarian · Dine-In Discovery &amp; Ordering</span>
              </div>

              <h1 className="text-3xl sm:text-5xl lg:text-[54px] font-extrabold tracking-tight text-[#202124] leading-[1.08]">
                Your Table.{' '}
                <span className="text-[#FC8019]">Your Menu.</span>{' '}
                Your Experience.
              </h1>

              <p className="text-sm sm:text-base text-[#686B78] max-w-xl leading-relaxed">
                Discover pure vegetarian restaurants, explore delicious menus, scan your table QR code and enjoy a smarter dining experience.
              </p>

              {/* Prominent Restaurant Search */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  scrollToExplore();
                }}
                className="bg-white p-2 rounded-2xl border border-[#E5E7EB] shadow-[0_8px_24px_rgba(32,33,36,0.08)] flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
              >
                <div className="relative flex-1 flex items-center">
                  <Search className="w-4 h-4 text-[#686B78] absolute left-3.5 pointer-events-none" aria-hidden="true" />
                  <input
                    type="text"
                    aria-label="Search vegetarian restaurants"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search restaurant, cuisine, city, or Jain / Vegan..."
                    className="w-full pl-10 pr-3 py-2.5 rounded-xl bg-transparent text-sm text-[#202124] placeholder:text-[#8A8D98] focus:outline-none"
                  />
                </div>
                <EdButton type="submit" size="md" className="shrink-0">
                  Find Restaurants
                </EdButton>
              </form>

              {/* Primary Hero Actions */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                {/* <EdButton
                  type="button"
                  size="lg"
                  onClick={() => setScannerOpen(true)}
                  className="w-full sm:w-auto"
                >
                  <Camera className="w-5 h-5" />
                  Scan Table QR Code
                </EdButton> */}
                <EdButton
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={scrollToExplore}
                  className="w-full sm:w-auto"
                >
                  <UtensilsCrossed className="w-4 h-4 text-[#FC8019]" />
                  Explore Restaurants
                </EdButton>
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2 text-xs font-medium text-[#686B78]">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#16803C]" /> Verified Pure Veg Kitchens
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <QrCode className="w-4 h-4 text-[#FC8019]" /> Instant Table QR + PIN Security
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Gamepad2 className="w-4 h-4 text-[#C45100]" /> Wait &amp; Play Table Games
                </span>
              </div>
            </div>

            {/* Right Column: Food Photography Composition */}
            <div className="lg:col-span-6">
              <div className="grid grid-cols-2 sm:grid-cols-12 gap-3 sm:gap-4 items-stretch">
                <div className="col-span-2 sm:col-span-7 relative rounded-3xl overflow-hidden border border-[#E5E7EB] shadow-[0_16px_36px_rgba(32,33,36,0.12)] bg-white">
                  <img
                    src="/src/assets/images/hero_saffron_bistro_1796100277404.webp"
                    alt="Warm pure vegetarian Indian dining table with curries, naan, and rice"
                    width={1280}
                    height={853}
                    fetchPriority="high"
                    className="w-full h-full min-h-[220px] sm:min-h-[340px] object-cover"
                  />
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#202124]/85 via-[#202124]/30 to-transparent p-4">
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/95 text-[#16803C] text-[11px] font-bold mb-1.5">
                      <VegIndicator size="sm" /> Fresh Dine-In Table Experience
                    </div>
                    <div className="text-white font-bold text-sm sm:text-base">
                      Browse Menus · Customize · Track Live
                    </div>
                  </div>
                </div>

                <div className="col-span-2 sm:col-span-5 grid grid-cols-2 sm:flex sm:flex-col gap-3 sm:gap-4">
                  <div className="flex-1 relative rounded-2xl overflow-hidden border border-[#E5E7EB] shadow-md bg-white">
                    <img
                      src="/src/assets/images/dish_paneer_tikka_1796100277273.webp"
                      alt="Char-grilled pure veg paneer tikka skewers with mint chutney"
                      width={800}
                      height={600}
                      className="w-full h-full min-h-[120px] sm:min-h-[160px] object-cover"
                    />
                    <div className="absolute bottom-2 left-2 right-2 px-2 py-1 rounded-lg bg-white/95 text-[#202124] text-[10px] sm:text-[11px] font-bold flex items-center gap-1.5 shadow-xs">
                      <VegIndicator size="sm" />
                      <span className="leading-tight">Tandoori Paneer Tikka</span>
                    </div>
                  </div>
                  <div className="flex-1 relative rounded-2xl overflow-hidden border border-[#E5E7EB] shadow-md bg-white">
                    <img
                      src="/src/assets/images/dish_biryani_pot_1796100277940.webp"
                      alt="Clay pot pure vegetarian saffron dum biryani with raita"
                      width={800}
                      height={600}
                      className="w-full h-full min-h-[120px] sm:min-h-[160px] object-cover"
                    />
                    <div className="absolute bottom-2 left-2 right-2 px-2 py-1 rounded-lg bg-white/95 text-[#202124] text-[10px] sm:text-[11px] font-bold flex items-center gap-1.5 shadow-xs">
                      <VegIndicator size="sm" />
                      <span className="leading-tight">Saffron Dum Biryani</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Explore by Cuisine — Driven by Registered Restaurant Data */}
        {supportedCuisineCards.length > 0 && (
          <section className="bg-white border-b border-[#E5E7EB]">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl sm:text-2xl font-bold text-[#202124] tracking-tight">
                    Explore by Vegetarian Cuisine
                  </h2>
                  <p className="text-xs sm:text-sm text-[#686B78] mt-0.5">
                    Tap a cuisine available on EasyDine to filter nearby pure-veg kitchens.
                  </p>
                </div>
                {cuisineFilter !== 'ALL' && (
                  <button
                    type="button"
                    onClick={() => setCuisineFilter('ALL')}
                    className="text-xs font-semibold text-[#C45100] hover:underline shrink-0"
                  >
                    Show all cuisines
                  </button>
                )}
              </div>

              <div className="flex items-center gap-4 overflow-x-auto no-scrollbar pb-2">
                {supportedCuisineCards.map((c) => {
                  const selected = cuisineFilter.toLowerCase() === c.name.toLowerCase();
                  return (
                    <button
                      key={c.name}
                      type="button"
                      onClick={() => {
                        setCuisineFilter(selected ? 'ALL' : c.name);
                        scrollToExplore();
                      }}
                      className={`group flex flex-col items-center gap-2 shrink-0 p-3 rounded-2xl border transition-all min-w-[112px] ${selected
                          ? 'bg-[#FFF3E8] border-[#FC8019] shadow-xs'
                          : 'bg-[#FFF9F3] border-[#E5E7EB] hover:border-[#FC8019]/50'
                        }`}
                    >
                      <img
                        src={c.image}
                        alt={c.name}
                        width={64}
                        height={64}
                        loading="lazy"
                        className="w-16 h-16 rounded-full object-cover border-2 border-white shadow-sm group-hover:scale-105 transition-transform"
                      />
                      <div className="text-center">
                        <div className={`text-xs font-bold ${selected ? 'text-[#C45100]' : 'text-[#202124]'}`}>{c.name}</div>
                        <div className="text-[10px] text-[#686B78]">{c.subtitle}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        {/* Explore Pure Veg Restaurants Discovery Directory */}
        <section id="explore" className="max-w-7xl mx-auto px-4 sm:px-6 py-12 sm:py-16 space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-xs uppercase tracking-[0.14em] text-[#16803C] font-bold">
                <Leaf className="w-3.5 h-3.5" /> Pure Vegetarian Restaurant Directory
              </div>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-[#202124] tracking-tight">
                Discover Dine-In Restaurants
              </h2>
              <p className="text-sm text-[#686B78]">
                Preview full vegetarian menus anytime. To place a dine-in order, scan your table QR or enter your 4-digit Table PIN.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <EdSearchBar
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Filter by name, cuisine, city..."
                ariaLabel="Filter restaurants"
                className="w-full sm:w-72"
              />
              <select
                aria-label="Filter by vegetarian restaurant type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E7EB] text-xs font-semibold text-[#202124] focus:outline-none focus:border-[#FC8019]"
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
                className="px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E7EB] text-xs font-semibold text-[#202124] focus:outline-none focus:border-[#FC8019]"
              >
                <option value="ALL">All Cuisines</option>
                {VEGETARIAN_CUISINES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              {(searchQuery || typeFilter !== 'ALL' || cuisineFilter !== 'ALL') && (
                <EdButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setSearchQuery('');
                    setTypeFilter('ALL');
                    setCuisineFilter('ALL');
                  }}
                >
                  Clear Filters
                </EdButton>
              )}
            </div>
          </div>

          {loadingRestaurants ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {[1, 2, 3].map((i) => (
                <EdSkeleton key={i} className="h-80" />
              ))}
            </div>
          ) : filteredRestaurants.length === 0 ? (
            <EdEmptyState
              icon={<UtensilsCrossed className="w-6 h-6" />}
              title="No matching pure-vegetarian restaurants found"
              description="Try clearing your search or dietary filters to explore all registered pure-vegetarian restaurants."
              action={
                (searchQuery || typeFilter !== 'ALL' || cuisineFilter !== 'ALL') ? (
                  <EdButton
                    size="sm"
                    onClick={() => {
                      setSearchQuery('');
                      setTypeFilter('ALL');
                      setCuisineFilter('ALL');
                    }}
                  >
                    Reset Filters
                  </EdButton>
                ) : undefined
              }
            />
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredRestaurants.map((rest) => {
                const isClosed = rest.operational_status === 'CLOSED' || rest.operational_status === 'UNAVAILABLE' || rest.accepting_orders === false;
                return (
                  <EdCard
                    key={rest.id}
                    className="overflow-hidden flex flex-col justify-between hover:shadow-[0_12px_30px_rgba(32,33,36,0.09)] hover:border-[#FC8019]/40 transition-all"
                  >
                    <div>
                      <div className="relative aspect-[16/10] bg-[#F7F8FA] overflow-hidden">
                        <img
                          src={rest.cover_image_url || '/src/assets/images/hero_saffron_bistro_1796100277404.webp'}
                          alt={rest.name}
                          width={640}
                          height={400}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute top-3 left-3 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/95 text-[#16803C] text-[11px] font-bold shadow-xs">
                          <VegIndicator size="sm" />
                          <span>Pure Veg</span>
                        </div>
                        <div
                          className={`absolute top-3 right-3 px-2.5 py-1 rounded-full text-[11px] font-bold shadow-xs ${isClosed
                              ? 'bg-[#FEF2F2] text-[#D92D20]'
                              : 'bg-[#ECFDF5] text-[#15803D]'
                            }`}
                        >
                          {isClosed ? 'Currently Closed' : 'Open for Dine-In'}
                        </div>
                      </div>

                      <div className="p-5 space-y-3">
                        <div className="flex items-start gap-3">
                          {rest.logo_url && (
                            <img
                              src={rest.logo_url}
                              alt={`${rest.name} logo`}
                              width={40}
                              height={40}
                              className="w-10 h-10 rounded-xl object-cover border border-[#E5E7EB] shrink-0"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <h3 className="text-base sm:text-lg font-bold text-[#202124] leading-snug truncate">{rest.name}</h3>
                            <div className="text-xs font-semibold text-[#C45100] mt-0.5 truncate">
                              {formatRestaurantTypeLabel(rest.restaurant_type)} · {rest.food_category || 'Multi-Cuisine'}
                            </div>
                          </div>
                        </div>

                        {rest.tagline && (
                          <p className="text-xs text-[#686B78] line-clamp-2 leading-relaxed">{rest.tagline}</p>
                        )}

                        <div className="space-y-1.5 pt-1 text-xs text-[#686B78]">
                          {rest.address && (
                            <div className="flex items-center gap-1.5 truncate">
                              <MapPin className="w-3.5 h-3.5 text-[#FC8019] shrink-0" aria-hidden="true" />
                              <span className="truncate">{rest.address}</span>
                            </div>
                          )}
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 truncate">
                              <Clock className="w-3.5 h-3.5 text-[#686B78] shrink-0" aria-hidden="true" />
                              <span className="truncate">{rest.opening_hours || '11:00 AM – 11:00 PM'}</span>
                            </span>
                            <EdBadge tone="green">{rest.veg_item_count ?? 0} Dishes</EdBadge>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="px-5 pb-5 pt-3 border-t border-[#E5E7EB] flex items-center gap-2.5 bg-[#F9FAFB]/60">
                      <EdButton
                        type="button"
                        variant="outline"
                        size="sm"
                        className="flex-1"
                        onClick={() => openMenuPreview(rest)}
                        disabled={menuPreviewLoading}
                      >
                        View Menu
                      </EdButton>
                      <EdButton
                        type="button"
                        size="sm"
                        className="flex-1"
                        onClick={() => openDineInVerifyModal(rest)}
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        Dine-In Order
                      </EdButton>
                    </div>
                  </EdCard>
                );
              })}
            </div>
          )}
        </section>

        {/* How EasyDine Works — 6 Clear Steps */}
        <section id="how-it-works" className="bg-white border-y border-[#E5E7EB]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-14 sm:py-20 space-y-12">
            <div className="text-center max-w-2xl mx-auto space-y-2.5">
              <EdBadge tone="orange">How EasyDine Works</EdBadge>
              <h2 className="text-2xl sm:text-4xl font-extrabold text-[#202124] tracking-tight">
                A smarter pure-veg dine-in flow from seat to bill
              </h2>
              <p className="text-sm text-[#686B78]">
                No app download required. Simply sit at your table, scan the QR, and enjoy fresh food.
              </p>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {[
                { step: '01', title: 'Visit a vegetarian restaurant', desc: 'Discover 100% pure-vegetarian restaurants on EasyDine and take a seat at your dining table.', icon: Store },
                { step: '02', title: 'Scan the table QR code', desc: 'Scan your table stand QR or enter the 4-digit Table PIN to securely unlock your table session.', icon: QrCode },
                { step: '03', title: 'Explore the digital menu', desc: 'Browse dishes with photos, Jain/Vegan/Swaminarayan filters, variants, and add-ons in EN, ગુજરાતી, or हिन्दी.', icon: UtensilsCrossed },
                { step: '04', title: 'Order your favorite food', desc: 'Send customized orders directly to the kitchen with instant duplicate-order protection.', icon: ChefHat },
                { step: '05', title: 'Track food preparation', desc: 'Watch real-time kitchen updates from Accepted to Ready while playing Wait & Play table games.', icon: Clock },
                { step: '06', title: 'Enjoy your meal & settle bill', desc: 'Review itemized GST bills, pay via Cash or Razorpay, and download or email your receipt.', icon: Receipt },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <EdCard key={item.step} className="p-6 space-y-3 bg-[#FFF9F3]/50">
                    <div className="flex items-center justify-between">
                      <div className="w-10 h-10 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/25 flex items-center justify-center text-[#FC8019]">
                        <Icon className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <span className="font-mono text-sm font-bold text-[#C45100]">{item.step}</span>
                    </div>
                    <h3 className="text-base font-bold text-[#202124]">{item.title}</h3>
                    <p className="text-xs sm:text-sm text-[#686B78] leading-relaxed">{item.desc}</p>
                  </EdCard>
                );
              })}
            </div>

            {/* Wait & Play Highlight */}
            <div className="rounded-3xl bg-gradient-to-br from-[#FFF3E8] via-white to-[#ECFDF5] border border-[#FC8019]/25 p-6 sm:p-10 grid lg:grid-cols-12 gap-8 items-center shadow-sm">
              <div className="lg:col-span-7 space-y-3.5">
                <EdBadge tone="orange">
                  <Gamepad2 className="w-3.5 h-3.5" /> Wait &amp; Play Table Arcade
                </EdBadge>
                <h3 className="text-2xl sm:text-3xl font-extrabold text-[#202124] tracking-tight">
                  Enjoy interactive games while your food is cooked fresh.
                </h3>
                <p className="text-sm text-[#686B78] leading-relaxed">
                  Guests at the table can play existing built-in culinary games — Spice Quiz, Guess the Dish, Spin &amp; Win, Memory Match, Food Puzzle, Word Scramble, and Table Challenge — while tracking kitchen progress live.
                </p>
              </div>
              <div className="lg:col-span-5 grid grid-cols-2 gap-3">
                {[
                  { title: '100% Pure Veg', sub: 'Exclusively vegetarian', tone: 'text-[#16803C]' },
                  { title: '10 Games', sub: 'Wait & Play arcade', tone: 'text-[#FC8019]' },
                  { title: 'Live Sync', sub: 'Socket.IO KDS updates', tone: 'text-[#C45100]' },
                  { title: '3 Languages', sub: 'EN · ગુજરાતી · हिन्दी', tone: 'text-[#202124]' },
                ].map((stat) => (
                  <div key={stat.title} className="p-4 rounded-2xl bg-white border border-[#E5E7EB] text-center space-y-1 shadow-xs">
                    <div className={`text-lg sm:text-xl font-extrabold font-display ${stat.tone}`}>{stat.title}</div>
                    <div className="text-xs text-[#686B78]">{stat.sub}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Restaurant Owner SaaS Section + Partner Contact */}
        <section id="owners" className="max-w-7xl mx-auto px-4 sm:px-6 py-16 sm:py-20 grid lg:grid-cols-12 gap-10 items-start">
          <div className="lg:col-span-6 space-y-5">
            <EdBadge tone="orange">
              <Store className="w-3.5 h-3.5" /> For Pure Vegetarian Restaurants
            </EdBadge>
            <h2 className="text-3xl sm:text-4xl font-extrabold text-[#202124] tracking-tight">
              Transform Your Restaurant with EasyDine.
            </h2>
            <p className="text-sm sm:text-base text-[#686B78] leading-relaxed">
              Run your pure-veg restaurant, Gujarati thali hall, Jain kitchen, cafe, or sweet shop with dedicated role-isolated terminals — zero clutter, clear operational accountability.
            </p>

            <div className="grid sm:grid-cols-2 gap-3 pt-1">
              {[
                { icon: QrCode, label: 'QR Ordering & PIN Security' },
                { icon: UtensilsCrossed, label: 'Digital Multilingual Menus' },
                { icon: ChefHat, label: 'Kitchen Order Tickets (KDS)' },
                { icon: Users, label: 'Role-Based Staff & Invites' },
                { icon: HandPlatter, label: 'Table & Waiter Coordination' },
                { icon: Package, label: 'Recipe Inventory Reservations' },
                { icon: Receipt, label: 'GST Billing & Split Checks' },
                { icon: BarChart3, label: 'Revenue & Dish Analytics' },
                { icon: Bell, label: 'Real-Time Socket & Email Alerts' },
              ].map((feat) => {
                const Icon = feat.icon;
                return (
                  <div key={feat.label} className="flex items-center gap-2.5 p-3 rounded-xl bg-white border border-[#E5E7EB]">
                    <div className="w-8 h-8 rounded-lg bg-[#FFF3E8] text-[#FC8019] flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <span className="text-xs font-semibold text-[#202124]">{feat.label}</span>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap gap-3 pt-2">
              <EdButton
                size="lg"
                onClick={() => {
                  setRegError('');
                  setAuthModal('REGISTER');
                }}
              >
                Register Your Restaurant
                <ArrowRight className="w-4 h-4" />
              </EdButton>
              <EdButton
                variant="outline"
                size="lg"
                onClick={() => {
                  setLoginError('');
                  setAuthModal('LOGIN');
                }}
              >
                Restaurant Login
              </EdButton>
            </div>
          </div>

          <EdCard className="lg:col-span-6 p-6 sm:p-8 space-y-5">
            <div id="contact">
              <div className="text-xs uppercase tracking-wider text-[#C45100] font-bold">Partner With Nirvaan Tech</div>
              <h3 className="text-xl font-bold text-[#202124] mt-1">Request a Demo or Onboarding Call</h3>
              <p className="text-xs text-[#686B78] mt-1">
                Questions about setting up your pure-veg kitchen, staff roles, or QR table stands?
              </p>
            </div>

            {draftRequested ? (
              <div className="p-5 rounded-2xl bg-[#ECFDF5] border border-[#16803C]/25 text-[#15803D] text-sm space-y-2">
                <div className="font-bold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4" /> Send your inquiry from your email app
                </div>
                <p className="text-xs text-[#15803D]/90">
                  If your email app did not open, email support@nirvaantech.com directly. Your inquiry is only sent when you send the email.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setDraftRequested(false);

                  }}
                  className="text-xs font-semibold underline underline-offset-4 text-[#202124]"
                >
                  Return to draft
                </button>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const {name,email,restaurant,message}=contactForm;
                  const body=[name,email,restaurant,'',message].join('\r\n');
                  window.location.href='mailto:support@nirvaantech.com?subject=EasyDine%20inquiry&body='+encodeURIComponent(body);
                  setDraftRequested(true);
                }}
                className="space-y-3"
              >
                <div className="grid sm:grid-cols-2 gap-3">
                  <input
                    required
                    aria-label="Your Name"
                    value={contactForm.name}
                    onChange={(e) => setContactForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="Your Name"
                    className={inputCls}
                  />
                  <input
                    type="email"
                    required
                    aria-label="Work Email"
                    value={contactForm.email}
                    onChange={(e) => setContactForm((p) => ({ ...p, email: e.target.value }))}
                    placeholder="Work Email"
                    className={inputCls}
                  />
                </div>
                <input
                  aria-label="Pure Veg Restaurant Name"
                  value={contactForm.restaurant}
                  onChange={(e) => setContactForm((p) => ({ ...p, restaurant: e.target.value }))}
                  placeholder="Pure Veg Restaurant Name"
                  className={inputCls}
                />
                <textarea
                  rows={3}
                  required
                  aria-label="Inquiry message"
                  value={contactForm.message}
                  onChange={(e) => setContactForm((p) => ({ ...p, message: e.target.value }))}
                  placeholder="Tell us about your tables, kitchen stations, or requirements..."
                  className={inputCls}
                />
                <EdButton type="submit" className="w-full">
                  Open email draft
                </EdButton>
              </form>
            )}

            <div className="pt-4 border-t border-[#E5E7EB] flex flex-wrap gap-4 text-xs text-[#686B78]">
              <span className="flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-[#FC8019]" /> support@nirvaantech.com
              </span>
              <span className="flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#FC8019]" /> Ahmedabad, India
              </span>
              <a
                href="https://nirvaantech.in"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 text-[#C45100] font-semibold hover:underline"
              >
                nirvaantech.in <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </EdCard>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-[#E5E7EB] bg-white py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-6 text-xs text-[#686B78]">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5 text-[#202124] font-bold">
              <img
                src="/ED_logo.png"
                alt="EasyDine"
                width={1000}
                height={370}
                loading="lazy"
                decoding="async"
                className="h-9 w-auto object-contain bg-transparent shrink-0"
              />
              <span>· Pure Vegetarian Dine-In &amp; Restaurant Management Platform</span>
            </div>
            <div>
              Built by{' '}
              <a
                href="https://nirvaantech.in"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#C45100] font-semibold hover:underline"
              >
                Nirvaan Tech (nirvaantech.in)
              </a>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 font-medium">
            <a href="#explore" className="hover:text-[#202124]">Explore Restaurants</a>
            <a href="#how-it-works" className="hover:text-[#202124]">How It Works</a>
            <a href="#owners" className="hover:text-[#202124]">For Owners</a>
            <a href="#contact" className="hover:text-[#202124]">Contact</a>
            <EdBadge tone="green">
              <ShieldCheck className="w-3 h-3" /> 100% Pure Veg
            </EdBadge>
          </div>
        </div>
      </footer>

      {/* Live QR Camera Scanner Modal */}
      {scannerOpen && (
        <Suspense fallback={<p role="status" className="fixed bottom-6 right-6 z-50 px-4 py-2 rounded-xl bg-white border border-[#E5E7EB] shadow-md text-xs text-[#202124]">Loading QR scanner…</p>}>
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
        </Suspense>
      )}

      {/* Read-Only Menu Preview Dialog */}
      <EdDialog
        open={Boolean(menuPreviewModal)}
        onClose={() => setMenuPreviewModal(null)}
        title={menuPreviewModal?.restaurant?.name || 'Menu Preview'}
        subtitle={`100% Pure Veg Menu Preview · ${formatRestaurantTypeLabel(menuPreviewModal?.restaurant?.restaurantType)}`}
        maxWidth="max-w-3xl"
      >
        {menuPreviewModal && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-2xl bg-[#FFF3E8] border border-[#FC8019]/25 flex flex-wrap items-center justify-between gap-3 text-xs text-[#202124]">
              <span>
                Menu preview is read-only. To place a dine-in order, scan your table QR code or verify with your 4-digit Table PIN.
              </span>
              <EdButton
                size="sm"
                onClick={() => {
                  const matched = restaurants.find((r) => r.slug === menuPreviewModal.restaurant?.slug);
                  setMenuPreviewModal(null);
                  if (matched) openDineInVerifyModal(matched);
                }}
              >
                Order From Table
              </EdButton>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              {(menuPreviewModal.menuItems || []).map((item: any) => (
                <div key={item.id} className="p-3.5 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] flex gap-3 items-start">
                  <DishVisual
                    imageUrl={item.image_url}
                    svgIcon={item.svg_icon}
                    name={item.name}
                    isVeg={item.is_veg}
                    className="w-16 h-16 rounded-xl shrink-0"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <VegIndicator size="sm" />
                        <h4 className="text-sm font-bold text-[#202124] truncate">{item.name}</h4>
                      </div>
                      <span className="font-mono text-xs font-bold text-[#C45100] shrink-0">
                        {menuPreviewModal.restaurant?.currencySymbol || '₹'}
                        {item.price}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#686B78] line-clamp-2">{item.description}</p>
                    <DietaryBadges tags={extractItemDietaryTags(item)} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </EdDialog>

      {/* Manual Dine-In Table + PIN Verification Dialog */}
      <EdDialog
        open={Boolean(verifyModalRest)}
        onClose={() => setVerifyModalRest(null)}
        title="Verify Table for Dine-In Order"
        subtitle={verifyModalRest?.name}
        maxWidth="max-w-md"
      >
        {verifyModalRest && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-2xl bg-[#FFF9F3] border border-[#E5E7EB] text-xs text-[#686B78] flex items-start gap-2.5">
              <HandPlatter className="w-4 h-4 text-[#FC8019] shrink-0 mt-0.5" />
              <span>
                In-restaurant dining security requires your Table Number and the 4-digit Table PIN displayed on your table stand.
              </span>
            </div>

            {verifyError && (
              <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs font-medium">
                {verifyError}
              </div>
            )}

            <form onSubmit={handleVerifyTableSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Select or Enter Table Number</label>
                {verifyTables.length > 0 ? (
                  <select
                    value={verifyTableNum}
                    onChange={(e) => setVerifyTableNum(e.target.value)}
                    className={inputCls}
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
                    className={`${inputCls} font-mono`}
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">4-Digit Table Dining PIN</label>
                <input
                  required
                  type="text"
                  inputMode="numeric"
                  maxLength={8}
                  value={verifyPin}
                  onChange={(e) => setVerifyPin(e.target.value)}
                  placeholder="Enter 4-digit PIN"
                  className={`${inputCls} font-mono tracking-widest text-center text-base`}
                />
              </div>

              <EdButton type="submit" disabled={verifyingTable} className="w-full" size="lg">
                {verifyingTable ? 'Verifying Table...' : 'Unlock Dine-In Menu & Order'}
              </EdButton>
            </form>
          </div>
        )}
      </EdDialog>

      {/* Sign In Dialog */}
      <EdDialog
        open={authModal === 'LOGIN'}
        onClose={() => setAuthModal(null)}
        title="Restaurant Staff & Owner Sign In"
        subtitle="Route directly to your Owner, Manager, Kitchen, Waiter, or Cashier terminal"
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          {loginError && !mfaFlow && !passwordRecoveryMode && (
            <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs font-medium">
              {loginError}
            </div>
          )}
          {recoveryError && (
            <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs font-medium">
              {recoveryError}
            </div>
          )}
          {recoveryNotice && (
            <div role="status" className="p-3 rounded-xl bg-[#ECFDF5] border border-[#16803C]/25 text-[#15803D] text-xs font-medium">
              {recoveryNotice}
            </div>
          )}

          {mfaResult ? (
            <div className="space-y-4">
              <div className="text-sm font-bold text-[#202124]">Save your recovery codes</div>
              <p className="text-xs text-[#686B78]">Each code works once if you lose access to your authenticator.</p>
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] p-3 font-mono text-xs text-[#15803D]">
                {(mfaResult.recoveryCodes || []).map((code: string) => <span key={code}>{code}</span>)}
              </div>
              <EdButton type="button" onClick={continueAfterMfaSetup} className="w-full">
                I saved these codes
              </EdButton>
            </div>
          ) : mfaFlow ? (
            <form onSubmit={submitMfa} className="space-y-3.5">
              <div className="text-sm font-bold text-[#202124]">
                {mfaFlow.setup ? 'Set up authenticator two-factor authentication' : 'Enter your authenticator code'}
              </div>
              {mfaFlow.secret && (
                <div className="space-y-3">
                  {mfaQrCode && (
                    <div className="flex flex-col items-center gap-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] p-4 text-center">
                      <img src={mfaQrCode} alt="Authenticator setup QR code" className="h-52 w-52 rounded-lg bg-white p-2 border border-[#E5E7EB]" />
                      <p className="text-xs text-[#686B78]">Scan with Google Authenticator. The account appears under EasyDine.</p>
                    </div>
                  )}
                  <div className="p-3 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-xs text-[#686B78] break-all">
                    Setup key: <span className="font-mono font-bold text-[#C45100]">{mfaFlow.secret}</span>
                  </div>
                </div>
              )}
              {mfaError && (
                <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs font-medium">
                  {mfaError}
                </div>
              )}
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                value={mfaCode}
                onChange={(event) => setMfaCode(event.target.value)}
                placeholder="Authenticator code or recovery code"
                className={inputCls}
              />
              <EdButton type="submit" className="w-full">Verify and Continue</EdButton>
            </form>
          ) : passwordRecoveryMode ? (
            <form onSubmit={handlePasswordRecovery} className="space-y-3.5">
              <div className="text-sm font-bold text-[#202124]">
                {passwordRecoveryMode === 'request' ? 'Reset your password' : 'Choose a new password'}
              </div>
              {passwordRecoveryMode === 'request' ? (
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(event) => { setEmail(event.target.value); setRecoveryNotice(''); setRecoveryError(''); }}
                  placeholder="you@restaurant.com"
                  className={inputCls}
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
                    className={inputCls}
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
                    className={inputCls}
                  />
                </>
              )}
              <EdButton type="submit" disabled={recoveryLoading || Boolean(recoveryNotice)} className="w-full">
                {recoveryLoading ? 'Please wait...' : recoveryNotice ? 'Request received' : passwordRecoveryMode === 'request' ? 'Send recovery email' : 'Update password'}
              </EdButton>
              <button
                type="button"
                onClick={() => {
                  setPasswordRecoveryMode(null);
                  setRecoveryError('');
                  setRecoveryNotice('');
                }}
                className="w-full text-xs font-semibold text-[#686B78] hover:text-[#202124]"
              >
                Back to sign in
              </button>
            </form>
          ) : (
            <form onSubmit={performLogin} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Email Address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@restaurant.com"
                  className={inputCls}
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-[#202124]">Password</label>
                  <button
                    type="button"
                    onClick={() => {
                      setPasswordRecoveryMode('request');
                      setRecoveryError('');
                      setRecoveryNotice('');
                    }}
                    className="text-xs font-semibold text-[#C45100] hover:underline min-h-[32px] inline-flex items-center"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showLoginPw ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className={`${inputCls} pr-10`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPw((v) => !v)}
                    aria-label={showLoginPw ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#686B78] hover:text-[#202124]"
                  >
                    {showLoginPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <EdButton type="submit" disabled={loginLoading} className="w-full" size="lg">
                <Lock className="w-4 h-4" />
                {loginLoading ? 'Signing In...' : 'Sign In'}
              </EdButton>
            </form>
          )}

          {!mfaFlow && !mfaResult && !passwordRecoveryMode && (
            <>
              <form onSubmit={handleInviteSubmit} className="pt-4 border-t border-[#E5E7EB] space-y-2">
                <div className="text-[11px] font-semibold text-[#686B78]">Received a Staff Invitation?</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={inviteCodeInput}
                    onChange={(e) => setInviteCodeInput(e.target.value)}
                    placeholder="Paste invite link or token..."
                    className="flex-1 px-3 py-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-xs font-mono text-[#202124]"
                  />
                  <EdButton type="submit" variant="outline" size="sm">
                    Open Invite
                  </EdButton>
                </div>
              </form>

              <div className="text-center text-xs text-[#686B78]">
                Own a vegetarian restaurant?{' '}
                <button
                  type="button"
                  onClick={() => setAuthModal('REGISTER')}
                  className="text-[#C45100] font-bold hover:underline min-h-[32px] inline-flex items-center"
                >
                  Register your restaurant
                </button>
              </div>
            </>
          )}
        </div>
      </EdDialog>

      {/* Owner Registration Dialog */}
      <EdDialog
        open={authModal === 'REGISTER'}
        onClose={() => setAuthModal(null)}
        title="Register Your Pure Veg Restaurant"
        subtitle="Create your restaurant workspace and launch the guided setup wizard"
        maxWidth="max-w-lg"
      >
        <div className="space-y-4">
          {regError && (
            <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs font-medium">
              {regError}
            </div>
          )}
          {regNotice && (
            <div role="status" className="p-3 rounded-xl bg-[#ECFDF5] border border-[#16803C]/25 text-[#15803D] text-xs font-medium">
              {regNotice}
            </div>
          )}

          {regNotice && (
            <button type="button" disabled={regLoading || resendWait > 0}
              className="text-xs font-bold text-[#C45100] disabled:opacity-60"
              onClick={async () => {
                setRegLoading(true);
                setRegError('');
                try {
                  await apiFetch('/api/auth/email/verification/resend', {
                    method: 'POST', body: JSON.stringify({ email: regForm.email }),
                  });
                  setRegNotice('If verification is pending, check your inbox for the latest link.');
                  setResendWait(60);
                } catch (err: any) {
                  setRegNotice('');
                  setRegError(err.message || 'Could not request verification.');
                } finally {
                  setRegLoading(false);
                }
              }}>
              {resendWait ? `Resend verification in ${resendWait}s` : 'Resend verification email'}
            </button>
          )}
          <form onSubmit={handleRegister} onChange={() => { setRegError(''); setRegNotice(''); }} className="space-y-3.5">
            <fieldset disabled={regLoading} className="space-y-3.5">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#202124] mb-1">Restaurant Name</label>
                  <input
                    required
                    value={regForm.restaurantName}
                    onChange={(e) => {
                      const val = e.target.value;
                      const slug = val.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
                      setRegForm((p) => ({ ...p, restaurantName: val, slug }));
                    }}
                    placeholder="Spice Garden Pure Veg"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#202124] mb-1">Restaurant URL Slug</label>
                  <input
                    required
                    minLength={2}
                    maxLength={50}
                    pattern="([a-z]|[0-9]|-)+"
                    title="Use 2–50 lowercase letters, numbers, or hyphens; enter a slug, not a full URL."
                    value={regForm.slug}
                    onChange={(e) => setRegForm((p) => ({ ...p, slug: e.target.value.toLowerCase() }))}
                    placeholder="spice-garden"
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#202124] mb-1">Vegetarian Business Type</label>
                  <select
                    value={regForm.restaurantType}
                    onChange={(e) => setRegForm((p) => ({ ...p, restaurantType: e.target.value }))}
                    className={inputCls}
                  >
                    {VEGETARIAN_RESTAURANT_TYPES.map((rt) => (
                      <option key={rt.code} value={rt.code}>{rt.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#202124] mb-1">Primary Cuisine</label>
                  <select
                    value={regForm.foodCategory}
                    onChange={(e) => setRegForm((p) => ({ ...p, foodCategory: e.target.value }))}
                    className={inputCls}
                  >
                    {VEGETARIAN_CUISINES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#202124] mb-1">Owner Full Name</label>
                  <input
                    required
                    value={regForm.ownerName}
                    onChange={(e) => setRegForm((p) => ({ ...p, ownerName: e.target.value }))}
                    placeholder="Vikram Shah"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#202124] mb-1">Phone Number</label>
                  <input
                    value={regForm.phone}
                    onChange={(e) => setRegForm((p) => ({ ...p, phone: e.target.value }))}
                    placeholder="+91 98765 43210"
                    className={inputCls}
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#202124] mb-1">Owner Email</label>
                  <input
                    type="email"
                    required
                    value={regForm.email}
                    onChange={(e) => setRegForm((p) => ({ ...p, email: e.target.value }))}
                    placeholder="vikram@spicegarden.com"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#202124] mb-1">Password (min 12 chars)</label>
                  <div className="relative">
                    <input
                      type={showRegPw ? 'text' : 'password'}
                      required
                      minLength={12}
                      value={regForm.password}
                      onChange={(e) => setRegForm((p) => ({ ...p, password: e.target.value }))}
                      placeholder="Create strong password"
                      className={`${inputCls} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowRegPw((v) => !v)}
                      aria-label={showRegPw ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#686B78] hover:text-[#202124]"
                    >
                      {showRegPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Initial Workspace Tier</label>
                <select
                  value={regForm.planCode}
                  onChange={(e) => setRegForm((p) => ({ ...p, planCode: e.target.value as any }))}
                  className={inputCls}
                >
                  <option value="STARTER">Starter Bistro (₹1,499/mo)</option>
                  <option value="PROFESSIONAL">Professional Growth (₹3,999/mo · Wait &amp; Play Included)</option>
                  <option value="ENTERPRISE">Enterprise Flagship (₹7,999/mo · Full Multi-Station)</option>
                </select>
              </div>

              <label className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-[#ECFDF5] border border-[#16803C]/25 cursor-pointer">
                <input
                  type="checkbox"
                  checked={regForm.vegetarianConfirmed}
                  onChange={(e) => setRegForm((p) => ({ ...p, vegetarianConfirmed: e.target.checked }))}
                  className="mt-0.5 accent-[#16803C] w-4 h-4 shrink-0"
                />
                <span className="text-xs text-[#202124] leading-relaxed font-medium">
                  I confirm that my restaurant serves exclusively vegetarian food, including no meat, fish, seafood, or eggs.
                </span>
              </label>

              <EdButton type="submit" disabled={regLoading || Boolean(regNotice)} className="w-full" size="lg">
                <Sparkles className="w-4 h-4" />
                {regLoading ? 'Please wait...' : regNotice ? 'Request received' : 'Create Account & Start Setup Wizard'}
              </EdButton>
            </fieldset>
          </form>

          <div className="text-center text-xs text-[#686B78]">
            Already have an EasyDine account?{' '}
            <button
              type="button"
              onClick={() => setAuthModal('LOGIN')}
              className="text-[#C45100] font-bold hover:underline"
            >
              Sign in
            </button>
          </div>
        </div>
      </EdDialog>
    </div>
  );
}

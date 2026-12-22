import { formAction as globalFormAction } from '../lib/async-action';
import { EdButton as GlobalButton } from '../components/ui/Primitives';
import { notifyMessage } from '../lib/action-feedback';
import { confirmAction } from '../components/ui/ConfirmAction';
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  ChefHat,
  Clock,
  Gamepad2,
  Globe,
  HandPlatter,
  HelpCircle,
  Minus,
  Plus,
  Receipt,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Ticket,
  Trash2,
  UtensilsCrossed,
  Wifi,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { DishVisual } from '../components/DishVisual';
import { BrandLogo } from '../components/ui/BrandLogo';
import { EdBadge, EdButton, EdCard, EdDialog, EdEmptyState, EdSearchBar, EdSkeleton } from '../components/ui/Primitives';
import { DietaryBadges, VegIndicator } from '../components/ui/VegIndicator';
import { apiFetch, getSocket, setCustomerSocketSession } from '../lib/api';
import { validateCustomerTableBootstrap } from '../lib/customer-bootstrap';
import { cloudinaryImageSrcSet } from '../lib/image-delivery';
import { t, type LanguageCode } from '../lib/i18n';
import { soundFx } from '../lib/sound';
import {
  VEGETARIAN_DIETARY_TAGS,
  extractItemDietaryTags,
  formatRestaurantTypeLabel,
  type VegetarianDietaryTag,
} from '../lib/vegetarian';

const WaitAndPlayHub = lazy(() => import('../components/games/WaitAndPlayHub').then((module) => ({ default: module.WaitAndPlayHub })));
const CustomerBillTab = lazy(() => import('../components/customer/CustomerBillTab').then((module) => ({ default: module.CustomerBillTab })));

interface MenuItem {
  id: string;
  category_id: string;
  category_name: string;
  station_name: string;
  name: string;
  description: string;
  price: number;
  discount_percent: number;
  image_url: string;
  svg_icon: string;
  is_veg: number;
  dietary_type?: string;
  dietaryTags?: string[];
  prep_time_mins: number;
  spice_level: string;
  allergens: string;
  is_bestseller: number;
  is_todays_special: number;
  is_available: number;
  variants: Array<{ name: string; priceDelta: number }>;
  addons: Array<{ name: string; price: number }>;
  customizations: string[];
}

interface CartItem {
  uid: string;
  menuItem: MenuItem;
  quantity: number;
  variantName: string;
  addonNames: string[];
  spiceLevel: string;
  specialInstructions: string;
  unitPrice: number;
}

interface CustomerAppProps {
  slug: string;
  tableNumber: string;
  qrToken?: string;
  initialTab?: 'MENU' | 'ORDERS' | 'PLAY' | 'SERVICES' | 'BILL';
}

export function CustomerApp({ slug, tableNumber, qrToken, initialTab = 'MENU' }: CustomerAppProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [verifiedQr, setVerifiedQr] = useState<{ original?: string; verified: string }>();
  const activeQr = verifiedQr && verifiedQr.original === qrToken ? verifiedQr.verified : qrToken;
  const [requiresPin, setRequiresPin] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [retrySeed, setRetrySeed] = useState(0);
  const [lang, setLang] = useState<LanguageCode>('en');
  useEffect(() => {
    const previous = document.documentElement.lang;
    document.documentElement.lang = lang;
    return () => { document.documentElement.lang = previous; };
  }, [lang]);
  const [tab, setTab] = useState<'MENU' | 'ORDERS' | 'PLAY' | 'SERVICES' | 'BILL'>(initialTab);

  const [restaurant, setRestaurant] = useState<any>(null);
  const [table, setTable] = useState<any>(null);
  const [tableSession, setTableSession] = useState<{ id: string; customerSessionId: string } | null>(null);
  const [categories, setCategories] = useState<any[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [reviews, setReviews] = useState<any[]>([]);

  // Menu filters
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('ALL');
  const [dietaryFilter, setDietaryFilter] = useState<'ALL' | VegetarianDietaryTag>('ALL');
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [helpNote, setHelpNote] = useState('');
  const [sendingHelp, setSendingHelp] = useState(false);

  // Customization & Cart
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [selVariant, setSelVariant] = useState('');
  const [selAddons, setSelAddons] = useState<string[]>([]);
  const [selSpice, setSelSpice] = useState('MEDIUM');
  const [selNotes, setSelNotes] = useState('');
  const [selQty, setSelQty] = useState(1);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [confirmedOrder, setConfirmedOrder] = useState<any | null>(null);
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; title: string; discountAmount: number } | null>(null);
  const [couponMsg, setCouponMsg] = useState('');
  const [orderSpecialNotes, setOrderSpecialNotes] = useState('');
  const [placingOrder, setPlacingOrder] = useState(false);

  // Live session data
  const [orders, setOrders] = useState<any[]>([]);
  const [serviceRequests, setServiceRequests] = useState<any[]>([]);
  const [bill, setBill] = useState<any>(null);
  const [payments, setPayments] = useState<any[]>([]);
  const [wifiModalOpen, setWifiModalOpen] = useState(false);

  const showToast = useCallback((msg: string) => {
    notifyMessage(msg);
  }, []);

  const clearVisit = useCallback(() => {
    setTableSession(null);
    setCart([]);
    setCartOpen(false);
    setOrders([]);
    setBill(null);
    setPayments([]);
    setServiceRequests([]);
    setError('This visit has ended. Scan the table QR code for a new visit.');
  }, []);

  const loadSessionState = useCallback(async (sessionId: string, signal?: AbortSignal) => {
    try {
      const data = await apiFetch<{ orders: any[]; serviceRequests: any[]; bill: any; payments: any[] }>(
        `/api/public/r/${encodeURIComponent(slug)}/session/${sessionId}`,
        { signal }
      );
      if (signal?.aborted) return;
      setOrders(Array.isArray(data?.orders) ? data.orders : []);
      setServiceRequests(Array.isArray(data?.serviceRequests) ? data.serviceRequests : []);
      setBill(data?.bill ?? null);
      setPayments(Array.isArray(data?.payments) ? data.payments : []);
    } catch (error: any) {
      if (!signal?.aborted && error.status === 403) clearVisit();
    }
  }, [slug, clearVisit]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setRequiresPin(false);
    const query = new URLSearchParams({ includeTables: 'false' });
    if (activeQr) query.set('qr', activeQr);
    const controller = new AbortController();
    apiFetch<any>(`/api/public/r/${encodeURIComponent(slug)}/table/${encodeURIComponent(tableNumber)}?${query}`, {
      signal: controller.signal,
    })
      .then((data) => {
        if (!active) return;
        const validated = validateCustomerTableBootstrap(data);
        setRestaurant(validated.restaurant);
        setTable(validated.table);
        setTableSession(validated.tableSession);
        setCategories(validated.categories);
        setMenuItems(validated.menuItems);
        setCampaigns(validated.campaigns);
        setReviews(validated.reviews);
        if (Array.isArray(validated.restaurant.languages) && validated.restaurant.languages.length > 0) {
          setLang((prev) =>
            validated.restaurant.languages!.includes(prev) ? prev : (validated.restaurant.languages![0] as LanguageCode)
          );
        }
        setLoading(false);
      })
      .catch((err: any) => {
        if (!active) return;
        if (err?.requiresPin) {
          setRequiresPin(true);
        }
        setError(err instanceof Error ? err.message : 'Unable to load table menu');
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [slug, tableNumber, activeQr, retrySeed]);

  useEffect(() => {
    if (!tableSession) return;
    setCustomerSocketSession(tableSession.id);
    const socket = getSocket();
    const controller = new AbortController();
    let refreshing = false;
    let refreshQueued = false;
    const refresh = async () => {
      if (refreshing) {
        refreshQueued = true;
        return;
      }
      refreshing = true;
      try {
        do {
          refreshQueued = false;
          await loadSessionState(tableSession.id, controller.signal);
        } while (refreshQueued && !controller.signal.aborted);
      } finally {
        refreshing = false;
      }
    };
    // Read after joining so updates cannot fall between the snapshot and subscription.
    // HTTP still works when the socket is unavailable or slow to authenticate.
    let fallback: ReturnType<typeof setTimeout>;
    const scheduleFallback = () => {
      clearTimeout(fallback);
      fallback = setTimeout(refresh, 500);
    };
    const onJoined = (payload: { tableSessionId: string }) => {
      if (payload.tableSessionId !== tableSession.id) return;
      clearTimeout(fallback);
      void refresh();
    };
    const onConnect = () => {
      socket.emit('join:table', { tableSessionId: tableSession.id });
    };
    const closed = (event: { tableSessionId:string }) => {
      if (event.tableSessionId === tableSession.id) clearVisit();
    };
    socket.on('session:closed', closed);
    socket.on('joined:table', onJoined);
    socket.on('connect', onConnect);
    socket.on('disconnect', scheduleFallback);
    scheduleFallback();
    if (socket.connected) onConnect();

    const onOrderUpdate = (updated: any) => {
      if (updated.customer_session_id && updated.customer_session_id !== tableSession.customerSessionId) return;
      if (refreshing) refreshQueued = true;
      setOrders((prev) => {
        const exists = prev.some((o) => o.id === updated.id);
        if (!exists && updated.customer_session_id !== tableSession?.customerSessionId) return prev;
        if (exists) return prev.map((o) => (o.id === updated.id ? updated : o));
        return [updated, ...prev];
      });
      soundFx.orderAlert();
      showToast(`Order ${updated.order_number}: ${updated.status.replace(/_/g, ' ')}`);
    };

    const onServiceUpdate = (sr: any) => {
      if (sr.customer_session_id && sr.customer_session_id !== tableSession.customerSessionId) return;
      if (refreshing) refreshQueued = true;
      setServiceRequests((prev) => {
        const exists = prev.some((s) => s.id === sr.id);
        if (!exists && sr.customer_session_id !== tableSession?.customerSessionId) return prev;
        if (exists) return prev.map((s) => (s.id === sr.id ? sr : s));
        return [sr, ...prev];
      });
    };

    const onBillUpdate = refresh;

    socket.on('order:updated', onOrderUpdate);
    socket.on('service:updated', onServiceUpdate);
    socket.on('bill:updated', onBillUpdate);
    socket.on('bill:paid', onBillUpdate);

    return () => {
      controller.abort();
      clearTimeout(fallback);
      socket.off('session:closed', closed);
      socket.off('joined:table', onJoined);
      socket.off('disconnect', scheduleFallback);
      socket.off('connect', onConnect);
      setCustomerSocketSession(null);
      socket.off('order:updated', onOrderUpdate);
      socket.off('service:updated', onServiceUpdate);
      socket.off('bill:updated', onBillUpdate);
      socket.off('bill:paid', onBillUpdate);
    };
  }, [tableSession, loadSessionState, showToast, clearVisit]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return menuItems.filter((m) => {
      if (activeCategory !== 'ALL' && m.category_id !== activeCategory) return false;
      if (dietaryFilter !== 'ALL') {
        const itemTags = extractItemDietaryTags(m);
        if (!itemTags.includes(dietaryFilter)) return false;
      }
      if (q) {
        return (
          m.name.toLowerCase().includes(q) ||
          m.description.toLowerCase().includes(q) ||
          m.category_name.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [menuItems, activeCategory, dietaryFilter, search]);

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of menuItems) {
      counts.set(item.category_id, (counts.get(item.category_id) || 0) + 1);
    }
    return counts;
  }, [menuItems]);

  const categoryThumbnails = useMemo(() => {
    const thumbs = new Map<string, string>();
    for (const item of menuItems) {
      if (item.image_url && !thumbs.has(item.category_id)) {
        thumbs.set(item.category_id, item.image_url);
      }
    }
    return thumbs;
  }, [menuItems]);

  const openCustomize = (item: MenuItem) => {
    setCustomizingItem(item);
    setSelVariant(item.variants[0]?.name || '');
    setSelAddons([]);
    setSelSpice(item.spice_level || 'MEDIUM');
    setSelNotes('');
    setSelQty(1);
  };

  const computeCustomPrice = (item: MenuItem, variantName: string, addonNames: string[]) => {
    const base = item.price * (1 - (item.discount_percent || 0) / 100);
    const vDelta = item.variants.find((v) => v.name === variantName)?.priceDelta || 0;
    const aDelta = addonNames.reduce((acc, aName) => acc + (item.addons.find((a) => a.name === aName)?.price || 0), 0);
    return Math.round((base + vDelta + aDelta) * 100) / 100;
  };

  const addToCart = () => {
    if (!customizingItem) return;
    const unitPrice = computeCustomPrice(customizingItem, selVariant, selAddons);
    const uid = `${customizingItem.id}|${selVariant}|${[...selAddons].sort().join(',')}|${selSpice}|${selNotes}`;

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.uid === uid);
      if (idx >= 0) {
        return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + selQty } : c));
      }
      return [
        ...prev,
        {
          uid,
          menuItem: customizingItem,
          quantity: selQty,
          variantName: selVariant,
          addonNames: [...selAddons],
          spiceLevel: selSpice,
          specialInstructions: selNotes,
          unitPrice,
        },
      ];
    });
    soundFx.tap();
    setCustomizingItem(null);
  };

  const quickAdd = (item: MenuItem) => {
    if (item.variants.length > 1 || item.addons.length > 0) {
      openCustomize(item);
      return;
    }
    const unitPrice = computeCustomPrice(item, item.variants[0]?.name || '', []);
    const uid = `${item.id}|${item.variants[0]?.name || ''}||${item.spice_level}|`;
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.uid === uid);
      if (idx >= 0) return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c));
      return [
        ...prev,
        {
          uid,
          menuItem: item,
          quantity: 1,
          variantName: item.variants[0]?.name || '',
          addonNames: [],
          spiceLevel: item.spice_level || 'MEDIUM',
          specialInstructions: '',
          unitPrice,
        },
      ];
    });
    soundFx.tap();
  };

  const decrementItemFromMenu = (item: MenuItem) => {
    setCart((prev) => {
      const matching = prev.filter((c) => c.menuItem.id === item.id);
      if (matching.length === 0) return prev;
      const targetUid = matching[matching.length - 1].uid;
      return prev
        .map((c) => (c.uid === targetUid ? { ...c, quantity: c.quantity - 1 } : c))
        .filter((c) => c.quantity > 0);
    });
  };

  const cartSubtotal = cart.reduce((acc, c) => acc + c.unitPrice * c.quantity, 0);
  const cartCount = cart.reduce((acc, c) => acc + c.quantity, 0);
  const discountAmt = appliedCoupon ? appliedCoupon.discountAmount : 0;
  const taxable = Math.max(0, cartSubtotal - discountAmt);
  const taxAmt = restaurant ? Math.round(taxable * (restaurant.taxRate / 100) * 100) / 100 : 0;
  const scAmt = restaurant ? Math.round(taxable * (restaurant.serviceChargeRate / 100) * 100) / 100 : 0;
  const cartTotal = Math.round((taxable + taxAmt + scAmt) * 100) / 100;

  const validateCoupon = async (codeToTry = couponInput) => {
    setCouponMsg('');
    if (!codeToTry.trim()) return;
    try {
      const res = await apiFetch<{ valid: boolean; coupon: { code: string; title: string; discountAmount: number } }>(
        `/api/public/r/${slug}/validate-coupon`,
        {
          method: 'POST',
          body: JSON.stringify({ code: codeToTry.trim(), subtotal: cartSubtotal }),
        }
      );
      setAppliedCoupon(res.coupon);
      setCouponInput(res.coupon.code);
      setCouponMsg(`Applied ${res.coupon.code} (-${restaurant.currencySymbol}${res.coupon.discountAmount})`);
    } catch (err) {
      setAppliedCoupon(null);
      setCouponMsg(err instanceof Error ? err.message : 'Invalid coupon');
    }
  };

  const orderInFlight = useRef(false);
  const orderAttempt = useRef<{ scope: string; key: string } | null>(null);
  const operatingMessage = {
    en: 'The restaurant is not accepting new orders. You can still view your orders or settle your bill.',
    gu: 'રેસ્ટોરન્ટ નવા ઓર્ડર સ્વીકારતું નથી. તમે તમારા ઓર્ડર જોઈ શકો છો અથવા બિલ ચૂકવી શકો છો.',
    hi: 'रेस्टोरेंट नए ऑर्डर नहीं ले रहा है। आप अपने ऑर्डर देख सकते हैं या बिल चुका सकते हैं।',
  }[lang];

  const placeOrder = async () => {
    if (!tableSession || cart.length === 0 || orderInFlight.current) return;
    if (restaurant?.acceptingOrders === false) {
      showToast(operatingMessage);
      return;
    }
    if (bill) {
      showToast('A bill has already been created for this table session.');
      return;
    }
    orderInFlight.current = true;
    setPlacingOrder(true);
    const scope = 'easydine-order:' + tableSession.customerSessionId;
    let pending = orderAttempt.current?.scope === scope ? orderAttempt.current.key : null;
    try {
      pending ??= sessionStorage.getItem(scope);
    } catch {
      /* Storage can be unavailable. */
    }
    const idempotencyKey = pending ?? 'ord_' + crypto.randomUUID();
    orderAttempt.current = { scope, key: idempotencyKey };
    try {
      sessionStorage.setItem(scope, idempotencyKey);
    } catch {
      /* The mounted view still tracks the attempt. */
    }
    const clearAttempt = () => {
      orderAttempt.current = null;
      try {
        sessionStorage.removeItem(scope);
      } catch {
        /* Storage can be unavailable. */
      }
    };
    try {
      const res = await apiFetch<{ order: any }>(`/api/public/r/${slug}/orders`, {
        method: 'POST',
        body: JSON.stringify({
          tableSessionId: tableSession.id,
          idempotencyKey,
          couponCode: appliedCoupon?.code || '',
          specialInstructions: orderSpecialNotes,
          items: cart.map((c) => ({
            menuItemId: c.menuItem.id,
            quantity: c.quantity,
            variantName: c.variantName,
            addonNames: c.addonNames,
            spiceLevel: c.spiceLevel,
            specialInstructions: c.specialInstructions,
          })),
        }),
      });
      clearAttempt();
      setCart([]);
      setAppliedCoupon(null);
      setCouponInput('');
      setOrderSpecialNotes('');
      setCartOpen(false);
      setConfirmedOrder(res.order);
      setOrders((prev) => (prev.some((o) => o.id === res.order.id) ? prev : [res.order, ...prev]));
      soundFx.orderAlert();
    } catch (err) {
      const httpStatus = (err as { status?: number } | null)?.status;
      if (httpStatus && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408) clearAttempt();
      else void loadSessionState(tableSession.id);
      showToast(err instanceof Error ? err.message : 'Order failed');
    } finally {
      orderInFlight.current = false;
      setPlacingOrder(false);
    }
  };

  const hasLiveServiceType = (type: string) =>
    serviceRequests.some((sr) => sr.type === type && sr.status !== 'COMPLETED');

  const sendServiceRequest = async (
    type: 'CALL_WAITER' | 'WATER' | 'EXTRA_PLATES' | 'CUTLERY' | 'NAPKINS' | 'ASSISTANCE' | 'REQUEST_BILL',
    note = ''
  ) => {
    if (!tableSession) return;
    if (hasLiveServiceType(type)) {
      showToast(`A ${type.replace(/_/g, ' ').toLowerCase()} request is already active for your table.`);
      return;
    }
    try {
      const res = await apiFetch<{ serviceRequest: any }>(`/api/public/r/${slug}/service-requests`, {
        method: 'POST',
        body: JSON.stringify({
          tableSessionId: tableSession.id,
          type,
          note,
        }),
      });
      setServiceRequests((prev) => [res.serviceRequest, ...prev]);
      soundFx.tap();
      showToast(`${type.replace(/_/g, ' ')} sent to Table ${table.tableNumber} waiter`);
      if (type === 'REQUEST_BILL') {
        loadSessionState(tableSession.id);
        setTab('BILL');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Request failed');
    }
  };

  const submitHelpRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tableSession || sendingHelp) return;
    setSendingHelp(true);
    try {
      await sendServiceRequest('ASSISTANCE', helpNote.trim() || `Assistance needed at Table ${table.tableNumber}`);
      setHelpNote('');
    } finally {
      setSendingHelp(false);
    }
  };

  const generateOrRefreshBill = async () => {
    if (!tableSession) return;
    try {
      const res = await apiFetch<{ bill: any }>(`/api/public/r/${slug}/bill/request`, {
        method: 'POST',
        body: JSON.stringify({
          tableSessionId: tableSession.id,
        }),
      });
      setBill(res.bill);
      showToast('Bill updated with your latest orders');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'No billable orders yet');
    }
  };

  // Loading Skeleton matching Menu layout
  if (loading) {
    return (
      <div className="customer-shell min-h-screen bg-[#F7F8FA]">
        <div className="h-14 bg-white border-b border-[#E5E7EB]" />
        <div className="max-w-5xl mx-auto px-4 py-4 space-y-4">
          <EdSkeleton className="h-44 sm:h-56 w-full rounded-3xl" />
          <EdSkeleton className="h-11 w-full rounded-xl" />
          <div className="flex gap-2 overflow-hidden">
            {[1, 2, 3, 4].map((i) => <EdSkeleton key={i} className="h-12 w-28 shrink-0 rounded-2xl" />)}
          </div>
          <div className="grid sm:grid-cols-2 gap-3.5">
            {[1, 2, 3, 4].map((i) => <EdSkeleton key={i} className="h-36 w-full rounded-2xl" />)}
          </div>
        </div>
      </div>
    );
  }

  // QR Entry / PIN Verification / Error Screen (Section 11)
  if (error || !restaurant || !table || !tableSession) {
    const handlePinVerify = async (e: React.FormEvent) => {
      e.preventDefault();
      setPinError('');
      setVerifyingPin(true);
      try {
        const res = await apiFetch<{ redirectUrl: string }>(`/api/public/r/${slug}/verify-table`, {
          method: 'POST',
          body: JSON.stringify({ tableNumber, diningPin: pinInput.trim() }),
        });
        const qrMatch = res.redirectUrl.match(/[?&]qr=([^&]+)/);
        if (qrMatch) {
          const decoded = decodeURIComponent(qrMatch[1]);
          window.history.replaceState({}, '', res.redirectUrl);
          setVerifiedQr({ original: qrToken, verified: decoded });
        }
      } catch (err) {
        setPinError(err instanceof Error ? err.message : 'Invalid Table PIN');
      } finally {
        setVerifyingPin(false);
      }
    };

    return (
      <div className="customer-shell min-h-screen bg-[#FFF9F3] flex flex-col items-center justify-center p-4 sm:p-6">
        <div className="max-w-md w-full bg-white border border-[#E5E7EB] rounded-3xl overflow-hidden shadow-[0_14px_40px_rgba(32,33,36,0.08)]">
          <div className="relative h-32 bg-[#FFF3E8] overflow-hidden">
            <img
              src="/src/assets/images/customer-cover-640.webp"
              alt="EasyDine Restaurant Dining"
              width={640}
              height={360}
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#202124]/80 via-[#202124]/30 to-transparent" />
            <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white text-[#16803C] text-[11px] font-bold shadow-xs">
                <UtensilsCrossed className="w-3.5 h-3.5" /> Restaurant Dine-In
              </div>
              <span className="px-2.5 py-1 rounded-full bg-[#FC8019] text-white font-mono text-xs font-bold shadow-xs">
                Table {tableNumber}
              </span>
            </div>
          </div>

          <div className="p-6 space-y-5">
            <div className="flex items-center justify-between gap-2">
              <BrandLogo size="sm" subtitle={slug.replace(/-/g, ' ')} language={lang} />
              <div className="flex items-center gap-1 bg-[#F7F8FA] border border-[#E5E7EB] rounded-xl p-1">
                {(['en', 'gu', 'hi'] as const).map((code) => (
                  <GlobalButton unstyled
                    key={code}
                    type="button"
                    onClick={() => setLang(code)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                      lang === code ? 'bg-[#FC8019] text-white' : 'text-[#686B78] hover:text-[#202124]'
                    }`}
                  >
                    {code === 'en' ? 'EN' : code === 'gu' ? 'ગુજ' : 'हिन्दी'}
                  </GlobalButton>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <h1 className="text-xl font-extrabold text-[#202124] tracking-tight">
                {requiresPin ? t(lang, 'welcomeTitle') : 'Unable to Open Table Menu'}
              </h1>
              <p className="text-xs sm:text-sm text-[#686B78] leading-relaxed">
                {requiresPin
                  ? `Enter the 4-digit Dining PIN shown on your Table ${tableNumber} stand to verify your seat and browse the digital menu.`
                  : error || 'This table QR session is invalid, expired, or currently unavailable.'}
              </p>
            </div>

            {requiresPin ? (
              <form onSubmit={globalFormAction(handlePinVerify)} className="space-y-3.5">
                <div>
                  <label htmlFor="table-pin-input" className="block text-xs font-semibold text-[#202124] mb-1.5">
                    4-Digit Table Dining PIN
                  </label>
                  <input
                    id="table-pin-input"
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={8}
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder="••••"
                    className="w-full px-4 py-3 rounded-2xl bg-[#F7F8FA] border border-[#E5E7EB] text-lg font-mono font-bold text-[#202124] text-center tracking-[0.4em] focus:outline-none focus:border-[#FC8019] focus:ring-2 focus:ring-[#FC8019]/15"
                  />
                </div>
                {pinError && (
                  <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-xs text-[#D92D20] font-medium">
                    {pinError}
                  </div>
                )}
                <EdButton type="submit" disabled={verifyingPin} className="w-full" size="lg">
                  {verifyingPin ? 'Verifying Table...' : 'Unlock Digital Menu'}
                </EdButton>
              </form>
            ) : (
              <div className="flex flex-col gap-2">
                <EdButton type="button" onClick={() => setRetrySeed((s) => s + 1)} className="w-full">
                  <RefreshCw className="w-4 h-4" /> Retry Connection
                </EdButton>
              </div>
            )}

            <a
              href="/"
              className="block text-center text-xs font-semibold text-[#C45100] hover:underline pt-1"
            >
              ← Back to Restaurants
            </a>
          </div>
        </div>
      </div>
    );
  }

  const sym = restaurant.currencySymbol || '₹';
  const enabledLanguages: LanguageCode[] =
    Array.isArray(restaurant.languages) && restaurant.languages.length > 0 ? restaurant.languages : ['en', 'gu', 'hi'];
  const restaurantTypeLabel = formatRestaurantTypeLabel(restaurant.restaurantType);
  const latestOrder = orders[0];
  const isAcceptingOrders = restaurant.acceptingOrders !== false;
  const accentStyle = restaurant.primaryColor
    ? ({ '--ed-rest-accent': restaurant.primaryColor } as CSSProperties)
    : undefined;

  const orderStageSteps = [
    { key: 'PENDING', label: 'Order Placed' },
    { key: 'ACCEPTED', label: 'Accepted' },
    { key: 'PREPARING', label: 'Preparing' },
    { key: 'READY', label: 'Ready' },
    { key: 'SERVED', label: 'Served' },
  ];

  const getStageIndex = (status: string) => {
    if (status === 'COMPLETED' || status === 'SERVED') return 4;
    if (status === 'READY') return 3;
    if (status === 'PREPARING' || status === 'PARTIALLY_READY') return 2;
    if (status === 'ACCEPTED') return 1;
    if (status === 'PENDING') return 0;
    return -1;
  };

  const showFoodImages = restaurant.showFoodImages !== false;
  const menuAppearance = restaurant.menuAppearance || 'cards';

  return (
    <div style={accentStyle} className="customer-shell min-h-screen bg-[#F7F8FA] text-[#202124]">
      {/* Compact Sticky Top Header */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-[#E5E7EB]">
        <div className="max-w-5xl mx-auto px-3.5 sm:px-6 h-14 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            {restaurant.logoUrl ? (
              <img
                src={restaurant.logoUrl}
                width={34}
                height={34}
                alt={restaurant.name}
                className="w-8.5 h-8.5 rounded-xl object-cover border border-[#E5E7EB] shrink-0"
              />
            ) : (
              <div className="w-8.5 h-8.5 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/25 flex items-center justify-center shrink-0">
                <VegIndicator size="md" />
              </div>
            )}
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-[#202124] truncate leading-tight">{restaurant.name}</div>
              <div className="text-[11px] text-[#686B78] truncate flex items-center gap-1.5">
                <span className="font-semibold text-[#C45100]">{t(lang, 'table')} {table.tableNumber}</span>
                <span>·</span>
                <span>{t(lang, 'dineIn')}</span>
                <span className="hidden sm:inline">· {table.floorName || 'Main Dining'}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <span
              className={`hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-bold border ${
                isAcceptingOrders
                  ? 'bg-[#ECFDF5] text-[#15803D] border-[#16803C]/20'
                  : 'bg-[#FEF2F2] text-[#D92D20] border-[#D92D20]/20'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${isAcceptingOrders ? 'bg-[#16803C]' : 'bg-[#D92D20]'}`} />
              {isAcceptingOrders ? t(lang, 'openNow') : t(lang, 'closedNow')}
            </span>

            {/* Language Selector */}
            <div className="flex items-center bg-[#F7F8FA] border border-[#E5E7EB] rounded-xl px-2 py-0.5 gap-1 min-h-[36px]">
              <Globe className="w-3.5 h-3.5 text-[#686B78]" aria-hidden="true" />
              <select
                aria-label="Language"
                value={lang}
                onChange={(e) => setLang(e.target.value as LanguageCode)}
                className="bg-transparent text-xs font-semibold text-[#202124] focus:outline-none cursor-pointer min-h-[28px] py-1"
              >
                {enabledLanguages.includes('en') && <option value="en">EN</option>}
                {enabledLanguages.includes('gu') && <option value="gu">ગુજરાતી</option>}
                {enabledLanguages.includes('hi') && <option value="hi">हिन्दी</option>}
              </select>
            </div>

            {restaurant.wifiSsid && restaurant.wifiVisible !== false && (
              <GlobalButton unstyled
                type="button"
                onClick={() => setWifiModalOpen(true)}
                className="p-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-[#686B78] hover:text-[#202124] min-h-[36px] min-w-[36px] flex items-center justify-center"
                title={t(lang, 'wifi')}
                aria-label={t(lang, 'wifi')}
              >
                <Wifi className="w-4 h-4" />
              </GlobalButton>
            )}

            <GlobalButton unstyled
              type="button"
              onClick={() => setHelpModalOpen(true)}
              className="px-2.5 py-1.5 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/30 text-[#C45100] hover:bg-[#FFE6CE] text-xs font-bold flex items-center gap-1 min-h-[36px]"
            >
              <HelpCircle className="w-3.5 h-3.5" />
              <span>{t(lang, 'help')}</span>
            </GlobalButton>
          </div>
        </div>

        {/* Desktop Sub-Navigation */}
        <nav aria-label="Customer navigation" className="hidden md:block border-t border-[#E5E7EB] bg-white">
          <div className="max-w-5xl mx-auto px-6 flex items-center gap-7 h-11 text-xs font-bold">
            {[
              { id: 'MENU', label: t(lang, 'menu'), icon: UtensilsCrossed },
              { id: 'ORDERS', label: `${t(lang, 'orders')}${orders.length ? ` (${orders.length})` : ''}`, icon: ChefHat },
              { id: 'PLAY', label: t(lang, 'waitAndPlay'), icon: Gamepad2 },
              { id: 'SERVICES', label: t(lang, 'services'), icon: Bell },
              { id: 'BILL', label: t(lang, 'bill'), icon: Receipt },
            ].map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <GlobalButton unstyled
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id as any)}
                  className={`flex items-center gap-1.5 h-full border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'border-[#FC8019] text-[#C45100]'
                      : 'border-transparent text-[#686B78] hover:text-[#202124]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {item.label}
                </GlobalButton>
              );
            })}
          </div>
        </nav>
      </header>


      <main className="max-w-5xl mx-auto px-3.5 sm:px-6 pt-4 space-y-5">
        {/* Live Active Order Status Strip (Non-overlapping, clean inline pill bar) */}
        {orders.length > 0 && tab === 'MENU' && latestOrder && (
          <div className="bg-white border border-[#FC8019]/30 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2.5 shadow-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-[#FC8019] shrink-0" aria-hidden="true" />
              <div className="text-xs min-w-0">
                <span className="font-mono font-bold text-[#202124]">{latestOrder.order_number}</span>
                <span className="text-[#686B78] mx-1.5">·</span>
                <span className="font-bold text-[#C45100]">{String(latestOrder.status).replace(/_/g, ' ')}</span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <GlobalButton unstyled
                type="button"
                onClick={() => setTab('ORDERS')}
                className="px-3 py-1.5 rounded-xl bg-[#FFF3E8] text-[#C45100] text-xs font-bold hover:bg-[#FFE6CE]"
              >
                {t(lang, 'trackOrder')}
              </GlobalButton>
              <GlobalButton unstyled
                type="button"
                onClick={() => setTab('PLAY')}
                className="px-3 py-1.5 rounded-xl bg-[#ECFDF5] text-[#15803D] text-xs font-bold hover:bg-[#D1FAE5] flex items-center gap-1"
              >
                <Gamepad2 className="w-3.5 h-3.5" /> Play
              </GlobalButton>
            </div>
          </div>
        )}

        {tab === 'MENU' && !isAcceptingOrders && (
          <div role="status" className="rounded-2xl bg-[#FFFBEB] border border-[#B45309]/25 p-3.5 text-xs text-[#B45309] font-medium flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{operatingMessage}</span>
          </div>
        )}

        {tab === 'MENU' && bill && (
          <div role="status" className="rounded-2xl bg-[#FFF3E8] border border-[#FC8019]/30 p-3.5 text-xs text-[#C45100] font-medium flex items-center justify-between gap-3">
            <span>Bill {bill.bill_number} has been generated for this session. Ordering is locked while settling your bill.</span>
            <EdButton size="sm" onClick={() => setTab('BILL')}>
              View Bill
            </EdButton>
          </div>
        )}

        {tab === 'MENU' && (
          <>
            {/* Restaurant Hero Cover Banner */}
            <div className="relative rounded-3xl overflow-hidden border border-[#E5E7EB] h-44 sm:h-56 shadow-sm bg-[#202124]">
              <img
                src={restaurant.coverImageUrl || '/src/assets/images/customer-cover-1280.webp'}
                srcSet={
                  restaurant.coverImageUrl
                    ? cloudinaryImageSrcSet(restaurant.coverImageUrl, [480, 800, 1200, 1600])
                    : '/src/assets/images/customer-cover-640.webp 640w, /src/assets/images/customer-cover-1280.webp 1280w'
                }
                sizes="(min-width: 1024px) 976px, calc(100vw - 28px)"
                width={1376}
                height={768}
                fetchPriority="high"
                alt={restaurant.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#121316]/90 via-[#121316]/45 to-transparent" />
              <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/95 text-[#16803C] text-[11px] font-bold shadow-xs">
                  <VegIndicator size="sm" /> {restaurantTypeLabel}
                </span>
                <span className="px-2.5 py-1 rounded-full bg-[#202124]/80 text-white text-[11px] font-semibold backdrop-blur-xs">
                  Table {table.tableNumber} · Dine-In
                </span>
              </div>

              <div className="absolute bottom-4 left-4 right-4 flex flex-wrap items-end justify-between gap-3">
                <div className="flex items-end gap-3 min-w-0">
                  {restaurant.logoUrl && (
                    <img
                      src={restaurant.logoUrl}
                      width={52}
                      height={52}
                      alt={`${restaurant.name} logo`}
                      className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl object-cover border-2 border-white bg-white shrink-0 shadow-md"
                    />
                  )}
                  <div className="min-w-0">
                    <h1 className="text-xl sm:text-3xl font-extrabold text-white tracking-tight truncate">
                      {restaurant.name}
                    </h1>
                    {restaurant.tagline && (
                      <p className="text-xs text-white/85 mt-0.5 line-clamp-1">{restaurant.tagline}</p>
                    )}
                    <div className="text-[11px] text-white/80 mt-1 flex items-center gap-2">
                      <Clock className="w-3 h-3" aria-hidden="true" />
                      <span>{restaurant.openingHours || 'Open for Dine-In'}</span>
                    </div>
                  </div>
                </div>

                <GlobalButton unstyled
                  type="button"
                  onClick={() => setTab('PLAY')}
                  className="hidden sm:inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#FC8019] hover:bg-[#E86D0C] text-white text-xs font-bold shadow-md shrink-0 cursor-pointer"
                >
                  <Gamepad2 className="w-4 h-4" /> Wait &amp; Play
                </GlobalButton>
              </div>
            </div>

            {/* Active Restaurant Promo Campaigns */}
            {campaigns.length > 0 && (
              <div className="flex gap-3 overflow-x-auto no-scrollbar pb-0.5">
                {campaigns.map((c) => (
                  <GlobalButton unstyled
                    key={c.id}
                    type="button"
                    onClick={() => setTab('PLAY')}
                    className="text-left p-3.5 rounded-2xl bg-[#FFF3E8] border border-[#FC8019]/25 hover:border-[#FC8019] transition-colors shrink-0 min-w-[230px] sm:flex-1"
                  >
                    <div className="text-[11px] font-bold text-[#C45100] flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5" /> {c.reward_text}
                    </div>
                    <div className="text-xs font-bold text-[#202124] mt-0.5">{c.title}</div>
                  </GlobalButton>
                ))}
              </div>
            )}

            {/* Search & Dietary Filters */}
            <div className="space-y-3">
              <EdSearchBar
                value={search}
                onChange={setSearch}
                placeholder={t(lang, 'searchPlaceholder')}
                ariaLabel={t(lang, 'searchPlaceholder')}
              />

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                <GlobalButton unstyled
                  type="button"
                  onClick={() => setDietaryFilter('ALL')}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    dietaryFilter === 'ALL'
                      ? 'bg-[#202124] text-white border-[#202124]'
                      : 'bg-white text-[#686B78] border-[#E5E7EB] hover:border-[#202124]/40'
                  }`}
                >
                  All dishes
                </GlobalButton>
                {VEGETARIAN_DIETARY_TAGS.map((tag) => {
                  const active = dietaryFilter === tag.code;
                  return (
                    <GlobalButton unstyled
                      key={tag.code}
                      type="button"
                      onClick={() => setDietaryFilter(active ? 'ALL' : tag.code)}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#ECFDF5] text-[#15803D] border-[#16803C]'
                          : 'bg-white text-[#686B78] border-[#E5E7EB] hover:border-[#16803C]/50'
                      }`}
                    >
                      {tag.label}
                    </GlobalButton>
                  );
                })}
              </div>
            </div>

            {/* Horizontally Scrollable Category Cards */}
            <div className="sticky top-14 md:top-[100px] z-20 bg-[#F7F8FA]/95 backdrop-blur-sm py-2 -mx-3.5 px-3.5 sm:-mx-6 sm:px-6 border-b border-[#E5E7EB]/60">
              <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar">
                <GlobalButton unstyled
                  type="button"
                  onClick={() => setActiveCategory('ALL')}
                  className={`flex items-center gap-2 px-3.5 py-2 rounded-2xl text-xs font-bold border whitespace-nowrap shrink-0 transition-all cursor-pointer min-h-[42px] ${
                    activeCategory === 'ALL'
                      ? 'bg-[#FC8019] text-white border-[#FC8019] shadow-xs'
                      : 'bg-white text-[#202124] border-[#E5E7EB] hover:border-[#FC8019]/40'
                  }`}
                >
                  <UtensilsCrossed className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t(lang, 'allCategories')} ({menuItems.length})</span>
                </GlobalButton>
                {categories.map((cat) => {
                  const active = activeCategory === cat.id;
                  const thumb = categoryThumbnails.get(cat.id);
                  const count = categoryCounts.get(cat.id) || 0;
                  return (
                    <GlobalButton unstyled
                      key={cat.id}
                      type="button"
                      onClick={() => setActiveCategory(cat.id)}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-2xl text-xs font-bold border whitespace-nowrap shrink-0 transition-all cursor-pointer min-h-[42px] ${
                        active
                          ? 'bg-[#FFF3E8] text-[#C45100] border-[#FC8019] shadow-xs'
                          : 'bg-white text-[#202124] border-[#E5E7EB] hover:border-[#FC8019]/40'
                      }`}
                    >
                      {thumb ? (
                        <img src={thumb} alt="" width={24} height={24} className="w-6 h-6 rounded-full object-cover shrink-0" />
                      ) : (
                        <span className="w-6 h-6 rounded-full bg-[#FFF3E8] text-[#FC8019] flex items-center justify-center text-[10px] font-bold shrink-0">
                          {String(cat.name || 'M')[0]}
                        </span>
                      )}
                      <span>{cat.name}</span>
                      <span className={`text-[10px] font-mono ${active ? 'text-[#C45100]' : 'text-[#686B78]'}`}>({count})</span>
                    </GlobalButton>
                  );
                })}
              </div>
            </div>

            {/* Section Heading & Count */}
            <div className="flex items-center justify-between">
              <h2 className="text-base sm:text-lg font-extrabold text-[#202124]">
                {activeCategory === 'ALL'
                  ? 'Menu'
                  : categories.find((c) => c.id === activeCategory)?.name || 'Dishes'}
              </h2>
              <span className="text-xs font-semibold text-[#686B78]">{filteredItems.length} dishes</span>
            </div>

            {/* Food Cards (Swiggy/Zomato Mobile-First Left Info / Right Image + Stepper) */}
            {filteredItems.length === 0 ? (
              <EdEmptyState
                icon={<UtensilsCrossed className="w-6 h-6" />}
                title="No matching dishes found"
                description="Try clearing your search or dietary tag filter to view all dishes on the menu."
                action={
                  <EdButton
                    size="sm"
                    onClick={() => {
                      setSearch('');
                      setActiveCategory('ALL');
                      setDietaryFilter('ALL');
                    }}
                  >
                    Show Full Menu
                  </EdButton>
                }
              />
            ) : (
              <div className={menuAppearance === 'list' ? 'space-y-3' : 'grid sm:grid-cols-2 gap-3.5 sm:gap-4'}>
                {filteredItems.map((item, index) => {
                  const discounted = Math.round(item.price * (1 - (item.discount_percent || 0) / 100));
                  const itemCartQty = cart
                    .filter((c) => c.menuItem.id === item.id)
                    .reduce((sum, c) => sum + c.quantity, 0);
                  const hasCustomizations = item.variants.length > 1 || item.addons.length > 0;
                  const canOrderMore = item.is_available === 1 && !bill && isAcceptingOrders;

                  return (
                    <div
                      key={item.id}
                      className={`bg-white border border-[#E5E7EB] rounded-2xl p-4 flex items-start justify-between gap-3.5 shadow-[0_2px_8px_rgba(32,33,36,0.04)] transition-shadow hover:shadow-md ${
                        item.is_available !== 1 ? 'opacity-65' : ''
                      }`}
                    >
                      {/* Left: Food Info */}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <VegIndicator size="sm" isVeg={item.is_veg === 1} />
                          <DietaryBadges tags={extractItemDietaryTags(item)} />
                          {item.is_todays_special === 1 && (
                            <EdBadge tone="orange">{t(lang, 'todaysSpecial')}</EdBadge>
                          )}
                          {item.is_bestseller === 1 && (
                            <EdBadge tone="warning">{t(lang, 'bestsellers')}</EdBadge>
                          )}
                        </div>

                        <h3 className="text-sm sm:text-base font-bold text-[#202124] leading-snug">{item.name}</h3>

                        <div className="flex items-baseline gap-2 font-mono">
                          <span className="text-sm sm:text-base font-extrabold text-[#202124]">
                            {sym}
                            {discounted}
                          </span>
                          {item.discount_percent > 0 && (
                            <span className="text-xs text-[#8A8D98] line-through">
                              {sym}
                              {item.price}
                            </span>
                          )}
                        </div>

                        {item.description && (
                          <p className="text-xs text-[#686B78] line-clamp-2 leading-relaxed">{item.description}</p>
                        )}

                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-[#686B78]">
                          {item.spice_level && <span>{item.spice_level.replace(/_/g, ' ')}</span>}
                          {item.allergens && <span>· Allergens: {item.allergens}</span>}
                          {hasCustomizations && item.is_available === 1 && (
                            <GlobalButton unstyled
                              type="button"
                              onClick={() => openCustomize(item)}
                              className="text-[#C45100] font-semibold hover:underline min-h-[32px] px-1 -mx-1 inline-flex items-center"
                            >
                              · {t(lang, 'customizable')}
                            </GlobalButton>
                          )}
                        </div>
                      </div>

                      {/* Right: Image + Anchored Add / Stepper Control */}
                      <div className="flex flex-col items-center shrink-0 w-28 sm:w-32">
                        {showFoodImages && (
                          <DishVisual
                            imageUrl={item.image_url}
                            svgIcon={item.svg_icon}
                            name={item.name}
                            isVeg={item.is_veg}
                            eager={index < 2}
                            sizes="128px"
                            className="w-28 h-24 sm:w-32 sm:h-28 rounded-2xl border border-[#E5E7EB]"
                          />
                        )}

                        <div className={`${showFoodImages ? '-mt-4 relative z-10' : ''} w-24 sm:w-28`}>
                          {item.is_available !== 1 ? (
                            <div className="w-full py-2 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/20 text-[#D92D20] text-[11px] font-bold text-center">
                              {t(lang, 'soldOut')}
                            </div>
                          ) : itemCartQty > 0 ? (
                            <div className="w-full flex items-center justify-between bg-[#FC8019] text-white rounded-xl shadow-md overflow-hidden min-h-[38px]">
                              <GlobalButton unstyled
                                type="button"
                                aria-label={`Decrease ${item.name} quantity`}
                                onClick={() => decrementItemFromMenu(item)}
                                className="w-8 h-9 flex items-center justify-center hover:bg-[#E86D0C] cursor-pointer"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </GlobalButton>
                              <span className="font-mono text-xs font-extrabold">{itemCartQty}</span>
                              <GlobalButton unstyled
                                type="button"
                                disabled={!canOrderMore}
                                aria-label={`Increase ${item.name} quantity`}
                                onClick={() => quickAdd(item)}
                                className="w-8 h-9 flex items-center justify-center hover:bg-[#E86D0C] disabled:opacity-50 cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </GlobalButton>
                            </div>
                          ) : (
                            <GlobalButton unstyled
                              type="button"
                              disabled={!canOrderMore}
                              onClick={() => quickAdd(item)}
                              className="w-full py-2 rounded-xl bg-white hover:bg-[#FFF3E8] border border-[#FC8019] text-[#C45100] text-xs font-extrabold shadow-sm min-h-[38px] disabled:opacity-50 cursor-pointer transition-colors"
                            >
                              + {t(lang, 'addToCart')}
                            </GlobalButton>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* Live Order Tracking (Section 17) */}
        {tab === 'ORDERS' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-extrabold text-[#202124]">{t(lang, 'orderTracking')}</h2>
                <p className="text-xs text-[#686B78]">Real-time kitchen updates for Table {table.tableNumber}</p>
              </div>
              <div className="flex items-center gap-2">
                <EdButton variant="secondary" size="sm" onClick={() => setTab('PLAY')}>
                  <Gamepad2 className="w-3.5 h-3.5" /> Wait &amp; Play
                </EdButton>
                {!bill && isAcceptingOrders && (
                  <EdButton size="sm" onClick={() => setTab('MENU')}>
                    + Add Items
                  </EdButton>
                )}
              </div>
            </div>

            {orders.length === 0 ? (
              <EdEmptyState
                icon={<ChefHat className="w-6 h-6" />}
                title={`No orders placed at Table ${table.tableNumber} yet`}
                description="Explore the menu and add your favorite dishes to start your table order."
                action={<EdButton onClick={() => setTab('MENU')}>Explore Menu</EdButton>}
              />
            ) : (
              orders.map((ord) => {
                const stageIdx = getStageIndex(ord.status);
                const isPartiallyReady = ord.status === 'PARTIALLY_READY';
                return (
                  <EdCard key={ord.id} className="p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-extrabold text-[#202124]">{ord.order_number}</span>
                          <EdBadge
                            tone={
                              ord.status === 'REJECTED' || ord.status === 'CANCELLED'
                                ? 'danger'
                                : ord.status === 'READY' || ord.status === 'SERVED' || ord.status === 'COMPLETED'
                                ? 'green'
                                : 'orange'
                            }
                          >
                            {isPartiallyReady ? 'PARTIALLY READY' : ord.status.replace(/_/g, ' ')}
                          </EdBadge>
                        </div>
                        <div className="text-xs text-[#686B78] mt-1">
                          Placed {ord.created_at ? new Date(ord.created_at).toLocaleTimeString() : 'just now'} · Total{' '}
                          <span className="font-mono font-semibold text-[#202124]">
                            {sym}
                            {Number(ord.total_amount).toFixed(2)}
                          </span>
                        </div>
                      </div>

                      {ord.status === 'PENDING' && !bill && (
                        <EdButton
                          variant="danger"
                          size="sm"
                          onClick={async () => {
                            if (!await confirmAction({ title: { en: 'Cancel this order?', gu: 'આ ઓર્ડર રદ કરવો છે?', hi: 'यह ऑर्डर रद्द करें?' }[lang], description: { en: 'This will cancel the pending order.', gu: 'આથી પેન્ડિંગ ઓર્ડર રદ થશે.', hi: 'इससे लंबित ऑर्डर रद्द हो जाएगा।' }[lang], confirmLabel: { en: 'Cancel order', gu: 'ઓર્ડર રદ કરો', hi: 'ऑर्डर रद्द करें' }[lang] })) return;
                            try {
                              const result = await apiFetch(`/api/public/r/${encodeURIComponent(slug)}/orders/${encodeURIComponent(ord.id)}/cancel`, {
                                method: 'POST',
                                body: JSON.stringify({ tableSessionId: tableSession.id }),
                              });
                              setOrders((current) => current.map((order) => (order.id === ord.id ? result.order : order)));
                            } catch (error) {
                              showToast(error instanceof Error ? error.message : 'Unable to cancel order');
                              void loadSessionState(tableSession.id);
                            }
                          }}
                        >
                          {{ en: 'Cancel order', gu: 'ઓર્ડર રદ કરો', hi: 'ऑर्डर रद्द करें' }[lang]}
                        </EdButton>
                      )}
                    </div>

                    {ord.status === 'REJECTED' ? (
                      <div className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-xs text-[#D92D20] font-medium">
                        Rejected: {ord.rejection_reason}
                      </div>
                    ) : (
                      <div className="grid grid-cols-5 gap-1.5 pt-1">
                        {orderStageSteps.map((st, idx) => {
                          const completed = stageIdx > idx || (stageIdx === idx && idx === 4);
                          const current = stageIdx === idx && idx < 4;
                          return (
                            <div key={st.key} className="text-center space-y-1.5">
                              <div
                                className={`h-2 rounded-full transition-colors ${
                                  completed ? 'bg-[#16803C]' : current ? 'bg-[#FC8019]' : 'bg-[#E5E7EB]'
                                }`}
                              />
                              <span
                                className={`text-[10px] sm:text-[11px] block leading-tight ${
                                  completed
                                    ? 'text-[#15803D] font-bold'
                                    : current
                                    ? 'text-[#C45100] font-bold'
                                    : 'text-[#8A8D98]'
                                }`}
                              >
                                {current && isPartiallyReady ? 'Partially Ready' : st.label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="divide-y divide-[#E5E7EB] border-t border-[#E5E7EB] pt-2">
                      {ord.items?.map((oi: any) => (
                        <div key={oi.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                          <div>
                            <span className="font-bold text-[#202124]">
                              {oi.quantity}× {oi.item_name}
                            </span>
                            {oi.variant_name && <span className="text-[#686B78] ml-1">({oi.variant_name})</span>}
                            <div className="text-[11px] text-[#686B78]">
                              {oi.spice_level} {oi.special_instructions ? `· ${oi.special_instructions}` : ''}
                            </div>
                          </div>
                          <EdBadge tone={oi.status === 'READY' || oi.status === 'SERVED' ? 'green' : 'neutral'}>
                            {oi.status}
                          </EdBadge>
                        </div>
                      ))}
                    </div>
                  </EdCard>
                );
              })
            )}

            {/* While Waiting Prompt */}
            <div className="p-5 rounded-2xl bg-gradient-to-r from-[#FFF3E8] to-[#ECFDF5] border border-[#FC8019]/25 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-sm font-extrabold text-[#202124]">{t(lang, 'taglinePlay')}</div>
                <div className="text-xs text-[#686B78] mt-0.5">
                  Play Spice Quiz, Spin &amp; Win, or Table Challenge while our kitchen prepares your dishes.
                </div>
              </div>
              <EdButton onClick={() => setTab('PLAY')}>
                <Gamepad2 className="w-4 h-4" /> Play Games
              </EdButton>
            </div>
          </div>
        )}

        {/* Wait & Play Games (Section 19) */}
        {tab === 'PLAY' && (
          <div className="space-y-4">
            {orders.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl bg-white border border-[#E5E7EB] shadow-xs">
                <div className="text-xs text-[#686B78]">
                  Order <span className="font-mono font-bold text-[#C45100]">{latestOrder?.order_number}</span> status:{' '}
                  <span className="font-bold text-[#202124]">{String(latestOrder?.status || '').replace(/_/g, ' ')}</span>
                </div>
                <EdButton variant="secondary" size="sm" onClick={() => setTab('ORDERS')}>
                  {t(lang, 'trackOrder')}
                </EdButton>
              </div>
            )}
            <Suspense fallback={<EdSkeleton className="h-64 w-full" />}>
              <WaitAndPlayHub
                slug={slug}
                tableNumber={table.tableNumber}
                tableSessionId={tableSession.id}
                onApplyCoupon={(code) => {
                  setCouponInput(code);
                  setTab('MENU');
                  setCartOpen(true);
                  validateCoupon(code);
                }}
              />
            </Suspense>
          </div>
        )}

        {/* Table Help & Service Requests (Section 18) */}
        {tab === 'SERVICES' && (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-extrabold text-[#202124]">Table {table.tableNumber} Help &amp; Service</h2>
              <p className="text-xs text-[#686B78] mt-0.5">
                Request water, extra plates, waiter assistance, or your bill directly to your assigned table server.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {[
                { type: 'CALL_WAITER', label: t(lang, 'callWaiter') },
                { type: 'WATER', label: t(lang, 'requestWater') },
                { type: 'EXTRA_PLATES', label: t(lang, 'extraPlates') },
                { type: 'CUTLERY', label: t(lang, 'cutlery') },
                { type: 'NAPKINS', label: t(lang, 'napkins') },
                { type: 'ASSISTANCE', label: t(lang, 'assistance') },
                { type: 'REQUEST_BILL', label: t(lang, 'requestBill') },
              ].map((btn) => {
                const active = hasLiveServiceType(btn.type);
                return (
                  <GlobalButton unstyled
                    key={btn.type}
                    type="button"
                    disabled={active}
                    onClick={() => sendServiceRequest(btn.type as any)}
                    className={`p-4 rounded-2xl border text-left transition-all min-h-[82px] flex flex-col justify-between cursor-pointer ${
                      active
                        ? 'bg-[#FFF3E8] border-[#FC8019] opacity-85 cursor-not-allowed'
                        : 'bg-white border-[#E5E7EB] hover:border-[#FC8019] hover:shadow-xs'
                    }`}
                  >
                    <div className="flex items-center justify-between w-full">
                      <HandPlatter className="w-5 h-5 text-[#FC8019]" aria-hidden="true" />
                      {active && <EdBadge tone="orange">Sent</EdBadge>}
                    </div>
                    <span className="text-xs sm:text-sm font-bold text-[#202124] mt-2">{btn.label}</span>
                  </GlobalButton>
                );
              })}
            </div>

            <div className="space-y-3">
              <h3 className="text-sm font-bold text-[#202124]">Active &amp; Recent Requests</h3>
              {serviceRequests.length === 0 ? (
                <EdEmptyState
                  icon={<Bell className="w-5 h-5" />}
                  title="No active service requests"
                  description="Tap any service card above or use the Help button in the top bar whenever you need assistance."
                />
              ) : (
                <div className="space-y-2.5">
                  {serviceRequests.map((sr) => {
                    const statusLabel =
                      sr.status === 'COMPLETED'
                        ? 'Request Completed'
                        : sr.status === 'IN_PROGRESS'
                        ? 'Assistance in Progress'
                        : sr.status === 'ACCEPTED'
                        ? 'Waiter Assigned'
                        : 'Request Sent';
                    const tone =
                      sr.status === 'COMPLETED'
                        ? 'green'
                        : sr.status === 'IN_PROGRESS'
                        ? 'info'
                        : sr.status === 'ACCEPTED'
                        ? 'warning'
                        : 'orange';

                    return (
                      <EdCard key={sr.id} className="p-4 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-[#202124]">{sr.type.replace(/_/g, ' ')}</div>
                          {sr.note && <div className="text-xs text-[#686B78] mt-0.5">{sr.note}</div>}
                          <div className="text-[11px] text-[#686B78] mt-1">
                            {new Date(sr.created_at).toLocaleTimeString()}
                            {sr.accepted_by_name ? ` · Waiter: ${sr.accepted_by_name}` : ''}
                          </div>
                        </div>
                        <EdBadge tone={tone as any}>{statusLabel}</EdBadge>
                      </EdCard>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Billing, Checkout & Receipts (Sections 21 & 22) */}
        {tab === 'BILL' && (
          <Suspense fallback={<EdSkeleton className="h-72 w-full max-w-2xl mx-auto" />}>
            <CustomerBillTab
              slug={slug}
              lang={lang}
              sym={sym}
              restaurant={restaurant}
              table={table}
              tableSession={tableSession}
              orders={orders}
              bill={bill}
              payments={payments}
              reviews={reviews}
              onBillUpdated={setBill}
              onPaymentAdded={(payment) => setPayments((prev) => [payment, ...prev])}
              onReviewAdded={(review) => setReviews((prev) => [review, ...prev])}
              onGenerateOrRefreshBill={generateOrRefreshBill}
              showToast={showToast}
            />
          </Suspense>
        )}

        <div className="pt-6 pb-2 flex items-center justify-center gap-2 text-[11px] text-[#686B78]">
          <span>Powered by</span>
          <img
            src="/ED_logo.png"
            alt="EasyDine"
            width={1000}
            height={370}
            loading="lazy"
            decoding="async"
            className="h-6 w-auto object-contain bg-transparent"
          />
        </div>
      </main>

      {/* Sticky Cart Summary Bar (Section 14) */}
      {cartCount > 0 && !cartOpen && tab === 'MENU' && (
        <div className="fixed bottom-[72px] md:bottom-5 left-3.5 right-3.5 z-30 max-w-xl mx-auto pb-[env(safe-area-inset-bottom)]">
          <GlobalButton unstyled
            type="button"
            onClick={() => setCartOpen(true)}
            className="ed-animate-in w-full px-5 py-3.5 rounded-2xl bg-[#FC8019] hover:bg-[#E86D0C] text-white shadow-[0_12px_30px_rgba(252,128,25,0.35)] flex items-center justify-between font-bold text-sm cursor-pointer transition-colors"
          >
            <span className="flex items-center gap-2.5">
              <ShoppingBag className="w-4 h-4" aria-hidden="true" />
              <span>
                {cartCount} {t(lang, 'itemsInCart')} · <span className="font-mono">{sym}{cartTotal.toFixed(0)}</span>
              </span>
            </span>
            <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-extrabold">
              {t(lang, 'viewCart')} →
            </span>
          </GlobalButton>
        </div>
      )}

      {/* Mobile Bottom Navigation Bar (Section 20) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#E5E7EB] grid grid-cols-5 h-16 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_rgba(32,33,36,0.06)]"
      >
        {[
          { id: 'MENU', label: t(lang, 'menu'), icon: UtensilsCrossed },
          { id: 'ORDERS', label: t(lang, 'orders'), icon: Clock, badge: orders.length },
          { id: 'PLAY', label: 'Games', icon: Gamepad2 },
          { id: 'SERVICES', label: t(lang, 'help'), icon: Bell },
          { id: 'BILL', label: 'Bill', icon: Receipt },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <GlobalButton unstyled
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as any)}
              className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition-colors cursor-pointer ${
                active ? 'text-[#FC8019]' : 'text-[#686B78]'
              }`}
            >
              {active && <span className="absolute top-0 inset-x-4 h-0.5 rounded-full bg-[#FC8019]" />}
              <div className="relative">
                <Icon className="w-5 h-5" aria-hidden="true" />
                {item.badge ? (
                  <span className="absolute -top-1.5 -right-2 px-1 min-w-[16px] h-4 rounded-full bg-[#FC8019] text-white text-[9px] font-mono flex items-center justify-center">
                    {item.badge}
                  </span>
                ) : null}
              </div>
              <span className="truncate max-w-[64px]">{item.label}</span>
            </GlobalButton>
          );
        })}
      </nav>

      {/* Food Customization Bottom Sheet / Dialog (Section 13) */}
      <EdDialog
        open={Boolean(customizingItem)}
        onClose={() => setCustomizingItem(null)}
        title={customizingItem?.name || 'Customize Dish'}
        subtitle={customizingItem ? `Base price ${sym}${customizingItem.price} · ${customizingItem.is_veg === 1 ? 'Vegetarian' : 'Non-vegetarian'}` : undefined}
        maxWidth="max-w-lg"
      >
        {customizingItem && (
          <div className="space-y-5">
            <div className="flex items-start gap-3.5 p-3 rounded-2xl bg-[#FFF9F3] border border-[#E5E7EB]">
              <DishVisual
                imageUrl={customizingItem.image_url}
                svgIcon={customizingItem.svg_icon}
                name={customizingItem.name}
                className="w-20 h-20 rounded-xl shrink-0"
              />
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-1.5">
                  <VegIndicator size="sm" isVeg={customizingItem.is_veg === 1} />
                  <span className="font-bold text-sm text-[#202124]">{customizingItem.name}</span>
                </div>
                <p className="text-xs text-[#686B78] leading-relaxed">{customizingItem.description}</p>
              </div>
            </div>

            {customizingItem.variants.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#202124]">Portion / Variant</span>
                  <EdBadge tone="orange">Required</EdBadge>
                </div>
                <div className="space-y-2" role="radiogroup" aria-label="Portion or Variant">
                  {customizingItem.variants.map((v) => {
                    const selected = selVariant === v.name;
                    return (
                      <GlobalButton unstyled
                        key={v.name}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setSelVariant(v.name)}
                        className={`w-full px-4 py-3 rounded-xl border text-xs flex justify-between items-center cursor-pointer transition-colors ${
                          selected
                            ? 'bg-[#FFF3E8] border-[#FC8019] text-[#202124] font-bold'
                            : 'bg-white border-[#E5E7EB] text-[#202124]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <span
                            className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                              selected ? 'border-[#FC8019]' : 'border-[#D1D5DB]'
                            }`}
                          >
                            {selected && <span className="w-2 h-2 rounded-full bg-[#FC8019]" />}
                          </span>
                          <span>{v.name}</span>
                        </span>
                        <span className="font-mono font-semibold text-[#C45100]">
                          {v.priceDelta > 0 ? `+${sym}${v.priceDelta}` : 'Included'}
                        </span>
                      </GlobalButton>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#202124]">Preparation Spice Level</span>
                <span className="text-[11px] text-[#686B78]">Optional</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {['MILD', 'MEDIUM', 'EXTRA_SPICY'].map((sp) => (
                  <GlobalButton unstyled
                    key={sp}
                    type="button"
                    onClick={() => setSelSpice(sp)}
                    className={`py-2.5 rounded-xl border text-xs font-bold cursor-pointer ${
                      selSpice === sp
                        ? 'bg-[#FC8019] border-[#FC8019] text-white'
                        : 'bg-white border-[#E5E7EB] text-[#686B78]'
                    }`}
                  >
                    {sp.replace('_', ' ')}
                  </GlobalButton>
                ))}
              </div>
            </div>

            {customizingItem.addons.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#202124]">Add-ons</span>
                  <span className="text-[11px] text-[#686B78]">Optional</span>
                </div>
                <div className="space-y-2">
                  {customizingItem.addons.map((a) => {
                    const checked = selAddons.includes(a.name);
                    return (
                      <GlobalButton unstyled
                        key={a.name}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() =>
                          setSelAddons((prev) => (checked ? prev.filter((x) => x !== a.name) : [...prev, a.name]))
                        }
                        className={`w-full px-4 py-3 rounded-xl border text-xs flex justify-between items-center cursor-pointer transition-colors ${
                          checked
                            ? 'bg-[#FFF3E8] border-[#FC8019] text-[#202124] font-bold'
                            : 'bg-white border-[#E5E7EB] text-[#202124]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <span
                            className={`w-4 h-4 rounded border flex items-center justify-center ${
                              checked ? 'bg-[#FC8019] border-[#FC8019] text-white' : 'border-[#D1D5DB]'
                            }`}
                          >
                            {checked && <span className="text-[10px]">✓</span>}
                          </span>
                          <span>{a.name}</span>
                        </span>
                        <span className="font-mono font-semibold text-[#C45100]">+{sym}{a.price}</span>
                      </GlobalButton>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <label htmlFor="custom-notes" className="block text-xs font-bold text-[#202124] mb-1.5">
                Special Kitchen Instructions
              </label>
              <input
                id="custom-notes"
                type="text"
                value={selNotes}
                onChange={(e) => setSelNotes(e.target.value)}
                placeholder="e.g. Less oil, Jain prep, extra mint chutney..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124]"
              />
            </div>

            <div className="flex items-center gap-3 pt-1">
              <div className="flex items-center border border-[#E5E7EB] rounded-xl bg-[#F7F8FA] min-h-[46px]">
                <GlobalButton unstyled
                  type="button"
                  aria-label="Decrease quantity"
                  onClick={() => setSelQty((q) => Math.max(1, q - 1))}
                  className="px-3 py-2 text-[#202124] cursor-pointer"
                >
                  <Minus className="w-4 h-4" />
                </GlobalButton>
                <span className="font-mono text-sm font-bold w-6 text-center">{selQty}</span>
                <GlobalButton unstyled
                  type="button"
                  aria-label="Increase quantity"
                  onClick={() => setSelQty((q) => q + 1)}
                  className="px-3 py-2 text-[#202124] cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                </GlobalButton>
              </div>
              <EdButton onClick={addToCart} className="flex-1" size="lg">
                Add to Cart · {sym}
                {(computeCustomPrice(customizingItem, selVariant, selAddons) * selQty).toFixed(0)}
              </EdButton>
            </div>
          </div>
        )}
      </EdDialog>

      {/* Cart Drawer / Bottom Sheet (Section 15) */}
      <EdDialog
        open={cartOpen}
        onClose={() => setCartOpen(false)}
        title={`Your Dine-In Cart`}
        subtitle={`${restaurant.name} · Table ${table.tableNumber}`}
        maxWidth="max-w-lg"
      >
        {cart.length === 0 ? (
          <EdEmptyState
            icon={<ShoppingBag className="w-6 h-6" />}
            title={t(lang, 'emptyCart')}
            description="Add dishes from the menu to place your table order."
          />
        ) : (
          <div className="space-y-4">
            <div className="space-y-3 divide-y divide-[#E5E7EB]">
              {cart.map((c) => (
                <div key={c.uid} className="pt-3 first:pt-0 flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <DishVisual
                      imageUrl={c.menuItem.image_url}
                      svgIcon={c.menuItem.svg_icon}
                      name={c.menuItem.name}
                      className="w-14 h-14 rounded-xl shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <VegIndicator size="sm" isVeg={c.menuItem.is_veg === 1} />
                        <span className="text-sm font-bold text-[#202124] truncate">{c.menuItem.name}</span>
                      </div>
                      <div className="text-[11px] text-[#686B78] mt-0.5">
                        {c.variantName ? `${c.variantName} · ` : ''}
                        {c.spiceLevel}
                        {c.addonNames.length > 0 && ` · +${c.addonNames.join(', ')}`}
                      </div>
                      {c.specialInstructions && (
                        <div className="text-[11px] text-[#C45100] mt-0.5">Note: {c.specialInstructions}</div>
                      )}
                      <div className="text-xs font-mono font-bold text-[#202124] mt-1">
                        {sym}
                        {(c.unitPrice * c.quantity).toFixed(0)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="flex items-center border border-[#E5E7EB] rounded-xl bg-[#F7F8FA]">
                      <GlobalButton unstyled
                        type="button"
                        aria-label={`Decrease ${c.menuItem.name}`}
                        onClick={() =>
                          setCart((prev) =>
                            prev
                              .map((x) => (x.uid === c.uid ? { ...x, quantity: x.quantity - 1 } : x))
                              .filter((x) => x.quantity > 0)
                          )
                        }
                        className="w-7 h-8 flex items-center justify-center text-[#202124] cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </GlobalButton>
                      <span className="font-mono text-xs font-bold w-5 text-center">{c.quantity}</span>
                      <GlobalButton unstyled
                        type="button"
                        aria-label={`Increase ${c.menuItem.name}`}
                        onClick={() =>
                          setCart((prev) => prev.map((x) => (x.uid === c.uid ? { ...x, quantity: x.quantity + 1 } : x)))
                        }
                        className="w-7 h-8 flex items-center justify-center text-[#202124] cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </GlobalButton>
                    </div>
                    <GlobalButton unstyled
                      type="button"
                      aria-label={`Remove ${c.menuItem.name}`}
                      onClick={() => setCart((prev) => prev.filter((x) => x.uid !== c.uid))}
                      className="p-2 rounded-xl text-[#686B78] hover:text-[#D92D20] hover:bg-[#FEF2F2]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </GlobalButton>
                  </div>
                </div>
              ))}
            </div>

            {/* Coupon */}
            <div className="pt-2 border-t border-[#E5E7EB]">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={couponInput}
                  onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                  placeholder="Promo or Wait & Play code..."
                  aria-label="Coupon code"
                  className="flex-1 px-3 py-2 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono text-[#202124]"
                />
                <EdButton variant="outline" size="sm" onClick={() => validateCoupon()}>
                  <Ticket className="w-3.5 h-3.5 text-[#FC8019]" /> Apply
                </EdButton>
              </div>
              {couponMsg && <p className="text-xs text-[#15803D] font-medium mt-1.5">{couponMsg}</p>}
            </div>

            <input
              type="text"
              value={orderSpecialNotes}
              onChange={(e) => setOrderSpecialNotes(e.target.value)}
              placeholder="Order-wide cooking instructions (optional)..."
              aria-label="Order special instructions"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124]"
            />

            <div className="bg-[#FFF9F3] border border-[#E5E7EB] rounded-2xl p-4 space-y-1.5 text-xs font-mono">
              <div className="flex justify-between text-[#686B78]">
                <span>Item Subtotal</span>
                <span>
                  {sym}
                  {cartSubtotal.toFixed(2)}
                </span>
              </div>
              {discountAmt > 0 && (
                <div className="flex justify-between text-[#15803D]">
                  <span>Discount</span>
                  <span>
                    -{sym}
                    {discountAmt.toFixed(2)}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-[#686B78]">
                <span>Est. GST ({restaurant.taxRate}%)</span>
                <span>
                  {sym}
                  {taxAmt.toFixed(2)}
                </span>
              </div>
              {scAmt > 0 && (
                <div className="flex justify-between text-[#686B78]">
                  <span>Service Charge ({restaurant.serviceChargeRate}%)</span>
                  <span>
                    {sym}
                    {scAmt.toFixed(2)}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-[#202124] font-extrabold text-sm pt-2 border-t border-[#E5E7EB]">
                <span>{t(lang, 'estimatedTotal')}</span>
                <span>
                  {sym}
                  {cartTotal.toFixed(2)}
                </span>
              </div>
              <p className="text-[10px] font-sans text-[#686B78] pt-1">
                Final authoritative total is confirmed by the restaurant upon order &amp; bill generation.
              </p>
            </div>

            <EdButton disabled={placingOrder} onClick={placeOrder} className="w-full" size="lg">
              {placingOrder ? 'Sending Order to Kitchen...' : `${t(lang, 'placeOrder')} · ${sym}${cartTotal.toFixed(0)}`}
            </EdButton>
          </div>
        )}
      </EdDialog>

      {/* Order Confirmation Modal (Section 16 — Shown ONLY after backend confirmation) */}
      <EdDialog
        open={Boolean(confirmedOrder)}
        onClose={() => setConfirmedOrder(null)}
        title={t(lang, 'orderConfirmed')}
        subtitle={`Table ${table.tableNumber} · ${restaurant.name}`}
        maxWidth="max-w-md"
      >
        {confirmedOrder && (
          <div className="space-y-4 text-center">
            <div className="w-14 h-14 rounded-full bg-[#ECFDF5] border border-[#16803C]/25 text-[#16803C] flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <div>
              <div className="text-xs font-semibold text-[#686B78]">Order Reference</div>
              <div className="text-xl font-mono font-extrabold text-[#202124] mt-0.5">{confirmedOrder.order_number}</div>
              <div className="mt-1.5">
                <EdBadge tone="orange">{String(confirmedOrder.status || 'PENDING').replace(/_/g, ' ')}</EdBadge>
              </div>
            </div>
            {Array.isArray(confirmedOrder.items) && confirmedOrder.items.length > 0 && (
              <div className="text-left p-3.5 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] space-y-1.5 text-xs">
                {confirmedOrder.items.map((oi: any, i: number) => (
                  <div key={oi.id || i} className="flex justify-between">
                    <span className="font-semibold text-[#202124]">
                      {oi.quantity}× {oi.item_name}
                    </span>
                    <span className="text-[#686B78]">{oi.variant_name || ''}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <EdButton
                variant="outline"
                onClick={() => {
                  setConfirmedOrder(null);
                  setTab('MENU');
                }}
              >
                {t(lang, 'continueBrowsing')}
              </EdButton>
              <EdButton
                onClick={() => {
                  setConfirmedOrder(null);
                  setTab('ORDERS');
                }}
              >
                {t(lang, 'trackOrder')}
              </EdButton>
            </div>
          </div>
        )}
      </EdDialog>

      {/* Wi-Fi Dialog */}
      <EdDialog
        open={wifiModalOpen}
        onClose={() => setWifiModalOpen(false)}
        title={`${restaurant.name} Wi-Fi`}
        maxWidth="max-w-sm"
      >
        <div className="text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#FFF3E8] text-[#FC8019] flex items-center justify-center mx-auto">
            <Wifi className="w-6 h-6" />
          </div>
          <div className="p-4 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs font-mono space-y-1.5">
            <div>
              Network: <span className="text-[#202124] font-bold">{restaurant.wifiSsid}</span>
            </div>
            <div>
              Password: <span className="text-[#C45100] font-bold">{restaurant.wifiPassword}</span>
            </div>
          </div>
          <EdButton variant="outline" onClick={() => setWifiModalOpen(false)} className="w-full">
            Close
          </EdButton>
        </div>
      </EdDialog>

      {/* Customer Help Dialog (Section 18) */}
      <EdDialog
        open={helpModalOpen}
        onClose={() => setHelpModalOpen(false)}
        title={`Table ${table.tableNumber} Help & Assistance`}
        subtitle="Send a direct request to your assigned table waiter"
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <form onSubmit={globalFormAction(submitHelpRequest)} className="space-y-3">
            <input
              type="text"
              value={helpNote}
              onChange={(e) => setHelpNote(e.target.value)}
              placeholder="Optional note (e.g. menu question, extra chair, water)..."
              aria-label="Help note"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#202124]"
            />
            <EdButton type="submit" disabled={sendingHelp || hasLiveServiceType('ASSISTANCE')} className="w-full">
              {sendingHelp
                ? 'Sending Request...'
                : hasLiveServiceType('ASSISTANCE')
                ? 'Help Request Already Active'
                : 'Request Help'}
            </EdButton>
          </form>

          {serviceRequests.filter((sr) => sr.type === 'ASSISTANCE').length > 0 && (
            <div className="pt-3 border-t border-[#E5E7EB] space-y-2">
              <div className="text-xs font-bold text-[#686B78]">Your Help Request Status</div>
              {serviceRequests
                .filter((sr) => sr.type === 'ASSISTANCE')
                .slice(0, 3)
                .map((sr) => (
                  <div key={sr.id} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#202124]">
                        {sr.status === 'IN_PROGRESS'
                          ? 'Assistance in Progress'
                          : sr.status === 'ACCEPTED'
                          ? 'Waiter Assigned'
                          : sr.status === 'COMPLETED'
                          ? 'Request Completed'
                          : 'Request Sent'}
                      </span>
                      <EdBadge
                        tone={
                          sr.status === 'COMPLETED'
                            ? 'green'
                            : sr.status === 'IN_PROGRESS'
                            ? 'info'
                            : sr.status === 'ACCEPTED'
                            ? 'warning'
                            : 'orange'
                        }
                      >
                        {sr.status.replace(/_/g, ' ')}
                      </EdBadge>
                    </div>
                    {sr.note && <div className="text-[#686B78]">{sr.note}</div>}
                    {sr.accepted_by_name && (
                      <div className="text-[11px] font-semibold text-[#15803D]">Waiter: {sr.accepted_by_name}</div>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>
      </EdDialog>
    </div>
  );
}

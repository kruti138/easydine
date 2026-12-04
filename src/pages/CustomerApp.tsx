import {
  Bell,
  CheckCircle2,
  ChefHat,
  Clock,
  CreditCard,
  FileText,
  Gamepad2,
  Globe,
  HandPlatter,
  HelpCircle,
  Minus,
  Plus,
  Receipt,
  Search,
  ShoppingBag,
  Star,
  Ticket,
  UtensilsCrossed,
  Wifi,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DishVisual } from '../components/DishVisual';
import { WaitAndPlayHub } from '../components/games/WaitAndPlayHub';
import { apiFetch, downloadPdfReceipt, getSocket, setCustomerSocketSession } from '../lib/api';
import { t, type LanguageCode } from '../lib/i18n';
import { soundFx } from '../lib/sound';
import {
  VEGETARIAN_DIETARY_TAGS,
  extractItemDietaryTags,
  formatDietaryTagLabel,
  formatRestaurantTypeLabel,
  type VegetarianDietaryTag,
} from '../lib/vegetarian';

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
  const [verifiedQr, setVerifiedQr] = useState(qrToken || '');
  const [requiresPin, setRequiresPin] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [lang, setLang] = useState<LanguageCode>('en');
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

  const [cart, setCart] = useState<CartItem[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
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
  const [toastMsg, setToastMsg] = useState('');

  // Billing & Feedback state
  const [tipAmount, setTipAmount] = useState(0);
  const [payMethod, setPayMethod] = useState<'CASH' | 'RAZORPAY'>('CASH');
  const [paying, setPaying] = useState(false);
  const [revName, setRevName] = useState('');
  const [revFood, setRevFood] = useState(5);
  const [revService, setRevService] = useState(5);
  const [revClean, setRevClean] = useState(5);
  const [revOverall, setRevOverall] = useState(5);
  const [revComment, setRevComment] = useState('');
  const [revSubmitted, setRevSubmitted] = useState(false);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 4000);
  };

  const loadSessionState = async (sessionId: string) => {
    try {
      const data = await apiFetch<{ orders: any[]; serviceRequests: any[]; bill: any; payments: any[] }>(
        `/api/public/r/${slug}/session/${sessionId}`
      );
      setOrders(data.orders);
      setServiceRequests(data.serviceRequests);
      setBill(data.bill);
      setPayments(data.payments);
    } catch {
      // ignore background poll error
    }
  };

  useEffect(() => {
    setVerifiedQr(qrToken || '');
  }, [slug, tableNumber, qrToken]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setRequiresPin(false);
    const activeQr = verifiedQr || qrToken || '';
    const qrParam = activeQr ? `?qr=${encodeURIComponent(activeQr)}` : '';
    apiFetch<any>(`/api/public/r/${slug}/table/${tableNumber}${qrParam}`)
      .then((data) => {
        if (!active) return;
        setRestaurant(data.restaurant);
        setTable(data.table);
        setTableSession(data.tableSession);
        setCategories(data.categories);
        setMenuItems(data.menuItems);
        setCampaigns(data.campaigns);
        setReviews(data.reviews);
        if (Array.isArray(data.restaurant?.languages) && data.restaurant.languages.length > 0) {
          setLang((prev) => (data.restaurant.languages.includes(prev) ? prev : data.restaurant.languages[0]));
        }
        setLoading(false);

        loadSessionState(data.tableSession.id);

        setCustomerSocketSession(data.tableSession.id);
        const socket = getSocket();
        socket.emit('join:table', {
          tableSessionId: data.tableSession.id,
        });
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
    };
  }, [slug, tableNumber, qrToken, verifiedQr]);

  useEffect(() => {
    if (!tableSession) return;
    const socket = getSocket();

    const onOrderUpdate = (updated: any) => {
      if (updated.customer_session_id && updated.customer_session_id !== tableSession?.customerSessionId) return;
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
      if (sr.customer_session_id && sr.customer_session_id !== tableSession?.customerSessionId) return;
      setServiceRequests((prev) => {
        const exists = prev.some((s) => s.id === sr.id);
        if (!exists && sr.customer_session_id !== tableSession?.customerSessionId) return prev;
        if (exists) return prev.map((s) => (s.id === sr.id ? sr : s));
        return [sr, ...prev];
      });
    };

    const onBillUpdate = () => {
      loadSessionState(tableSession.id);
    };

    socket.on('order:updated', onOrderUpdate);
    socket.on('service:updated', onServiceUpdate);
    socket.on('bill:updated', onBillUpdate);
    socket.on('bill:paid', onBillUpdate);

    return () => {
      socket.off('order:updated', onOrderUpdate);
      socket.off('service:updated', onServiceUpdate);
      socket.off('bill:updated', onBillUpdate);
      socket.off('bill:paid', onBillUpdate);
    };
  }, [tableSession]);

  const filteredItems = useMemo(() => {
    return menuItems.filter((m) => {
      if (m.is_veg !== 1) return false;
      if (activeCategory !== 'ALL' && m.category_id !== activeCategory) return false;
      if (dietaryFilter !== 'ALL') {
        const itemTags = extractItemDietaryTags(m);
        if (!itemTags.includes(dietaryFilter)) return false;
      }
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          m.name.toLowerCase().includes(q) ||
          m.description.toLowerCase().includes(q) ||
          m.category_name.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [menuItems, activeCategory, dietaryFilter, search]);

  const openCustomize = (item: MenuItem) => {
    setCustomizingItem(item);
    setSelVariant(item.variants[0]?.name || '');
    setSelAddons([]);
    setSelSpice(item.spice_level || 'MEDIUM');
    setSelNotes('');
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
    const uid = `${customizingItem.id}|${selVariant}|${selAddons.sort().join(',')}|${selSpice}|${selNotes}`;

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.uid === uid);
      if (idx >= 0) {
        return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c));
      }
      return [
        ...prev,
        {
          uid,
          menuItem: customizingItem,
          quantity: 1,
          variantName: selVariant,
          addonNames: selAddons,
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

  const placeOrder = async () => {
    if (!tableSession || cart.length === 0 || placingOrder) return;
    setPlacingOrder(true);
    try {
      const idempotencyKey = `ord_${tableSession.id}_${Date.now()}`;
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
      setCart([]);
      setAppliedCoupon(null);
      setCouponInput('');
      setOrderSpecialNotes('');
      setCartOpen(false);
      setTab('MENU');
      setOrders((prev) => (prev.some((o) => o.id === res.order.id) ? prev : [res.order, ...prev]));
      soundFx.orderAlert();
      showToast(`Order ${res.order.order_number} sent to Kitchen!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Order failed');
    } finally {
      setPlacingOrder(false);
    }
  };

  const sendServiceRequest = async (
    type: 'CALL_WAITER' | 'WATER' | 'EXTRA_PLATES' | 'CUTLERY' | 'NAPKINS' | 'ASSISTANCE' | 'REQUEST_BILL',
    note = ''
  ) => {
    if (!tableSession) return;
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

  const payBill = async () => {
    if (!tableSession || !bill || paying) return;
    setPaying(true);
    try {
      if (payMethod === 'RAZORPAY') {
        const checkout = await apiFetch<{
          checkoutRequired: boolean;
          keyId: string;
          razorpayOrderId: string;
          amount: number;
          currency: string;
        }>(`/api/public/r/${slug}/bill/pay`, {
          method: 'POST',
          body: JSON.stringify({
            tableSessionId: tableSession.id,
            billId: bill.id,
            method: 'RAZORPAY',
            tipAmount,
          }),
        });
        if (!checkout.checkoutRequired) throw new Error('Unable to initialize Razorpay checkout');
        await new Promise<void>((resolve, reject) => {
          if (document.querySelector('script[data-easydine-razorpay]')) {
            resolve();
            return;
          }
          const script = document.createElement('script');
          script.src = 'https://checkout.razorpay.com/v1/checkout.js';
          script.dataset.easydineRazorpay = 'true';
          script.onload = () => resolve();
          script.onerror = () => reject(new Error('Unable to load Razorpay checkout'));
          document.head.appendChild(script);
        });
        const RazorpayConstructor = (window as any).Razorpay;
        if (!RazorpayConstructor) throw new Error('Razorpay checkout is unavailable');
        await new Promise<void>((resolve, reject) => {
          const rzp = new RazorpayConstructor({
            key: checkout.keyId,
            amount: checkout.amount,
            currency: checkout.currency,
            name: restaurant?.name || 'EasyDine',
            description: `Bill ${bill.bill_number}`,
            order_id: checkout.razorpayOrderId,
            handler: async (response: {
              razorpay_order_id: string;
              razorpay_payment_id: string;
              razorpay_signature: string;
            }) => {
              try {
                const verified = await apiFetch<{ bill: any; payment: any }>(`/api/public/r/${slug}/bill/pay`, {
                  method: 'POST',
                  body: JSON.stringify({
                    tableSessionId: tableSession.id,
                    billId: bill.id,
                    method: 'RAZORPAY',
                    tipAmount,
                    razorpayOrderId: response.razorpay_order_id,
                    razorpayPaymentId: response.razorpay_payment_id,
                    razorpaySignature: response.razorpay_signature,
                  }),
                });
                setBill(verified.bill);
                setPayments((prev) => [verified.payment, ...prev]);
                soundFx.win();
                showToast('Razorpay Test payment confirmed!');
                resolve();
              } catch (err) {
                reject(err);
              }
            },
            modal: { ondismiss: () => reject(new Error('Razorpay checkout cancelled')) },
            theme: { color: '#f97316' },
          });
          rzp.open();
        });
        return;
      }
      const res = await apiFetch<{ bill: any; payment: any }>(`/api/public/r/${slug}/bill/pay`, {
        method: 'POST',
        body: JSON.stringify({
          tableSessionId: tableSession.id,
          billId: bill.id,
          method: payMethod,
          tipAmount,
        }),
      });
      setBill(res.bill);
      setPayments((prev) => [res.payment, ...prev]);
      soundFx.win();
      showToast('Waiter notified for cash collection!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Payment error');
    } finally {
      setPaying(false);
    }
  };

  const submitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tableSession) return;
    try {
      const res = await apiFetch<{ review: any }>(`/api/public/r/${slug}/reviews`, {
        method: 'POST',
        body: JSON.stringify({
          tableSessionId: tableSession.id,
          customerName: revName.trim() || `Table ${table.tableNumber} Guest`,
          foodRating: revFood,
          serviceRating: revService,
          cleanlinessRating: revClean,
          overallRating: revOverall,
          comment: revComment,
        }),
      });
      setReviews((prev) => [res.review, ...prev]);
      setRevSubmitted(true);
      soundFx.correct();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit review');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center text-zinc-400 text-sm">
        Loading {slug} Table {tableNumber}...
      </div>
    );
  }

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
          setVerifiedQr(decoded);
        }
      } catch (err) {
        setPinError(err instanceof Error ? err.message : 'Invalid Table PIN');
      } finally {
        setVerifyingPin(false);
      }
    };

    return (
      <div className="min-h-screen bg-zinc-950 flex flex-col items-center justify-center p-6 text-center">
        <div className="max-w-sm w-full bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4">
          <h2 className="text-xl font-bold text-white">
            {requiresPin ? `Verify Table ${tableNumber}` : 'Unable to open Table QR'}
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            {requiresPin
              ? 'To protect your table from remote orders, enter the 4-digit Dining PIN shown on your table stand or scan your table QR code.'
              : error || 'Invalid restaurant or table QR code. Please scan the QR code placed on your dining table.'}
          </p>
          {requiresPin && (
            <form onSubmit={handlePinVerify} className="space-y-3 text-left">
              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">4-Digit Table Dining PIN</label>
                <input
                  type="text"
                  required
                  maxLength={8}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder="Enter table PIN (e.g. 1001)"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm font-mono text-white text-center tracking-widest"
                />
              </div>
              {pinError && <div className="text-xs text-rose-400">{pinError}</div>}
              <button
                type="submit"
                disabled={verifyingPin}
                className="w-full py-2.5 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs"
              >
                {verifyingPin ? 'Verifying...' : 'Unlock Table Ordering'}
              </button>
            </form>
          )}
          <a href="/" className="block text-xs text-orange-400 hover:text-orange-300 font-semibold pt-1">
            ← Back to Pure Veg Restaurants
          </a>
        </div>
      </div>
    );
  }

  const sym = restaurant.currencySymbol || '₹';
  const enabledLanguages: LanguageCode[] =
    Array.isArray(restaurant.languages) && restaurant.languages.length > 0 ? restaurant.languages : ['en', 'gu', 'hi'];
  const restaurantTypeLabel = formatRestaurantTypeLabel(restaurant.restaurantType);
  const latestOrder = orders[0];
  const orderStageSteps = [
    { key: 'PENDING', label: 'Order Received' },
    { key: 'ACCEPTED', label: 'Kitchen Accepted' },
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
    <div className="min-h-screen bg-zinc-950 text-zinc-100 pb-24">
      {/* Compact Top Bar */}
      <header className="sticky top-0 z-30 bg-zinc-950/90 backdrop-blur-md border-b border-zinc-800/80">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {restaurant.logoUrl && (
              <img
                src={restaurant.logoUrl}
                alt={restaurant.name}
                className="w-8 h-8 rounded-lg object-cover border border-zinc-800 shrink-0"
              />
            )}
            <div className="truncate">
              <div className="text-sm font-bold text-white truncate">{restaurant.name}</div>
              <div className="text-[11px] text-zinc-400">
                {t(lang, 'table')} {table.tableNumber} · {table.floorName || 'Main Dining'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden sm:inline-block px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-[10px] font-semibold text-orange-300">
              {restaurantTypeLabel}
            </span>

            <span className="bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs font-mono font-semibold text-orange-400">
              {table.tableNumber}
            </span>

            {/* Enabled Language Selector */}
            <div className="flex items-center bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1.5 gap-1">
              <Globe className="w-3.5 h-3.5 text-zinc-400" />
              <select
                aria-label="Language"
                value={lang}
                onChange={(e) => setLang(e.target.value as LanguageCode)}
                className="bg-transparent text-xs text-zinc-200 focus:outline-none"
              >
                {enabledLanguages.includes('en') && (
                  <option value="en" className="bg-zinc-900">
                    EN
                  </option>
                )}
                {enabledLanguages.includes('gu') && (
                  <option value="gu" className="bg-zinc-900">
                    ગુજરાતી
                  </option>
                )}
                {enabledLanguages.includes('hi') && (
                  <option value="hi" className="bg-zinc-900">
                    हिन्दी
                  </option>
                )}
              </select>
            </div>

            {restaurant.wifiSsid && restaurant.wifiVisible !== false && (
              <button
                onClick={() => setWifiModalOpen(true)}
                className="p-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white"
                title={t(lang, 'wifi')}
              >
                <Wifi className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setHelpModalOpen(true)}
              className="px-2.5 py-1.5 rounded-lg bg-orange-500/15 border border-orange-500/40 text-orange-300 hover:bg-orange-500/25 text-xs font-semibold flex items-center gap-1"
            >
              <HelpCircle className="w-3.5 h-3.5" /> Help
            </button>
          </div>
        </div>

        {/* Desktop Sub-Nav */}
        <div className="hidden md:block border-t border-zinc-900 bg-zinc-950">
          <div className="max-w-6xl mx-auto px-4 flex items-center gap-6 h-11 text-xs font-semibold">
            {[
              { id: 'MENU', label: t(lang, 'menu'), icon: UtensilsCrossed },
              { id: 'ORDERS', label: `${t(lang, 'orders')} (${orders.length})`, icon: ChefHat },
              { id: 'PLAY', label: t(lang, 'waitAndPlay'), icon: Gamepad2 },
              { id: 'SERVICES', label: t(lang, 'services'), icon: Bell },
              { id: 'BILL', label: t(lang, 'bill'), icon: Receipt },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id as any)}
                  className={`flex items-center gap-1.5 h-full border-b-2 transition-colors whitespace-nowrap ${
                    tab === item.id
                      ? 'border-orange-500 text-orange-400'
                      : 'border-transparent text-zinc-400 hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {item.label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* PHASE 8: Two Visually Distinct Animated Floating Action Buttons in Separate Upper Corners After Ordering */}
      {orders.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setTab('ORDERS')}
            aria-label="Track Order"
            className={`fixed top-16 md:top-[108px] left-3 sm:left-6 z-40 px-3.5 py-2.5 rounded-2xl border-2 backdrop-blur-md flex items-center gap-2.5 shadow-2xl transition-all animate-fab-order ${
              tab === 'ORDERS'
                ? 'bg-orange-500 text-zinc-950 border-orange-300'
                : 'bg-zinc-950/90 text-white border-orange-500/80 hover:bg-zinc-900'
            }`}
          >
            <span className="relative flex h-2.5 w-2.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-orange-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-orange-500" />
            </span>
            <ChefHat className="w-4 h-4 shrink-0" />
            <div className="text-left leading-tight">
              <div className="text-xs font-extrabold tracking-tight">Track Order</div>
              {latestOrder && (
                <div className="text-[10px] font-mono opacity-85">
                  {String(latestOrder.status).replace(/_/g, ' ')}
                </div>
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setTab('PLAY')}
            aria-label="Wait & Play"
            className={`fixed top-16 md:top-[108px] right-3 sm:right-6 z-40 px-3.5 py-2.5 rounded-2xl border-2 backdrop-blur-md flex items-center gap-2.5 shadow-2xl transition-all animate-fab-play ${
              tab === 'PLAY'
                ? 'bg-emerald-500 text-zinc-950 border-emerald-300'
                : 'bg-zinc-950/90 text-white border-emerald-500/80 hover:bg-zinc-900'
            }`}
          >
            <Gamepad2 className="w-4 h-4 shrink-0 text-emerald-400" />
            <div className="text-left leading-tight">
              <div className="text-xs font-extrabold tracking-tight">Wait &amp; Play</div>
              <div className="text-[10px] font-mono opacity-85">Win Rewards</div>
            </div>
          </button>
        </>
      )}

      {toastMsg && (
        <div className="fixed bottom-20 md:bottom-6 right-4 z-50 bg-zinc-900 border border-orange-500/50 text-white px-4 py-3 rounded-xl shadow-2xl text-xs font-medium max-w-xs">
          {toastMsg}
        </div>
      )}

      <main className={`max-w-6xl mx-auto px-4 space-y-6 ${orders.length > 0 ? 'pt-16' : 'pt-4'}`}>
        {tab === 'MENU' && (
          <>
            {/* Restaurant Hero Cover */}
            <div className="relative rounded-2xl overflow-hidden border border-zinc-800 h-48 sm:h-60">
              <img
                src={restaurant.coverImageUrl || '/src/assets/images/hero_saffron_bistro_1796100277404.jpg'}
                alt={restaurant.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/45 to-transparent" />
              <div className="absolute bottom-4 left-4 right-4 flex flex-wrap items-end justify-between gap-3">
                <div className="flex items-end gap-3">
                  {restaurant.logoUrl && (
                    <img
                      src={restaurant.logoUrl}
                      alt={`${restaurant.name} logo`}
                      className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl object-cover border-2 border-white/20 bg-zinc-950 shrink-0"
                    />
                  )}
                  <div>
                    <div className="text-xs text-orange-400 font-medium mb-1">
                      Table {table.tableNumber} · {restaurantTypeLabel} · ★ {restaurant.rating} · {restaurant.openingHours}
                    </div>
                    <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">{restaurant.name}</h1>
                    <p className="text-xs text-zinc-300 mt-0.5">{restaurant.tagline}</p>
                  </div>
                </div>
                <button
                  onClick={() => setTab('PLAY')}
                  className="px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-lg shrink-0"
                >
                  <Gamepad2 className="w-4 h-4" /> Wait &amp; Play Games
                </button>
              </div>
            </div>

            {/* Active Campaigns Promo Banner */}
            {campaigns.length > 0 && (
              <div className="grid sm:grid-cols-3 gap-2.5">
                {campaigns.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => setTab('PLAY')}
                    className="text-left p-3.5 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-orange-500/40 transition-colors"
                  >
                    <div className="text-[11px] font-semibold text-orange-400">{c.reward_text}</div>
                    <div className="text-xs font-bold text-white mt-0.5">{c.title}</div>
                  </button>
                ))}
              </div>
            )}

            {/* Search & Pure Veg Dietary Filters */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t(lang, 'searchPlaceholder')}
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5 bg-zinc-900 border border-zinc-800 rounded-xl p-1">
                <button
                  type="button"
                  onClick={() => setDietaryFilter('ALL')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    dietaryFilter === 'ALL' ? 'bg-orange-500 text-zinc-950' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  All Pure Veg
                </button>
                {VEGETARIAN_DIETARY_TAGS.map((tag) => (
                  <button
                    key={tag.code}
                    type="button"
                    onClick={() => setDietaryFilter(tag.code)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                      dietaryFilter === tag.code
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {tag.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Category Tabs */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              <button
                onClick={() => setActiveCategory('ALL')}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  activeCategory === 'ALL'
                    ? 'bg-orange-500 text-white'
                    : 'bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white'
                }`}
              >
                {t(lang, 'allCategories')} ({menuItems.length})
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  onClick={() => setActiveCategory(cat.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                    activeCategory === cat.id
                      ? 'bg-orange-500 text-white'
                      : 'bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>

            {/* Menu Grid / List */}
            <div className={menuAppearance === 'list' ? 'space-y-3' : 'grid sm:grid-cols-2 lg:grid-cols-3 gap-4'}>
              {filteredItems.map((item) => {
                const discounted = Math.round(item.price * (1 - (item.discount_percent || 0) / 100));
                return (
                  <div
                    key={item.id}
                    className={`bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden flex ${
                      menuAppearance === 'list' ? 'flex-row items-center justify-between p-3 gap-4' : 'flex-col justify-between'
                    } ${item.is_available !== 1 ? 'opacity-55' : ''}`}
                  >
                    <div className={menuAppearance === 'list' ? 'flex items-center gap-3 min-w-0 flex-1' : ''}>
                      {showFoodImages && (
                        <DishVisual
                          imageUrl={item.image_url}
                          svgIcon={item.svg_icon}
                          name={item.name}
                          isVeg={item.is_veg}
                          className={menuAppearance === 'list' ? 'w-20 h-20 rounded-xl shrink-0' : 'w-full h-44'}
                        />
                      )}
                      <div className={menuAppearance === 'list' ? 'min-w-0' : 'p-4'}>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400 mb-1">
                          {extractItemDietaryTags(item).map((tag) => (
                            <span
                              key={tag}
                              className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 font-semibold text-[10px]"
                            >
                              {formatDietaryTagLabel(tag)}
                            </span>
                          ))}
                          <span>· {item.prep_time_mins}m</span>
                          <span>· {item.spice_level}</span>
                          {item.is_todays_special === 1 && ' · Today’s Special'}
                          {item.is_bestseller === 1 && ' · Bestseller'}
                        </div>
                        <h3 className="text-base font-bold text-white leading-snug">{item.name}</h3>
                        <p className="text-xs text-zinc-400 mt-1 line-clamp-2">{item.description}</p>
                        {item.allergens && (
                          <div className="text-[11px] text-zinc-500 mt-2">Allergens: {item.allergens}</div>
                        )}
                      </div>
                    </div>

                    <div
                      className={
                        menuAppearance === 'list'
                          ? 'flex items-center gap-3 shrink-0'
                          : 'px-4 pb-4 pt-2 flex items-center justify-between gap-3 border-t border-zinc-800/60'
                      }
                    >
                      <div className="font-mono">
                        <span className="text-base font-bold text-white">
                          {sym}
                          {discounted}
                        </span>
                        {item.discount_percent > 0 && (
                          <span className="text-xs text-zinc-500 line-through ml-1.5">
                            {sym}
                            {item.price}
                          </span>
                        )}
                      </div>

                      {item.is_available === 1 ? (
                        <div className="flex items-center gap-1.5">
                          {(item.variants.length > 1 || item.addons.length > 0) && (
                            <button
                              onClick={() => openCustomize(item)}
                              className="px-2.5 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-300 hover:text-white"
                            >
                              Customize
                            </button>
                          )}
                          <button
                            onClick={() => quickAdd(item)}
                            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold min-h-[40px]"
                          >
                            + {t(lang, 'addToCart')}
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-rose-400 font-medium">Sold Out</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {tab === 'ORDERS' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-bold text-white">{t(lang, 'orderTracking')}</h2>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setTab('PLAY')}
                  className="px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Gamepad2 className="w-3.5 h-3.5" /> Switch to Wait &amp; Play
                </button>
                <button
                  onClick={() => setTab('MENU')}
                  className="px-3.5 py-2 rounded-xl bg-orange-500 text-white text-xs font-semibold"
                >
                  + Add More Items
                </button>
              </div>
            </div>

            {orders.length === 0 ? (
              <div className="p-8 rounded-2xl bg-zinc-900 border border-zinc-800 text-center">
                <p className="text-sm text-zinc-400 mb-4">No orders placed at Table {table.tableNumber} yet.</p>
                <button onClick={() => setTab('MENU')} className="px-4 py-2.5 rounded-xl bg-orange-500 text-white text-xs font-semibold">
                  Explore Menu
                </button>
              </div>
            ) : (
              orders.map((ord) => {
                const stageIdx = getStageIndex(ord.status);
                return (
                  <div key={ord.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono text-sm font-bold text-orange-400">{ord.order_number}</span>
                        <div className="text-xs text-zinc-400">
                          Est. prep: {ord.estimated_prep_mins} mins · Total {sym}
                          {Number(ord.total_amount).toFixed(2)}
                        </div>
                      </div>
                      <span
                        className={`text-xs font-bold px-3 py-1 rounded-lg ${
                          ord.status === 'REJECTED'
                            ? 'bg-rose-500/15 text-rose-300'
                            : ord.status === 'READY' || ord.status === 'SERVED' || ord.status === 'COMPLETED'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-orange-500/15 text-orange-300'
                        }`}
                      >
                        {ord.status.replace(/_/g, ' ')}
                      </span>
                    </div>

                    {ord.status === 'REJECTED' ? (
                      <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
                        Rejected: {ord.rejection_reason}
                      </div>
                    ) : (
                      <div className="grid grid-cols-5 gap-1.5">
                        {orderStageSteps.map((st, idx) => {
                          const done = stageIdx >= idx;
                          return (
                            <div key={st.key} className="text-center">
                              <div className={`h-1.5 rounded-full mb-1.5 ${done ? 'bg-orange-500' : 'bg-zinc-800'}`} />
                              <span className={`text-[10px] block truncate ${done ? 'text-zinc-200 font-semibold' : 'text-zinc-600'}`}>
                                {st.label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="divide-y divide-zinc-800/80 border-t border-zinc-800/80 pt-2">
                      {ord.items?.map((oi: any) => (
                        <div key={oi.id} className="py-2 flex items-center justify-between text-xs">
                          <div>
                            <span className="font-semibold text-white">
                              {oi.quantity}× {oi.item_name}
                            </span>
                            {oi.variant_name && <span className="text-zinc-400 ml-1">({oi.variant_name})</span>}
                            <div className="text-[11px] text-zinc-500">
                              {oi.spice_level} {oi.special_instructions ? `· ${oi.special_instructions}` : ''}
                            </div>
                          </div>
                          <span className="font-mono text-zinc-300">{oi.status}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })
            )}

            {/* While Waiting Prompt */}
            <div className="p-4 rounded-2xl bg-gradient-to-r from-orange-500/15 to-amber-500/10 border border-orange-500/30 flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-bold text-white">Waiting for your dishes?</div>
                <div className="text-xs text-zinc-300">Play Spice Quiz, Spin &amp; Win, or Table Challenge to win discounts!</div>
              </div>
              <button
                onClick={() => setTab('PLAY')}
                className="px-4 py-2.5 rounded-xl bg-orange-500 text-white text-xs font-bold shrink-0"
              >
                Play Now
              </button>
            </div>
          </div>
        )}

        {tab === 'PLAY' && (
          <div className="space-y-4">
            {orders.length > 0 && (
              <div className="flex items-center justify-between p-3 rounded-2xl bg-zinc-900 border border-zinc-800">
                <div className="text-xs text-zinc-300">
                  Order <span className="font-mono font-bold text-orange-400">{latestOrder?.order_number}</span> is{' '}
                  <span className="font-semibold text-white">{String(latestOrder?.status || '').replace(/_/g, ' ')}</span>
                </div>
                <button
                  onClick={() => setTab('ORDERS')}
                  className="px-3 py-1.5 rounded-xl bg-orange-500/15 border border-orange-500/40 text-orange-300 text-xs font-semibold"
                >
                  Track Order
                </button>
              </div>
            )}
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
          </div>
        )}

        {tab === 'SERVICES' && (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-bold text-white mb-1">Table {table.tableNumber} Service Requests</h2>
              <p className="text-xs text-zinc-400">Tap any request below to alert your assigned waiter immediately.</p>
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
              ].map((btn) => (
                <button
                  key={btn.type}
                  onClick={() => sendServiceRequest(btn.type as any)}
                  className="p-4 rounded-2xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 hover:border-orange-500/50 text-left transition-colors min-h-[76px] flex flex-col justify-between"
                >
                  <HandPlatter className="w-5 h-5 text-orange-400" />
                  <span className="text-sm font-semibold text-white mt-2">{btn.label}</span>
                </button>
              ))}
            </div>

            <div>
              <h3 className="text-sm font-bold text-white mb-3">Recent Requests</h3>
              {serviceRequests.length === 0 ? (
                <p className="text-xs text-zinc-500">No active service requests at your table.</p>
              ) : (
                <div className="space-y-2">
                  {serviceRequests.map((sr) => (
                    <div
                      key={sr.id}
                      className="p-3.5 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-between text-xs"
                    >
                      <div>
                        <div className="font-semibold text-white">{sr.type.replace(/_/g, ' ')}</div>
                        <div className="text-zinc-500">
                          {new Date(sr.created_at).toLocaleTimeString()}
                          {sr.accepted_by_name ? ` · Assigned: ${sr.accepted_by_name}` : ''}
                        </div>
                      </div>
                      <span
                        className={`font-semibold ${
                          sr.status === 'COMPLETED'
                            ? 'text-emerald-400'
                            : sr.status === 'IN_PROGRESS'
                            ? 'text-sky-400'
                            : sr.status === 'ACCEPTED'
                            ? 'text-amber-400'
                            : 'text-orange-400'
                        }`}
                      >
                        {sr.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'BILL' && (
          <div className="space-y-6 max-w-2xl mx-auto">
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-xl font-bold text-white">Table {table.tableNumber} Bill</h2>
                  <p className="text-xs text-zinc-400">{bill ? bill.bill_number : 'Generate bill from your active orders'}</p>
                </div>
                <button
                  onClick={generateOrRefreshBill}
                  className="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-white"
                >
                  {bill ? 'Refresh Bill' : 'Generate Bill'}
                </button>
              </div>

              {!bill ? (
                <p className="text-sm text-zinc-400 py-4">Place an order first or click Generate Bill once ordered.</p>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-2 text-sm border-t border-b border-zinc-800 py-4 font-mono">
                    <div className="flex justify-between text-zinc-300">
                      <span>Subtotal</span>
                      <span>
                        {sym}
                        {Number(bill.subtotal).toFixed(2)}
                      </span>
                    </div>
                    {bill.discount_amount > 0 && (
                      <div className="flex justify-between text-emerald-400">
                        <span>Discount</span>
                        <span>
                          -{sym}
                          {Number(bill.discount_amount).toFixed(2)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-zinc-400">
                      <span>GST ({restaurant.taxRate}%)</span>
                      <span>
                        {sym}
                        {Number(bill.gst_amount).toFixed(2)}
                      </span>
                    </div>
                    {bill.service_charge > 0 && (
                      <div className="flex justify-between text-zinc-400">
                        <span>Service Charge</span>
                        <span>
                          {sym}
                          {Number(bill.service_charge).toFixed(2)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-white font-bold text-base pt-2 border-t border-zinc-800">
                      <span>Total Payable</span>
                      <span>
                        {sym}
                        {(Number(bill.total_amount) + (bill.status !== 'PAID' ? tipAmount : 0)).toFixed(2)}
                      </span>
                    </div>
                  </div>

                  {bill.status === 'PAID' ? (
                    <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-3">
                      <div className="flex items-center gap-2 text-emerald-300 font-bold text-sm">
                        <CheckCircle2 className="w-5 h-5" /> Bill Paid · Digital Receipt Ready
                      </div>
                      <button
                        onClick={() => {
                          const flatItems = orders.flatMap((o) => o.items || []);
                          downloadPdfReceipt({
                            restaurantName: restaurant.name,
                            address: restaurant.address,
                            billNumber: bill.bill_number,
                            tableNumber: table.tableNumber,
                            items: flatItems,
                            subtotal: bill.subtotal,
                            discount: bill.discount_amount,
                            gst: bill.gst_amount,
                            serviceCharge: bill.service_charge,
                            tip: bill.tip_amount,
                            total: bill.total_amount,
                            currencySymbol: sym,
                            paymentMethod: payments[0]?.method || 'PAID',
                            receiptNumber: payments[0]?.receipt_number,
                          });
                        }}
                        className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-2"
                      >
                        <FileText className="w-4 h-4" /> Download PDF Receipt
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div>
                        <span className="block text-xs text-zinc-400 mb-2">Add Optional Tip</span>
                        <div className="flex gap-2">
                          {[0, 30, 50, 100].map((amt) => (
                            <button
                              key={amt}
                              onClick={() => setTipAmount(amt)}
                              className={`px-3 py-2 rounded-xl text-xs font-mono border ${
                                tipAmount === amt
                                  ? 'bg-orange-500 border-orange-400 text-white'
                                  : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                              }`}
                            >
                              {amt === 0 ? 'No Tip' : `+${sym}${amt}`}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <span className="block text-xs text-zinc-400 mb-2">Payment Method</span>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {(['CASH', 'RAZORPAY'] as const).map((m) => (
                            <button
                              key={m}
                              onClick={() => setPayMethod(m)}
                              className={`py-2.5 px-3 rounded-xl text-xs font-semibold border flex items-center justify-center gap-1.5 ${
                                payMethod === m
                                  ? 'bg-orange-500 border-orange-400 text-white'
                                  : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                              }`}
                            >
                              <CreditCard className="w-3.5 h-3.5" /> {m}
                            </button>
                          ))}
                        </div>
                      </div>

                      <button
                        disabled={paying}
                        onClick={payBill}
                        className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-sm"
                      >
                        {paying
                          ? 'Processing Payment...'
                          : payMethod === 'CASH'
                          ? 'Request Cash Collection'
                          : `Pay ${sym}${(Number(bill.total_amount) + tipAmount).toFixed(2)} via ${payMethod}`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Guest Feedback & Rating Form */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6">
              <h3 className="text-lg font-bold text-white mb-1">{t(lang, 'feedbackTitle')}</h3>
              <p className="text-xs text-zinc-400 mb-4">Your review goes directly to {restaurant.name} management.</p>

              {revSubmitted ? (
                <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-sm">
                  Thank you for rating your experience!
                </div>
              ) : (
                <form onSubmit={submitReview} className="space-y-4">
                  <input
                    type="text"
                    value={revName}
                    onChange={(e) => setRevName(e.target.value)}
                    placeholder="Your Name (optional)"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  />
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      { label: 'Food Quality', val: revFood, set: setRevFood },
                      { label: 'Service', val: revService, set: setRevService },
                      { label: 'Cleanliness', val: revClean, set: setRevClean },
                      { label: 'Overall', val: revOverall, set: setRevOverall },
                    ].map((r) => (
                      <div key={r.label} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                        <div className="text-xs text-zinc-400 mb-1.5">{r.label}</div>
                        <div className="flex gap-1">
                          {[1, 2, 3, 4, 5].map((n) => (
                            <button
                              key={n}
                              type="button"
                              onClick={() => r.set(n)}
                              className="p-0.5"
                              aria-label={`${r.label} ${n} stars`}
                            >
                              <Star className={`w-4 h-4 ${n <= r.val ? 'text-amber-400 fill-amber-400' : 'text-zinc-700'}`} />
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                  <textarea
                    rows={3}
                    value={revComment}
                    onChange={(e) => setRevComment(e.target.value)}
                    placeholder="Share what you loved or how we can improve..."
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
                  />
                  <button type="submit" className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-sm">
                    Submit Feedback
                  </button>
                </form>
              )}

              {reviews.length > 0 && (
                <div className="mt-6 pt-4 border-t border-zinc-800 space-y-3">
                  <div className="text-xs font-semibold text-zinc-400">Recent Guest Reviews</div>
                  {reviews.slice(0, 3).map((rv) => (
                    <div key={rv.id} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 text-xs">
                      <div className="flex justify-between font-semibold text-white">
                        <span>{rv.customer_name}</span>
                        <span className="text-amber-400">★ {rv.overall_rating}/5</span>
                      </div>
                      {rv.comment && <p className="text-zinc-400 mt-1">{rv.comment}</p>}
                      {rv.owner_reply && <p className="text-orange-300 mt-1.5">Owner reply: {rv.owner_reply}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Sticky Cart Bar (when items in cart on MENU) */}
      {cartCount > 0 && !cartOpen && (
        <div className="fixed bottom-16 md:bottom-4 left-4 right-4 z-30 max-w-xl mx-auto">
          <button
            onClick={() => setCartOpen(true)}
            className="w-full px-5 py-3.5 rounded-2xl bg-orange-500 hover:bg-orange-600 text-white shadow-2xl flex items-center justify-between font-semibold text-sm"
          >
            <span className="flex items-center gap-2">
              <ShoppingBag className="w-4 h-4" /> {cartCount} item(s) in cart
            </span>
            <span className="font-mono font-bold">
              {t(lang, 'viewCart')} · {sym}
              {cartTotal.toFixed(0)}
            </span>
          </button>
        </div>
      )}

      {/* Mobile Bottom Tab Bar */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-zinc-950/95 backdrop-blur-md border-t border-zinc-800 grid grid-cols-5 h-15">
        {[
          { id: 'MENU', label: t(lang, 'menu'), icon: UtensilsCrossed },
          { id: 'ORDERS', label: t(lang, 'orders'), icon: Clock },
          { id: 'PLAY', label: 'Play', icon: Gamepad2 },
          { id: 'SERVICES', label: t(lang, 'services'), icon: Bell },
          { id: 'BILL', label: 'Bill', icon: Receipt },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id as any)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                active ? 'text-orange-400' : 'text-zinc-400'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Customization Modal */}
      {customizingItem && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-t-3xl sm:rounded-2xl w-full max-w-lg max-h-[85vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-white">{customizingItem.name}</h3>
                <p className="text-xs text-zinc-400 mt-0.5">{customizingItem.description}</p>
              </div>
              <button onClick={() => setCustomizingItem(null)} className="p-2 rounded-lg bg-zinc-800 text-zinc-300">
                <X className="w-4 h-4" />
              </button>
            </div>

            {customizingItem.variants.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-zinc-300 mb-2">Portion / Variant</div>
                <div className="space-y-2">
                  {customizingItem.variants.map((v) => (
                    <button
                      key={v.name}
                      onClick={() => setSelVariant(v.name)}
                      className={`w-full px-4 py-2.5 rounded-xl border text-xs flex justify-between items-center ${
                        selVariant === v.name
                          ? 'bg-orange-500/15 border-orange-500 text-white'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                      }`}
                    >
                      <span>{v.name}</span>
                      <span className="font-mono">+{sym}{v.priceDelta}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="text-xs font-semibold text-zinc-300 mb-2">Spice Level</div>
              <div className="grid grid-cols-3 gap-2">
                {['MILD', 'MEDIUM', 'EXTRA_SPICY'].map((sp) => (
                  <button
                    key={sp}
                    onClick={() => setSelSpice(sp)}
                    className={`py-2 rounded-xl border text-xs font-medium ${
                      selSpice === sp
                        ? 'bg-orange-500 border-orange-400 text-white'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                    }`}
                  >
                    {sp.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            {customizingItem.addons.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-zinc-300 mb-2">Add-ons</div>
                <div className="space-y-2">
                  {customizingItem.addons.map((a) => {
                    const checked = selAddons.includes(a.name);
                    return (
                      <button
                        key={a.name}
                        onClick={() =>
                          setSelAddons((prev) => (checked ? prev.filter((x) => x !== a.name) : [...prev, a.name]))
                        }
                        className={`w-full px-4 py-2.5 rounded-xl border text-xs flex justify-between items-center ${
                          checked
                            ? 'bg-orange-500/15 border-orange-500 text-white'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                        }`}
                      >
                        <span>{a.name}</span>
                        <span className="font-mono">+{sym}{a.price}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <div className="text-xs font-semibold text-zinc-300 mb-2">Special Kitchen Instructions</div>
              <input
                type="text"
                value={selNotes}
                onChange={(e) => setSelNotes(e.target.value)}
                placeholder="e.g. Less oil, no onions, extra mint chutney..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
              />
            </div>

            <button
              onClick={addToCart}
              className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-sm"
            >
              Add to Cart · {sym}
              {computeCustomPrice(customizingItem, selVariant, selAddons)}
            </button>
          </div>
        </div>
      )}

      {/* Cart Drawer Modal */}
      {cartOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-t-3xl sm:rounded-2xl w-full max-w-lg max-h-[88vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">Your Table {table.tableNumber} Cart</h3>
              <button onClick={() => setCartOpen(false)} className="p-2 rounded-lg bg-zinc-800 text-zinc-300">
                <X className="w-4 h-4" />
              </button>
            </div>

            {cart.length === 0 ? (
              <p className="text-sm text-zinc-400 py-6 text-center">Your cart is empty.</p>
            ) : (
              <>
                <div className="space-y-3 divide-y divide-zinc-800">
                  {cart.map((c) => (
                    <div key={c.uid} className="pt-3 first:pt-0 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">{c.menuItem.name}</div>
                        <div className="text-[11px] text-zinc-400">
                          {c.variantName} · {c.spiceLevel}
                          {c.addonNames.length > 0 && ` · +${c.addonNames.join(', ')}`}
                        </div>
                        <div className="text-xs font-mono text-orange-400 mt-0.5">
                          {sym}
                          {(c.unitPrice * c.quantity).toFixed(0)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() =>
                            setCart((prev) =>
                              prev
                                .map((x) => (x.uid === c.uid ? { ...x, quantity: x.quantity - 1 } : x))
                                .filter((x) => x.quantity > 0)
                            )
                          }
                          className="w-8 h-8 rounded-lg bg-zinc-800 flex items-center justify-center text-white"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="font-mono text-sm w-5 text-center">{c.quantity}</span>
                        <button
                          onClick={() =>
                            setCart((prev) => prev.map((x) => (x.uid === c.uid ? { ...x, quantity: x.quantity + 1 } : x)))
                          }
                          className="w-8 h-8 rounded-lg bg-zinc-800 flex items-center justify-center text-white"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Coupon */}
                <div className="pt-2">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={couponInput}
                      onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                      placeholder="Promo or Wait & Play code (try SAFFRON10)"
                      className="flex-1 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono text-white"
                    />
                    <button
                      onClick={() => validateCoupon()}
                      className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-white flex items-center gap-1"
                    >
                      <Ticket className="w-3.5 h-3.5" /> Apply
                    </button>
                  </div>
                  {couponMsg && <p className="text-xs text-emerald-400 mt-1.5">{couponMsg}</p>}
                </div>

                <input
                  type="text"
                  value={orderSpecialNotes}
                  onChange={(e) => setOrderSpecialNotes(e.target.value)}
                  placeholder="Order-wide cooking note (optional)..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />

                <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-1.5 text-xs font-mono">
                  <div className="flex justify-between text-zinc-400">
                    <span>Subtotal</span>
                    <span>
                      {sym}
                      {cartSubtotal.toFixed(2)}
                    </span>
                  </div>
                  {discountAmt > 0 && (
                    <div className="flex justify-between text-emerald-400">
                      <span>Coupon Discount</span>
                      <span>
                        -{sym}
                        {discountAmt.toFixed(2)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-zinc-400">
                    <span>GST ({restaurant.taxRate}%)</span>
                    <span>
                      {sym}
                      {taxAmt.toFixed(2)}
                    </span>
                  </div>
                  {scAmt > 0 && (
                    <div className="flex justify-between text-zinc-400">
                      <span>Service Charge ({restaurant.serviceChargeRate}%)</span>
                      <span>
                        {sym}
                        {scAmt.toFixed(2)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-white font-bold text-sm pt-2 border-t border-zinc-800">
                    <span>Grand Total</span>
                    <span>
                      {sym}
                      {cartTotal.toFixed(2)}
                    </span>
                  </div>
                </div>

                <button
                  disabled={placingOrder}
                  onClick={placeOrder}
                  className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-bold text-sm"
                >
                  {placingOrder ? 'Sending to Kitchen...' : `${t(lang, 'placeOrder')} · ${sym}${cartTotal.toFixed(0)}`}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Wi-Fi Modal */}
      {wifiModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-sm w-full text-center space-y-3">
            <Wifi className="w-8 h-8 text-orange-400 mx-auto" />
            <h3 className="text-lg font-bold text-white">{restaurant.name} Wi-Fi</h3>
            <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-mono space-y-1">
              <div>Network: <span className="text-white font-bold">{restaurant.wifiSsid}</span></div>
              <div>Password: <span className="text-orange-400 font-bold">{restaurant.wifiPassword}</span></div>
            </div>
            <button onClick={() => setWifiModalOpen(false)} className="w-full py-2.5 rounded-xl bg-zinc-800 text-white text-xs font-semibold">
              Close
            </button>
          </div>
        </div>
      )}

      {/* Customer Help Popup */}
      {helpModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-md w-full space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-orange-400 font-bold text-sm">
                <HelpCircle className="w-5 h-5" /> Table {table.tableNumber} Help &amp; Assistance
              </div>
              <button onClick={() => setHelpModalOpen(false)} className="text-zinc-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-zinc-300">
              Do you need assistance from a waiter at <span className="font-semibold text-white">Table {table.tableNumber}</span>?
            </p>

            <form onSubmit={submitHelpRequest} className="space-y-3">
              <input
                type="text"
                value={helpNote}
                onChange={(e) => setHelpNote(e.target.value)}
                placeholder="Optional note (e.g. menu question, extra chair, spill)..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white focus:outline-none focus:border-orange-500"
              />
              <button
                type="submit"
                disabled={sendingHelp}
                className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-xs"
              >
                {sendingHelp ? 'Sending Request...' : 'Yes, Send Help Request to Waiters'}
              </button>
            </form>

            {serviceRequests.filter((sr) => sr.type === 'ASSISTANCE').length > 0 && (
              <div className="pt-3 border-t border-zinc-800 space-y-2">
                <div className="text-[11px] font-semibold text-zinc-400">Your Help Request Status</div>
                {serviceRequests
                  .filter((sr) => sr.type === 'ASSISTANCE')
                  .slice(0, 3)
                  .map((sr) => (
                    <div key={sr.id} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-white">
                          {sr.status === 'IN_PROGRESS'
                            ? 'In Progress'
                            : sr.status === 'ACCEPTED'
                            ? 'Accepted'
                            : sr.status === 'COMPLETED'
                            ? 'Completed'
                            : 'Pending'}
                        </span>
                        <span
                          className={`font-mono text-[11px] font-bold ${
                            sr.status === 'COMPLETED'
                              ? 'text-emerald-400'
                              : sr.status === 'IN_PROGRESS'
                              ? 'text-sky-400'
                              : sr.status === 'ACCEPTED'
                              ? 'text-amber-400'
                              : 'text-orange-400'
                          }`}
                        >
                          {sr.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      {sr.note && <div className="text-zinc-400">{sr.note}</div>}
                      {sr.accepted_by_name && (
                        <div className="text-[11px] text-emerald-400">Assigned Waiter: {sr.accepted_by_name}</div>
                      )}
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb, withTransaction } from '../db/database.ts';
import {
  ELIGIBLE_RESTAURANT_TYPE_CODES,
  isEligibleVegetarianRestaurantType,
  isMenuItemVegetarianEligible,
  normalizeVegetarianTags,
} from '../lib/vegetarian.ts';
import { getSecurityConfig } from '../config/security.ts';
import { hashTablePin, randomToken, secureHexEqual, sha256 } from '../lib/secure-tokens.ts';
import { dispatchNotification } from '../services/notification.ts';
import { getIO } from '../services/socket.ts';
import { getOrCreateCustomerSession, resolveCustomerSession } from '../services/customer-session.ts';
import { recordSecurityEvent } from '../middleware/auth.ts';
import {
  setDatabasePublicLookup,
  setDatabaseTableId,
  setDatabaseTenantId,
  setDatabaseWebhookAccess,
  withDatabaseTenant,
} from '../db/tenant-context.ts';
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  verifyRazorpayCheckoutSignature,
} from '../services/razorpay.ts';

const router = Router();

async function customerOwnsSoleTableSessionOrders(
  db: ReturnType<typeof getDb>,
  restaurantId: string,
  tableSessionId: string,
  customerSessionId: string
): Promise<boolean> {
  const result = await db.prepare(`
    SELECT easydine_customer_sole_order_owner(?, ?, ?) AS owns_all_orders
  `).get(restaurantId, tableSessionId, customerSessionId) as { owns_all_orders: boolean };
  return result.owns_all_orders;
}

router.use('/r/:slug', async (req, _res, next) => {
  setDatabasePublicLookup(true);
  const restaurant = await getDb().prepare('SELECT id FROM restaurants WHERE slug = ?')
    .get(req.params.slug) as { id: string } | undefined;
  if (restaurant) {
    setDatabaseTenantId(restaurant.id);
    setDatabasePublicLookup(true);
  }
  next();
});

function isRestaurantPubliclyEligible(rest?: Record<string, any> | null): boolean {
  if (!rest || rest.is_active !== 1) return false;
  const typeUpper = String(rest.restaurant_type || '').trim().toUpperCase();
  if (typeUpper === 'BOTH' || typeUpper === 'NON_VEG' || typeUpper === 'PURE_NON_VEG') return false;
  return rest.vegetarian_confirmed === 1 || isEligibleVegetarianRestaurantType(typeUpper);
}

const ELIGIBLE_TYPES_SQL = Array.from(ELIGIBLE_RESTAURANT_TYPE_CODES)
  .map((c) => `'${c}'`)
  .join(', ');

async function mapPublicMenuItems(db: ReturnType<typeof getDb>, restaurantId: string): Promise<Record<string, unknown>[]> {
  return (await db
    .prepare(
      `SELECT m.*, c.name as category_name, ks.name as station_name, ks.code as station_code
       FROM menu_items m
       LEFT JOIN categories c ON c.id = m.category_id
       LEFT JOIN kitchen_stations ks ON ks.id = m.kitchen_station_id
       WHERE m.restaurant_id = ?
         AND m.is_veg = 1
         AND upper(COALESCE(m.dietary_type, 'VEGETARIAN')) != 'NON_VEG'
       ORDER BY c.sort_order ASC, m.is_bestseller DESC, m.name ASC`
    )
    .all(restaurantId))
    .map((item: any) => ({
      ...item,
      variants: JSON.parse(item.variants_json || '[]'),
      addons: JSON.parse(item.addons_json || '[]'),
      customizations: JSON.parse(item.customizations_json || '[]'),
      dietaryTags:
        normalizeVegetarianTags({
          dietaryTags: item.dietary_tags_json ? JSON.parse(item.dietary_tags_json) : undefined,
          dietaryType: item.dietary_type,
        }) ?? ['VEGETARIAN'],
    }));
}

async function ensureActiveTableSession(restaurantId: string, tableId: string, currentStatus: string): Promise<{ id: string }> {
  const db = getDb();
  return withTransaction(async (txDb) => {
    await txDb.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`${restaurantId}:${tableId}:session`]);
    await txDb.prepare(`
      UPDATE table_sessions SET status = 'EXPIRED', closed_at = CURRENT_TIMESTAMP::text
      WHERE restaurant_id = ? AND table_id = ? AND status = 'ACTIVE' AND expires_at <= CURRENT_TIMESTAMP
    `).run(restaurantId, tableId);
    await txDb.prepare(`
      UPDATE customer_sessions SET revoked_at = CURRENT_TIMESTAMP
      WHERE table_session_id IN (
        SELECT id FROM table_sessions
        WHERE restaurant_id = ? AND table_id = ? AND status = 'EXPIRED'
      ) AND revoked_at IS NULL
    `).run(restaurantId, tableId);
    const existing = await txDb
      .prepare("SELECT id FROM table_sessions WHERE restaurant_id = ? AND table_id = ? AND status = 'ACTIVE' AND expires_at > CURRENT_TIMESTAMP ORDER BY started_at DESC LIMIT 1")
      .get(restaurantId, tableId) as { id: string } | undefined;
    if (existing) return existing;

    const sessId = `sess_${randomToken(18)}`;
    await txDb.prepare(`
      INSERT INTO table_sessions
        (id, restaurant_id, table_id, session_token_hash, status, guest_count, expires_at, last_activity_at)
      VALUES (?, ?, ?, ?, 'ACTIVE', 2, CURRENT_TIMESTAMP + (?::int * INTERVAL '1 hour'), CURRENT_TIMESTAMP)
    `).run(
      sessId,
      restaurantId,
      tableId,
      sha256(randomToken()),
      getSecurityConfig().customerSessionTtlHours
    );
    if (currentStatus === 'AVAILABLE') {
      await txDb.prepare("UPDATE tables SET status = 'OCCUPIED' WHERE id = ? AND restaurant_id = ?").run(tableId, restaurantId);
    }
    return { id: sessId };
  });
}

// List public restaurants for pure-vegetarian discovery directory
router.get('/restaurants', async (_req, res) => {
  setDatabasePublicLookup(true);
  const db = getDb();
  const rows = await db
    .prepare(
      `SELECT r.id, r.slug, r.name, r.tagline, r.logo_url, r.cover_image_url, r.rating, r.opening_hours, r.currency_symbol,
              r.address, r.restaurant_type, r.food_category, r.is_active
       FROM restaurants r
       WHERE r.is_active = 1
         AND upper(COALESCE(r.restaurant_type, '')) NOT IN ('BOTH', 'NON_VEG', 'PURE_NON_VEG')
         AND (r.vegetarian_confirmed = 1 OR upper(COALESCE(r.restaurant_type, '')) IN (${ELIGIBLE_TYPES_SQL}))
       ORDER BY r.rating DESC, r.created_at ASC`
    )
    .all();
  const restaurants = [];
  for (const restaurant of rows as Array<Record<string, unknown> & { id: string }>) {
    const publicData = await withDatabaseTenant(restaurant.id, async () => {
      const details = await db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM menu_items m WHERE m.restaurant_id = ? AND m.is_veg = 1
            AND upper(COALESCE(m.dietary_type, 'VEGETARIAN')) != 'NON_VEG' AND m.is_available = 1) AS veg_item_count,
          (SELECT table_number FROM tables t WHERE t.restaurant_id = ? ORDER BY t.table_number ASC LIMIT 1) AS first_table
      `).get(restaurant.id, restaurant.id);
      return details;
    });
    restaurants.push({ ...restaurant, ...publicData });
  }
  res.json({ restaurants });
});

// Read-only public menu preview (does NOT create an authorized table session)
router.get('/r/:slug/menu', async (req, res) => {
  const db = getDb();
  const restaurant = await db.prepare('SELECT * FROM restaurants WHERE slug = ? AND is_active = 1').get(req.params.slug) as
    | Record<string, any>
    | undefined;

  if (!restaurant || !isRestaurantPubliclyEligible(restaurant)) {
    res.status(404).json({ error: 'Restaurant not found or unavailable' });
    return;
  }

  const restaurantId = restaurant.id as string;
  const categories = await db
    .prepare("SELECT * FROM categories WHERE restaurant_id = ? AND is_active = 1 AND upper(COALESCE(dietary_type, 'VEGETARIAN')) != 'NON_VEG' ORDER BY sort_order ASC")
    .all(restaurantId);
  const menuItems = await mapPublicMenuItems(db, restaurantId);
  const reviews = await db
    .prepare('SELECT id, customer_name, food_rating, service_rating, cleanliness_rating, overall_rating, comment, owner_reply, created_at FROM reviews WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(restaurantId);
  const tablesList = await db
    .prepare('SELECT table_number, label, capacity, status FROM tables WHERE restaurant_id = ? ORDER BY table_number ASC')
    .all(restaurantId);

  res.json({
    restaurant: {
      id: restaurant.id,
      slug: restaurant.slug,
      name: restaurant.name,
      tagline: restaurant.tagline,
      logoUrl: restaurant.logo_url,
      coverImageUrl: restaurant.cover_image_url,
      address: restaurant.address,
      openingHours: restaurant.opening_hours,
      currencySymbol: restaurant.currency_symbol,
      restaurantType: restaurant.restaurant_type || 'PURE_VEG',
      foodCategory: restaurant.food_category || 'Multi-Cuisine',
      rating: restaurant.rating,
    },
    categories,
    menuItems,
    reviews,
    tablesList,
  });
});

// Verify Table Number + 4-digit Table Dining PIN for manual entry (blocks remote unauthorized ordering)
router.post('/r/:slug/verify-table', async (req, res) => {
  const parsed = z.object({
    tableNumber: z.string().trim().min(1).max(20),
    diningPin: z.string().regex(/^\d{4}$/),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Both table number and 4-digit table PIN are required' });
    return;
  }
  const db = getDb();
  const restaurant = await db.prepare('SELECT * FROM restaurants WHERE slug = ? AND is_active = 1').get(req.params.slug) as
    | Record<string, any>
    | undefined;
  if (!restaurant || !isRestaurantPubliclyEligible(restaurant)) {
    res.status(404).json({ error: 'Restaurant not found or unavailable' });
    return;
  }
  const table = await db
    .prepare('SELECT id, table_number, label, qr_token, dining_pin_hash, status FROM tables WHERE restaurant_id = ? AND upper(table_number) = upper(?)')
    .get(restaurant.id, parsed.data.tableNumber) as Record<string, any> | undefined;

  if (!table) {
    await recordSecurityEvent({
      restaurantId: restaurant.id,
      eventType: 'TABLE_PIN_ATTEMPT',
      outcome: 'FAILURE',
      requestId: String(res.locals.requestId || ''),
      ipAddress: req.ip,
    });
    res.status(403).json({ error: 'Invalid table number or PIN' });
    return;
  }

  const ipHash = sha256(req.ip || 'unknown');
  const pinAttempts = await db.prepare(`
    SELECT locked_until FROM table_pin_attempts WHERE table_id = ? AND ip_hash = ?
  `).get(table.id, ipHash) as { locked_until: string | null } | undefined;
  if (pinAttempts?.locked_until && new Date(pinAttempts.locked_until).getTime() > Date.now()) {
    res.status(429).json({ error: 'Too many PIN attempts. Try again later.' });
    return;
  }

  const suppliedPinHash = hashTablePin(parsed.data.diningPin);
  if (!table.dining_pin_hash || !secureHexEqual(table.dining_pin_hash, suppliedPinHash)) {
    await db.prepare(`
      INSERT INTO table_pin_attempts (table_id, ip_hash, failed_count, window_started_at, updated_at)
      VALUES (?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(table_id, ip_hash) DO UPDATE SET
        failed_count = CASE
          WHEN table_pin_attempts.window_started_at < CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN 1
          ELSE table_pin_attempts.failed_count + 1
        END,
        window_started_at = CASE
          WHEN table_pin_attempts.window_started_at < CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN CURRENT_TIMESTAMP
          ELSE table_pin_attempts.window_started_at
        END,
        locked_until = CASE
          WHEN table_pin_attempts.window_started_at < CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN NULL
          WHEN table_pin_attempts.failed_count + 1 >= 5 THEN CURRENT_TIMESTAMP + INTERVAL '30 minutes'
          ELSE table_pin_attempts.locked_until
        END,
        updated_at = CURRENT_TIMESTAMP
    `).run(table.id, ipHash);
    await recordSecurityEvent({
      restaurantId: restaurant.id,
      eventType: 'TABLE_PIN_ATTEMPT',
      outcome: 'FAILURE',
      requestId: String(res.locals.requestId || ''),
      ipAddress: req.ip,
    });
    res.status(403).json({ error: 'Invalid table number or PIN' });
    return;
  }
  await db.prepare('DELETE FROM table_pin_attempts WHERE table_id = ? AND ip_hash = ?').run(table.id, ipHash);

  setDatabaseTableId(table.id);
  const session = await ensureActiveTableSession(restaurant.id, table.id, table.status);
  const customerSession = await getOrCreateCustomerSession(db, restaurant.id, session.id, req, res);
  res.json({
    verified: true,
    tableNumber: table.table_number,
    redirectUrl: `/r/${restaurant.slug}/table/${table.table_number}?qr=${encodeURIComponent(table.qr_token)}`,
    tableSession: { id: session.id, customerSessionId: customerSession.id },
  });
});

// Secure QR Entry Point: resolves restaurant + table + active session + menu + reviews + campaigns
router.get('/r/:slug/table/:tableNumber', async (req, res) => {
  const { slug, tableNumber } = req.params;
  const qrToken = req.query.qr as string | undefined;
  const diningPin = req.query.pin as string | undefined;
  const db = getDb();

  const restaurant = await db
    .prepare('SELECT * FROM restaurants WHERE slug = ? AND is_active = 1')
    .get(slug) as Record<string, any> | undefined;

  if (!restaurant || !isRestaurantPubliclyEligible(restaurant)) {
    res.status(404).json({ error: 'Restaurant not found or inactive' });
    return;
  }

  const restaurantId = restaurant.id as string;
  const table = await db
    .prepare(
      `SELECT t.id, t.table_number, t.label, t.capacity, t.status, t.qr_token,
              t.previous_qr_token, t.previous_qr_token_expires_at, f.name as floor_name
       FROM tables t
       LEFT JOIN floors f ON f.id = t.floor_id
       WHERE t.restaurant_id = ? AND upper(t.table_number) = upper(?)`
    )
    .get(restaurantId, tableNumber) as Record<string, any> | undefined;

  if (!table) {
    res.status(404).json({ error: 'Invalid table QR code for this restaurant' });
    return;
  }

  const qrMatched = Boolean(qrToken && qrToken === table.qr_token);
  const legacyQrMatched = Boolean(
    qrToken &&
    qrToken === table.previous_qr_token &&
    table.previous_qr_token_expires_at &&
    new Date(table.previous_qr_token_expires_at).getTime() > Date.now()
  );
  const pinMatched = Boolean(
    diningPin &&
    /^\d{4}$/.test(diningPin) &&
    table.dining_pin_hash &&
    secureHexEqual(hashTablePin(diningPin), table.dining_pin_hash)
  );

  if ((!qrMatched && !pinMatched && !legacyQrMatched) || (legacyQrMatched && !pinMatched)) {
    res.status(403).json({
      error: qrToken
        ? 'This QR code is being replaced. Enter the table PIN or scan the updated QR code.'
        : 'Authorized table QR scan or 4-digit Table PIN verification is required to place dine-in orders.',
      requiresPin: !qrMatched || legacyQrMatched,
      restaurantName: restaurant.name,
      tableNumber: table.table_number,
    });
    return;
  }

  setDatabaseTableId(table.id as string);
  const session = await ensureActiveTableSession(restaurantId, table.id as string, table.status as string);
  const customerSession = await getOrCreateCustomerSession(db, restaurantId, session.id, req, res);

  const settings = await db
    .prepare('SELECT enabled_languages_json, payment_methods_json FROM restaurant_settings WHERE restaurant_id = ?')
    .get(restaurantId) as { enabled_languages_json: string; payment_methods_json: string } | undefined;

  const categories = await db
    .prepare("SELECT * FROM categories WHERE restaurant_id = ? AND is_active = 1 AND upper(COALESCE(dietary_type, 'VEGETARIAN')) != 'NON_VEG' ORDER BY sort_order ASC")
    .all(restaurantId);

  const menuItems = await mapPublicMenuItems(db, restaurantId);

  const campaigns = await db
    .prepare('SELECT * FROM game_campaigns WHERE restaurant_id = ? AND is_active = 1')
    .all(restaurantId);

  const reviews = await db
    .prepare('SELECT id, customer_name, food_rating, service_rating, cleanliness_rating, overall_rating, comment, owner_reply, created_at FROM reviews WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(restaurantId);

  const tablesList = await db
    .prepare('SELECT table_number, label, capacity, status FROM tables WHERE restaurant_id = ? ORDER BY table_number ASC')
    .all(restaurantId);

  res.json({
    restaurant: {
      id: restaurant.id,
      slug: restaurant.slug,
      name: restaurant.name,
      tagline: restaurant.tagline,
      logoUrl: restaurant.logo_url,
      coverImageUrl: restaurant.cover_image_url,
      address: restaurant.address,
      phone: restaurant.phone,
      openingHours: restaurant.opening_hours,
      currency: restaurant.currency,
      currencySymbol: restaurant.currency_symbol,
      restaurantType: restaurant.restaurant_type || 'PURE_VEG',
      foodCategory: restaurant.food_category || 'Multi-Cuisine',
      gstRegistered: restaurant.gst_registered !== 0,
      taxRate: restaurant.tax_rate,
      serviceChargeRate: restaurant.service_charge_rate,
      primaryColor: restaurant.primary_color,
      secondaryColor: restaurant.secondary_color || '#f59e0b',
      themeMode: restaurant.theme_mode || 'dark',
      menuAppearance: restaurant.menu_appearance || 'cards',
      showFoodImages: restaurant.show_food_images !== 0,
      wifiSsid: restaurant.wifi_ssid,
      wifiPassword: restaurant.wifi_visible !== 0 ? restaurant.wifi_password : '',
      wifiVisible: restaurant.wifi_visible !== 0,
      rating: restaurant.rating,
      languages: settings ? JSON.parse(settings.enabled_languages_json) : ['en', 'gu', 'hi'],
      paymentMethods: settings ? JSON.parse(settings.payment_methods_json) : ['CASH', 'UPI', 'CARD', 'RAZORPAY'],
    },
    table: {
      id: table.id,
      tableNumber: table.table_number,
      label: table.label,
      capacity: table.capacity,
      status: table.status,
      floorName: table.floor_name,
    },
    tableSession: {
      id: session.id,
      customerSessionId: customerSession.id,
    },
    categories,
    menuItems,
    campaigns,
    reviews,
    tablesList,
  });
});

// Validate a coupon code before placing order
router.post('/r/:slug/validate-coupon', async (req, res) => {
  const parsed = z.object({
    code: z.string().trim().min(1).max(100),
    subtotal: z.number().finite().min(0).max(10000000).optional().default(0),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid coupon details' });
    return;
  }
  const { code, subtotal } = parsed.data;
  const db = getDb();
  const rest = await db.prepare('SELECT id FROM restaurants WHERE slug = ? AND is_active = 1').get(req.params.slug) as
    | { id: string }
    | undefined;
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }

  const coupon = await db
    .prepare(
      `SELECT * FROM coupons
       WHERE restaurant_id = ? AND upper(code) = upper(?) AND is_used = 0 AND expires_at::timestamp > CURRENT_TIMESTAMP`
    )
    .get(rest.id, code.trim()) as
    | { id: string; code: string; title: string; reward_type: string; value: number; min_order_amount: number }
    | undefined;

  if (!coupon) {
    res.status(404).json({ error: 'Coupon invalid, expired, or already redeemed' });
    return;
  }

  const orderSubtotal = subtotal;
  if (orderSubtotal < coupon.min_order_amount) {
    res.status(400).json({ error: `Minimum order of ₹${coupon.min_order_amount} required for this coupon` });
    return;
  }

  let discountAmount = 0;
  if (coupon.reward_type === 'PERCENT_DISCOUNT') {
    discountAmount = Math.round((orderSubtotal * coupon.value) / 100);
  } else {
    discountAmount = Math.min(orderSubtotal, coupon.value);
  }

  res.json({
    valid: true,
    coupon: {
      id: coupon.id,
      code: coupon.code,
      title: coupon.title,
      rewardType: coupon.reward_type,
      value: coupon.value,
      discountAmount,
    },
  });
});

const placeOrderSchema = z.object({
  tableSessionId: z.string().min(3).max(100),
  idempotencyKey: z.string().min(4).max(128),
  customerName: z.string().max(80).optional().default('Guest Diner'),
  customerPhone: z.string().max(30).optional().default(''),
  couponCode: z.string().max(64).optional().default(''),
  specialInstructions: z.string().max(400).optional().default(''),
  items: z
    .array(
      z.object({
        menuItemId: z.string().min(1).max(100),
        quantity: z.number().int().min(1).max(30),
        variantName: z.string().max(80).optional().default(''),
        addonNames: z.array(z.string().max(80)).max(20).optional().default([]),
        spiceLevel: z.enum(['MILD', 'MEDIUM', 'HOT', 'EXTRA_HOT']).optional().default('MEDIUM'),
        specialInstructions: z.string().max(250).optional().default(''),
      })
    )
    .min(1),
});

// Place Customer Order — server calculates all prices, validates menu availability, deduplicates via idempotencyKey
router.post('/r/:slug/orders', async (req, res) => {
  const parsed = placeOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid order payload', issues: parsed.error.issues });
    return;
  }

  const db = getDb();
  const rest = await db
    .prepare('SELECT id, name, tax_rate, service_charge_rate, is_active, restaurant_type, vegetarian_confirmed FROM restaurants WHERE slug = ?')
    .get(req.params.slug) as
    | { id: string; name: string; tax_rate: number; service_charge_rate: number; is_active: number; restaurant_type?: string; vegetarian_confirmed?: number }
    | undefined;

  if (!rest || !isRestaurantPubliclyEligible(rest)) {
    res.status(404).json({ error: 'Restaurant not found or unavailable' });
    return;
  }

  const customerSession = await resolveCustomerSession(db, rest.id, parsed.data.tableSessionId, req);
  if (!customerSession) {
    res.status(403).json({ error: 'Table session expired or unauthorized' });
    return;
  }
  const session = { id: parsed.data.tableSessionId, table_id: customerSession.table_id };

  // Prevent duplicate order submission
  const duplicate = await db
    .prepare('SELECT * FROM orders WHERE restaurant_id = ? AND idempotency_key = ?')
    .get(rest.id, parsed.data.idempotencyKey) as Record<string, unknown> | undefined;
  if (duplicate) {
    if (duplicate.customer_session_id !== customerSession.id) {
      res.status(409).json({ error: 'Order submission could not be completed' });
      return;
    }
    const items = await db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(duplicate.id as string);
    res.status(200).json({ order: { ...duplicate, items }, deduplicated: true });
    return;
  }

  const table = await db.prepare('SELECT id, table_number, assigned_waiter_id FROM tables WHERE id = ?').get(session.table_id) as {
    id: string;
    table_number: string;
    assigned_waiter_id: string | null;
  };

  try {
    const createdOrder = await withTransaction(async (txDb) => {
      await txDb.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [
        `${rest.id}:${parsed.data.idempotencyKey}`,
      ]);
      const concurrentDuplicate = await txDb
        .prepare('SELECT * FROM orders WHERE restaurant_id = ? AND idempotency_key = ?')
        .get(rest.id, parsed.data.idempotencyKey) as Record<string, unknown> | undefined;
      if (concurrentDuplicate) {
        if (concurrentDuplicate.customer_session_id !== customerSession.id) {
          return { conflict: true as const };
        }
        const duplicateItems = await txDb
          .prepare('SELECT * FROM order_items WHERE order_id = ?')
          .all(concurrentDuplicate.id as string);
        return {
          order: { ...concurrentDuplicate, items: duplicateItems },
          deduplicated: true as const,
          conflict: false as const,
        };
      }

      let subtotal = 0;
      let maxPrepMins = 10;
      const computedItems: Array<{
        id: string;
        menuItemId: string;
        name: string;
        quantity: number;
        unitPrice: number;
        totalPrice: number;
        variantName: string;
        addonsJson: string;
        spiceLevel: string;
        specialInstructions: string;
        kitchenStationId: string | null;
      }> = [];

      for (const reqItem of parsed.data.items) {
        const menuRow = await txDb
          .prepare('SELECT * FROM menu_items WHERE id = ? AND restaurant_id = ?')
          .get(reqItem.menuItemId, rest.id) as
          | {
              id: string;
              name: string;
              price: number;
              discount_percent: number;
              prep_time_mins: number;
              is_available: number;
              kitchen_station_id: string | null;
              variants_json: string;
              addons_json: string;
            }
          | undefined;

        if (!menuRow) {
          throw new Error(`Menu item not found: ${reqItem.menuItemId}`);
        }
        if (!isMenuItemVegetarianEligible(menuRow as any)) {
          throw new Error(`${menuRow.name} is not permitted on this pure-vegetarian platform`);
        }
        if (menuRow.is_available !== 1) {
          throw new Error(`${menuRow.name} is currently unavailable`);
        }

        const baseDiscounted = menuRow.price * (1 - (menuRow.discount_percent || 0) / 100);
        const variants: Array<{ name: string; priceDelta: number }> = JSON.parse(menuRow.variants_json || '[]');
        const addons: Array<{ name: string; price: number }> = JSON.parse(menuRow.addons_json || '[]');

        let variantDelta = 0;
        let chosenVariant = reqItem.variantName || (variants[0]?.name ?? '');
        if (chosenVariant) {
          const matchedVar = variants.find((v) => v.name === chosenVariant);
          if (matchedVar) variantDelta = Number(matchedVar.priceDelta || 0);
        }

        let addonsTotal = 0;
        const chosenAddons: Array<{ name: string; price: number }> = [];
        for (const aName of reqItem.addonNames) {
          const matchedAddon = addons.find((a) => a.name === aName);
          if (matchedAddon) {
            addonsTotal += Number(matchedAddon.price || 0);
            chosenAddons.push(matchedAddon);
          }
        }

        const unitPrice = Math.round((baseDiscounted + variantDelta + addonsTotal) * 100) / 100;
        const totalPrice = Math.round(unitPrice * reqItem.quantity * 100) / 100;
        subtotal += totalPrice;
        maxPrepMins = Math.max(maxPrepMins, menuRow.prep_time_mins || 15);

        computedItems.push({
          id: `oi_${crypto.randomBytes(6).toString('hex')}`,
          menuItemId: menuRow.id,
          name: menuRow.name,
          quantity: reqItem.quantity,
          unitPrice,
          totalPrice,
          variantName: chosenVariant,
          addonsJson: JSON.stringify(chosenAddons),
          spiceLevel: reqItem.spiceLevel,
          specialInstructions: reqItem.specialInstructions,
          kitchenStationId: menuRow.kitchen_station_id,
        });
      }

      // Coupon validation & redemption
      let discountAmount = 0;
      let appliedCouponCode = '';
      if (parsed.data.couponCode && parsed.data.couponCode.trim().length > 0) {
        const coupon = await txDb
          .prepare(
            "SELECT * FROM coupons WHERE restaurant_id = ? AND upper(code) = upper(?) AND is_used = 0 AND expires_at::timestamp > CURRENT_TIMESTAMP"
          )
          .get(rest.id, parsed.data.couponCode.trim()) as
          | { id: string; code: string; reward_type: string; value: number; min_order_amount: number }
          | undefined;

        if (!coupon) {
          throw new Error('Coupon is invalid, expired, or already used');
        }
        if (subtotal < coupon.min_order_amount) {
          throw new Error(`Minimum order ₹${coupon.min_order_amount} required for coupon ${coupon.code}`);
        }
        discountAmount =
          coupon.reward_type === 'PERCENT_DISCOUNT'
            ? Math.round((subtotal * coupon.value) / 100)
            : Math.min(subtotal, coupon.value);
        appliedCouponCode = coupon.code;
        await txDb.prepare("UPDATE coupons SET is_used = 1, used_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(coupon.id);
      }

      const taxable = Math.max(0, subtotal - discountAmount);
      const taxAmount = Math.round(taxable * (rest.tax_rate / 100) * 100) / 100;
      const serviceCharge = Math.round(taxable * (rest.service_charge_rate / 100) * 100) / 100;
      const totalAmount = Math.round((taxable + taxAmount + serviceCharge) * 100) / 100;

      // Upsert customer if name/phone provided
      let customerId: string | null = null;
      if (parsed.data.customerPhone) {
        const existingCust = await txDb
          .prepare('SELECT id FROM customers WHERE restaurant_id = ? AND phone = ?')
          .get(rest.id, parsed.data.customerPhone) as { id: string } | undefined;
        if (existingCust) {
          customerId = existingCust.id;
          await txDb.prepare('UPDATE customers SET visit_count = visit_count + 1, total_spent = total_spent + ? WHERE id = ?').run(totalAmount, customerId);
        } else {
          customerId = `cust_${crypto.randomBytes(6).toString('hex')}`;
          await txDb
            .prepare('INSERT INTO customers (id, restaurant_id, name, phone, visit_count, total_spent) VALUES (?, ?, ?, ?, 1, ?)')
            .run(customerId, rest.id, parsed.data.customerName, parsed.data.customerPhone, totalAmount);
        }
      }

      const orderId = `ord_${crypto.randomBytes(6).toString('hex')}`;
      const orderNum = `ORD-${Math.floor(1050 + Math.random() * 8900)}`;

      await txDb
        .prepare(
          `INSERT INTO orders (
               id, restaurant_id, table_id, table_session_id, customer_session_id, customer_id, customer_key, order_number, status,
             subtotal, tax_amount, service_charge, discount_amount, total_amount, coupon_code,
             special_instructions, estimated_prep_mins, idempotency_key
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          orderId,
          rest.id,
          table.id,
          session.id,
            customerSession.id,
          customerId,
            customerSession.id,
          orderNum,
          subtotal,
          taxAmount,
          serviceCharge,
          discountAmount,
          totalAmount,
          appliedCouponCode,
          parsed.data.specialInstructions,
          maxPrepMins,
          parsed.data.idempotencyKey
        );

      const insertOI = txDb.prepare(`
        INSERT INTO order_items (
          id, order_id, restaurant_id, menu_item_id, item_name, quantity, unit_price, total_price,
          variant_name, addons_json, spice_level, special_instructions, kitchen_station_id, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
      `);

      const stations = new Set<string>();
      for (const ci of computedItems) {
        await insertOI.run(
          ci.id,
          orderId,
          rest.id,
          ci.menuItemId,
          ci.name,
          ci.quantity,
          ci.unitPrice,
          ci.totalPrice,
          ci.variantName,
          ci.addonsJson,
          ci.spiceLevel,
          ci.specialInstructions,
          ci.kitchenStationId
        );
        if (ci.kitchenStationId) stations.add(ci.kitchenStationId);
      }

      for (const stId of stations) {
        await txDb
          .prepare('INSERT INTO kitchen_tickets (id, order_id, restaurant_id, kitchen_station_id, status) VALUES (?, ?, ?, ?, ?)')
          .run(`kt_${crypto.randomBytes(5).toString('hex')}`, orderId, rest.id, stId, 'PENDING');
      }

      await txDb
        .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, note) VALUES (?, ?, ?, '', 'PENDING', 'Order placed via table QR')")
        .run(`osh_${crypto.randomBytes(5).toString('hex')}`, orderId, rest.id);

      await txDb.prepare("UPDATE tables SET status = 'ORDERING' WHERE id = ?").run(table.id);

      if (appliedCouponCode) {
        const cpnRow = await txDb
          .prepare('SELECT id FROM coupons WHERE restaurant_id = ? AND code = ?')
          .get(rest.id, appliedCouponCode) as { id: string } | undefined;
        if (cpnRow) {
          await txDb
            .prepare('INSERT INTO coupon_redemptions (id, restaurant_id, coupon_id, order_id, discount_applied) VALUES (?, ?, ?, ?, ?)')
            .run(`cr_${crypto.randomBytes(5).toString('hex')}`, rest.id, cpnRow.id, orderId, discountAmount);
        }
      }

      const fullOrder = await txDb.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<string, unknown>;
      const itemsRows = await txDb.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId);
      return {
        order: { ...fullOrder, table_number: table.table_number, items: itemsRows },
        deduplicated: false as const,
        conflict: false as const,
      };
    });

    if (createdOrder.conflict) {
      res.status(409).json({ error: 'Order submission could not be completed' });
      return;
    }
    if (createdOrder.deduplicated) {
      res.status(200).json(createdOrder);
      return;
    }

    const order = createdOrder.order;
    const io = getIO();
    if (io) {
      io.to(`restaurant:${rest.id}:kitchen`).emit('order:created', order);
      io.to(`restaurant:${rest.id}:owner`).emit('order:created', order);
      io.to(`restaurant:${rest.id}:waiter`).emit('order:created', order);
      io.to(`customer:${customerSession.id}`).emit('order:updated', order);
    }

    await dispatchNotification({
      restaurantId: rest.id,
      targetRole: 'KITCHEN_STAFF',
      type: 'NEW_ORDER',
      title: `New Order ${(order as any).order_number}`,
      message: `Table ${table.table_number} placed an order (${(order as any).items.length} items)`,
      payload: { orderId: (order as any).id, tableNumber: table.table_number },
    });

    res.status(201).json({ order });
  } catch (err) {
    console.error('Order submission failed', {
      requestId: String(res.locals.requestId || ''),
      errorType: err instanceof Error ? err.name : 'UnknownError',
    });
    res.status(400).json({ error: 'Unable to place order' });
  }
});

// Get active orders & service requests & bill for a table session
router.get('/r/:slug/session/:tableSessionId', async (req, res) => {
  const db = getDb();
  const rest = await db.prepare('SELECT id, tax_rate, service_charge_rate, currency_symbol FROM restaurants WHERE slug = ?').get(req.params.slug) as
    | { id: string; tax_rate: number; service_charge_rate: number; currency_symbol: string }
    | undefined;
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }

  const customerSession = await resolveCustomerSession(
    db,
    rest.id,
    req.params.tableSessionId,
    req
  );
  if (!customerSession) {
    res.status(403).json({ error: 'Customer session expired or unauthorized' });
    return;
  }

  const orders = await Promise.all((await db
    .prepare(`
      SELECT * FROM orders
      WHERE restaurant_id = ? AND table_session_id = ? AND customer_session_id = ?
      ORDER BY created_at DESC
    `)
    .all(rest.id, req.params.tableSessionId, customerSession.id)).map(async (o: any) => ({
    ...o,
    items: await db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(o.id),
  })));

  const serviceRequests = await db
    .prepare(`
      SELECT sr.*, u.name as accepted_by_name
      FROM service_requests sr
      LEFT JOIN users u ON u.id = sr.accepted_by_user_id
      WHERE sr.restaurant_id = ? AND sr.table_session_id = ? AND sr.customer_session_id = ?
      ORDER BY sr.created_at DESC
    `)
    .all(rest.id, req.params.tableSessionId, customerSession.id);

  const bill = await db
    .prepare(`
      SELECT b.id, b.bill_number, b.total_amount, b.status, b.created_at, b.paid_at,
             b.subtotal, b.gst_amount, b.service_charge, b.discount_amount, b.tip_amount
      FROM bills b
      WHERE b.restaurant_id = ? AND b.table_session_id = ?
        AND easydine_customer_sole_order_owner(
          b.restaurant_id, b.table_session_id, ?
        )
      ORDER BY b.created_at DESC LIMIT 1
    `)
    .get(rest.id, req.params.tableSessionId, customerSession.id);

  const payments = bill
    ? await db.prepare(`
        SELECT id, amount, method, status, receipt_number, created_at
        FROM payments
        WHERE bill_id = ? AND (customer_session_id = ? OR customer_session_id IS NULL)
        ORDER BY created_at DESC
      `).all((bill as any).id, customerSession.id)
    : [];

  res.json({ orders, serviceRequests, bill, payments });
});

// Customer Service Request
const serviceRequestSchema = z.object({
  tableSessionId: z.string().min(3).max(100),
  customerKey: z.string().max(120).optional().default(''),
  type: z.enum(['CALL_WAITER', 'WATER', 'EXTRA_PLATES', 'CUTLERY', 'NAPKINS', 'ASSISTANCE', 'REQUEST_BILL']),
  note: z.string().max(250).optional().default(''),
});

router.post('/r/:slug/service-requests', async (req, res) => {
  const parsed = serviceRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid service request' });
    return;
  }

  const db = getDb();
  const rest = await db.prepare('SELECT id FROM restaurants WHERE slug = ? AND is_active = 1').get(req.params.slug) as
    | { id: string }
    | undefined;
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }

  const customerSession = await resolveCustomerSession(
    db,
    rest.id,
    parsed.data.tableSessionId,
    req
  );
  if (!customerSession) {
    res.status(403).json({ error: 'Unauthorized table session' });
    return;
  }
  const session = { id: parsed.data.tableSessionId, table_id: customerSession.table_id };

  const table = await db.prepare('SELECT id, table_number, assigned_waiter_id FROM tables WHERE id = ?').get(session.table_id) as {
    id: string;
    table_number: string;
    assigned_waiter_id: string | null;
  };

  const srId = `sr_${crypto.randomBytes(6).toString('hex')}`;
  await db.prepare(
    `INSERT INTO service_requests
       (id, restaurant_id, table_id, table_session_id, customer_session_id, customer_key, type, note, status, assigned_waiter_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL)`
  ).run(
    srId,
    rest.id,
    table.id,
    session.id,
    customerSession.id,
    customerSession.id,
    parsed.data.type,
    parsed.data.note
  );

  if (parsed.data.type === 'REQUEST_BILL') {
    await db.prepare("UPDATE tables SET status = 'BILL_REQUESTED' WHERE id = ? AND restaurant_id = ?").run(table.id, rest.id);
    // Auto-generate bill if not already present
    const existingBill = await db
      .prepare("SELECT id FROM bills WHERE restaurant_id = ? AND table_session_id = ? AND status != 'PAID'")
      .get(rest.id, session.id);
    if (!existingBill) {
      const agg = await db
        .prepare(
          `SELECT COALESCE(SUM(subtotal),0) as sub, COALESCE(SUM(tax_amount),0) as tax,
                  COALESCE(SUM(service_charge),0) as sc, COALESCE(SUM(discount_amount),0) as disc,
                  COALESCE(SUM(total_amount),0) as tot
           FROM orders WHERE table_session_id = ? AND status NOT IN ('REJECTED','CANCELLED')`
        )
        .get(session.id) as { sub: number; tax: number; sc: number; disc: number; tot: number };
      if (agg.tot > 0) {
        const billId = `bill_${crypto.randomBytes(6).toString('hex')}`;
        const billNum = `BILL-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 8999)}`;
        await db.prepare(
          `INSERT INTO bills (id, restaurant_id, table_id, table_session_id, bill_number, subtotal, gst_amount, service_charge, discount_amount, total_amount)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(billId, rest.id, table.id, session.id, billNum, agg.sub, agg.tax, agg.sc, agg.disc, agg.tot);
      }
    }
  }

  const created = await db
    .prepare('SELECT sr.*, t.table_number FROM service_requests sr JOIN tables t ON t.id = sr.table_id WHERE sr.id = ?')
    .get(srId);

  const io = getIO();
  if (io) {
    io.to(`restaurant:${rest.id}:waiter`).emit('service:created', created);
    io.to(`restaurant:${rest.id}:cashier`).emit('service:created', created);
    io.to(`restaurant:${rest.id}:owner`).emit('service:created', created);
    io.to(`customer:${customerSession.id}`).emit('service:updated', created);
  }

  await dispatchNotification({
    restaurantId: rest.id,
    targetRole: parsed.data.type === 'REQUEST_BILL' ? 'CASHIER' : 'WAITER',
    type: 'SERVICE_REQUEST',
    title: `${parsed.data.type.replace('_', ' ')} — Table ${table.table_number}`,
    message: parsed.data.note || `Guest at Table ${table.table_number} requested ${parsed.data.type.toLowerCase().replace('_', ' ')}`,
  });

  res.status(201).json({ serviceRequest: created });
});

// Generate / fetch customer bill & process customer online/cash payment intent
router.post('/r/:slug/bill/request', async (req, res) => {
  const parsed = z.object({
    tableSessionId: z.string().min(1).max(100),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request' });
    return;
  }
  const { tableSessionId } = parsed.data;
  const db = getDb();
  const rest = await db.prepare('SELECT id FROM restaurants WHERE slug = ?').get(req.params.slug) as { id: string } | undefined;
  if (!rest || !tableSessionId) {
    res.status(400).json({ error: 'Invalid request' });
    return;
  }
  const customerSession = await resolveCustomerSession(db, rest.id, tableSessionId, req);
  if (!customerSession) {
    res.status(403).json({ error: 'Unauthorized session' });
    return;
  }
  const session = { id: tableSessionId, table_id: customerSession.table_id };
  if (!await customerOwnsSoleTableSessionOrders(db, rest.id, session.id, customerSession.id)) {
    res.status(409).json({ error: 'A shared-table bill includes other guests. Please request settlement from restaurant staff.' });
    return;
  }

  const agg = await db
    .prepare(
      `SELECT COALESCE(SUM(subtotal),0) as sub, COALESCE(SUM(tax_amount),0) as tax,
              COALESCE(SUM(service_charge),0) as sc, COALESCE(SUM(discount_amount),0) as disc,
              COALESCE(SUM(total_amount),0) as tot
       FROM orders WHERE restaurant_id = ? AND table_session_id = ? AND status NOT IN ('REJECTED','CANCELLED')`
    )
    .get(rest.id, session.id) as { sub: number; tax: number; sc: number; disc: number; tot: number };

  if (agg.tot <= 0) {
    res.status(400).json({ error: 'No billable orders found in this session' });
    return;
  }

  let bill = await db
    .prepare('SELECT * FROM bills WHERE restaurant_id = ? AND table_session_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(rest.id, session.id) as Record<string, unknown> | undefined;

  const pendingCash = bill ? await db.prepare(`
    SELECT id FROM payments WHERE bill_id = ? AND status = 'PENDING_COLLECTION' LIMIT 1
  `).get(bill.id) : undefined;

  if (!bill) {
    const billId = `bill_${crypto.randomBytes(6).toString('hex')}`;
    const billNum = `BILL-${new Date().getFullYear()}-${crypto.randomInt(1000, 9999)}`;
    await db.prepare(
      `INSERT INTO bills (id, restaurant_id, table_id, table_session_id, bill_number, subtotal, gst_amount, service_charge, discount_amount, total_amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(billId, rest.id, session.table_id, session.id, billNum, agg.sub, agg.tax, agg.sc, agg.disc, agg.tot);
    bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId) as Record<string, unknown>;
  } else if ((bill.status as string) !== 'PAID' && !pendingCash) {
    const tip = Number(bill.tip_amount || 0);
    const updatedTot = Math.round((agg.tot + tip) * 100) / 100;
    await db.prepare(
      'UPDATE bills SET subtotal = ?, gst_amount = ?, service_charge = ?, discount_amount = ?, total_amount = ? WHERE id = ?'
    ).run(agg.sub, agg.tax, agg.sc, agg.disc, updatedTot, bill.id);
    bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(bill.id) as Record<string, unknown>;
  }

  await db.prepare("UPDATE tables SET status = 'BILL_REQUESTED' WHERE id = ? AND restaurant_id = ?").run(session.table_id, rest.id);
  const io = getIO();
  if (io) {
    io.to(`restaurant:${rest.id}:cashier`).emit('bill:updated', bill);
    io.to(`customer:${customerSession.id}`).emit('bill:updated', bill);
  }

  res.json({ bill });
});

// Razorpay order creation + server-verified payment settlement (supports live Razorpay keys or explicit sandbox test verification)
router.post('/r/:slug/bill/pay', async (req, res) => {
  const parsed = z.object({
    tableSessionId: z.string().min(1).max(100),
    billId: z.string().min(1).max(100),
    method: z.enum(['CASH', 'UPI', 'CARD', 'RAZORPAY']),
    tipAmount: z.number().finite().min(0).max(100000).optional(),
    razorpayOrderId: z.string().max(200).optional(),
    razorpayPaymentId: z.string().max(200).optional(),
    razorpaySignature: z.string().max(512).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid payment request' });
    return;
  }
  const { tableSessionId, billId, method, tipAmount } = parsed.data;
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = parsed.data;

  const db = getDb();
  const rest = await db.prepare('SELECT id, name FROM restaurants WHERE slug = ?').get(req.params.slug) as
    | { id: string; name: string }
    | undefined;
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }

  const customerSession = await resolveCustomerSession(db, rest.id, tableSessionId, req);
  if (!customerSession) {
    res.status(403).json({ error: 'Unauthorized session' });
    return;
  }
  const session = { id: tableSessionId, table_id: customerSession.table_id };

  const bill = await db
    .prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id = ? AND table_session_id = ?')
    .get(billId, rest.id, session.id) as
    | { id: string; status: string; subtotal: number; gst_amount: number; service_charge: number; discount_amount: number; total_amount: number }
    | undefined;

  if (!bill) {
    res.status(404).json({ error: 'Bill not found' });
    return;
  }
  const customerHasBillItems = await db.prepare(`
    SELECT id FROM orders WHERE table_session_id = ? AND customer_session_id = ? LIMIT 1
  `).get(session.id, customerSession.id);
  if (!customerHasBillItems) {
    res.status(404).json({ error: 'Bill not found' });
    return;
  }
  if (!await customerOwnsSoleTableSessionOrders(db, rest.id, session.id, customerSession.id)) {
    res.status(409).json({ error: 'A shared-table bill includes other guests. Please request settlement from restaurant staff.' });
    return;
  }
  if (bill.status === 'PAID') {
    res.status(400).json({ error: 'Bill is already paid' });
    return;
  }

  const tip = tipAmount ?? 0;
  const maxTip = Math.round(Number(bill.total_amount) * 0.5 * 100) / 100;
  if (tip > maxTip) {
    res.status(400).json({ error: 'Tip exceeds the permitted limit' });
    return;
  }
  let finalTotal = 0;
  finalTotal = Math.round((bill.subtotal - bill.discount_amount + bill.gst_amount + bill.service_charge + tip) * 100) / 100;

  if (method === 'RAZORPAY') {
    const hasCheckoutFields = Boolean(razorpayOrderId || razorpayPaymentId || razorpaySignature);
    if (!razorpayOrderId && !razorpayPaymentId && !razorpaySignature) {
      if (process.env.PAYMENT_MODE !== 'test') {
        res.status(503).json({ error: 'Razorpay Test Mode is not enabled' });
        return;
      }
      const existingPending = await db.prepare(
        "SELECT razorpay_order_id FROM payments WHERE bill_id = ? AND status = 'PENDING_ONLINE' AND razorpay_order_id <> '' LIMIT 1"
      ).get(bill.id) as { razorpay_order_id: string } | undefined;
      if (existingPending) {
        res.json({
          checkoutRequired: true,
          keyId: process.env.RAZORPAY_KEY_ID,
          razorpayOrderId: existingPending.razorpay_order_id,
          amount: Math.round(finalTotal * 100),
          currency: 'INR',
        });
        return;
      }

      let razorpayOrder;
      try {
        razorpayOrder = await createRazorpayOrder({
          amountPaise: Math.round(finalTotal * 100),
          receipt: `${billId}:${Date.now()}`.slice(0, 40),
          notes: { billId, restaurantId: rest.id, tableSessionId: tableSessionId },
        });
      } catch (error) {
        res.status(502).json({ error: 'Unable to initialize Razorpay checkout' });
        return;
      }

      const paymentId = `pay_${crypto.randomBytes(12).toString('hex')}`;
      const receiptNum = `RCPT-${crypto.randomInt(10000, 99999)}`;
      await withTransaction(async (txDb) => {
        await txDb.prepare(
          `INSERT INTO payments
            (id, restaurant_id, bill_id, customer_session_id, amount, method, status,
             razorpay_order_id, razorpay_payment_id, razorpay_signature, receipt_number,
             verification_source, reconciliation_status)
           VALUES (?, ?, ?, ?, ?, 'RAZORPAY', 'PENDING_ONLINE',
             ?, '', '', ?, 'RAZORPAY_CHECKOUT', 'PENDING')`
        ).run(
          paymentId,
          rest.id,
          bill.id,
          customerSession.id,
          finalTotal,
          razorpayOrder.id,
          receiptNum
        );
        await txDb.prepare('UPDATE bills SET tip_amount = ?, total_amount = ? WHERE id = ?')
          .run(tip, finalTotal, bill.id);
      });

      res.json({
        checkoutRequired: true,
        keyId: process.env.RAZORPAY_KEY_ID,
        razorpayOrderId: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: 'INR',
        paymentId,
      });
      return;
    }

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      res.status(400).json({ error: 'Complete Razorpay checkout fields are required' });
      return;
    }
    if (!verifyRazorpayCheckoutSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature)) {
      res.status(400).json({ error: 'Razorpay payment signature verification failed' });
      return;
    }

    let providerPayment;
    try {
      providerPayment = await fetchRazorpayPayment(razorpayPaymentId);
    } catch {
      res.status(502).json({ error: 'Unable to verify payment with Razorpay' });
      return;
    }
    if (
      providerPayment.order_id !== razorpayOrderId ||
      providerPayment.status !== 'captured' ||
      providerPayment.amount !== Math.round(finalTotal * 100) ||
      providerPayment.currency !== 'INR'
    ) {
      res.status(400).json({ error: 'Razorpay payment does not match this bill' });
      return;
    }

    const result = await withTransaction(async (txDb) => {
      const pending = await txDb.prepare(
        "SELECT id FROM payments WHERE bill_id = ? AND razorpay_order_id = ? AND status = 'PENDING_ONLINE' FOR UPDATE"
      ).get(bill.id, razorpayOrderId) as { id: string } | undefined;
      if (!pending) return null;
      await txDb.prepare(
        `UPDATE payments SET status = 'PAID', razorpay_payment_id = ?, razorpay_signature = ?,
          verification_source = 'RAZORPAY_SIGNATURE', reconciliation_status = 'MATCHED', amount = ?
         WHERE id = ?`
      ).run(razorpayPaymentId, razorpaySignature, finalTotal, pending.id);
      await txDb.prepare(
        "UPDATE bills SET status = 'PAID', paid_at = CURRENT_TIMESTAMP::text, tip_amount = ?, total_amount = ? WHERE id = ?"
      ).run(tip, finalTotal, bill.id);
      await txDb.prepare(
        "UPDATE orders SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text WHERE table_session_id = ? AND status NOT IN ('REJECTED','CANCELLED')"
      ).run(tableSessionId);
      await txDb.prepare("UPDATE tables SET status = 'CLEANING' WHERE id = ?").run(session.table_id);
      await deductInventoryForSession(txDb, rest.id, tableSessionId);
      return {
        bill: await txDb.prepare('SELECT * FROM bills WHERE id = ?').get(bill.id),
        payment: await txDb.prepare('SELECT * FROM payments WHERE id = ?').get(pending.id),
      };
    });
    if (!result) {
      res.status(409).json({ error: 'Razorpay payment is already verified or does not match this bill' });
      return;
    }

    const io = getIO();
    if (io) {
      io.to(`restaurant:${rest.id}:cashier`).emit('bill:paid', result);
      io.to(`restaurant:${rest.id}:owner`).emit('bill:paid', result);
      io.to(`customer:${customerSession.id}`).emit('bill:paid', result);
    }
    await dispatchNotification({
      restaurantId: rest.id,
      targetRole: 'CASHIER',
      type: 'PAYMENT_RECEIVED',
      title: 'Razorpay Test Payment Confirmed',
      message: `₹${finalTotal} via RAZORPAY for Bill ${(result.bill as any).bill_number}`,
    });
    res.json(result);
    return;
  }

  if (razorpayOrderId || razorpayPaymentId || razorpaySignature) {
    res.status(400).json({ error: 'Invalid payment request' });
    return;
  }

  const result = await withTransaction(async (txDb) => {
    const lockedBill = await txDb
      .prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id = ? AND table_session_id = ? FOR UPDATE')
      .get(bill.id, rest.id, session.id) as
      | {
          id: string;
          status: string;
          subtotal: number;
          gst_amount: number;
          service_charge: number;
          discount_amount: number;
        }
      | undefined;
    if (!lockedBill || lockedBill.status === 'PAID') return null;
    if (method === 'CASH') {
      const pendingCashPayment = await txDb
        .prepare("SELECT id FROM payments WHERE bill_id = ? AND status = 'PENDING_COLLECTION' LIMIT 1")
        .get(lockedBill.id);
      if (pendingCashPayment) return null;
    }

    finalTotal = Math.round((lockedBill.subtotal - lockedBill.discount_amount + lockedBill.gst_amount + lockedBill.service_charge + tip) * 100) / 100;
    const payStatus = 'PENDING_COLLECTION';
    const receiptNum = `RCPT-${crypto.randomInt(10000, 99999)}`;
    const paymentId = `pay_${crypto.randomBytes(12).toString('hex')}`;

    await txDb
      .prepare(
        `INSERT INTO payments
          (id, restaurant_id, bill_id, customer_session_id, amount, method, status,
           razorpay_order_id, razorpay_payment_id, razorpay_signature, receipt_number)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', '', '', ?)`
      )
      .run(
        paymentId,
        rest.id,
        lockedBill.id,
        customerSession.id,
        finalTotal,
        method,
        payStatus,
        receiptNum
      );

    await txDb.prepare('UPDATE bills SET tip_amount = ?, total_amount = ? WHERE id = ?').run(tip, finalTotal, lockedBill.id);

    return {
      bill: await txDb.prepare('SELECT * FROM bills WHERE id = ?').get(lockedBill.id),
      payment: await txDb.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId),
    };
  });

  if (!result) {
    res.status(409).json({ error: 'Bill is already paid or has a pending cash payment' });
    return;
  }

  const io = getIO();
  if (io) {
    io.to(`restaurant:${rest.id}:cashier`).emit('bill:paid', result);
    io.to(`restaurant:${rest.id}:owner`).emit('bill:paid', result);
    io.to(`customer:${customerSession.id}`).emit('bill:paid', result);
  }

  await dispatchNotification({
    restaurantId: rest.id,
    targetRole: 'CASHIER',
    type: 'PAYMENT_RECEIVED',
    title: method === 'CASH' ? 'Cash Payment Requested' : 'Digital Payment Confirmed',
    message: `₹${finalTotal} via ${method} for Bill ${(result.bill as any).bill_number}`,
  });

  res.json(result);
});

export async function deductInventoryForSession(txDb: ReturnType<typeof getDb>, restaurantId: string, tableSessionId: string): Promise<void> {
  const orders = await txDb
    .prepare(
      "SELECT id FROM orders WHERE restaurant_id = ? AND table_session_id = ? AND inventory_deducted = 0 AND status NOT IN ('REJECTED','CANCELLED')"
    )
    .all(restaurantId, tableSessionId) as Array<{ id: string }>;

  for (const ord of orders) {
    const items = await txDb.prepare('SELECT menu_item_id, quantity FROM order_items WHERE order_id = ?').all(ord.id) as Array<{
      menu_item_id: string;
      quantity: number;
    }>;

    for (const oi of items) {
      const recipes = await txDb
        .prepare('SELECT ingredient_id, qty_required FROM recipes WHERE restaurant_id = ? AND menu_item_id = ?')
        .all(restaurantId, oi.menu_item_id) as Array<{ ingredient_id: string; qty_required: number }>;

      for (const rec of recipes) {
        const deduct = Math.round(rec.qty_required * oi.quantity * 1000) / 1000;
        await txDb
          .prepare("UPDATE ingredients SET stock_qty = GREATEST(0, stock_qty - ?), updated_at = CURRENT_TIMESTAMP::text WHERE id = ? AND restaurant_id = ?")
          .run(deduct, rec.ingredient_id, restaurantId);
        await txDb
          .prepare(
            `INSERT INTO inventory_transactions (id, restaurant_id, ingredient_id, order_id, type, qty_delta, note)
             VALUES (?, ?, ?, ?, 'DEDUCTION', ?, 'Auto recipe deduction on completion')`
          )
          .run(`invt_${crypto.randomBytes(5).toString('hex')}`, restaurantId, rec.ingredient_id, ord.id, -deduct);
      }
    }
    await txDb.prepare('UPDATE orders SET inventory_deducted = 1 WHERE id = ?').run(ord.id);
  }
}

// Submit Review & Feedback
const reviewSchema = z.object({
  tableSessionId: z.string().min(3),
  customerName: z.string().min(1).max(80).default('Guest'),
  foodRating: z.number().int().min(1).max(5),
  serviceRating: z.number().int().min(1).max(5),
  cleanlinessRating: z.number().int().min(1).max(5),
  overallRating: z.number().int().min(1).max(5),
  comment: z.string().max(500).optional().default(''),
});

router.post('/r/:slug/reviews', async (req, res) => {
  const parsed = reviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid review submission' });
    return;
  }
  const db = getDb();
  const rest = await db.prepare('SELECT id FROM restaurants WHERE slug = ?').get(req.params.slug) as { id: string } | undefined;
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }

  const revId = `rev_${crypto.randomBytes(6).toString('hex')}`;
  await db.prepare(
    `INSERT INTO reviews (id, restaurant_id, table_session_id, customer_name, food_rating, service_rating, cleanliness_rating, overall_rating, comment)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    revId,
    rest.id,
    parsed.data.tableSessionId,
    parsed.data.customerName,
    parsed.data.foodRating,
    parsed.data.serviceRating,
    parsed.data.cleanlinessRating,
    parsed.data.overallRating,
    parsed.data.comment
  );

  // Recalculate restaurant average rating
  const avg = await db.prepare('SELECT AVG(overall_rating) as avg_rating FROM reviews WHERE restaurant_id = ?').get(rest.id) as {
    avg_rating: number;
  };
  if (avg?.avg_rating) {
    await db.prepare('UPDATE restaurants SET rating = ROUND(?, 1) WHERE id = ?').run(avg.avg_rating, rest.id);
  }

  await dispatchNotification({
    restaurantId: rest.id,
    targetRole: 'OWNER',
    type: 'NEW_REVIEW',
    title: `New ${parsed.data.overallRating}-Star Guest Review`,
    message: `${parsed.data.customerName}: "${parsed.data.comment || 'Rated overall dining experience'}"`,
  });

  const created = await db.prepare('SELECT * FROM reviews WHERE id = ?').get(revId);
  res.status(201).json({ review: created });
});

// Razorpay webhook endpoint (verifies X-Razorpay-Signature HMAC SHA-256)
router.post('/webhooks/razorpay', async (req, res) => {
  setDatabaseWebhookAccess(true);
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const sig = req.headers['x-razorpay-signature'] as string | undefined;
  if (!secret) {
    res.status(503).json({ error: 'Payment webhook is not configured' });
    return;
  }
  if (!Buffer.isBuffer(req.body) || !sig || !/^[a-f0-9]{64}$/i.test(sig)) {
    await recordSecurityEvent({
      eventType: 'PAYMENT_WEBHOOK_INVALID',
      outcome: 'DENIED',
      requestId: String(res.locals.requestId || ''),
      ipAddress: req.ip,
    });
    res.status(400).json({ error: 'Invalid webhook signature' });
    return;
  }
  const expected = crypto.createHmac('sha256', secret).update(req.body).digest();
  const supplied = Buffer.from(sig, 'hex');
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(expected, supplied)) {
    await recordSecurityEvent({
      eventType: 'PAYMENT_WEBHOOK_INVALID',
      outcome: 'DENIED',
      requestId: String(res.locals.requestId || ''),
      ipAddress: req.ip,
    });
    res.status(400).json({ error: 'Invalid webhook signature' });
    return;
  }
  let event: { id?: string; event?: string };
  try {
    event = JSON.parse(req.body.toString('utf8'));
  } catch {
    res.status(400).json({ error: 'Invalid webhook payload' });
    return;
  }
  if (typeof event.id !== 'string' || event.id.length < 1 || event.id.length > 255 ||
      typeof event.event !== 'string' || event.event.length > 255) {
    res.status(400).json({ error: 'Invalid webhook payload' });
    return;
  }
  const inserted = await getDb().prepare(`
    INSERT INTO payment_webhook_events (event_id, event_type, payload_sha256)
    VALUES (?, ?, ?)
    ON CONFLICT(event_id) DO NOTHING
  `).run(event.id, event.event, crypto.createHash('sha256').update(req.body).digest('hex'));

  if (inserted.changes > 0) {
    try {
      const payload = JSON.parse(req.body.toString('utf8')) as {
        payload?: {
          payment?: { entity?: Record<string, any> };
          refund?: { entity?: Record<string, any> };
        };
      };
      if (event.event === 'payment.captured') {
        const payment = payload.payload?.payment?.entity;
        if (payment?.id && payment?.order_id && payment?.status === 'captured') {
          await withTransaction(async (txDb) => {
            const pending = await txDb.prepare(
              "SELECT * FROM payments WHERE razorpay_order_id = ? AND status = 'PENDING_ONLINE' FOR UPDATE"
            ).get(payment.order_id) as Record<string, any> | undefined;
            if (!pending) return;
            const bill = await txDb.prepare(
              'SELECT * FROM bills WHERE id = ? AND restaurant_id = ?'
            ).get(pending.bill_id, pending.restaurant_id) as Record<string, any> | undefined;
            if (!bill || Number(payment.amount) !== Math.round(Number(pending.amount) * 100)) return;
            await txDb.prepare(
              `UPDATE payments SET status = 'PAID', razorpay_payment_id = ?, amount = ?,
               reconciliation_status = 'MATCHED', verification_source = 'RAZORPAY_WEBHOOK'
               WHERE id = ?`
            ).run(payment.id, Number(payment.amount) / 100, pending.id);
            await txDb.prepare(
              "UPDATE bills SET status = 'PAID', paid_at = CURRENT_TIMESTAMP::text WHERE id = ?"
            ).run(pending.bill_id);
            await txDb.prepare(
              "UPDATE orders SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text WHERE table_session_id = (SELECT table_session_id FROM bills WHERE id = ?) AND status NOT IN ('REJECTED','CANCELLED')"
            ).run(pending.bill_id);
            await txDb.prepare(
              "UPDATE tables SET status = 'CLEANING' WHERE id = (SELECT table_id FROM bills WHERE id = ?)"
            ).run(pending.bill_id);
            await deductInventoryForSession(txDb, pending.restaurant_id, bill.table_session_id);
          });
        }
      }
      if (event.event === 'refund.processed' || event.event === 'payment.refunded') {
        const refund = payload.payload?.refund?.entity;
        const paymentEntity = payload.payload?.payment?.entity;
        const refundId = refund?.id || '';
        const paymentId = refund?.payment_id || paymentEntity?.id;
        if (paymentId) {
          await getDb().prepare(
            `UPDATE payments SET status = 'REFUND_PROCESSED',
              refund_amount = ?, razorpay_refund_id = ?, refunded_at = CURRENT_TIMESTAMP::text,
              reconciliation_status = 'REFUNDED'
             WHERE razorpay_payment_id = ?`
          ).run(
            Number(refund?.amount || paymentEntity?.amount_refunded || 0) / 100,
            refundId,
            paymentId
          );
        }
      }
    } catch (error) {
      await recordSecurityEvent({
        eventType: 'PAYMENT_WEBHOOK_PROCESSING_ERROR',
        outcome: 'FAILURE',
        requestId: String(res.locals.requestId || ''),
        ipAddress: req.ip,
      });
      res.status(500).json({ error: 'Webhook accepted but reconciliation failed' });
      return;
    }
  }
  res.json({ received: true, duplicate: inserted.changes === 0 });
});

export default router;

import { notifyBillChange } from '../services/bill-events.ts';
import { billState, paise } from '../services/bill-state.ts';
import { reserveOrderStock } from '../services/order-inventory.ts';
import { updatePaidFloor, getOrCreateSessionBill } from '../services/session-billing.ts';
import { lockTableSession } from '../services/table-operations.ts';
import { isRestaurantTakingOrders, OrderUnavailableError } from '../lib/operations.ts';
import { enqueueSecurityEmail } from '../services/email.ts';
import { emailRecipient } from '../services/email-template.ts';
import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { containsPattern, directoryQuery, suggestionQuery } from '../lib/public-directory.ts';
import { getDb, withTransaction } from '../db/database.ts';
import {
  SUPPORTED_RESTAURANT_TYPE_CODES,
  isMenuItemAllowedForRestaurant,
  isSupportedRestaurantType,
  isVegetarianOnlyRestaurant,
  normalizeVegetarianTags,
} from '../lib/vegetarian.ts';
import { getSecurityConfig } from '../config/security.ts';
import { hashTablePin, randomToken, secureHexEqual, sha256 } from '../lib/secure-tokens.ts';
import { dispatchNotification } from '../services/notification.ts';
import { getIO, publishTableChange } from '../services/socket.ts';
import { publicMenuCache, publicMenuCacheKey } from '../services/redis.ts';
import { getOrCreateCustomerSession, resolveCustomerSession } from '../services/customer-session.ts';
import { recordSecurityEvent } from '../middleware/auth.ts';
import {
  setDatabasePublicLookup,
  setDatabaseTableId,
  setDatabaseTenantId,
  setDatabaseUserId,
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

router.use('/r/:slug', async (req, res, next) => {
  setDatabasePublicLookup(true);
  const restaurant = await getDb().prepare(`
    SELECT id, slug, name, tagline, logo_url, cover_image_url, address, phone,
      opening_hours, currency, currency_symbol, gst_number, tax_rate, service_charge_rate,
      primary_color, secondary_color, theme_mode, menu_appearance, show_food_images,
      wifi_ssid, wifi_password, wifi_visible, rating, is_active, restaurant_type,
      vegetarian_confirmed, food_category, gst_registered, onboarding_completed,
      operational_status, operational_timezone, operational_hours
    FROM restaurants WHERE slug = ? AND is_active = 1
  `)
    .get(req.params.slug) as { id: string } | undefined;
  if (restaurant) {
    res.locals.publicRestaurant = restaurant;
    setDatabaseTenantId(restaurant.id);
    setDatabasePublicLookup(true);
  }
  next();
});

function getPublicRestaurant(res: Response): Record<string, any> | undefined {
  return res.locals.publicRestaurant as Record<string, any> | undefined;
}

function isRestaurantPubliclyEligible(rest?: Record<string, any> | null): boolean {
  if (!rest || rest.is_active !== 1) return false;
  return isSupportedRestaurantType(rest.restaurant_type) || rest.vegetarian_confirmed === 1;
}

function getPublicMenuData(db: ReturnType<typeof getDb>, restaurantId: string, vegetarianOnly: boolean) {
  return publicMenuCache.getOrLoad(publicMenuCacheKey(restaurantId), 180, async () => {
    // Separate aggregates preserve empty categories and avoid multiplying menu rows.
    const menu = await db.prepare(`
      SELECT COALESCE((
        SELECT json_agg(c ORDER BY c.sort_order)
        FROM categories c
        WHERE c.restaurant_id = ? AND c.is_active = 1
          AND (? = false OR upper(COALESCE(c.dietary_type, 'VEGETARIAN')) <> 'NON_VEG')
      ), '[]') AS categories,
      COALESCE((
        SELECT json_agg(items) FROM (
          SELECT m.*, c.name AS category_name, ks.name AS station_name, ks.code AS station_code
          FROM menu_items m
          LEFT JOIN categories c ON c.id = m.category_id AND c.restaurant_id = m.restaurant_id
          LEFT JOIN kitchen_stations ks ON ks.id = m.kitchen_station_id AND ks.restaurant_id = m.restaurant_id
          WHERE m.restaurant_id = ? AND (? = false OR m.is_veg = 1) AND m.is_available = 1
            AND (m.category_id IS NULL OR (c.is_active = 1 AND (? = false OR upper(COALESCE(c.dietary_type, 'VEGETARIAN')) <> 'NON_VEG')))
            AND (? = false OR upper(COALESCE(m.dietary_type, 'VEGETARIAN')) <> 'NON_VEG')
          ORDER BY c.sort_order ASC, m.is_bestseller DESC, m.name ASC
        ) items
      ), '[]') AS items
    `).get<{ categories: Record<string, unknown>[]; items: Record<string, unknown>[] }>(
      restaurantId, vegetarianOnly, restaurantId, vegetarianOnly, vegetarianOnly, vegetarianOnly
    );
    if (!menu) throw new Error('Menu aggregation returned no row');
    return {
      categories: menu.categories,
      menuItems: menu.items.map((item: any) => ({
          ...item,
          variants: JSON.parse(item.variants_json || '[]'),
          addons: JSON.parse(item.addons_json || '[]'),
          customizations: JSON.parse(item.customizations_json || '[]'),
          dietaryTags: item.is_veg === 0 ? ['NON_VEG'] : normalizeVegetarianTags({
              dietaryTags: item.dietary_tags_json ? JSON.parse(item.dietary_tags_json) : undefined,
              dietaryType: item.dietary_type,
            }) ?? ['VEGETARIAN'],
        })),
    };
  });
}

async function ensureActiveTableSession(restaurantId: string, tableId: string, req: Request, res: Response) {
  const visit = await withTransaction(async (txDb) => {
    await lockTableSession(txDb, restaurantId, tableId);
    const table = await txDb.prepare('SELECT status FROM tables WHERE id = ? AND restaurant_id = ?')
      .get(tableId, restaurantId);
    if (!table || table.status === 'INACTIVE') return null;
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
    if (existing) {
      const customer = await getOrCreateCustomerSession(txDb, restaurantId, existing.id, req, res);
      return { id:existing.id, customer };
    }
    if (table.status !== 'AVAILABLE') return null;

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
    await txDb.prepare("UPDATE tables SET status = 'OCCUPIED' WHERE id = ? AND restaurant_id = ?").run(tableId, restaurantId);
    return { id: sessId, opened:true, customer: await getOrCreateCustomerSession(txDb, restaurantId, sessId, req, res) };
  });
  if (visit && 'opened' in visit) publishTableChange(restaurantId, tableId);
  return visit;
}

router.get('/restaurants/search', async (req, res) => {
  const parsed = suggestionQuery.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: 'Enter 2 to 100 characters.' }); return; }
  setDatabasePublicLookup(true);
  const restaurants = await getDb().prepare(`
    SELECT slug, name, logo_url, cover_image_url, address
    FROM restaurants
    WHERE is_active = 1 AND onboarding_completed = 1 AND name ILIKE ?
      AND (upper(trim(restaurant_type)) = ANY(?::text[]) OR vegetarian_confirmed = 1)
    ORDER BY CASE WHEN lower(name) = lower(?) THEN 0
                  WHEN lower(name) LIKE lower(?) THEN 1 ELSE 2 END, name, slug
    LIMIT 8
  `).all(containsPattern(parsed.data.q), [...SUPPORTED_RESTAURANT_TYPE_CODES], parsed.data.q, containsPattern(parsed.data.q).slice(1));
  res.json({ restaurants });
});

router.get('/restaurants', async (req, res) => {
  const parsed = directoryQuery.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid directory filters.' }); return; }
  const { q, type, cuisine, offset } = parsed.data;
  setDatabasePublicLookup(true);
  const db = getDb();
  const rows = await db
    .prepare(
      `SELECT r.id, r.slug, r.name, r.tagline, r.logo_url, r.cover_image_url, r.rating, r.opening_hours, r.currency_symbol,
              r.address, r.restaurant_type, r.food_category, r.is_active
       FROM restaurants r
       WHERE r.is_active = 1 AND r.onboarding_completed = 1
         AND (upper(trim(r.restaurant_type)) = ANY(?::text[]) OR r.vegetarian_confirmed = 1)
         AND (? = '' OR r.name ILIKE ? OR r.food_category ILIKE ? OR r.address ILIKE ? OR r.tagline ILIKE ?)
         AND (? = '' OR r.restaurant_type = ?)
         AND (? = '' OR r.food_category ILIKE ?)
       ORDER BY r.rating DESC, r.created_at ASC, r.id
       LIMIT 25 OFFSET ?`
    )
    .all([...SUPPORTED_RESTAURANT_TYPE_CODES], q, containsPattern(q), containsPattern(q), containsPattern(q), containsPattern(q),
      type, type, cuisine, containsPattern(cuisine), offset);
  const hasMore = rows.length > 24;
  if (hasMore) rows.pop();
  const restaurants = [];
  // Bound concurrent tenant contexts so discovery cannot claim the whole pool.
  for (let offset = 0; offset < rows.length; offset += 3) {
    const batch = await Promise.all(rows.slice(offset, offset+3).map(async restaurant => {
      const publicData = await withDatabaseTenant(restaurant.id, async () => {
        const details = await db.prepare(`
          SELECT
            (SELECT COUNT(*) FROM menu_items m WHERE m.restaurant_id = ? AND m.is_available = 1) AS menu_item_count,
            (SELECT table_number FROM tables t WHERE t.restaurant_id = ? ORDER BY t.table_number ASC LIMIT 1) AS first_table
        `).get(restaurant.id, restaurant.id);
        return details;
      });
      return { ...restaurant, ...publicData };
    }));
    restaurants.push(...batch);
  }
  const cuisines = !q && !type && !cuisine && offset === 0
    ? (await db.prepare(`SELECT DISTINCT food_category FROM restaurants
         WHERE is_active = 1 AND onboarding_completed = 1 AND food_category <> ''
           AND (upper(trim(restaurant_type)) = ANY(?::text[]) OR vegetarian_confirmed = 1)`)
        .all<{ food_category: string }>([...SUPPORTED_RESTAURANT_TYPE_CODES]))
        .map(row => row.food_category)
    : undefined;
  res.json({ restaurants, hasMore, nextOffset: offset + restaurants.length, cuisines });
});

// Read-only public menu preview (does NOT create an authorized table session)
router.get('/r/:slug/menu', async (req, res) => {
  const db = getDb();
  // Keep live table state and recent reviews out of the shared menu cache.
  const restaurant = await db.prepare(`
    SELECT r.id, r.slug, r.name, r.tagline, r.logo_url, r.cover_image_url, r.address,
           r.opening_hours, r.currency_symbol, r.restaurant_type, r.food_category,
           r.rating, r.is_active, r.vegetarian_confirmed,
           COALESCE((SELECT json_agg(recent ORDER BY recent.created_at DESC) FROM (
             SELECT id, customer_name, food_rating, service_rating, cleanliness_rating,
                    overall_rating, comment, owner_reply, created_at
             FROM reviews WHERE restaurant_id = r.id ORDER BY created_at DESC LIMIT 10
           ) recent), '[]') AS reviews,
           COALESCE((SELECT json_agg(seating ORDER BY seating.table_number) FROM (
             SELECT table_number, label, capacity, status FROM tables WHERE restaurant_id = r.id
           ) seating), '[]') AS seating
    FROM restaurants r WHERE r.slug = ? AND r.is_active = 1
  `).get(req.params.slug) as
    | Record<string, any>
    | undefined;

  if (!restaurant || !isRestaurantPubliclyEligible(restaurant)) {
    res.status(404).json({ error: 'Restaurant not found or unavailable' });
    return;
  }

  const restaurantId = restaurant.id as string;
  const { categories, menuItems } = await getPublicMenuData(
    db, restaurantId, isVegetarianOnlyRestaurant(restaurant.restaurant_type, restaurant.vegetarian_confirmed)
  );
  const { reviews, seating: tablesList } = restaurant;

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
  const restaurant = getPublicRestaurant(res);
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
  const session = await ensureActiveTableSession(restaurant.id, table.id, req, res);
  if (!session) {
    res.status(409).json({ error: 'Please ask staff to reset this table before starting a new session' });
    return;
  }
  const customerSession = session.customer;
  res.json({
    verified: true,
    tableNumber: table.table_number,
    redirectUrl: `/r/${restaurant.slug}/table/${table.table_number}?qr=${encodeURIComponent(table.qr_token)}`,
    tableSession: { id: session.id, customerSessionId: customerSession.id },
  });
});

// Secure QR Entry Point: resolves restaurant + table + active session + menu + reviews + campaigns
function receiptsEnabled(preferences: unknown): boolean {
  return typeof preferences !== 'string' || JSON.parse(preferences)?.receiptEmail !== false;
}

router.get('/r/:slug/table/:tableNumber', async (req, res) => {
  const { slug, tableNumber } = req.params;
  const qrToken = req.query.qr as string | undefined;
  const db = getDb();

  // Preserve separate restaurant/table errors while resolving the QR in one snapshot.
  const restaurant = await db.prepare(`
    SELECT r.id, r.slug, r.name, r.tagline, r.logo_url, r.cover_image_url, r.address,
           r.phone, r.opening_hours, r.currency, r.currency_symbol, r.restaurant_type,
           r.food_category, r.gst_registered, r.tax_rate, r.service_charge_rate,
           r.primary_color, r.secondary_color, r.theme_mode, r.menu_appearance,
           r.show_food_images, r.wifi_ssid, r.wifi_visible, r.wifi_password, r.rating,
           r.onboarding_completed, r.operational_status, r.operational_timezone,
           r.operational_hours, r.is_active, r.vegetarian_confirmed,
           CASE WHEN t.id IS NOT NULL THEN json_build_object(
             'id', t.id, 'table_number', t.table_number, 'label', t.label,
             'capacity', t.capacity, 'status', t.status, 'qr_token', t.qr_token,
             'floor_name', f.name
           ) END AS qr_table
    FROM restaurants r
    LEFT JOIN tables t ON t.restaurant_id = r.id AND upper(t.table_number) = upper(?)
    LEFT JOIN floors f ON f.id = t.floor_id AND f.restaurant_id = r.id
    WHERE r.slug = ? AND r.is_active = 1
  `).get(tableNumber, slug) as Record<string, any> | undefined;

  if (!restaurant || !isRestaurantPubliclyEligible(restaurant)) {
    res.status(404).json({ error: 'Restaurant not found or inactive' });
    return;
  }

  const restaurantId = restaurant.id as string;
  const table = restaurant.qr_table;

  if (!table) {
    res.status(404).json({ error: 'Invalid table QR code for this restaurant' });
    return;
  }

  const qrMatched = Boolean(qrToken && qrToken === table.qr_token);
  if (!qrMatched) {
    res.status(403).json({
      error: qrToken
        ? 'This QR code is no longer valid. Please scan the updated QR code.'
        : 'Authorized table QR scan or 4-digit Table PIN verification is required to place dine-in orders.',
      requiresPin: !qrToken,
      restaurantName: restaurant.name,
      tableNumber: table.table_number,
    });
    return;
  }

  setDatabaseTableId(table.id as string);
  // A printed QR identifies a table. Only PIN verification may create a customer session.
  const activeSession = await db.prepare(`
    SELECT id FROM table_sessions WHERE restaurant_id = ? AND table_id = ?
      AND status = 'ACTIVE' AND expires_at > CURRENT_TIMESTAMP ORDER BY started_at DESC LIMIT 1
  `).get(restaurantId, table.id) as { id: string } | undefined;
  const customerSession = activeSession
    ? await resolveCustomerSession(db, restaurantId, activeSession.id, req) : undefined;
  if (!activeSession || !customerSession || customerSession.table_id !== table.id) {
    res.status(403).json({ error: 'Enter the dining PIN provided by staff to join this table.',
      requiresPin: true, restaurantName: restaurant.name, tableNumber: table.table_number });
    return;
  }
  const session = activeSession;

  const [settings, { categories, menuItems }, campaigns, reviews, tablesList] = await Promise.all([
    db
      .prepare('SELECT enabled_languages_json, payment_methods_json, notification_prefs_json FROM restaurant_settings WHERE restaurant_id = ?')
      .get<{ enabled_languages_json: string; payment_methods_json: string; notification_prefs_json: string }>(restaurantId),
    getPublicMenuData(db, restaurantId, isVegetarianOnlyRestaurant(restaurant.restaurant_type, restaurant.vegetarian_confirmed)),
    db
      .prepare('SELECT * FROM game_campaigns WHERE restaurant_id = ? AND is_active = 1')
      .all(restaurantId),
    db
      .prepare('SELECT id, customer_name, food_rating, service_rating, cleanliness_rating, overall_rating, comment, owner_reply, created_at FROM reviews WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 10')
      .all(restaurantId),
    req.query.includeTables === 'false' ? undefined : db
      .prepare('SELECT table_number, label, capacity, status FROM tables WHERE restaurant_id = ? ORDER BY table_number ASC')
      .all(restaurantId),
  ]);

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
      receiptEmailEnabled: receiptsEnabled(settings?.notification_prefs_json),
      acceptingOrders: restaurant.onboarding_completed === 1 && isRestaurantTakingOrders(
        restaurant.operational_status, restaurant.operational_timezone, restaurant.operational_hours,
      ),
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
  const rest = getPublicRestaurant(res) as { id: string } | undefined;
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
  const rest = getPublicRestaurant(res) as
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

      await lockTableSession(txDb, rest.id, session.table_id);
      const operating = await txDb.prepare(`
        SELECT is_active, onboarding_completed, operational_status, operational_timezone, operational_hours,
               restaurant_type, vegetarian_confirmed
        FROM restaurants WHERE id = ? FOR SHARE
      `).get(rest.id);
      if (!operating || operating.is_active !== 1 || operating.onboarding_completed !== 1 ||
        !isRestaurantTakingOrders(operating.operational_status, operating.operational_timezone, operating.operational_hours)) {
        throw new OrderUnavailableError('Restaurant is not accepting new orders');
      }
      const active = await txDb.prepare(`
        SELECT ts.id FROM table_sessions ts JOIN tables t ON t.id = ts.table_id
        WHERE ts.id = ? AND ts.restaurant_id = ? AND ts.status = 'ACTIVE' AND ts.expires_at > CURRENT_TIMESTAMP
          AND t.status NOT IN ('BILL_REQUESTED','CLEANING','INACTIVE')
      `).get(session.id, rest.id);
      if (!active) throw new OrderUnavailableError('This table session cannot accept new orders');
      const billed = await txDb.prepare('SELECT id FROM bills WHERE table_session_id = ? AND restaurant_id = ? LIMIT 1')
        .get(session.id, rest.id);
      if (billed) throw new OrderUnavailableError('A bill has already been requested. Ask staff before ordering more items');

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

      const requestedItemIds = [...new Set(parsed.data.items.map((item) => item.menuItemId))];
      const menuRows = await txDb.prepare(`
        SELECT id, name, price, discount_percent, prep_time_mins, is_available,
               is_veg, dietary_type, dietary_tags_json, kitchen_station_id, variants_json, addons_json
        FROM menu_items
        WHERE restaurant_id = ? AND id = ANY(?::text[])
          AND (category_id IS NULL OR EXISTS (
            SELECT 1 FROM categories c WHERE c.id = menu_items.category_id
              AND c.restaurant_id = menu_items.restaurant_id AND c.is_active = 1
              AND (? = false OR upper(COALESCE(c.dietary_type, 'VEGETARIAN')) <> 'NON_VEG')
          ))
      `).all(rest.id, requestedItemIds, isVegetarianOnlyRestaurant(rest.restaurant_type, rest.vegetarian_confirmed));
      const menuById = new Map(menuRows.map((item) => [item.id, item]));

      for (const reqItem of parsed.data.items) {
        const menuRow = menuById.get(reqItem.menuItemId);

        if (!menuRow) {
          throw new OrderUnavailableError('Menu item is unavailable', 400);
        }
        if (!isMenuItemAllowedForRestaurant(operating, menuRow)) {
          throw new OrderUnavailableError('This restaurant does not permit the selected dietary item', 400);
        }
        if (menuRow.is_available !== 1) {
          throw new OrderUnavailableError(`${menuRow.name} is currently unavailable`);
        }

        const baseDiscounted = menuRow.price * (1 - (menuRow.discount_percent || 0) / 100);
        const variants: Array<{ name: string; priceDelta: number }> = JSON.parse(menuRow.variants_json || '[]');
        const addons: Array<{ name: string; price: number }> = JSON.parse(menuRow.addons_json || '[]');

        let variantDelta = 0;
        let chosenVariant = reqItem.variantName || (variants[0]?.name ?? '');
        if (chosenVariant) {
          const matchedVar = variants.find((v) => v.name === chosenVariant);
          if (!matchedVar) throw new OrderUnavailableError(`Selected variant is unavailable for ${menuRow.name}`);
          variantDelta = Number(matchedVar.priceDelta || 0);
        }

        let addonsTotal = 0;
        const chosenAddons: Array<{ name: string; price: number }> = [];
        if (new Set(reqItem.addonNames).size !== reqItem.addonNames.length) throw new OrderUnavailableError('Duplicate add-ons are not permitted');
        for (const aName of reqItem.addonNames) {
          const matchedAddon = addons.find((a) => a.name === aName);
          if (!matchedAddon) throw new OrderUnavailableError(`Selected add-on is unavailable for ${menuRow.name}`);
          addonsTotal += Number(matchedAddon.price || 0);
          chosenAddons.push(matchedAddon);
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
      let appliedCouponId: string | null = null;
      if (parsed.data.couponCode && parsed.data.couponCode.trim().length > 0) {
        const coupon = await txDb
          .prepare(
            "SELECT * FROM coupons WHERE restaurant_id = ? AND upper(code) = upper(?) AND is_used = 0 AND expires_at::timestamp > CURRENT_TIMESTAMP"
          )
          .get(rest.id, parsed.data.couponCode.trim()) as
          | { id: string; code: string; reward_type: string; value: number; min_order_amount: number }
          | undefined;

        if (!coupon) {
          throw new OrderUnavailableError('Coupon is invalid, expired, or already used');
        }
        if (subtotal < coupon.min_order_amount) {
          throw new OrderUnavailableError(`Minimum order ₹${coupon.min_order_amount} required for coupon ${coupon.code}`);
        }
        discountAmount =
          coupon.reward_type === 'PERCENT_DISCOUNT'
            ? Math.round((subtotal * coupon.value) / 100)
            : Math.min(subtotal, coupon.value);
        appliedCouponCode = coupon.code;
        appliedCouponId = coupon.id;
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

      const fullOrder = await txDb
        .prepare(
          `INSERT INTO orders (
               id, restaurant_id, table_id, table_session_id, customer_session_id, customer_id, customer_key, order_number, status,
             subtotal, tax_amount, service_charge, discount_amount, total_amount, coupon_code,
             special_instructions, estimated_prep_mins, idempotency_key, inventory_reservation_recorded
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, true) RETURNING *`
        )
        .get(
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

      await reserveOrderStock(txDb, rest.id, orderId, computedItems);

      const itemsRows = await txDb.prepare(`
        INSERT INTO order_items (
          id, order_id, restaurant_id, menu_item_id, item_name, quantity, unit_price, total_price,
          variant_name, addons_json, spice_level, special_instructions, kitchen_station_id, status
        ) VALUES ${computedItems.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING')").join(',')}
        RETURNING *
      `).all(...computedItems.flatMap(ci => [
        ci.id, orderId, rest.id, ci.menuItemId, ci.name, ci.quantity, ci.unitPrice, ci.totalPrice,
        ci.variantName, ci.addonsJson, ci.spiceLevel, ci.specialInstructions, ci.kitchenStationId,
      ]));
      const stations = [...new Set(computedItems.map(ci => ci.kitchenStationId))];
      await txDb.prepare(`
        INSERT INTO kitchen_tickets (id, order_id, restaurant_id, kitchen_station_id, status)
        VALUES ${stations.map(() => "(?,?,?,?,'PENDING')").join(',')}
      `).run(...stations.flatMap(id => ['kt_' + crypto.randomBytes(5).toString('hex'), orderId, rest.id, id]));

      await txDb
        .prepare("INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, note) VALUES (?, ?, ?, '', 'PENDING', 'Order placed via table QR')")
        .run(`osh_${crypto.randomBytes(5).toString('hex')}`, orderId, rest.id);

      await txDb.prepare("UPDATE tables SET status = 'ORDERING' WHERE id = ?").run(table.id);

      if (appliedCouponCode) {
        if (appliedCouponId) {
          await txDb
            .prepare('INSERT INTO coupon_redemptions (id, restaurant_id, coupon_id, order_id, discount_applied) VALUES (?, ?, ?, ?, ?)')
            .run(`cr_${crypto.randomBytes(5).toString('hex')}`, rest.id, appliedCouponId, orderId, discountAmount);
        }
      }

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
      dedupKey: String((order as any).id),
      title: `New Order ${(order as any).order_number}`,
      message: `Table ${table.table_number} placed an order (${(order as any).items.length} items)`,
      payload: { orderId: (order as any).id, tableNumber: table.table_number },
    });

    res.status(201).json({ order });
  } catch (err) {
    if (err instanceof OrderUnavailableError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('Order submission failed', {
      requestId: String(res.locals.requestId || ''),
      errorType: err instanceof Error ? err.name : 'UnknownError',
    });
    res.status(503).json({ error: 'Unable to confirm the order. Retry to recover the same submission.' });
  }
});

router.post('/r/:slug/orders/:orderId/cancel', async (req, res) => {
  const { orderId } = req.params;
  const sessionId = z.string().min(3).max(100).safeParse(req.body?.tableSessionId);
  if (!sessionId.success) { res.status(400).json({ error: 'Invalid table session' }); return; }
  const db = getDb();
  const restaurant = getPublicRestaurant(res) as { id: string } | undefined;
  const customer = restaurant && await resolveCustomerSession(db, restaurant.id, sessionId.data, req);
  if (!restaurant || !customer) { res.status(403).json({ error: 'Unauthorized session' }); return; }
  const updated = await withTransaction(async (tx) => {
    await lockTableSession(tx, restaurant.id, customer.table_id);
    const table = await tx.prepare('SELECT status FROM tables WHERE id = ? AND restaurant_id = ?').get(customer.table_id, restaurant.id);
    if (!table || ['BILL_REQUESTED','CLEANING','INACTIVE'].includes(table.status)) return null;
    const order = await tx.prepare(`
      UPDATE orders SET status = 'CANCELLED' WHERE id = ? AND restaurant_id = ? AND table_session_id = ?
        AND customer_session_id = ? AND status = 'PENDING' RETURNING *
    `).get(orderId, restaurant.id, sessionId.data, customer.id);
    if (!order) return null;
    await tx.prepare("UPDATE kitchen_tickets SET status = 'CANCELLED' WHERE order_id = ? AND restaurant_id = ?")
      .run(order.id, restaurant.id);
    await tx.prepare("UPDATE order_inventory_reservations SET status = 'RELEASED' WHERE order_id = ? AND restaurant_id = ? AND status = 'RESERVED'")
      .run(order.id, restaurant.id);
    await tx.prepare(`
      INSERT INTO order_status_history (id, order_id, restaurant_id, from_status, to_status, note)
      VALUES (?, ?, ?, 'PENDING', 'CANCELLED', 'Cancelled by customer before acceptance')
    `).run('osh_' + crypto.randomBytes(8).toString('hex'), order.id, restaurant.id);
    return order;
  });
  if (!updated) { res.status(409).json({ error: 'This order can no longer be cancelled' }); return; }
  const orders = getIO();
  orders?.to(`restaurant:${restaurant.id}:kitchen`).emit('order:updated', { id: orderId, status: 'CANCELLED' });
  orders?.to(`restaurant:${restaurant.id}:owner`).emit('order:updated', { id: orderId, status: 'CANCELLED' });
  // Merge the status with the customer’s existing item details.
  const items = await db.prepare('SELECT * FROM order_items WHERE order_id = ? AND restaurant_id = ?')
    .all(orderId, restaurant.id);
  const order = { ...updated, items };
  orders?.to(`customer:${customer.id}`).emit('order:updated', order);
  res.json({ order });
});

// Get active orders & service requests & bill for a table session
router.get('/r/:slug/session/:tableSessionId', async (req, res) => {
  const db = getDb();
  const rest = getPublicRestaurant(res) as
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

  const snapshot = await db.prepare(`
    WITH customer_bill AS (
      SELECT b.id, b.bill_number, b.total_amount, b.status, b.created_at, b.paid_at,
             b.subtotal, b.gst_amount, b.service_charge, b.discount_amount, b.tip_amount, b.split_count
      FROM bills b
      WHERE b.restaurant_id = ? AND b.table_session_id = ?
        AND easydine_customer_sole_order_owner(b.restaurant_id, b.table_session_id, ?)
      ORDER BY b.created_at DESC LIMIT 1
    )
    SELECT
      COALESCE((SELECT json_agg(order_row ORDER BY order_row.created_at DESC) FROM (
        SELECT o.*,
          COALESCE((SELECT json_agg(i) FROM order_items i
            WHERE i.order_id = o.id AND i.restaurant_id = o.restaurant_id), '[]'::json) AS items
        FROM orders o
        WHERE o.restaurant_id = ? AND o.table_session_id = ? AND o.customer_session_id = ?
        ORDER BY o.created_at DESC
      ) order_row), '[]'::json) AS orders,
      COALESCE((SELECT json_agg(request_row ORDER BY request_row.created_at DESC) FROM (
        SELECT sr.*, u.name AS accepted_by_name
        FROM service_requests sr LEFT JOIN users u ON u.id = sr.accepted_by_user_id
        WHERE sr.restaurant_id = ? AND sr.table_session_id = ? AND sr.customer_session_id = ?
        ORDER BY sr.created_at DESC
      ) request_row), '[]'::json) AS service_requests,
      (SELECT to_jsonb(customer_bill) FROM customer_bill) AS bill,
      COALESCE((SELECT json_agg(p ORDER BY p.created_at DESC) FROM payments p
        WHERE p.bill_id = (SELECT id FROM customer_bill)
          AND (p.customer_session_id = ? OR p.customer_session_id IS NULL)), '[]'::json) AS payments
  `).get(rest.id, req.params.tableSessionId, customerSession.id,
    rest.id, req.params.tableSessionId, customerSession.id,
    rest.id, req.params.tableSessionId, customerSession.id, customerSession.id) as any;
  const orders = snapshot?.orders ?? [];
  const serviceRequests = snapshot?.service_requests ?? [];
  const bill = snapshot?.bill ?? null;
  const payments = snapshot?.payments ?? [];

  res.json({
    orders,
    serviceRequests,
    bill: bill ? {...bill,settlement:billState(bill,payments),razorpayEnabled:process.env.PAYMENT_MODE==='test'} : null,
    payments,
  });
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
  const rest = getPublicRestaurant(res) as { id: string } | undefined;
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
  const requestResult = await withTransaction(async (tx) => {
    await lockTableSession(tx, rest.id, table.id);
    const active = await tx.prepare(`
      SELECT id FROM table_sessions WHERE id = ? AND restaurant_id = ? AND status = 'ACTIVE'
        AND expires_at > CURRENT_TIMESTAMP
    `).get(session.id, rest.id);
    if (!active) return null;
    const existing = await tx.prepare(`
      SELECT sr.*, t.table_number FROM service_requests sr JOIN tables t ON t.id = sr.table_id
      WHERE sr.restaurant_id = ? AND sr.table_session_id = ? AND sr.customer_session_id = ?
        AND sr.type = ? AND sr.status IN ('PENDING','ACCEPTED','IN_PROGRESS') LIMIT 1
    `).get(rest.id, session.id, customerSession.id, parsed.data.type);
    if (existing) return { existing };
    await tx.prepare(`
      INSERT INTO service_requests
        (id, restaurant_id, table_id, table_session_id, customer_session_id, customer_key, type, note, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
    `).run(srId, rest.id, table.id, session.id, customerSession.id, customerSession.id, parsed.data.type, parsed.data.note);
    if (parsed.data.type === 'REQUEST_BILL' &&
        await customerOwnsSoleTableSessionOrders(tx, rest.id, session.id, customerSession.id)) {
      await getOrCreateSessionBill(tx, rest.id, session.id, table.id);
    }
    return { existing: null };
  });
  if (!requestResult) {
    res.status(409).json({ error: 'This table session is no longer active' });
    return;
  }
  if (requestResult.existing) {
    res.json({ serviceRequest: requestResult.existing });
    return;
  }

  const created = await db
    .prepare('SELECT sr.*, t.table_number FROM service_requests sr JOIN tables t ON t.id = sr.table_id WHERE sr.id = ?')
    .get(srId);

  const io = getIO();
  if (io) {
    io.to(`restaurant:${rest.id}:${parsed.data.type === 'REQUEST_BILL' ? 'cashier' : 'waiter'}`)
      .emit('service:created', created);
    io.to(`restaurant:${rest.id}:owner`).emit('service:created', created);
    io.to(`customer:${customerSession.id}`).emit('service:updated', created);
  }

  await dispatchNotification({
    restaurantId: rest.id,
    targetRole: parsed.data.type === 'REQUEST_BILL' ? 'CASHIER' : 'WAITER',
    type: 'SERVICE_REQUEST',
    dedupKey: String((created as any).id),
    title: `${parsed.data.type.replace('_', ' ')} — Table ${table.table_number}`,
    message: parsed.data.note || `Guest at Table ${table.table_number} requested ${parsed.data.type.toLowerCase().replace('_', ' ')}`,
  });

  res.status(201).json({ serviceRequest: created });
});

router.post('/r/:slug/bill/receipt-email', async (req, res) => {
  const parsed = z.object({
    tableSessionId: z.string().min(3).max(100),
    billId: z.string().min(3).max(100),
    email: emailRecipient,
    language: z.enum(['en', 'gu', 'hi']).default('en'),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid receipt email address' });
    return;
  }
  const { tableSessionId, billId, email, language } = parsed.data;
  const db = getDb();
  const restaurant = getPublicRestaurant(res) as
    | { id: string; name: string; address: string; phone: string; gst_number: string; currency: string }
    | undefined;
  const customer = restaurant && await resolveCustomerSession(db, restaurant.id, tableSessionId, req);
  if (!restaurant || !customer || !await customerOwnsSoleTableSessionOrders(db, restaurant.id, tableSessionId, customer.id)) {
    res.status(403).json({ error: 'This receipt is unavailable for your session' });
    return;
  }

  const queued = await withTransaction(async (tx) => {
    const preferences = await tx.prepare('SELECT notification_prefs_json FROM restaurant_settings WHERE restaurant_id = ?')
      .get(restaurant.id);
    if (!receiptsEnabled(preferences?.notification_prefs_json)) return null;
    const bill = await tx.prepare(`
      SELECT id, bill_number, subtotal, discount_amount, gst_amount, service_charge, tip_amount, total_amount, paid_at
      FROM bills WHERE id = ? AND restaurant_id = ? AND table_session_id = ? AND status = 'PAID'
      FOR UPDATE
    `).get(billId, restaurant.id, tableSessionId);
    if (!bill) return null;
    const payments = await tx.prepare(`
      SELECT method, amount FROM payments WHERE bill_id = ? AND restaurant_id = ?
        AND status = 'PAID' AND refund_amount = 0
        AND reconciliation_status NOT IN ('REFUND_REQUEST_IN_PROGRESS','REFUND_REVIEW_REQUIRED')
        AND (
          (method = 'RAZORPAY' AND verification_source IN ('RAZORPAY_SIGNATURE', 'RAZORPAY_WEBHOOK'))
          OR (method IN ('CASH', 'UPI', 'CARD') AND verification_source = 'OFFLINE_STAFF')
        )
    `).all(billId, restaurant.id);
    if (!payments.length || Math.round(payments.reduce((sum, payment) => sum + Number(payment.amount), 0) * 100)
      !== Math.round(Number(bill.total_amount) * 100)) return null;
    const items = await tx.prepare(`
      SELECT oi.item_name, oi.quantity, oi.total_price
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.restaurant_id = ? AND o.table_session_id = ? AND o.customer_session_id = ?
        AND o.status NOT IN ('REJECTED', 'CANCELLED')
    `).all(restaurant.id, tableSessionId, customer.id);
    const labels = {
      en: ['Payment receipt', 'Paid', 'Subtotal', 'Discount', 'GST', 'Service charge', 'Tip', 'Total', 'Payment method'],
      gu: ['ચુકવણીની રસીદ', 'ચૂકવેલ', 'પેટા કુલ', 'છૂટ', 'GST', 'સેવા શુલ્ક', 'ટિપ', 'કુલ', 'ચુકવણી પદ્ધતિ'],
      hi: ['भुगतान रसीद', 'भुगतान किया', 'उप-योग', 'छूट', 'GST', 'सेवा शुल्क', 'टिप', 'कुल', 'भुगतान विधि'],
    }[language];
    const currency = /^[A-Z]{3}$/.test(restaurant.currency ?? '') ? restaurant.currency : 'INR';
    const money = new Intl.NumberFormat(language + '-IN', { style: 'currency', currency });
    const format = (amount: unknown) => money.format(Number(amount));
    const text = [
      restaurant.name, restaurant.address, restaurant.phone, restaurant.gst_number && 'GSTIN ' + restaurant.gst_number,
      '', `${labels[0]} ${bill.bill_number}`, `${labels[1]} · ${bill.paid_at ?? ''}`, '',
      ...items.map((item) => `${item.quantity} × ${item.item_name} · ${format(item.total_price)}`),
      '', `${labels[2]}: ${format(bill.subtotal)}`, `${labels[3]}: ${format(bill.discount_amount)}`,
      `${labels[4]}: ${format(bill.gst_amount)}`, `${labels[5]}: ${format(bill.service_charge)}`,
      `${labels[6]}: ${format(bill.tip_amount)}`, `${labels[7]}: ${format(bill.total_amount)}`,
      `${labels[8]}: ${[...new Set(payments.map((payment) => payment.method))].join(', ')}`,
    ].join('\n');
    return enqueueSecurityEmail({
      dedupKey: 'paid-receipt:' + bill.id, restaurantId: restaurant.id, category: 'receipt',
      to: email, subject: `${labels[0]} ${bill.bill_number}`, text,
    }, tx);
  });
  if (queued === null) {
    res.status(409).json({ error: 'A verified paid receipt is not available' });
    return;
  }
  if (!queued) {
    res.status(409).json({ error: 'An email receipt has already been requested for this bill' });
    return;
  }
  res.status(202).json({ queued: true });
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
  const rest = getPublicRestaurant(res) as { id: string } | undefined;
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

  const bill = await withTransaction(async (tx) => {
    await lockTableSession(tx, rest.id, session.table_id);
    if (!await customerOwnsSoleTableSessionOrders(tx, rest.id, session.id, customerSession.id)) return null;
    return getOrCreateSessionBill(tx, rest.id, session.id, session.table_id);
  });
  if (!bill) {
    res.status(409).json({ error: 'No authorized billable orders remain for this session' });
    return;
  }
  const io = getIO();
  if (io) {
    io.to(`restaurant:${rest.id}:waiter`).emit('table:changed', { tableId:session.table_id });
    io.to(`restaurant:${rest.id}:cashier`).emit('bill:updated', bill);
    io.to(`customer:${customerSession.id}`).emit('bill:updated');
  }

  await dispatchNotification({
    restaurantId: rest.id,
    targetRole: 'CASHIER',
    type: 'BILL_REQUESTED',
    dedupKey: String((bill as any).id),
    title: 'Bill requested',
    message: 'A guest requested a bill for an active table.',
  });
  res.json({ bill: {...bill,razorpayEnabled:process.env.PAYMENT_MODE==='test'} });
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
  const rest = getPublicRestaurant(res) as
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

  const bill = await db.prepare(`
    SELECT b.*,
      EXISTS (SELECT 1 FROM orders o
        WHERE o.restaurant_id = b.restaurant_id AND o.table_session_id = b.table_session_id
          AND o.customer_session_id = ?) AS customer_has_items,
      easydine_customer_sole_order_owner(b.restaurant_id, b.table_session_id, ?) AS sole_customer_owner
    FROM bills b
    WHERE b.id = ? AND b.restaurant_id = ? AND b.table_session_id = ?
  `).get(customerSession.id, customerSession.id, billId, rest.id, session.id) as
    | { id: string; status: string; subtotal: number; gst_amount: number; service_charge: number; discount_amount: number; total_amount: number; customer_has_items: boolean; sole_customer_owner: boolean }
    | undefined;

  if (!bill) {
    res.status(404).json({ error: 'Bill not found' });
    return;
  }
  if (!bill.customer_has_items) {
    res.status(404).json({ error: 'Bill not found' });
    return;
  }
  if (!bill.sole_customer_owner) {
    res.status(409).json({ error: 'A shared-table bill includes other guests. Please request settlement from restaurant staff.' });
    return;
  }
  if (bill.status === 'PAID') {
    res.status(400).json({ error: 'Bill is already paid' });
    return;
  }

  if (bill.status !== 'UNPAID') {
    res.status(409).json({error:'Please settle the remaining balance with the cashier.'});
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
      let checkout: { orderId: string; amount: number; paymentId: string } | null;
      try {
        checkout = await withTransaction(async (tx) => {
          const locked = await tx.prepare('SELECT * FROM bills WHERE id = ? AND restaurant_id = ? AND table_session_id = ? FOR UPDATE')
            .get(bill.id, rest.id, session.id);
          if (!locked || locked.status !== 'UNPAID') return null;
          const existing = await tx.prepare(`
            SELECT id, amount, razorpay_order_id FROM payments
            WHERE bill_id = ? AND restaurant_id = ? AND status = 'PENDING_ONLINE'
          `).get(locked.id, rest.id);
          if (existing?.razorpay_order_id) {
            return { orderId: existing.razorpay_order_id, amount: Math.round(Number(existing.amount) * 100), paymentId: existing.id };
          }
          const competing = await tx.prepare(`
            SELECT id FROM payments WHERE bill_id = ? AND restaurant_id = ?
              AND status IN ('PAID','PENDING_COLLECTION','PENDING_ONLINE')
          `).get(locked.id, rest.id);
          if (competing) return null;
          const amount = Math.round((locked.subtotal - locked.discount_amount + locked.gst_amount + locked.service_charge + tip) * 100);
          const provider = await createRazorpayOrder({
            amountPaise: amount,
            receipt: `${billId}:${Date.now()}`.slice(0, 40),
            notes: { billId, restaurantId: rest.id, tableSessionId },
          });
          if (Number(provider.amount) !== amount || provider.currency !== 'INR') {
            throw new Error('Razorpay checkout amount mismatch');
          }
          const paymentId = 'pay_' + crypto.randomBytes(12).toString('hex');
          await tx.prepare(`
            INSERT INTO payments (id, restaurant_id, bill_id, customer_session_id, amount, method, status,
              razorpay_order_id, receipt_number, verification_source, reconciliation_status)
            VALUES (?, ?, ?, ?, ?, 'RAZORPAY', 'PENDING_ONLINE', ?, ?, 'RAZORPAY_CHECKOUT', 'PENDING')
          `).run(paymentId, rest.id, locked.id, customerSession.id, amount / 100, provider.id,
            'RCPT-' + crypto.randomInt(10000, 99999));
          await tx.prepare('UPDATE bills SET tip_amount = ?, total_amount = ? WHERE id = ? AND restaurant_id = ?')
            .run(tip, amount / 100, locked.id, rest.id);
          return { orderId: provider.id, amount, paymentId };
        });
      } catch {
        res.status(502).json({ error: 'Unable to initialize Razorpay checkout' });
        return;
      }
      if (!checkout) {
        res.status(409).json({ error: 'This bill already has a collection or settlement in progress' });
        return;
      }
      const io=getIO();
      io?.to(['cashier','owner','waiter'].map(role=>'restaurant:'+rest.id+':'+role)).emit('bill:updated',{id:bill.id});
      io?.to('customer:'+customerSession.id).emit('bill:updated');
      res.json({
        checkoutRequired: true, keyId: process.env.RAZORPAY_KEY_ID,
        razorpayOrderId: checkout.orderId, amount: checkout.amount, currency: 'INR', paymentId: checkout.paymentId,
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
      providerPayment.id !== razorpayPaymentId || providerPayment.order_id !== razorpayOrderId ||
      providerPayment.status !== 'captured' ||
      providerPayment.amount !== Math.round(finalTotal * 100) ||
      providerPayment.currency !== 'INR'
    ) {
      res.status(400).json({ error: 'Razorpay payment does not match this bill' });
      return;
    }

    const result = await withTransaction(async (txDb) => {
      await lockTableSession(txDb, rest.id, session.table_id);
      const payable = await txDb.prepare("SELECT id FROM bills WHERE id=? AND restaurant_id=? AND status='UNPAID' AND ROUND(total_amount*100)=? FOR UPDATE").get(bill.id,rest.id,paise(finalTotal));
      if (!payable) return null;
      const pending = await txDb.prepare(
        "SELECT id FROM payments WHERE bill_id = ? AND razorpay_order_id = ? AND status = 'PENDING_ONLINE' AND ROUND(amount*100)=? FOR UPDATE"
      ).get(bill.id, razorpayOrderId,paise(finalTotal)) as { id: string } | undefined;
      if (!pending) return null;
      await txDb.prepare(
        `UPDATE payments SET status = 'PAID', razorpay_payment_id = ?, razorpay_signature = ?,
          verification_source = 'RAZORPAY_SIGNATURE', reconciliation_status = 'MATCHED', amount = ?, verified_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(razorpayPaymentId, razorpaySignature, finalTotal, pending.id);
      await txDb.prepare(
        "UPDATE bills SET status = 'PAID', paid_at = CURRENT_TIMESTAMP::text, tip_amount = ?, total_amount = ? WHERE id = ?"
      ).run(tip, finalTotal, bill.id);
      await txDb.prepare(
        "UPDATE orders SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text WHERE table_session_id = ? AND status = 'SERVED'"
      ).run(tableSessionId);
      await updatePaidFloor(txDb, rest.id, session.table_id, tableSessionId);
      await txDb.prepare(`
        UPDATE service_requests SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text
        WHERE restaurant_id = ? AND table_session_id = ? AND type = 'REQUEST_BILL'
          AND status IN ('PENDING','ACCEPTED','IN_PROGRESS')
      `).run(rest.id, tableSessionId);
      await deductInventoryForSession(txDb, rest.id, tableSessionId);
      return {
        bill: await txDb.prepare('SELECT * FROM bills WHERE id = ?').get(bill.id),
        payment: await txDb.prepare('SELECT id,amount,method,status,receipt_number,created_at FROM payments WHERE id = ?').get(pending.id),
      };
    });
    if (!result) {
      res.status(409).json({ error: 'Razorpay payment is already verified or does not match this bill' });
      return;
    }

    const io = getIO();
    if (io) {
      io.to(`restaurant:${rest.id}:waiter`).emit('table:changed', { tableId:session.table_id });
      io.to(`restaurant:${rest.id}:cashier`).emit('bill:paid', result);
      io.to(`restaurant:${rest.id}:owner`).emit('bill:paid', result);
      io.to(`customer:${customerSession.id}`).emit('bill:paid');
    }
    await dispatchNotification({
      restaurantId: rest.id,
      targetRole: 'CASHIER',
      type: 'PAYMENT_RECEIVED',
      dedupKey: String((result.payment as any).id),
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
    if (!lockedBill || lockedBill.status !== 'UNPAID') return null;
    const pendingPayment = await txDb.prepare(`
      SELECT id FROM payments WHERE bill_id = ? AND restaurant_id = ?
        AND status IN ('PAID','PENDING_COLLECTION','PENDING_ONLINE','AUTHORIZED','CREATED','PENDING') LIMIT 1
    `).get(lockedBill.id, rest.id);
    if (pendingPayment) return null;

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
      payment: await txDb.prepare('SELECT id,amount,method,status,receipt_number,created_at FROM payments WHERE id = ?').get(paymentId),
    };
  });

  if (!result) {
    res.status(409).json({ error: 'Bill is already paid or has a pending cash payment' });
    return;
  }

  const io = getIO();
  if (io) {
    io.to(['cashier','owner','waiter'].map(role=>'restaurant:'+rest.id+':'+role)).emit('bill:updated',{id:bill.id});
    io.to('customer:'+customerSession.id).emit('bill:updated');
  }

  await dispatchNotification({
    restaurantId: rest.id,
    targetRole: 'CASHIER',
    type: 'BILL_REQUESTED',
    dedupKey: String((result.payment as any).id),
    title: 'Payment Collection Requested',
    message: `₹${finalTotal} via ${method} for Bill ${(result.bill as any).bill_number}`,
  });

  res.json(result);
});

export async function deductInventoryForSession(txDb: ReturnType<typeof getDb>, restaurantId: string, tableSessionId: string): Promise<void> {
  const orders = await txDb.prepare(`
    SELECT id FROM orders WHERE restaurant_id = ? AND table_session_id = ?
      AND inventory_deducted = 0 AND status NOT IN ('REJECTED','CANCELLED') ORDER BY id FOR UPDATE
  `).all(restaurantId, tableSessionId);
  if (!orders.length) return;
  const ids = orders.map((order) => order.id);
  const usage = await txDb.prepare(`
    SELECT r.order_id, r.ingredient_id, r.quantity AS qty
    FROM order_inventory_reservations r WHERE r.restaurant_id = ?
      AND r.order_id = ANY(?::text[]) AND r.status = 'RESERVED'
    UNION ALL
    SELECT oi.order_id, recipe.ingredient_id, ROUND(SUM(recipe.qty_required * oi.quantity)::numeric, 3)
    FROM order_items oi JOIN orders legacy ON legacy.id = oi.order_id AND NOT legacy.inventory_reservation_recorded
    JOIN recipes recipe
      ON recipe.restaurant_id = oi.restaurant_id AND recipe.menu_item_id = oi.menu_item_id
    WHERE oi.restaurant_id = ? AND oi.order_id = ANY(?::text[])
      AND NOT EXISTS (SELECT 1 FROM order_inventory_reservations r
        WHERE r.restaurant_id = oi.restaurant_id AND r.order_id = oi.order_id)
    GROUP BY oi.order_id, recipe.ingredient_id
    ORDER BY ingredient_id, order_id
  `).all(restaurantId, ids, restaurantId, ids);
  if (usage.length) {
    await txDb.prepare(`
      SELECT id FROM ingredients WHERE restaurant_id = ? AND id = ANY(?::text[]) ORDER BY id FOR UPDATE
    `).all(restaurantId, [...new Set(usage.map((row) => row.ingredient_id))]);
  }
  // Take a fresh snapshot after locking. Multiple orders can consume the same ingredient.
  const stockRows = usage.length ? await txDb.prepare(`
    SELECT i.id, i.stock_qty, i.min_threshold, i.name, COALESCE((SELECT SUM(r.quantity) FROM order_inventory_reservations r
      WHERE r.restaurant_id = i.restaurant_id AND r.ingredient_id = i.id AND r.status = 'RESERVED'
        AND NOT (r.order_id = ANY(?::text[]))), 0) AS other_reserved
    FROM ingredients i WHERE i.id = ANY(?::text[]) AND i.restaurant_id = ?
  `).all(ids, [...new Set(usage.map(row => row.ingredient_id))], restaurantId) : [];
  const stockById = new Map(stockRows.map(row => [row.id,row]));
  const lowStock: { id: string; name: string; remaining: number }[] = [];
  for (const row of usage) {
    const stock = stockById.get(row.ingredient_id);
    if (!stock) continue;
    const actual = Math.max(0, Math.min(Number(row.qty), Number(stock.stock_qty) - Number(stock.other_reserved)));
    if (actual > 0) {
      const remaining = Number(stock.stock_qty) - actual;
      if (Number(stock.stock_qty) > Number(stock.min_threshold) && remaining <= Number(stock.min_threshold)) {
        lowStock.push({ id: row.ingredient_id, name: stock.name, remaining });
      }
      stock.stock_qty = remaining;
      await txDb.prepare("UPDATE ingredients SET stock_qty = stock_qty - ?, updated_at = CURRENT_TIMESTAMP::text WHERE id = ? AND restaurant_id = ?")
        .run(actual, row.ingredient_id, restaurantId);
      await txDb.prepare(`
        INSERT INTO inventory_transactions (id, restaurant_id, ingredient_id, order_id, type, qty_delta, note)
        VALUES (?, ?, ?, ?, 'DEDUCTION', ?, ?)
      `).run('invt_' + crypto.randomBytes(8).toString('hex'), restaurantId, row.ingredient_id, row.order_id, -actual,
        actual < Number(row.qty) ? 'Settlement deduction with legacy stock shortfall' : 'Recipe deduction at settlement');
    }
  }
  await txDb.prepare(`
    UPDATE order_inventory_reservations SET status = 'CONSUMED' WHERE restaurant_id = ?
      AND order_id = ANY(?::text[]) AND status = 'RESERVED'
  `).run(restaurantId, ids);
  if (lowStock.length) {
    const settings = await txDb.prepare('SELECT notification_prefs_json FROM restaurant_settings WHERE restaurant_id = ?').get(restaurantId);
    const preferences = JSON.parse(settings?.notification_prefs_json || '{}');
    if (preferences?.inventoryAlerts !== false && preferences?.inApp !== false) {
      for (const item of lowStock) {
        for (const role of ['OWNER', 'MANAGER']) {
          await txDb.prepare(`
            INSERT INTO notifications (id, restaurant_id, target_role, type, title, message, payload_json, channel)
            VALUES (?, ?, ?, 'INVENTORY_LOW', ?, ?, ?, 'IN_APP')
          `).run('not_' + crypto.randomBytes(8).toString('hex'), restaurantId, role,
            item.remaining <= 0 ? 'Ingredient out of stock' : 'Ingredient stock is low',
            `${item.name} has ${item.remaining} remaining.`, JSON.stringify({ ingredientId: item.id }));
        }
      }
    }
  }
  await txDb.prepare('UPDATE orders SET inventory_deducted = 1 WHERE restaurant_id = ? AND id = ANY(?::text[])')
    .run(restaurantId, ids);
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
  const rest = getPublicRestaurant(res) as { id: string } | undefined;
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
  // Only an authenticated provider event can resolve its restaurant. Never trust a payload tenant.
  setDatabaseWebhookAccess(true);
  try {
    const processed = await withTransaction(async txDb => {
      const inserted = await txDb.prepare(`
    INSERT INTO payment_webhook_events (event_id, event_type, payload_sha256)
    VALUES (?, ?, ?)
    ON CONFLICT(event_id) DO NOTHING
  `).run(event.id, event.event, crypto.createHash('sha256').update(req.body).digest('hex'));

      if (!inserted.changes) return { duplicate:true };
      const payload = JSON.parse(req.body.toString('utf8')) as {
        payload?: {
          payment?: { entity?: Record<string, any> };
          refund?: { entity?: Record<string, any> };
        };
      };
      const entity = payload.payload?.payment?.entity;
      const capture = event.event === 'payment.captured';
      const reference = capture ? entity?.order_id : payload.payload?.refund?.entity?.payment_id || entity?.id;
      if (!reference || typeof reference !== 'string') return { duplicate:false };
      const scope = await txDb.prepare('SELECT easydine_payment_tenant(?, ?) AS tenant').get(reference, capture);
      if (!scope?.tenant) return { duplicate:false };
      return withDatabaseTenant(scope.tenant, async () => {
        // Tenant-scoped service principal, without system access.
        setDatabaseUserId('service:razorpay');
        if (event.event === 'payment.captured') {
          const payment = payload.payload?.payment?.entity;
          if (payment?.id && payment?.order_id && payment?.status === 'captured') {
            const settled = await (async () => {
              const target = await txDb.prepare(`
                SELECT b.id AS bill_id, b.restaurant_id, b.table_id FROM payments p JOIN bills b
                ON b.id=p.bill_id AND b.restaurant_id=p.restaurant_id
                WHERE p.razorpay_order_id=? AND p.status='PENDING_ONLINE' AND p.restaurant_id=?
              `).get(payment.order_id, scope.tenant);
              if (!target) return;
              await lockTableSession(txDb, target.restaurant_id, target.table_id);
              const pending = await txDb.prepare(
                "SELECT * FROM payments WHERE razorpay_order_id = ? AND restaurant_id = ? AND status = 'PENDING_ONLINE' FOR UPDATE"
              ).get(payment.order_id, scope.tenant) as Record<string, any> | undefined;
              if (!pending) return;
              const bill = await txDb.prepare(
                'SELECT * FROM bills WHERE id = ? AND restaurant_id = ?'
              ).get(pending.bill_id, pending.restaurant_id) as Record<string, any> | undefined;
              if (!bill || bill.status !== 'UNPAID' || payment.currency !== 'INR' ||
                  Number(payment.amount) !== Math.round(Number(pending.amount) * 100) ||
                  Number(payment.amount) !== Math.round(Number(bill.total_amount) * 100)) {
                throw new Error('Payment requires reconciliation');
              }
              await txDb.prepare(
                `UPDATE payments SET status = 'PAID', razorpay_payment_id = ?, amount = ?,
                 reconciliation_status = 'MATCHED', verification_source = 'RAZORPAY_WEBHOOK', verified_at = CURRENT_TIMESTAMP
                 WHERE id = ?`
              ).run(payment.id, Number(payment.amount) / 100, pending.id);
              await txDb.prepare(
                "UPDATE bills SET status = 'PAID', paid_at = CURRENT_TIMESTAMP::text WHERE id = ?"
              ).run(pending.bill_id);
              await txDb.prepare(
                "UPDATE orders SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text WHERE table_session_id = (SELECT table_session_id FROM bills WHERE id = ?) AND status = 'SERVED'"
              ).run(pending.bill_id);
              await updatePaidFloor(txDb, pending.restaurant_id, bill.table_id, bill.table_session_id);
              await txDb.prepare(`
                UPDATE service_requests SET status='COMPLETED', completed_at=CURRENT_TIMESTAMP::text
                WHERE restaurant_id=? AND table_session_id=? AND type='REQUEST_BILL'
                  AND status IN ('PENDING','ACCEPTED','IN_PROGRESS')
              `).run(pending.restaurant_id, bill.table_session_id);
              await deductInventoryForSession(txDb, pending.restaurant_id, bill.table_session_id);
              return target;
            })();
            return { duplicate:false, settled };
          }
        }
        if (event.event === 'refund.processed' || event.event === 'payment.refunded') {
          const refund = payload.payload?.refund?.entity;
          const paymentEntity = payload.payload?.payment?.entity;
          const paymentId = refund?.payment_id || paymentEntity?.id;
          const cumulativePaise = Number(paymentEntity?.amount_refunded);
          if (paymentId && Number.isSafeInteger(cumulativePaise) && cumulativePaise > 0) {
            const refunded = await txDb.prepare(`
              UPDATE payments SET status = CASE WHEN ROUND(amount * 100) = ? THEN 'REFUND_PROCESSED'
                  ELSE 'PARTIALLY_REFUND_PROCESSED' END,
                reconciliation_status = CASE WHEN ROUND(amount * 100) = ? THEN 'REFUNDED'
                  ELSE 'PARTIALLY_REFUNDED' END,
                refund_amount = ?, razorpay_refund_id = COALESCE(?, razorpay_refund_id), refunded_at = CURRENT_TIMESTAMP::text
              WHERE razorpay_payment_id = ? AND restaurant_id = ? AND method = 'RAZORPAY' AND ROUND(amount * 100) >= ?
                AND ROUND(refund_amount * 100) < ? RETURNING restaurant_id, bill_id
            `).get(cumulativePaise, cumulativePaise, cumulativePaise / 100, refund?.id ?? null, paymentId, scope.tenant,
              cumulativePaise, cumulativePaise);
            if (refunded) return {duplicate:false, refunded};
          }

        }
        return { duplicate:false };
      });
    });
    const changed = 'settled' in processed ? processed.settled : 'refunded' in processed ? processed.refunded : undefined;
    if (changed) {
      if ('table_id' in changed) publishTableChange(changed.restaurant_id, changed.table_id);
      await withDatabaseTenant(changed.restaurant_id, async () => {
        setDatabaseUserId('service:razorpay');
        await notifyBillChange(changed.restaurant_id, changed.bill_id, 'settled' in processed);
      });
    }
    res.json({ received:true, duplicate:processed.duplicate });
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
});

export default router;

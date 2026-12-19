import { publishTableChange } from '../services/socket.ts';
import { closeTableSessions, hasUnresolvedTableWork, lockTableSession } from '../services/table-operations.ts';
import { groupRowsBy } from '../db/group-rows.ts';
import crypto from 'crypto';
import { Router, type NextFunction, type Response } from 'express';
import QRCode from 'qrcode';
import { getDb, withTransaction } from '../db/database.ts';
import { getSecurityConfig } from '../config/security.ts';
import { generateTablePin, isEligibleVegetarianRestaurantType, normalizeVegetarianTags } from '../lib/vegetarian.ts';
import { authenticate, recordAuditLog, recordSecurityEvent, requireRole, resolveTenantRestaurantId, type AuthedRequest } from '../middleware/auth.ts';
import { dispatchNotification } from '../services/notification.ts';
import { enqueueSecurityEmail } from '../services/email.ts';
import { hashPassword, isAcceptablePasswordLength } from '../services/password.ts';
import { hashTablePin, randomToken, sha256 } from '../lib/secure-tokens.ts';
import { z } from 'zod';
import multer from 'multer';
import sharp from 'sharp';
import rateLimit from 'express-rate-limit';
import { deleteImage, getDeliveryUrl, uploadImage, type ImageKind } from '../services/cloudinary.ts';
import { createRazorpayOrder, verifyRazorpayCheckoutSignature } from '../services/razorpay.ts';
import {
  createDistributedRateLimitStore,
  publicMenuCache,
  publicMenuCacheKey,
} from '../services/redis.ts';

const router = Router();
router.use(authenticate, requireRole('OWNER', 'MANAGER', 'SUPER_ADMIN'));
const ownerOnly = requireRole('OWNER', 'SUPER_ADMIN');
let imageUploadLimiter: ReturnType<typeof rateLimit> | null = null;
function limitImageUploads(req: AuthedRequest, res: Response, next: NextFunction): void {
  imageUploadLimiter ??= rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many image uploads. Please wait before trying again.' },
    store: createDistributedRateLimitStore('owner-image-upload'),
    passOnStoreError: false,
  });
  imageUploadLimiter(req, res, next);
}
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});

router.use((req: AuthedRequest, res, next) => {
  const publicMenuMutation =
    req.method !== 'GET' &&
    /^\/(?:images(?:\/|$)|categories(?:\/|$)|menu-items(?:\/|$)|settings$)/.test(req.path);
  const restaurantId = req.user?.restaurantId ??
    (req.user?.role === 'SUPER_ADMIN'
      ? String(req.body?.restaurantId || req.params.restaurantId || req.query.restaurantId || '')
      : '');
  if (publicMenuMutation && restaurantId) {
    res.once('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        void publicMenuCache.invalidate(publicMenuCacheKey(restaurantId));
      }
    });
  }
  next();
});

router.post('/images/upload', limitImageUploads, imageUpload.single('image'), async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const kind = String(req.body.kind || '') as ImageKind;
  if (!['logo', 'cover', 'menu', 'category', 'branding', 'profile'].includes(kind)) {
    res.status(400).json({ error: 'Invalid image type' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: 'An image file is required' });
    return;
  }

  try {
    const metadata = await sharp(req.file.buffer, { limitInputPixels: 40_000_000 }).metadata();
    if (!metadata.width || !metadata.height || !['jpeg', 'png', 'webp'].includes(metadata.format || '')) {
      res.status(400).json({ error: 'Only JPEG, PNG and WebP images are allowed' });
      return;
    }

    const db = getDb();
    const restaurant = await db.prepare('SELECT id FROM restaurants WHERE id = ?').get(restaurantId);
    if (!restaurant) {
      res.status(404).json({ error: 'Restaurant not found' });
      return;
    }

    let ownerType = 'RESTAURANT';
    let ownerId = restaurantId;
    if (kind === 'menu') {
      ownerType = 'MENU_ITEM';
      ownerId = String(req.body.ownerId || '');
      const item = await db.prepare('SELECT id FROM menu_items WHERE id = ? AND restaurant_id = ?').get(ownerId, restaurantId);
      if (!item) {
        res.status(404).json({ error: 'Menu item not found' });
        return;
      }
    } else if (kind === 'category') {
      ownerType = 'CATEGORY';
      ownerId = String(req.body.ownerId || '');
      const category = await db.prepare('SELECT id FROM categories WHERE id = ? AND restaurant_id = ?').get(ownerId, restaurantId);
      if (!category) {
        res.status(404).json({ error: 'Category not found' });
        return;
      }
    }

    const previous = await db.prepare(
      'SELECT * FROM image_assets WHERE restaurant_id = ? AND owner_type = ? AND owner_id = ?'
    ).get(restaurantId, ownerType, ownerId) as Record<string, any> | undefined;

    const uploaded = await uploadImage({
      restaurantId,
      kind,
      buffer: req.file.buffer,
    });
    const publicId = String(uploaded.public_id || '');
    const secureUrl = getDeliveryUrl(String(uploaded.secure_url || uploaded.url || ''), kind);

    try {
      if (kind === 'logo') {
        await db.prepare('UPDATE restaurants SET logo_url = ? WHERE id = ?').run(secureUrl, restaurantId);
      } else if (kind === 'cover') {
        await db.prepare('UPDATE restaurants SET cover_image_url = ? WHERE id = ?').run(secureUrl, restaurantId);
      } else if (kind === 'menu') {
        await db.prepare('UPDATE menu_items SET image_url = ? WHERE id = ? AND restaurant_id = ?').run(secureUrl, ownerId, restaurantId);
      } else if (kind === 'category') {
        await db.prepare('UPDATE categories SET image_url = ? WHERE id = ? AND restaurant_id = ?').run(secureUrl, ownerId, restaurantId);
      }

      await db.prepare(`
        INSERT INTO image_assets
          (id, restaurant_id, owner_type, owner_id, public_id, secure_url, width, height, format, bytes, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP::text)
        ON CONFLICT (restaurant_id, owner_type, owner_id)
        DO UPDATE SET public_id = EXCLUDED.public_id, secure_url = EXCLUDED.secure_url,
          width = EXCLUDED.width, height = EXCLUDED.height, format = EXCLUDED.format,
          bytes = EXCLUDED.bytes, updated_at = CURRENT_TIMESTAMP::text
      `).run(
        `img_${crypto.randomBytes(8).toString('hex')}`,
        restaurantId,
        ownerType,
        ownerId,
        publicId,
        secureUrl,
        uploaded.width ?? metadata.width,
        uploaded.height ?? metadata.height,
        uploaded.format ?? metadata.format,
        uploaded.bytes ?? req.file.buffer.length
      );
    } catch (databaseError) {
      await deleteImage(publicId).catch(() => undefined);
      throw databaseError;
    }

    if (previous?.public_id && previous.public_id !== publicId) {
      await deleteImage(String(previous.public_id)).catch(() => undefined);
    }

    await recordAuditLog({
      restaurantId,
      userId: req.user?.userId,
      actorEmail: req.user?.email,
      action: 'UPLOAD_IMAGE',
      resource: kind.toUpperCase(),
      resourceId: ownerId,
      details: { format: uploaded.format, width: uploaded.width, height: uploaded.height },
    });
    res.status(201).json({
      imageUrl: secureUrl,
      publicId,
      width: uploaded.width ?? metadata.width,
      height: uploaded.height ?? metadata.height,
      format: uploaded.format ?? metadata.format,
      bytes: uploaded.bytes ?? req.file.buffer.length,
    });
  } catch (error: any) {
    const message = error instanceof Error ? error.message : 'Image upload failed';
    res.status(error?.statusCode === 400 ? 400 : 502).json({ error: message });
  }
});

router.delete('/images/:kind/:ownerId', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const kind = String(req.params.kind) as ImageKind;
  const ownerType = kind === 'menu' ? 'MENU_ITEM' : kind === 'category' ? 'CATEGORY' : 'RESTAURANT';
  const ownerId = kind === 'logo' || kind === 'cover' ? restaurantId : req.params.ownerId;
  const db = getDb();
  const asset = await db.prepare(
    'SELECT * FROM image_assets WHERE restaurant_id = ? AND owner_type = ? AND owner_id = ?'
  ).get(restaurantId, ownerType, ownerId) as Record<string, any> | undefined;
  if (!asset) {
    res.status(404).json({ error: 'Managed image not found' });
    return;
  }

  if (kind === 'logo') {
    await db.prepare('UPDATE restaurants SET logo_url = ? WHERE id = ?').run('', restaurantId);
  } else if (kind === 'cover') {
    await db.prepare('UPDATE restaurants SET cover_image_url = ? WHERE id = ?').run('', restaurantId);
  } else if (kind === 'menu') {
    await db.prepare('UPDATE menu_items SET image_url = ? WHERE id = ? AND restaurant_id = ?').run('', ownerId, restaurantId);
  } else if (kind === 'category') {
    await db.prepare('UPDATE categories SET image_url = ? WHERE id = ? AND restaurant_id = ?').run('', ownerId, restaurantId);
  } else {
    res.status(400).json({ error: 'Unsupported image type' });
    return;
  }
  await db.prepare('DELETE FROM image_assets WHERE restaurant_id = ? AND owner_type = ? AND owner_id = ?')
    .run(restaurantId, ownerType, ownerId);
  await deleteImage(String(asset.public_id)).catch(() => undefined);
  res.json({ removed: true });
});

const visibleNotifications = `
  n.restaurant_id = ? AND (
    n.target_user_id = ? OR (n.target_user_id IS NULL AND n.target_role IN ('ALL', ?))
  )
`;

async function getNotificationPage(restaurantId: string, userId: string, role: string, offset = 0) {
  const db = getDb();
  const [notifications, unread] = await Promise.all([
    db.prepare(`
      SELECT n.id, n.type, n.title, n.message, n.created_at, r.read_at
      FROM notifications n LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.user_id = ?
      WHERE ${visibleNotifications}
      ORDER BY n.created_at DESC, n.id DESC LIMIT 21 OFFSET ?
    `).all(userId, restaurantId, userId, role, offset),
    db.prepare(`
      SELECT COUNT(*) AS total FROM notifications n
      WHERE ${visibleNotifications}
        AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id AND r.user_id = ?)
    `).get(restaurantId, userId, role, userId),
  ]);
  return { notifications: notifications.slice(0, 20), unreadCount: Number(unread?.total ?? 0), hasMore: notifications.length > 20 };
}

router.get('/notifications', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId || !req.user) return;
  const offset = Number(req.query.offset ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    res.status(400).json({ error: 'Invalid notification page' });
    return;
  }
  res.json(await getNotificationPage(restaurantId, req.user.userId, req.user.role, offset));
});

router.post('/notifications/read', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId || !req.user) return;
  const input = z.union([
    z.object({ id: z.string().min(1).max(100) }).strict(),
    z.object({ all: z.literal(true) }).strict(),
  ]).safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: 'Choose a notification or mark all as read' });
    return;
  }
  const { userId, role } = req.user;
  const notificationId = 'id' in input.data ? input.data.id : null;
  await getDb().prepare(`
    INSERT INTO notification_reads (restaurant_id, notification_id, user_id)
    SELECT n.restaurant_id, n.id, ? FROM notifications n
    WHERE ${visibleNotifications} AND (?::text IS NULL OR n.id = ?)
    ON CONFLICT (notification_id, user_id) DO NOTHING
  `).run(userId, restaurantId, userId, role, notificationId, notificationId);
  res.json(await getNotificationPage(restaurantId, userId, role));
});

const operatingSettingsSchema = z.object({
  status: z.enum(['OPEN', 'CLOSED', 'UNAVAILABLE', 'CLOSING', 'SCHEDULE']),
  timezone: z.string().min(1).max(80).refine((zone) => {
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
  }),
  hours: z.array(z.object({
    day: z.number().int().min(0).max(6),
    start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }).refine((slot) => slot.start !== slot.end)).max(28),
}).refine((settings) => settings.status !== 'SCHEDULE' || settings.hours.length > 0);

router.put('/operating-status', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const input = operatingSettingsSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: 'Set a valid status, timezone and opening schedule' });
    return;
  }
  const { status, timezone, hours } = input.data;
  const changed = await getDb().prepare(`
    UPDATE restaurants SET operational_status = ?, operational_timezone = ?, operational_hours = ?::jsonb
    WHERE id = ? AND (operational_status, operational_timezone, operational_hours) IS DISTINCT FROM (?, ?, ?::jsonb)
  `).run(status, timezone, JSON.stringify(hours), restaurantId, status, timezone, JSON.stringify(hours));
  if (changed.changes) {
    await recordAuditLog({
      restaurantId, userId: req.user?.userId, actorEmail: req.user?.email,
      action: 'UPDATE_OPERATING_STATUS', resource: 'RESTAURANT', resourceId: restaurantId,
      details: { status, timezone, hours },
    });
  }
  res.json({ status, timezone, hours });
});

// Owner & Manager Complete Analytics Overview
async function loadOverviewOrders(db: ReturnType<typeof getDb>, restaurantId: string, limit: number) {
  const activeOrders = await db
    .prepare(
      `SELECT o.*, t.table_number
       FROM orders o JOIN tables t ON t.id = o.table_id
       WHERE o.restaurant_id = ?
       ORDER BY o.created_at DESC LIMIT ?`
    )
    .all(restaurantId, limit) as Array<Record<string, any> & { id: string }>;
  const activeOrderItems = activeOrders.length
    ? await db.prepare(
      `SELECT * FROM order_items WHERE order_id IN (${activeOrders.map(() => '?').join(', ')})`
    ).all(...activeOrders.map((order) => order.id)) as Array<Record<string, any> & { order_id: string }>
    : [];
  const itemsByOrder = groupRowsBy(activeOrderItems, (item) => item.order_id);
  return activeOrders.map((order) => ({
    ...order,
    items: itemsByOrder.get(order.id) ?? [],
  }));
}

function loadPaymentBreakdown(db: ReturnType<typeof getDb>, restaurantId: string) {
  return db
    .prepare(
      `SELECT method, COUNT(*) as count, COALESCE(SUM(amount),0) as total
       FROM payments WHERE restaurant_id = ? AND status = 'PAID'
       GROUP BY method`
    )
    .all(restaurantId);
}

function loadRecentPayments(db: ReturnType<typeof getDb>, restaurantId: string) {
  return db
    .prepare(
      `SELECT p.*, b.bill_number, t.table_number
       FROM payments p
       JOIN bills b ON b.id = p.bill_id
       JOIN tables t ON t.id = b.table_id
       WHERE p.restaurant_id = ?
       ORDER BY p.created_at DESC LIMIT 30`
    )
    .all(restaurantId);
}

router.get('/overview', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const view = req.query.view;
  if (view === 'orders') {
    res.json({ activeOrders: await loadOverviewOrders(db, restaurantId, 30) });
    return;
  }
  if (view === 'payments') {
    const [paymentBreakdown, recentPayments] = await Promise.all([
      loadPaymentBreakdown(db, restaurantId),
      loadRecentPayments(db, restaurantId),
    ]);
    res.json({ paymentBreakdown, recentPayments });
    return;
  }
  if (view === 'manager') {
    const [restaurant, kpis, activeOrders, paymentBreakdown] = await Promise.all([
      db.prepare('SELECT name, currency_symbol, operational_status, operational_timezone, operational_hours FROM restaurants WHERE id = ?').get(restaurantId),
      db.prepare(`
        SELECT
          (SELECT COALESCE(SUM(p.amount) FILTER (
             WHERE (COALESCE(p.verified_at,p.created_at::timestamptz) AT TIME ZONE r.operational_timezone)::date =
                (CURRENT_TIMESTAMP AT TIME ZONE r.operational_timezone)::date
           ),0) - COALESCE(SUM(p.refund_amount) FILTER (
             WHERE (p.refunded_at::timestamptz AT TIME ZONE r.operational_timezone)::date =
                (CURRENT_TIMESTAMP AT TIME ZONE r.operational_timezone)::date
           ),0)
           FROM payments p JOIN restaurants r ON r.id = p.restaurant_id
           WHERE p.restaurant_id = ? AND p.status IN ('PAID','PARTIALLY_REFUND_PROCESSED','REFUND_PROCESSED')) as today_revenue,
          COUNT(*) as total_tables,
          SUM(CASE WHEN status != 'AVAILABLE' THEN 1 ELSE 0 END) as occupied_tables
        FROM tables WHERE restaurant_id = ?
      `).get(restaurantId, restaurantId),
      db.prepare(`
        SELECT o.id, o.order_number, o.status, o.total_amount, t.table_number
        FROM orders o JOIN tables t ON t.id = o.table_id
        WHERE o.restaurant_id = ?
        ORDER BY o.created_at DESC LIMIT 8
      `).all(restaurantId),
      loadPaymentBreakdown(db, restaurantId),
    ]);
    res.json({ restaurant, kpis, activeOrders, paymentBreakdown });
    return;
  }
  const summary = view === 'summary';
  const restaurant = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId);
  const settings = await db.prepare(summary
    ? 'SELECT notification_prefs_json FROM restaurant_settings WHERE restaurant_id = ?'
    : 'SELECT * FROM restaurant_settings WHERE restaurant_id = ?').get(restaurantId);
  const plan = await db
    .prepare('SELECT p.* FROM plans p JOIN restaurants r ON r.subscription_plan_id = p.id WHERE r.id = ?')
    .get(restaurantId);

  const revenueStats = await db.prepare(`
    WITH collected AS (
      SELECT p.amount, p.refund_amount,
        COALESCE(p.verified_at, p.created_at::timestamptz) AT TIME ZONE r.operational_timezone AS collected_at,
        p.refunded_at::timestamptz AT TIME ZONE r.operational_timezone AS refunded_at,
        CURRENT_TIMESTAMP AT TIME ZONE r.operational_timezone AS local_now
      FROM payments p JOIN restaurants r ON r.id = p.restaurant_id
      WHERE p.restaurant_id = ? AND p.status IN ('PAID','PARTIALLY_REFUND_PROCESSED','REFUND_PROCESSED')
    )
    SELECT
      COALESCE(SUM(amount) FILTER (WHERE collected_at::date = local_now::date), 0)
        - COALESCE(SUM(refund_amount) FILTER (WHERE refunded_at::date = local_now::date), 0) AS today_revenue,
      COALESCE(SUM(amount) FILTER (WHERE collected_at >= local_now - INTERVAL '7 days'), 0)
        - COALESCE(SUM(refund_amount) FILTER (WHERE refunded_at >= local_now - INTERVAL '7 days'), 0) AS weekly_revenue,
      COALESCE(SUM(amount) FILTER (WHERE collected_at >= local_now - INTERVAL '30 days'), 0)
        - COALESCE(SUM(refund_amount) FILTER (WHERE refunded_at >= local_now - INTERVAL '30 days'), 0) AS monthly_revenue,
      COALESCE(SUM(amount), 0) AS gross_collected,
      COALESCE(SUM(refund_amount), 0) AS total_refunded,
      COALESCE(SUM(amount - refund_amount), 0) AS net_collected
    FROM collected
  `).get(restaurantId);

  const orderStats = await db
    .prepare(
      `SELECT
        COUNT(*) as total_orders,
        COALESCE(AVG(total_amount), 0) as avg_order_value,
        COALESCE(AVG(CASE WHEN ready_at IS NOT NULL AND created_at IS NOT NULL THEN EXTRACT(EPOCH FROM (ready_at::timestamp - created_at::timestamp)) / 60.0 ELSE NULL END), 16) as avg_prep_mins
       FROM orders WHERE restaurant_id = ? AND status NOT IN ('REJECTED','CANCELLED')`
    )
    .get(restaurantId) as { total_orders: number; avg_order_value: number; avg_prep_mins: number };

  const bestselling = await db
    .prepare(
      `SELECT oi.item_name, SUM(oi.quantity) as qty_sold, SUM(oi.total_price) as revenue
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE oi.restaurant_id = ? AND o.status NOT IN ('REJECTED','CANCELLED')
       GROUP BY oi.item_name
       ORDER BY qty_sold DESC LIMIT 6`
    )
    .all(restaurantId);

  const tableStats = await db
    .prepare(
      `SELECT COUNT(*) as total_tables,
              SUM(CASE WHEN status != 'AVAILABLE' THEN 1 ELSE 0 END) as occupied_tables
       FROM tables WHERE restaurant_id = ?`
    )
    .get(restaurantId) as { total_tables: number; occupied_tables: number };

  const lowStock = summary ? undefined : await db
    .prepare('SELECT * FROM ingredients WHERE restaurant_id = ? AND stock_qty <= min_threshold')
    .all(restaurantId);

  const gameMetrics = await db
    .prepare(
      `SELECT COUNT(*) as total_plays,
              COUNT(DISTINCT loyalty_account_id) as unique_players,
              COALESCE(SUM(points_awarded), 0) as total_points_awarded
       FROM game_scores WHERE restaurant_id = ?`
    )
    .get(restaurantId);

  const couponsRedeemed = summary ? undefined : await db
    .prepare('SELECT COUNT(*) as cnt FROM coupon_redemptions WHERE restaurant_id = ?')
    .get(restaurantId) as { cnt: number };

  const notificationPage = await getNotificationPage(restaurantId, req.user!.userId, req.user!.role);

  const peakHours = summary ? undefined : await db
    .prepare(
      `SELECT to_char(created_at::timestamp, 'HH24:00') as hour, COUNT(*) as orders, COALESCE(SUM(total_amount),0) as revenue
       FROM orders WHERE restaurant_id = ?
       GROUP BY to_char(created_at::timestamp, 'HH24:00')
       ORDER BY hour ASC`
    )
    .all(restaurantId);

  const [activeOrders, paymentBreakdown, recentPayments, lowStockCount] = await Promise.all([
    loadOverviewOrders(db, restaurantId, summary ? 10 : 30),
    summary ? undefined : loadPaymentBreakdown(db, restaurantId),
    summary ? undefined : loadRecentPayments(db, restaurantId),
    summary ? db.prepare('SELECT COUNT(*) as count FROM ingredients WHERE restaurant_id = ? AND stock_qty <= min_threshold')
      .get(restaurantId).then((row) => Number(row?.count ?? 0)) : lowStock?.length,
  ]);

  res.json({
    restaurant,
    settings: summary ? undefined : settings,
    receiptEmailEnabled: JSON.parse(settings?.notification_prefs_json || '{}')?.receiptEmail !== false,
    plan,
    kpis: {
      ...revenueStats,
      ...orderStats,
      ...tableStats,
      lowStockCount,
      gameMetrics,
      couponsRedeemed: couponsRedeemed?.cnt,
    },
    activeOrders,
    bestselling,
    paymentBreakdown,
    recentPayments,
    lowStock,
    ...notificationPage,
    peakHours,
  });
});

// Categories & Menu Management
router.get('/menu', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const categories = await db.prepare('SELECT * FROM categories WHERE restaurant_id = ? ORDER BY sort_order ASC').all(restaurantId);
  const stations = await db.prepare('SELECT * FROM kitchen_stations WHERE restaurant_id = ? ORDER BY sort_order ASC').all(restaurantId);
  const items = (await db
    .prepare(
      `SELECT m.*, c.name as category_name, ks.name as station_name
       FROM menu_items m
       LEFT JOIN categories c ON c.id = m.category_id
       LEFT JOIN kitchen_stations ks ON ks.id = m.kitchen_station_id
       WHERE m.restaurant_id = ? ORDER BY c.sort_order ASC, m.name ASC`
    )
    .all(restaurantId))
    .map((m: any) => ({
      ...m,
      variants: JSON.parse(m.variants_json || '[]'),
      addons: JSON.parse(m.addons_json || '[]'),
      dietaryTags: normalizeVegetarianTags({
        dietaryTags: m.dietary_tags_json ? JSON.parse(m.dietary_tags_json) : undefined,
        dietaryType: m.is_veg === 1 ? m.dietary_type : 'VEGETARIAN',
      }) ?? ['VEGETARIAN'],
    }));
  res.json({ categories, stations, items });
});

router.post('/categories', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { name, description, sortOrder, dietaryType } = req.body as {
    name?: string;
    description?: string;
    sortOrder?: number;
    dietaryType?: string;
  };
  if (!name) {
    res.status(400).json({ error: 'Category name required' });
    return;
  }
  const normalizedTags = normalizeVegetarianTags({ dietaryType: dietaryType ?? 'VEGETARIAN' });
  if (!normalizedTags) {
    res.status(400).json({ error: 'RestaurantOS supports exclusively vegetarian menu categories only.' });
    return;
  }
  const db = getDb();
  const maxRow = await db.prepare('SELECT COALESCE(MAX(sort_order), 0) as max_ord FROM categories WHERE restaurant_id = ?').get(restaurantId) as {
    max_ord: number;
  };
  const cid = `cat_${crypto.randomBytes(6).toString('hex')}`;
  await db.prepare('INSERT INTO categories (id, restaurant_id, name, description, sort_order, dietary_type) VALUES (?, ?, ?, ?, ?, ?)').run(
    cid,
    restaurantId,
    name.trim(),
    description ?? '',
    sortOrder ?? maxRow.max_ord + 1,
    normalizedTags[0]
  );
  res.status(201).json({ category: await db.prepare('SELECT * FROM categories WHERE id = ?').get(cid) });
});

router.patch('/categories/:categoryId', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM categories WHERE id = ? AND restaurant_id = ?').get(req.params.categoryId, restaurantId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Category not found' });
    return;
  }
  const b = req.body as Record<string, any>;
  let nextCategoryDietary = existing.dietary_type === 'VEGAN' || existing.dietary_type === 'JAIN' ? existing.dietary_type : 'VEGETARIAN';
  if (b.dietaryType !== undefined) {
    const normalized = normalizeVegetarianTags({ dietaryType: b.dietaryType });
    if (!normalized) {
      res.status(400).json({ error: 'RestaurantOS supports exclusively vegetarian menu categories only.' });
      return;
    }
    nextCategoryDietary = normalized[0];
  }
  await db.prepare('UPDATE categories SET name = ?, description = ?, sort_order = ?, is_active = ?, dietary_type = ? WHERE id = ? AND restaurant_id = ?').run(
    b.name ?? existing.name,
    b.description ?? existing.description,
    b.sortOrder !== undefined ? Number(b.sortOrder) : existing.sort_order,
    b.isActive !== undefined ? (b.isActive ? 1 : 0) : existing.is_active,
    nextCategoryDietary,
    req.params.categoryId,
    restaurantId
  );
  res.json({ category: await db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.categoryId) });
});

router.post('/categories/reorder', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { categoryIds } = req.body as { categoryIds?: string[] };
  if (!Array.isArray(categoryIds)) {
    res.status(400).json({ error: 'categoryIds array required' });
    return;
  }
  await withTransaction(async (txDb) => {
    for (const [idx, cid] of categoryIds.entries()) {
      await txDb.prepare('UPDATE categories SET sort_order = ? WHERE id = ? AND restaurant_id = ?').run(idx + 1, cid, restaurantId);
    }
  });
  const categories = await getDb().prepare('SELECT * FROM categories WHERE restaurant_id = ? ORDER BY sort_order ASC').all(restaurantId);
  res.json({ categories });
});

function validateMenuModifiers(variants: unknown, addons: unknown): string | null {
  if (variants !== undefined) {
    if (!Array.isArray(variants)) return 'variants must be an array';
    for (const v of variants) {
      if (!v || typeof v !== 'object' || typeof v.name !== 'string' || !v.name.trim()) {
        return 'Each variant must have a non-empty name';
      }
      const delta = Number((v as any).priceDelta ?? 0);
      if (!Number.isFinite(delta) || delta < 0) return 'Variant priceDelta must be a non-negative number';
    }
  }
  if (addons !== undefined) {
    if (!Array.isArray(addons)) return 'addons must be an array';
    for (const a of addons) {
      if (!a || typeof a !== 'object' || typeof a.name !== 'string' || !a.name.trim()) {
        return 'Each addon must have a non-empty name';
      }
      const addonPrice = Number((a as any).price ?? 0);
      if (!Number.isFinite(addonPrice) || addonPrice < 0) return 'Addon price must be a non-negative number';
    }
  }
  return null;
}

router.delete('/categories/:categoryId', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const hasOrderedItems = await db
    .prepare(
      `SELECT oi.id FROM order_items oi
       JOIN menu_items mi ON mi.id = oi.menu_item_id
       WHERE mi.category_id = ? AND mi.restaurant_id = ? LIMIT 1`
    )
    .get(req.params.categoryId, restaurantId);
  if (hasOrderedItems) {
    res.status(409).json({ error: 'Cannot delete a category whose items have historical orders. Disable or move the items instead.' });
    return;
  }
  await db.prepare('DELETE FROM categories WHERE id = ? AND restaurant_id = ?').run(req.params.categoryId, restaurantId);
  res.json({ deleted: true });
});

router.post('/menu-items', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const {
    categoryId,
    kitchenStationId,
    name,
    description,
    price,
    discountPercent,
    imageUrl,
    isVeg,
    dietaryType,
    dietaryTags,
    isAvailable,
    prepTimeMins,
    spiceLevel,
    allergens,
    isBestseller,
    isTodaysSpecial,
    variants,
    addons,
  } = req.body as Record<string, any>;

  if (!name || !categoryId || price === undefined) {
    res.status(400).json({ error: 'name, categoryId, and price are required' });
    return;
  }

  const numPrice = Number(price);
  const numDiscount = Number(discountPercent ?? 0);
  const numPrep = Number(prepTimeMins ?? 15);
  if (!Number.isFinite(numPrice) || numPrice < 0 || numPrice > 1000000) {
    res.status(400).json({ error: 'price must be a valid non-negative number' });
    return;
  }
  if (!Number.isFinite(numDiscount) || numDiscount < 0 || numDiscount > 100) {
    res.status(400).json({ error: 'discountPercent must be between 0 and 100' });
    return;
  }
  if (!Number.isFinite(numPrep) || numPrep < 0 || numPrep > 600) {
    res.status(400).json({ error: 'prepTimeMins must be a valid non-negative number' });
    return;
  }
  const modifierError = validateMenuModifiers(variants, addons);
  if (modifierError) {
    res.status(400).json({ error: modifierError });
    return;
  }

  if (isVeg === false || isVeg === 0) {
    res.status(400).json({ error: 'RestaurantOS supports exclusively vegetarian menu items only. Non-vegetarian items are not permitted.' });
    return;
  }

  const normalizedTags = normalizeVegetarianTags({ dietaryTags, dietaryType });
  if (!normalizedTags) {
    res.status(400).json({
      error: 'Invalid dietary classification. Only Vegetarian, Jain, Vegan, Swaminarayan, and No Onion No Garlic items are allowed.',
    });
    return;
  }
  const normalizedDietary = normalizedTags.includes('VEGAN') && normalizedTags.length === 1 ? 'VEGAN' : normalizedTags[0];

  const db = getDb();
  const category = await db.prepare('SELECT id FROM categories WHERE id = ? AND restaurant_id = ?').get(categoryId, restaurantId);
  if (!category) {
    res.status(400).json({ error: 'Category not found for this restaurant' });
    return;
  }
  if (kitchenStationId) {
    const station = await db.prepare('SELECT id FROM kitchen_stations WHERE id = ? AND restaurant_id = ?').get(kitchenStationId, restaurantId);
    if (!station) {
      res.status(400).json({ error: 'Kitchen station not found for this restaurant' });
      return;
    }
  }
  const mid = `item_${crypto.randomBytes(6).toString('hex')}`;
  await db.prepare(
    `INSERT INTO menu_items (
       id, restaurant_id, category_id, kitchen_station_id, name, description, price, discount_percent,
       image_url, is_veg, dietary_type, dietary_tags_json, is_available, prep_time_mins, spice_level, allergens,
       is_bestseller, is_todays_special, variants_json, addons_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    mid,
    restaurantId,
    categoryId,
    kitchenStationId ?? null,
    name,
    description ?? '',
    numPrice,
    numDiscount,
    imageUrl ?? '',
    1,
    normalizedDietary,
    JSON.stringify(normalizedTags),
    isAvailable !== undefined ? (isAvailable ? 1 : 0) : 1,
    numPrep,
    spiceLevel ?? 'MEDIUM',
    allergens ?? '',
    isBestseller ? 1 : 0,
    isTodaysSpecial ? 1 : 0,
    JSON.stringify(variants ?? [{ name: 'Regular', priceDelta: 0 }]),
    JSON.stringify(addons ?? [])
  );

  const saved = await db.prepare('SELECT * FROM menu_items WHERE id = ?').get(mid) as any;
  res.status(201).json({ item: { ...saved, dietaryTags: normalizedTags } });
});

router.patch('/menu-items/:itemId', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM menu_items WHERE id = ? AND restaurant_id = ?').get(req.params.itemId, restaurantId) as
    | Record<string, any>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Menu item not found' });
    return;
  }

  const b = req.body as Record<string, any>;
  if (b.price !== undefined) {
    const numPrice = Number(b.price);
    if (!Number.isFinite(numPrice) || numPrice < 0 || numPrice > 1000000) {
      res.status(400).json({ error: 'price must be a valid non-negative number' });
      return;
    }
  }
  if (b.discountPercent !== undefined) {
    const numDiscount = Number(b.discountPercent);
    if (!Number.isFinite(numDiscount) || numDiscount < 0 || numDiscount > 100) {
      res.status(400).json({ error: 'discountPercent must be between 0 and 100' });
      return;
    }
  }
  if (b.prepTimeMins !== undefined) {
    const numPrep = Number(b.prepTimeMins);
    if (!Number.isFinite(numPrep) || numPrep < 0 || numPrep > 600) {
      res.status(400).json({ error: 'prepTimeMins must be a valid non-negative number' });
      return;
    }
  }
  const modifierError = validateMenuModifiers(b.variants, b.addons);
  if (modifierError) {
    res.status(400).json({ error: modifierError });
    return;
  }
  if (b.categoryId !== undefined) {
    const cat = await db.prepare('SELECT id FROM categories WHERE id = ? AND restaurant_id = ?').get(b.categoryId, restaurantId);
    if (!cat) {
      res.status(400).json({ error: 'Category not found for this restaurant' });
      return;
    }
  }
  if (b.isVeg === false || b.isVeg === 0) {
    res.status(400).json({ error: 'RestaurantOS supports exclusively vegetarian menu items only. Non-vegetarian items are not permitted.' });
    return;
  }

  const nextTags =
    b.dietaryTags !== undefined || b.dietaryType !== undefined
      ? normalizeVegetarianTags({ dietaryTags: b.dietaryTags, dietaryType: b.dietaryType })
      : normalizeVegetarianTags({
          dietaryTags: existing.dietary_tags_json ? JSON.parse(existing.dietary_tags_json) : undefined,
          dietaryType: existing.is_veg === 1 ? existing.dietary_type : 'VEGETARIAN',
        });
  if (!nextTags) {
    res.status(400).json({
      error: 'Invalid dietary classification. Only Vegetarian, Jain, Vegan, Swaminarayan, and No Onion No Garlic items are allowed.',
    });
    return;
  }
  const nextDietary = nextTags.includes('VEGAN') && nextTags.length === 1 ? 'VEGAN' : nextTags[0];

  await db.prepare(
    `UPDATE menu_items SET
       category_id = ?, name = ?, description = ?, price = ?, discount_percent = ?, image_url = ?,
       is_veg = 1, dietary_type = ?, dietary_tags_json = ?, is_available = ?, is_bestseller = ?, is_todays_special = ?,
       spice_level = ?, prep_time_mins = ?, variants_json = ?, addons_json = ?
     WHERE id = ? AND restaurant_id = ?`
  ).run(
    b.categoryId ?? existing.category_id,
    b.name ?? existing.name,
    b.description ?? existing.description,
    b.price !== undefined ? Number(b.price) : existing.price,
    b.discountPercent !== undefined ? Number(b.discountPercent) : existing.discount_percent,
    b.imageUrl !== undefined ? b.imageUrl : existing.image_url,
    nextDietary,
    JSON.stringify(nextTags),
    b.isAvailable !== undefined ? (b.isAvailable ? 1 : 0) : existing.is_available,
    b.isBestseller !== undefined ? (b.isBestseller ? 1 : 0) : existing.is_bestseller,
    b.isTodaysSpecial !== undefined ? (b.isTodaysSpecial ? 1 : 0) : existing.is_todays_special,
    b.spiceLevel ?? existing.spice_level,
    b.prepTimeMins !== undefined ? Number(b.prepTimeMins) : existing.prep_time_mins,
    b.variants !== undefined ? JSON.stringify(b.variants) : existing.variants_json,
    b.addons !== undefined ? JSON.stringify(b.addons) : existing.addons_json,
    req.params.itemId,
    restaurantId
  );

  const updated = await db.prepare('SELECT * FROM menu_items WHERE id = ?').get(req.params.itemId) as any;
  res.json({ item: { ...updated, dietaryTags: nextTags } });
});

router.delete('/menu-items/:itemId', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const hasOrders = await db
    .prepare('SELECT id FROM order_items WHERE menu_item_id = ? AND restaurant_id = ? LIMIT 1')
    .get(req.params.itemId, restaurantId);
  if (hasOrders) {
    res.status(409).json({ error: 'Cannot delete a menu item that has historical orders. Mark it unavailable instead.' });
    return;
  }
  await db.prepare('DELETE FROM menu_items WHERE id = ? AND restaurant_id = ?').run(req.params.itemId, restaurantId);
  res.json({ deleted: true });
});

// Tables, Floors & QR Code Generator
router.get('/tables', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const restaurant = await db.prepare('SELECT slug, name FROM restaurants WHERE id = ?').get(restaurantId);
  const floors = await db.prepare('SELECT * FROM floors WHERE restaurant_id = ? ORDER BY sort_order ASC').all(restaurantId);
  const waiters = await db
    .prepare("SELECT id, name, email FROM users WHERE restaurant_id = ? AND role IN ('WAITER','MANAGER') AND is_active = 1")
    .all(restaurantId);
  const tables = await db
    .prepare(
      `SELECT t.*, f.name as floor_name, u.name as assigned_waiter_name
       FROM tables t
       LEFT JOIN floors f ON f.id = t.floor_id
       LEFT JOIN users u ON u.id = t.assigned_waiter_id
       WHERE t.restaurant_id = ? ORDER BY t.table_number ASC`
    )
    .all(restaurantId);
  res.json({
    restaurant,
    floors,
    waiters,
    tables: tables.map((table: any) => {
      const { dining_pin_hash: _pinHash, ...safeTable } = table;
      return { ...safeTable, dining_pin: '' };
    }),
  });
});

router.post('/tables', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { tableNumber, label, capacity, floorId, assignedWaiterId } = req.body as Record<string, any>;
  if (!tableNumber) {
    res.status(400).json({ error: 'tableNumber required' });
    return;
  }
  const db = getDb();
  const tid = `tbl_${crypto.randomBytes(6).toString('hex')}`;
  const qrToken = `qr_${randomToken()}`;
  const diningPin = generateTablePin();
  if (floorId && !await getDb().prepare('SELECT id FROM floors WHERE id = ? AND restaurant_id = ?').get(floorId, restaurantId)) {
    res.status(400).json({ error: 'Floor does not belong to this restaurant' });
    return;
  }
  if (assignedWaiterId && !await getDb().prepare(`
    SELECT id FROM users WHERE id = ? AND restaurant_id = ? AND role IN ('WAITER','MANAGER') AND is_active = 1
  `).get(assignedWaiterId, restaurantId)) {
    res.status(400).json({ error: 'Assigned staff member does not belong to this restaurant' });
    return;
  }
  await db.prepare(
    `INSERT INTO tables (id, restaurant_id, floor_id, table_number, label, capacity, assigned_waiter_id, qr_token, dining_pin, dining_pin_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
  ).run(
    tid,
    restaurantId,
    floorId ?? null,
    tableNumber.toUpperCase(),
    label ?? `Table ${tableNumber}`,
    Number(capacity ?? 4),
    assignedWaiterId ?? null,
    qrToken,
    hashTablePin(diningPin)
  );

  const table = await db.prepare('SELECT * FROM tables WHERE id = ?').get(tid) as any;
  const { dining_pin_hash: _pinHash, ...safeTable } = table;
  res.status(201).json({ table: { ...safeTable, dining_pin: diningPin } });
});

router.post('/tables/:tableId/regenerate-pin', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM tables WHERE id = ? AND restaurant_id = ?').get(req.params.tableId, restaurantId);
  if (!existing) {
    res.status(404).json({ error: 'Table not found' });
    return;
  }
  const newPin = generateTablePin();
  await db.prepare(`
    UPDATE tables SET dining_pin = '', dining_pin_hash = ?
    WHERE id = ? AND restaurant_id = ?
  `).run(hashTablePin(newPin), req.params.tableId, restaurantId);
  const table = await db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.tableId) as any;
  const { dining_pin_hash: _pinHash, ...safeTable } = table;
  await recordSecurityEvent({
    restaurantId,
    userId: req.user?.userId,
    eventType: 'TABLE_PIN_ROTATED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
  });
  res.json({ table: { ...safeTable, dining_pin: newPin } });
});

router.post('/tables/:tableId/regenerate-qr', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const table = await getDb().prepare('SELECT id, qr_token FROM tables WHERE id = ? AND restaurant_id = ?')
    .get(req.params.tableId, restaurantId) as { id: string; qr_token: string } | undefined;
  if (!table) {
    res.status(404).json({ error: 'Table not found' });
    return;
  }
  const newToken = `qr_${randomToken()}`;
  await getDb().prepare(`
    UPDATE tables SET qr_token = ?, previous_qr_token = ?, previous_qr_token_expires_at = CURRENT_TIMESTAMP
    WHERE id = ? AND restaurant_id = ?
  `).run(newToken, table.qr_token, table.id, restaurantId);
  await recordSecurityEvent({
    restaurantId,
    userId: req.user?.userId,
    eventType: 'TABLE_QR_ROTATED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
  });
  res.json({ qrToken: newToken });
});

router.patch('/tables/:tableId', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM tables WHERE id = ? AND restaurant_id = ?').get(req.params.tableId, restaurantId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Table not found' });
    return;
  }
  const input = z.object({
    label: z.string().trim().max(120).optional(),
    capacity: z.coerce.number().int().min(1).max(100).optional(),
    assignedWaiterId: z.string().nullable().optional(),
    status: z.enum(['AVAILABLE','INACTIVE']).optional(),
  }).safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: 'Invalid table settings' });
    return;
  }
  const b = input.data;
  let revoked: Awaited<ReturnType<typeof closeTableSessions>> = [];
  const changed = await withTransaction(async (tx) => {
    await lockTableSession(tx, restaurantId, req.params.tableId);
    if (b.assignedWaiterId && !await tx.prepare(`
      SELECT id FROM users WHERE id = ? AND restaurant_id = ? AND role IN ('WAITER','MANAGER') AND is_active = 1
    `).get(b.assignedWaiterId, restaurantId)) return false;
    if (b.status) {
      if (await hasUnresolvedTableWork(tx, restaurantId, req.params.tableId)) return false;
      revoked = await closeTableSessions(tx, restaurantId, req.params.tableId);
    }
    const result = await tx.prepare(`
      UPDATE tables SET label = COALESCE(?, label), capacity = COALESCE(?, capacity),
        assigned_waiter_id = CASE WHEN ? THEN ? ELSE assigned_waiter_id END,
        status = COALESCE(?, status)
      WHERE id = ? AND restaurant_id = ?
    `).run(b.label ?? null, b.capacity ?? null, b.assignedWaiterId !== undefined, b.assignedWaiterId ?? null,
      b.status ?? null, req.params.tableId, restaurantId);
    return result.changes === 1;
  });
  if (!changed) {
    res.status(409).json({ error: 'Table changes conflict with an active workflow or an invalid waiter assignment' });
    return;
  }
  publishTableChange(restaurantId, String(req.params.tableId), revoked);
  res.json({ table: await db.prepare('SELECT * FROM tables WHERE id = ? AND restaurant_id = ?').get(req.params.tableId, restaurantId) });
});

router.delete('/tables/:tableId', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  let revoked: Awaited<ReturnType<typeof closeTableSessions>> = [];
  const deactivated = await withTransaction(async (tx) => {
    await lockTableSession(tx, restaurantId, req.params.tableId);
    if (await hasUnresolvedTableWork(tx, restaurantId, req.params.tableId)) return false;
    revoked = await closeTableSessions(tx, restaurantId, req.params.tableId);
    return (await tx.prepare("UPDATE tables SET status = 'INACTIVE' WHERE id = ? AND restaurant_id = ?")
      .run(req.params.tableId, restaurantId)).changes === 1;
  });
  if (!deactivated) {
    res.status(409).json({ error: 'Table was not found or has unresolved operational activity' });
    return;
  }
  publishTableChange(restaurantId, String(req.params.tableId), revoked);
  res.json({ deleted: true, deactivated: true });
});

router.get('/tables/:tableId/qr', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const table = await db.prepare('SELECT * FROM tables WHERE id = ? AND restaurant_id = ?').get(req.params.tableId, restaurantId) as
    | { table_number: string; label: string; qr_token: string }
    | undefined;
  const rest = await db.prepare('SELECT slug, name FROM restaurants WHERE id = ?').get(restaurantId) as { slug: string; name: string };
  if (!table) {
    res.status(404).json({ error: 'Table not found' });
    return;
  }

  const baseUrl = process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL' ? process.env.APP_URL : `${req.protocol}://${req.get('host')}`;
  const targetUrl = `${baseUrl}/r/${rest.slug}/table/${table.table_number}?qr=${encodeURIComponent(table.qr_token)}`;
  const pngDataUrl = await QRCode.toDataURL(targetUrl, { width: 320, margin: 2 });
  const svgString = await QRCode.toString(targetUrl, { type: 'svg', margin: 2 });
  res.json({ targetUrl, pngDataUrl, svgString, tableNumber: table.table_number, restaurantName: rest.name });
});

async function ensureDefaultStaffSections(restaurantId: string): Promise<void> {
  const db = getDb();
  const count = await db.prepare('SELECT COUNT(*) as cnt FROM staff_sections WHERE restaurant_id = ?').get(restaurantId) as { cnt: number };
  if (count.cnt > 0) return;
  const defaults: Array<[string, string, string, number]> = [
    ['Manager', 'MANAGER', 'Operations & shift supervisors', 1],
    ['Cashier', 'CASHIER', 'Billing, receipts & payment desk', 2],
    ['Waiter', 'WAITER', 'Floor service & table requests', 3],
    ['Kitchen', 'KITCHEN_STAFF', 'Chefs & kitchen prep stations', 4],
  ];
  const stmt = db.prepare(
    'INSERT INTO staff_sections (id, restaurant_id, name, mapped_role, description, is_default, sort_order) VALUES (?, ?, ?, ?, ?, 1, ?)'
  );
  for (const [name, mappedRole, desc, ord] of defaults) {
    await stmt.run(`sec_${crypto.randomBytes(5).toString('hex')}`, restaurantId, name, mappedRole, desc, ord);
  }
}

// Staff Management (Sections, Members & Invitations)
router.get('/staff', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  await ensureDefaultStaffSections(restaurantId);
  const db = getDb();
  const sections = await db
    .prepare('SELECT * FROM staff_sections WHERE restaurant_id = ? ORDER BY sort_order ASC, created_at ASC')
    .all(restaurantId);
  const staff = (await db
    .prepare(
      'SELECT id, name, email, phone, role, section_id, department_name, permissions_json, is_active, last_login_at, created_at FROM users WHERE restaurant_id = ? ORDER BY created_at ASC'
    )
    .all(restaurantId))
    .map((s: any) => ({
      ...s,
      permissions: JSON.parse(s.permissions_json || '[]'),
    }));
  const invitations = (await db
    .prepare('SELECT * FROM staff_invitations WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 50')
    .all(restaurantId))
    .map((inv: any) => {
      const { token: _token, token_hash: _tokenHash, ...safeInvitation } = inv;
      return { ...safeInvitation, permissions: JSON.parse(inv.permissions_json || '[]') };
    });
  res.json({ staff, sections, invitations });
});

router.post('/staff-sections', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { name, mappedRole, description } = req.body as { name?: string; mappedRole?: string; description?: string };
  if (!name || !name.trim()) {
    res.status(400).json({ error: 'Section name is required' });
    return;
  }
  const allowedMapped = ['MANAGER', 'CASHIER', 'WAITER', 'KITCHEN_STAFF'];
  const role = mappedRole && allowedMapped.includes(mappedRole) ? mappedRole : 'KITCHEN_STAFF';
  const db = getDb();
  const maxOrd = await db.prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM staff_sections WHERE restaurant_id = ?').get(restaurantId) as {
    m: number;
  };
  const sid = `sec_${crypto.randomBytes(6).toString('hex')}`;
  await db.prepare(
    'INSERT INTO staff_sections (id, restaurant_id, name, mapped_role, description, is_default, sort_order) VALUES (?, ?, ?, ?, ?, 0, ?)'
  ).run(sid, restaurantId, name.trim(), role, description ?? '', maxOrd.m + 1);
  res.status(201).json({ section: await db.prepare('SELECT * FROM staff_sections WHERE id = ?').get(sid) });
});

router.delete('/staff-sections/:sectionId', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const sec = await db.prepare('SELECT * FROM staff_sections WHERE id = ? AND restaurant_id = ?').get(req.params.sectionId, restaurantId) as any;
  if (!sec) {
    res.status(404).json({ error: 'Section not found' });
    return;
  }
  if (sec.is_default === 1) {
    res.status(400).json({ error: 'Default staff sections cannot be deleted' });
    return;
  }
  await db.prepare('DELETE FROM staff_sections WHERE id = ? AND restaurant_id = ?').run(req.params.sectionId, restaurantId);
  res.json({ deleted: true });
});

router.post('/staff', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { name, email, phone, password, role, sectionId, departmentName, permissions } = req.body as Record<string, any>;
  if (!name || !email || !password || !role) {
    res.status(400).json({ error: 'name, email, password, and role are required' });
    return;
  }
  const allowedStaffRoles = ['MANAGER', 'WAITER', 'CASHIER', 'KITCHEN_STAFF'];
  if (!allowedStaffRoles.includes(role)) {
    res.status(400).json({ error: 'Invalid staff role' });
    return;
  }
  if (!isAcceptablePasswordLength(password)) {
    res.status(400).json({ error: 'Password must be between 12 and 1024 UTF-8 bytes' });
    return;
  }
  if (typeof email !== 'string' || !z.string().email().safeParse(email).success) {
    res.status(400).json({ error: 'A valid email address is required' });
    return;
  }
  const db = getDb();
  if (await db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(email.trim())) {
    res.status(409).json({ error: 'Email already exists' });
    return;
  }
  if (sectionId && !await db.prepare('SELECT id FROM staff_sections WHERE id = ? AND restaurant_id = ?').get(sectionId, restaurantId)) {
    res.status(400).json({ error: 'Staff section does not belong to this restaurant' });
    return;
  }
  const uid = `usr_${crypto.randomBytes(6).toString('hex')}`;
  await db.prepare(
    'INSERT INTO users (id, restaurant_id, name, email, phone, password_hash, role, section_id, department_name, permissions_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    uid,
    restaurantId,
    name,
    email,
    phone ?? '',
    await hashPassword(password),
    role,
    sectionId ?? null,
    departmentName ?? '',
    JSON.stringify(Array.isArray(permissions) ? permissions : [])
  );
  await recordSecurityEvent({
    restaurantId,
    userId: req.user?.userId,
    eventType: 'STAFF_ACCOUNT_CREATED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
    details: { role },
  });
  res.status(201).json({
    staffMember: await db
      .prepare('SELECT id, name, email, phone, role, section_id, department_name, permissions_json, is_active FROM users WHERE id = ?')
      .get(uid),
  });
});

router.patch('/staff/:staffId', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM users WHERE id = ? AND restaurant_id = ?').get(req.params.staffId, restaurantId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Staff member not found' });
    return;
  }
  if (existing.role === 'OWNER') {
    res.status(400).json({ error: 'Use account settings to update owner profile' });
    return;
  }
  const b = req.body as Record<string, any>;
  const allowedStaffRoles = ['MANAGER', 'WAITER', 'CASHIER', 'KITCHEN_STAFF'];
  const nextRole = b.role && allowedStaffRoles.includes(b.role) ? b.role : existing.role;
  const nextSectionId = b.sectionId !== undefined ? b.sectionId : existing.section_id;
  if (nextSectionId && !await db.prepare('SELECT id FROM staff_sections WHERE id = ? AND restaurant_id = ?').get(nextSectionId, restaurantId)) {
    res.status(400).json({ error: 'Staff section does not belong to this restaurant' });
    return;
  }
  await db.prepare(
    `UPDATE users SET name = ?, phone = ?, role = ?, section_id = ?, department_name = ?, permissions_json = ?, is_active = ?
     WHERE id = ? AND restaurant_id = ?`
  ).run(
    b.name ?? existing.name,
    b.phone ?? existing.phone,
    nextRole,
    nextSectionId,
    b.departmentName !== undefined ? b.departmentName : existing.department_name,
    b.permissions !== undefined ? JSON.stringify(b.permissions) : existing.permissions_json,
    b.isActive !== undefined ? (b.isActive ? 1 : 0) : existing.is_active,
    req.params.staffId,
    restaurantId
  );
  if (nextRole !== existing.role || Boolean(b.isActive !== undefined && (b.isActive ? 1 : 0) !== existing.is_active)) {
    await recordSecurityEvent({
      restaurantId,
      userId: req.user?.userId,
      eventType: nextRole !== existing.role ? 'STAFF_ROLE_CHANGED' : 'STAFF_ACCOUNT_STATUS_CHANGED',
      outcome: 'SUCCESS',
      requestId: String(res.locals.requestId || ''),
      ipAddress: req.ip,
      details: { targetUserId: req.params.staffId, role: nextRole, active: b.isActive },
    });
  }
  res.json({
    staffMember: await db
      .prepare('SELECT id, name, email, phone, role, section_id, department_name, permissions_json, is_active FROM users WHERE id = ?')
      .get(req.params.staffId),
  });
});

router.delete('/staff/:staffId', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const existing = await db.prepare('SELECT role FROM users WHERE id = ? AND restaurant_id = ?').get(req.params.staffId, restaurantId) as
    | { role: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Staff member not found' });
    return;
  }
  if (existing.role === 'OWNER') {
    res.status(400).json({ error: 'Cannot delete the restaurant owner account' });
    return;
  }
  await recordSecurityEvent({
    restaurantId,
    userId: req.user?.userId,
    eventType: 'STAFF_ACCOUNT_DELETED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
    details: { targetUserId: req.params.staffId },
  });
  await db.prepare('DELETE FROM users WHERE id = ? AND restaurant_id = ?').run(req.params.staffId, restaurantId);
  res.json({ deleted: true });
});

router.post('/staff/invite', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { fullName, email, phone, role, sectionId, departmentName, permissions } = req.body as Record<string, any>;
  if (!fullName || !email || !role) {
    res.status(400).json({ error: 'fullName, email, and role are required' });
    return;
  }
  const allowedStaffRoles = ['MANAGER', 'WAITER', 'CASHIER', 'KITCHEN_STAFF'];
  if (!allowedStaffRoles.includes(role)) {
    res.status(400).json({ error: 'Invalid staff role for invitation' });
    return;
  }
  if (typeof email !== 'string' || !z.string().email().safeParse(email).success) {
    res.status(400).json({ error: 'A valid email address is required' });
    return;
  }

  const db = getDb();
  const restaurant = await db.prepare('SELECT name FROM restaurants WHERE id = ?').get(restaurantId) as { name: string } | undefined;
  if (!restaurant) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }
  if (sectionId && !await db.prepare('SELECT id FROM staff_sections WHERE id = ? AND restaurant_id = ?').get(sectionId, restaurantId)) {
    res.status(400).json({ error: 'Staff section does not belong to this restaurant' });
    return;
  }
  const existingOtherRest = await db
    .prepare('SELECT id, restaurant_id FROM users WHERE lower(email) = lower(?)')
    .get(email) as { id: string; restaurant_id: string | null } | undefined;
  if (existingOtherRest && existingOtherRest.restaurant_id !== restaurantId) {
    res.status(409).json({ error: 'Email already belongs to another restaurant' });
    return;
  }

  const invId = `inv_${crypto.randomBytes(6).toString('hex')}`;
  const token = randomToken();
  const inviteUrl = new URL(`/invite/${token}`, getSecurityConfig().appUrl).toString();
  const created = await withTransaction(async (txDb) => {
    await txDb.prepare('SELECT pg_advisory_xact_lock(hashtext(?)::bigint)')
      .get(`invite:${restaurantId}:${email.trim().toLowerCase()}`);
    const pending = await txDb.prepare(`
      SELECT id FROM staff_invitations WHERE restaurant_id = ? AND lower(email) = lower(?)
        AND status = 'PENDING' AND expires_at::timestamptz > CURRENT_TIMESTAMP
    `).get(restaurantId, email.trim());
    if (pending) return false;
    await txDb.prepare(
      `INSERT INTO staff_invitations
        (id, restaurant_id, section_id, department_name, full_name, email, phone, role,
         permissions_json, token_hash, status, invited_by_user_id, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, CURRENT_TIMESTAMP + INTERVAL '7 days')`
    ).run(
      invId,
      restaurantId,
      sectionId ?? null,
      departmentName ?? '',
      fullName.trim(),
      email.trim().toLowerCase(),
      phone ?? '',
      role,
      JSON.stringify(Array.isArray(permissions) ? permissions : []),
      sha256(token),
      req.user?.userId ?? null
    );

    await enqueueSecurityEmail({
      dedupKey: `staff-invitation:${invId}`,
      restaurantId,
      category: 'invitation',
      referenceId: invId,
      actionUrl: inviteUrl,
      to: email.trim().toLowerCase(),
      subject: `Your EasyDine staff invitation for ${restaurant.name}`,
      text: `Hello ${fullName.trim()},\n\nYou have been invited to join ${restaurant.name} as ${role}. Accept your invitation within 7 days: ${inviteUrl}\n\nIf you were not expecting this invitation, you can ignore this email.`,
    }, txDb);
    return true;
  });
  if (!created) {
    res.status(409).json({ error: 'An active invitation already exists for this address' });
    return;
  }
  await recordSecurityEvent({
    restaurantId,
    userId: req.user?.userId,
    eventType: 'STAFF_INVITATION_CREATED',
    outcome: 'SUCCESS',
    requestId: String(res.locals.requestId || ''),
    ipAddress: req.ip,
    details: { role, invitationId: invId },
  });

  await dispatchNotification({
    restaurantId,
    targetRole: 'OWNER',
    type: 'STAFF_INVITED',
    title: `Staff Invitation Queued (${role})`,
    message: `Invited ${fullName} as ${departmentName || role}`,
    dedupKey: invId,
  });

  await recordAuditLog({
    restaurantId,
    userId: req.user?.userId,
    actorEmail: req.user?.email,
    action: 'INVITE_STAFF',
    resource: 'STAFF_INVITATION',
    resourceId: invId,
    details: { email, role, departmentName },
  });

  const invitation = await db.prepare(`
    SELECT id, restaurant_id, section_id, department_name, full_name, email, phone, role,
           permissions_json, status, invited_by_user_id, expires_at, created_at
    FROM staff_invitations WHERE id = ?
  `).get(invId) as any;
  res.status(201).json({
    invitation: { ...invitation, permissions: JSON.parse(invitation.permissions_json || '[]') },
    inviteUrl,
  });
});

router.post('/staff/invitations/:inviteId/resend', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const result = await withTransaction(async (tx) => {
    const invite = await tx.prepare(`
      SELECT i.*, r.name AS restaurant_name FROM staff_invitations i JOIN restaurants r ON r.id = i.restaurant_id
      WHERE i.id = ? AND i.restaurant_id = ? AND i.status = 'PENDING' AND i.expires_at::timestamptz > CURRENT_TIMESTAMP
      FOR UPDATE OF i
    `).get(req.params.inviteId, restaurantId);
    if (!invite) return 'missing';
    const recent = await tx.prepare(`
      SELECT id FROM security_email_outbox WHERE restaurant_id = ? AND reference_id = ?
        AND created_at > CURRENT_TIMESTAMP - INTERVAL '15 minutes'
    `).get(restaurantId, invite.id);
    if (recent) return 'cooldown';
    const token = randomToken();
    const url = new URL(`/invite/${token}`, getSecurityConfig().appUrl).toString();
    await tx.prepare('UPDATE staff_invitations SET token_hash = ? WHERE id = ? AND restaurant_id = ?')
      .run(sha256(token), invite.id, restaurantId);
    await tx.prepare(`
      UPDATE security_email_outbox SET status = 'FAILED', text_body = '', action_url = NULL, last_error = 'superseded'
      WHERE restaurant_id = ? AND reference_id = ? AND status = 'PENDING'
    `).run(restaurantId, invite.id);
    await enqueueSecurityEmail({
      dedupKey: 'invite-resend:' + invite.id + ':' + Math.floor(Date.now() / 900000),
      restaurantId, referenceId: invite.id, category: 'invitation', actionUrl: url, to: invite.email,
      expiresInMinutes: Math.max(1, Math.min(720, Math.floor((new Date(invite.expires_at).getTime() - Date.now()) / 60000))),
      subject: `Your EasyDine staff invitation for ${invite.restaurant_name}`,
      text: `Hello ${invite.full_name},\n\nAccept your ${invite.role} invitation to ${invite.restaurant_name} before ${invite.expires_at}: ${url}`,
    }, tx);
    return 'queued';
  });
  if (result === 'missing') { res.status(404).json({ error: 'Active invitation not found' }); return; }
  if (result === 'cooldown') { res.status(429).json({ error: 'Wait 15 minutes before resending this invitation' }); return; }
  res.status(202).json({ queued: true });
});

router.delete('/staff/invitations/:inviteId', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const updated = await getDb()
    .prepare("UPDATE staff_invitations SET status = 'REVOKED' WHERE id = ? AND restaurant_id = ? AND status = 'PENDING'")
    .run(req.params.inviteId, restaurantId);
  if (updated.changes) {
    await getDb().prepare(`
      UPDATE security_email_outbox SET status = 'FAILED', text_body = '', action_url = NULL, last_error = 'revoked'
      WHERE restaurant_id = ? AND reference_id = ? AND status = 'PENDING'
    `).run(restaurantId, req.params.inviteId);
    await recordSecurityEvent({
      restaurantId,
      userId: req.user?.userId,
      eventType: 'STAFF_INVITATION_REVOKED',
      outcome: 'SUCCESS',
      requestId: String(res.locals.requestId || ''),
      ipAddress: req.ip,
      details: { invitationId: req.params.inviteId },
    });
  }
  res.json({ revoked: true });
});

// Inventory, Suppliers & Recipes
router.get('/inventory', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const ingredients = await db
    .prepare(
      `SELECT i.*, s.name as supplier_name
       FROM ingredients i LEFT JOIN suppliers s ON s.id = i.supplier_id
       WHERE i.restaurant_id = ? ORDER BY (i.stock_qty <= i.min_threshold) DESC, i.name ASC`
    )
    .all(restaurantId);
  const suppliers = await db.prepare('SELECT * FROM suppliers WHERE restaurant_id = ?').all(restaurantId);
  const recipes = await db
    .prepare(
      `SELECT r.*, m.name as menu_item_name, i.name as ingredient_name, i.unit
       FROM recipes r
       JOIN menu_items m ON m.id = r.menu_item_id
       JOIN ingredients i ON i.id = r.ingredient_id
       WHERE r.restaurant_id = ?`
    )
    .all(restaurantId);
  const transactions = await db
    .prepare(
      `SELECT it.*, i.name as ingredient_name, i.unit
       FROM inventory_transactions it JOIN ingredients i ON i.id = it.ingredient_id
       WHERE it.restaurant_id = ? ORDER BY it.created_at DESC LIMIT 30`
    )
    .all(restaurantId);
  res.json({ ingredients, suppliers, recipes, transactions });
});

router.post('/ingredients', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { name, unit, stockQty, minThreshold, costPerUnit, supplierId } = req.body as Record<string, any>;
  if (!name || !unit) {
    res.status(400).json({ error: 'name and unit required' });
    return;
  }
  const iid = `ing_${crypto.randomBytes(6).toString('hex')}`;
  const numStock = Number(stockQty ?? 0);
  const numThreshold = Number(minThreshold ?? 5);
  const numCost = Number(costPerUnit ?? 0);
  if (!Number.isFinite(numStock) || numStock < 0 || !Number.isFinite(numThreshold) || numThreshold < 0 || !Number.isFinite(numCost) || numCost < 0) {
    res.status(400).json({ error: 'Stock, threshold, and cost must be valid non-negative numbers' });
    return;
  }
  const db = getDb();
  await db
    .prepare(
      'INSERT INTO ingredients (id, restaurant_id, supplier_id, name, unit, stock_qty, min_threshold, cost_per_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(iid, restaurantId, supplierId ?? null, name, unit, numStock, numThreshold, numCost);
  res.status(201).json({ ingredient: await db.prepare('SELECT * FROM ingredients WHERE id = ?').get(iid) });
});

router.post('/ingredients/:ingredientId/adjust', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { qtyDelta, type, note } = req.body as { qtyDelta: number; type: 'PURCHASE' | 'ADJUSTMENT'; note?: string };
  const db = getDb();
  const ing = await db.prepare('SELECT * FROM ingredients WHERE id = ? AND restaurant_id = ?').get(req.params.ingredientId, restaurantId);
  if (!ing) {
    res.status(404).json({ error: 'Ingredient not found' });
    return;
  }
  const adjusted = await withTransaction(async (txDb) => {
    const current = await txDb.prepare('SELECT stock_qty FROM ingredients WHERE restaurant_id = ? AND id = ? FOR UPDATE')
      .get(restaurantId, req.params.ingredientId);
    const reserved = await txDb.prepare(`
      SELECT COALESCE(SUM(quantity),0) AS total FROM order_inventory_reservations
      WHERE restaurant_id = ? AND ingredient_id = ? AND status = 'RESERVED'
    `).get(restaurantId, req.params.ingredientId);
    if (!current || !Number.isFinite(Number(qtyDelta)) ||
        Number(current.stock_qty) + Number(qtyDelta) < Number(reserved?.total ?? 0)) return false;
    await txDb.prepare("UPDATE ingredients SET stock_qty = stock_qty + ?, updated_at = CURRENT_TIMESTAMP::text WHERE id = ? AND restaurant_id = ?")
      .run(Number(qtyDelta), req.params.ingredientId, restaurantId);
    await txDb
      .prepare(
        'INSERT INTO inventory_transactions (id, restaurant_id, ingredient_id, type, qty_delta, note, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(`invt_${crypto.randomBytes(5).toString('hex')}`, restaurantId, req.params.ingredientId, type || 'ADJUSTMENT', Number(qtyDelta), note ?? '', req.user?.userId);
    return true;
  });
  if (!adjusted) {
    res.status(409).json({ error: 'Stock cannot be reduced below the quantity reserved for open orders' });
    return;
  }
  const ingredient = await db.prepare('SELECT * FROM ingredients WHERE id = ? AND restaurant_id = ?')
    .get(req.params.ingredientId, restaurantId);
  if (ingredient && ing.stock_qty > ing.min_threshold && ingredient.stock_qty <= ingredient.min_threshold) {
    const prefs = await db.prepare('SELECT notification_prefs_json FROM restaurant_settings WHERE restaurant_id = ?')
      .get(restaurantId);
    const settings = JSON.parse(prefs?.notification_prefs_json || '{}');
    if (settings?.inApp !== false && settings?.inventoryAlerts !== false) {
      await Promise.all(['OWNER', 'MANAGER'].map((role) => dispatchNotification({
        restaurantId, targetRole: role, type: 'INVENTORY_LOW', dedupKey: ingredient.id + ':' + ingredient.updated_at + ':' + role,
        title: ingredient.stock_qty <= 0 ? 'Ingredient out of stock' : 'Ingredient stock is low',
        message: `${ingredient.name} has ${ingredient.stock_qty} ${ingredient.unit} remaining.`,
      })));
    }
  }
  res.json({ ingredient });
});

// Offers, Customers & Reviews
router.get('/crm', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const customers = await db.prepare('SELECT * FROM customers WHERE restaurant_id = ? ORDER BY total_spent DESC').all(restaurantId);
  const coupons = await db.prepare('SELECT * FROM coupons WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 40').all(restaurantId);
  const reviews = await db.prepare('SELECT * FROM reviews WHERE restaurant_id = ? ORDER BY created_at DESC').all(restaurantId);
  res.json({ customers, coupons, reviews });
});

router.post('/coupons', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { code, title, rewardType, value, minOrderAmount, expiryDays } = req.body as Record<string, any>;
  if (!code || !title || !rewardType) {
    res.status(400).json({ error: 'code, title, and rewardType required' });
    return;
  }
  const cid = `cpn_${crypto.randomBytes(6).toString('hex')}`;
  const db = getDb();
  await db
    .prepare(
      `INSERT INTO coupons (id, restaurant_id, code, title, reward_type, value, min_order_amount, expires_at, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text, 'OFFER')`
    )
    .run(cid, restaurantId, code.toUpperCase(), title, rewardType, Number(value ?? 10), Number(minOrderAmount ?? 0), Number(expiryDays ?? 30));
  res.status(201).json({ coupon: await db.prepare('SELECT * FROM coupons WHERE id = ?').get(cid) });
});

router.post('/reviews/:reviewId/reply', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const reply = (req.body?.reply as string) || '';
  const db = getDb();
  const updated = await db
    .prepare("UPDATE reviews SET owner_reply = ?, replied_at = CURRENT_TIMESTAMP::text WHERE id = ? AND restaurant_id = ?")
    .run(reply, req.params.reviewId, restaurantId);
  if (updated.changes === 0) {
    res.status(404).json({ error: 'Review not found' });
    return;
  }
  res.json({ review: await db.prepare('SELECT * FROM reviews WHERE id = ?').get(req.params.reviewId) });
});

// Owner Game Management Dashboard APIs
router.get('/games', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const games = await db.prepare('SELECT * FROM games WHERE restaurant_id = ? ORDER BY title ASC').all(restaurantId);
  const questions = await db.prepare('SELECT * FROM game_questions WHERE restaurant_id = ? ORDER BY game_code ASC').all(restaurantId);
  const rewards = await db.prepare('SELECT * FROM rewards WHERE restaurant_id = ?').all(restaurantId);
  const spinSlices = await db.prepare('SELECT * FROM spin_wheel_slices WHERE restaurant_id = ?').all(restaurantId);
  const campaigns = await db.prepare('SELECT * FROM game_campaigns WHERE restaurant_id = ?').all(restaurantId);
  const leaderboard = await db
    .prepare(
      `SELECT player_name, game_code, MAX(score) as best_score, SUM(points_awarded) as points, COUNT(*) as plays
       FROM game_scores WHERE restaurant_id = ? GROUP BY player_name, game_code ORDER BY best_score DESC LIMIT 25`
    )
    .all(restaurantId);
  const analytics = await db
    .prepare(
      `SELECT game_code, COUNT(*) as plays, AVG(duration_secs) as avg_duration, SUM(points_awarded) as points_awarded
       FROM game_scores WHERE restaurant_id = ? GROUP BY game_code`
    )
    .all(restaurantId);

  res.json({ games, questions, rewards, spinSlices, campaigns, leaderboard, analytics });
});

router.patch('/games/:gameId', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const g = await db.prepare('SELECT * FROM games WHERE id = ? AND restaurant_id = ?').get(req.params.gameId, restaurantId) as any;
  if (!g) {
    res.status(404).json({ error: 'Game config not found' });
    return;
  }
  const b = req.body as Record<string, any>;
  await db.prepare(
    'UPDATE games SET is_enabled = ?, duration_secs = ?, daily_limit = ?, base_points = ?, difficulty = ? WHERE id = ? AND restaurant_id = ?'
  ).run(
    b.isEnabled !== undefined ? (b.isEnabled ? 1 : 0) : g.is_enabled,
    b.durationSecs !== undefined ? Number(b.durationSecs) : g.duration_secs,
    b.dailyLimit !== undefined ? Number(b.dailyLimit) : g.daily_limit,
    b.basePoints !== undefined ? Number(b.basePoints) : g.base_points,
    b.difficulty ?? g.difficulty,
    req.params.gameId,
    restaurantId
  );
  res.json({ game: await db.prepare('SELECT * FROM games WHERE id = ?').get(req.params.gameId) });
});

router.post('/games/questions', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { gameCode, category, difficulty, prompt, options, correctIndex, explanation, hint } = req.body as Record<string, any>;
  if (!gameCode || !prompt) {
    res.status(400).json({ error: 'gameCode and prompt required' });
    return;
  }
  const qid = `gq_${crypto.randomBytes(6).toString('hex')}`;
  const db = getDb();
  await db
    .prepare(
      `INSERT INTO game_questions (id, restaurant_id, game_code, category, difficulty, prompt, options_json, correct_index, explanation, hint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(qid, restaurantId, gameCode, category ?? 'General', difficulty ?? 'MEDIUM', prompt, JSON.stringify(options ?? []), Number(correctIndex ?? 0), explanation ?? '', hint ?? '');
  res.status(201).json({ question: await db.prepare('SELECT * FROM game_questions WHERE id = ?').get(qid) });
});

router.post('/games/rewards', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { title, description, rewardType, value, pointsCost, minOrderAmount, expiryDays } = req.body as Record<string, any>;
  if (!title || !rewardType) {
    res.status(400).json({ error: 'title and rewardType required' });
    return;
  }
  const rid = `rew_${crypto.randomBytes(6).toString('hex')}`;
  const db = getDb();
  await db
    .prepare(
      `INSERT INTO rewards (id, restaurant_id, title, description, reward_type, value, points_cost, min_order_amount, expiry_days)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(rid, restaurantId, title, description ?? '', rewardType, Number(value ?? 10), Number(pointsCost ?? 100), Number(minOrderAmount ?? 200), Number(expiryDays ?? 14));
  res.status(201).json({ reward: await db.prepare('SELECT * FROM rewards WHERE id = ?').get(rid) });
});

router.patch('/games/spin-slices/:sliceId', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { weight, label, isActive } = req.body as Record<string, any>;
  const db = getDb();
  const s = await db.prepare('SELECT * FROM spin_wheel_slices WHERE id = ? AND restaurant_id = ?').get(req.params.sliceId, restaurantId) as any;
  if (!s) {
    res.status(404).json({ error: 'Slice not found' });
    return;
  }
  await db.prepare('UPDATE spin_wheel_slices SET weight = ?, label = ?, is_active = ? WHERE id = ? AND restaurant_id = ?').run(
    weight !== undefined ? Number(weight) : s.weight,
    label ?? s.label,
    isActive !== undefined ? (isActive ? 1 : 0) : s.is_active,
    req.params.sliceId,
    restaurantId
  );
  res.json({ slice: await db.prepare('SELECT * FROM spin_wheel_slices WHERE id = ?').get(req.params.sliceId) });
});

router.post('/games/campaigns', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { title, description, targetGameCode, rewardText, promoCode } = req.body as Record<string, string>;
  if (!title) {
    res.status(400).json({ error: 'Campaign title required' });
    return;
  }
  const cid = `cmp_${crypto.randomBytes(6).toString('hex')}`;
  const db = getDb();
  await db
    .prepare(
      `INSERT INTO game_campaigns (id, restaurant_id, title, description, target_game_code, reward_text, promo_code, ends_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, (CURRENT_TIMESTAMP + INTERVAL '30 days')::text)`
    )
    .run(cid, restaurantId, title, description ?? '', targetGameCode ?? 'ALL', rewardText ?? '', promoCode ?? '');
  res.status(201).json({ campaign: await db.prepare('SELECT * FROM game_campaigns WHERE id = ?').get(cid) });
});

// Restaurant Settings & Subscription Management
router.put('/settings', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const b = req.body as Record<string, any>;
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId) as any;
  const existingSet = await db.prepare('SELECT * FROM restaurant_settings WHERE restaurant_id = ?').get(restaurantId) as any;

  if (b.restaurantType !== undefined && !isEligibleVegetarianRestaurantType(b.restaurantType)) {
    res.status(400).json({ error: 'RestaurantOS accepts exclusively vegetarian restaurant types only.' });
    return;
  }
  if (b.vegetarianConfirmed === false) {
    res.status(400).json({ error: 'Vegetarian-only compliance confirmation is required on RestaurantOS.' });
    return;
  }
  const nextConfirmed = b.vegetarianConfirmed === true ? 1 : existing.vegetarian_confirmed ? 1 : 0;
  if (b.onboardingCompleted && nextConfirmed !== 1) {
    res.status(400).json({ error: 'You must confirm that your restaurant serves exclusively vegetarian food before completing setup.' });
    return;
  }

  if (b.onboardingCompleted === true && (
    !String(b.name ?? existing.name ?? '').trim() ||
    !String(b.address ?? existing.address ?? '').trim() ||
    !String(b.phone ?? existing.phone ?? '').trim()
  )) {
    res.status(400).json({ error: 'Complete the restaurant name, address and contact phone before finishing setup' });
    return;
  }

  await withTransaction(async (txDb) => {
    await txDb
      .prepare(
        `UPDATE restaurants SET
           name = ?, tagline = ?, logo_url = ?, cover_image_url = ?,
           address = ?, phone = ?, email = ?, opening_hours = ?,
           currency = ?, currency_symbol = ?,
           restaurant_type = ?, food_category = ?, vegetarian_confirmed = ?,
           gst_registered = ?, gst_number = ?, tax_rate = ?, tax_inclusive = ?,
           service_charge_rate = ?, billing_prefs_json = ?,
           primary_color = ?, secondary_color = ?, theme_mode = ?,
           menu_appearance = ?, show_food_images = ?,
           upi_id = ?, razorpay_key_id = ?,
           wifi_ssid = ?, wifi_password = ?, wifi_visible = ?,
           onboarding_completed = ?, onboarding_step = ?
         WHERE id = ?`
      )
      .run(
        b.name ?? existing.name,
        b.tagline ?? existing.tagline,
        b.logoUrl !== undefined ? b.logoUrl : existing.logo_url,
        b.coverImageUrl !== undefined ? b.coverImageUrl : existing.cover_image_url,
        b.address ?? existing.address,
        b.phone ?? existing.phone,
        b.email ?? existing.email,
        b.openingHours ?? existing.opening_hours,
        b.currency ?? existing.currency,
        b.currencySymbol ?? existing.currency_symbol,
        b.restaurantType ? String(b.restaurantType).toUpperCase() : existing.restaurant_type,
        b.foodCategory ?? existing.food_category,
        nextConfirmed,
        b.gstRegistered !== undefined ? (b.gstRegistered ? 1 : 0) : existing.gst_registered,
        b.gstNumber !== undefined ? b.gstNumber : existing.gst_number,
        b.taxRate !== undefined ? Number(b.taxRate) : existing.tax_rate,
        b.taxInclusive !== undefined ? (b.taxInclusive ? 1 : 0) : existing.tax_inclusive,
        b.serviceChargeRate !== undefined ? Number(b.serviceChargeRate) : existing.service_charge_rate,
        b.billingPrefs !== undefined ? JSON.stringify(b.billingPrefs) : existing.billing_prefs_json,
        b.primaryColor ?? existing.primary_color,
        b.secondaryColor ?? existing.secondary_color,
        b.themeMode ?? existing.theme_mode,
        b.menuAppearance ?? existing.menu_appearance,
        b.showFoodImages !== undefined ? (b.showFoodImages ? 1 : 0) : existing.show_food_images,
        b.upiId !== undefined ? b.upiId : existing.upi_id,
        b.razorpayKeyId !== undefined ? b.razorpayKeyId : existing.razorpay_key_id,
        b.wifiSsid !== undefined ? b.wifiSsid : existing.wifi_ssid,
        b.wifiPassword !== undefined ? b.wifiPassword : existing.wifi_password,
        b.wifiVisible !== undefined ? (b.wifiVisible ? 1 : 0) : existing.wifi_visible,
        b.onboardingCompleted !== undefined ? (b.onboardingCompleted ? 1 : 0) : existing.onboarding_completed,
        b.onboardingStep !== undefined ? Number(b.onboardingStep) : existing.onboarding_step,
        restaurantId
      );

    if (existingSet) {
      await txDb
        .prepare(
          `UPDATE restaurant_settings SET
             enabled_languages_json = ?, payment_methods_json = ?, notification_prefs_json = ?,
             auto_accept_orders = ?, whatsapp_enabled = ?, push_enabled = ?
           WHERE restaurant_id = ?`
        )
        .run(
          b.enabledLanguages !== undefined ? JSON.stringify(b.enabledLanguages) : existingSet.enabled_languages_json,
          b.paymentMethods !== undefined ? JSON.stringify(b.paymentMethods) : existingSet.payment_methods_json,
          typeof b.receiptEmailEnabled === 'boolean'
            ? JSON.stringify({ ...JSON.parse(existingSet.notification_prefs_json || '{}'), receiptEmail: b.receiptEmailEnabled })
            : b.notificationPrefs !== undefined ? JSON.stringify(b.notificationPrefs) : existingSet.notification_prefs_json,
          b.autoAcceptOrders !== undefined ? (b.autoAcceptOrders ? 1 : 0) : existingSet.auto_accept_orders,
          b.whatsappEnabled !== undefined ? (b.whatsappEnabled ? 1 : 0) : existingSet.whatsapp_enabled,
          b.pushEnabled !== undefined ? (b.pushEnabled ? 1 : 0) : existingSet.push_enabled,
          restaurantId
        );
    }
    if (b.onboardingCompleted === true && !existing.onboarding_completed && req.user?.role === 'OWNER') {
      await enqueueSecurityEmail({
        dedupKey: 'onboarding:' + restaurantId,
        category: 'onboarding',
        restaurantId,
        to: req.user.email,
        subject: 'Your EasyDine setup is complete',
        text: `${b.name ?? existing.name} has completed setup. Open your dashboard to manage menus, table QR codes, staff, orders, and billing.`,
        actionUrl: new URL('/dashboard', getSecurityConfig().appUrl).toString(),
      }, txDb);
    }
  });

  await recordAuditLog({
    restaurantId,
    userId: req.user?.userId,
    actorEmail: req.user?.email,
    action: 'UPDATE_SETTINGS',
    resource: 'RESTAURANT',
    resourceId: restaurantId,
  });

  res.json({
    restaurant: await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId),
    settings: await db.prepare('SELECT * FROM restaurant_settings WHERE restaurant_id = ?').get(restaurantId),
  });
});

router.get('/subscription', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const plans = await db.prepare('SELECT * FROM plans WHERE is_active = 1 ORDER BY monthly_price ASC').all();
  const restaurant = await db.prepare('SELECT subscription_plan_id, subscription_status, billing_cycle, subscription_ends_at FROM restaurants WHERE id = ?').get(restaurantId);
  const history = await db.prepare('SELECT s.*, p.name as plan_name FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.restaurant_id = ? ORDER BY s.created_at DESC').all(restaurantId);
  res.json({ plans, restaurant, history });
});

router.post('/subscription/change', ownerOnly, async (req: AuthedRequest, res) => {
  if (process.env.SUBSCRIPTION_PAYMENT_ENABLED !== 'true') {
    res.status(503).json({ error: 'SaaS subscription checkout is inactive pending Task 5 review' });
    return;
  }
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({
    planId: z.string().min(1),
    billingCycle: z.enum(['MONTHLY', 'ANNUAL']).default('MONTHLY'),
    razorpayOrderId: z.string().optional(),
    razorpayPaymentId: z.string().optional(),
    razorpaySignature: z.string().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid subscription payment request' });
    return;
  }
  const { planId, billingCycle, razorpayOrderId, razorpayPaymentId, razorpaySignature } = parsed.data;
  const db = getDb();
  const plan = await db.prepare('SELECT * FROM plans WHERE id = ?').get(planId) as { id: string; monthly_price: number; annual_price: number } | undefined;
  if (!plan) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  const cycle = billingCycle === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
  const amount = cycle === 'ANNUAL' ? plan.annual_price : plan.monthly_price;
  const days = cycle === 'ANNUAL' ? 365 : 30;

  if (!razorpayOrderId && !razorpayPaymentId && !razorpaySignature) {
    if (process.env.PAYMENT_MODE !== 'test') {
      res.status(503).json({ error: 'Subscription payments require Razorpay Test Mode' });
      return;
    }
    let order;
    try {
      order = await createRazorpayOrder({
        amountPaise: Math.round(amount * 100),
        receipt: `SUB-${restaurantId}-${Date.now()}`.slice(0, 40),
        notes: { restaurantId, planId, billingCycle: cycle },
      });
    } catch {
      res.status(502).json({ error: 'Unable to initialize subscription checkout' });
      return;
    }
    await db.prepare(
      `INSERT INTO subscriptions
       (id, restaurant_id, plan_id, billing_cycle, status, amount, expires_at, razorpay_order_id, payment_status)
       VALUES (?, ?, ?, ?, 'PENDING_PAYMENT', ?, (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text, ?, 'PENDING')`
    ).run(
      `sub_${crypto.randomBytes(6).toString('hex')}`,
      restaurantId,
      planId,
      cycle,
      amount,
      days,
      order.id
    );
    res.json({
      checkoutRequired: true,
      keyId: process.env.RAZORPAY_KEY_ID,
      razorpayOrderId: order.id,
      amount: order.amount,
      currency: 'INR',
      planId,
      billingCycle: cycle,
    });
    return;
  }
  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    res.status(400).json({ error: 'Complete Razorpay subscription payment fields are required' });
    return;
  }
  if (!verifyRazorpayCheckoutSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature)) {
    res.status(400).json({ error: 'Razorpay payment signature verification failed' });
    return;
  }
  const pendingSubscription = await db.prepare(
    "SELECT * FROM subscriptions WHERE restaurant_id = ? AND razorpay_order_id = ? AND status = 'PENDING_PAYMENT'"
  ).get(restaurantId, razorpayOrderId) as { id: string; plan_id: string; billing_cycle: string; amount: number } | undefined;
  if (!pendingSubscription) {
    res.status(409).json({ error: 'Subscription payment is already verified or not found' });
    return;
  }

  await withTransaction(async (txDb) => {
    await txDb
      .prepare(
        `UPDATE restaurants SET subscription_plan_id = ?, subscription_status = 'ACTIVE', billing_cycle = ?, subscription_ends_at = (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text WHERE id = ?`
      )
      .run(plan.id, cycle, days, restaurantId);
    await txDb
      .prepare(
        `UPDATE subscriptions
         SET status = 'ACTIVE', payment_status = 'PAID',
             razorpay_payment_id = ?, razorpay_signature = ?,
             expires_at = (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text
         WHERE id = ?`
      )
      .run(razorpayPaymentId, razorpaySignature, days, pendingSubscription.id);
  });

  res.json({ updated: true, planId: plan.id, billingCycle: cycle });
});

router.get('/reports/csv', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const rows = await getDb()
    .prepare(
      `SELECT o.order_number, t.table_number, o.status, o.subtotal, o.tax_amount, o.discount_amount, o.total_amount, o.created_at
       FROM orders o JOIN tables t ON t.id = o.table_id
       WHERE o.restaurant_id = ? ORDER BY o.created_at DESC LIMIT 200`
    )
    .all(restaurantId) as Array<Record<string, unknown>>;

  const headers = ['Order Number', 'Table', 'Status', 'Subtotal', 'Tax', 'Discount', 'Total', 'Created At'];
  const csvLines = [
    headers.join(','),
    ...rows.map((r) =>
      [r.order_number, r.table_number, r.status, r.subtotal, r.tax_amount, r.discount_amount, r.total_amount, r.created_at]
        .map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`)
        .join(',')
    ),
  ];

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="restaurantos-orders-report.csv"');
  res.send(csvLines.join('\n'));
});

export default router;

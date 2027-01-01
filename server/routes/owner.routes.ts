import { publishMenuChange, publishTableChange } from '../services/socket.ts';
import { closeTableSessions, hasUnresolvedTableWork, lockTableSession } from '../services/table-operations.ts';
import crypto from 'crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { exportTableQrs, makeTableQr, tableQrUrl } from '../services/table-qr.ts';
import { getDb, withTransaction } from '../db/database.ts';
import { getSecurityConfig } from '../config/security.ts';
import {
  generateTablePin,
  isEligibleVegetarianRestaurantType,
  isSupportedRestaurantType,
  isVegetarianOnlyRestaurant,
  normalizeVegetarianTags,
} from '../lib/vegetarian.ts';
import { authenticate, recordAuditLog, recordSecurityEvent, requireRole, resolveTenantRestaurantId, type AuthedRequest } from '../middleware/auth.ts';
import { dispatchNotification } from '../services/notification.ts';
import { enqueueSecurityEmail } from '../services/email.ts';
import { hashPassword, isAcceptablePasswordLength } from '../services/password.ts';
import { hashTablePin, randomToken, sha256 } from '../lib/secure-tokens.ts';
import { z } from 'zod';
import multer from 'multer';
import sharp from 'sharp';
import rateLimit from 'express-rate-limit';
import { deleteImage, getDeliveryUrl, resolveImageAssetTarget, uploadImage, type ImageKind } from '../services/cloudinary.ts';
import {
  applyVerifiedSubscriptionTransaction,
  buildPlanChangeQuote,
  createSubscriptionOrder,
  getSubscriptionOverview,
  requireActiveSubscription,
  verifyRazorpaySignature,
} from '../services/subscription-lifecycle.ts';
import {
  cancelOwnerSubscriptionRequest,
  submitSubscriptionRequest,
} from '../services/subscription-requests.ts';
import { getRestaurantEntitlement } from '../services/subscription-lifecycle.ts';
import { lockPlanCapacity, requirePlanFeature } from '../services/plan-entitlements.ts';
import { idempotentAction, IdempotencyConflict } from '../services/action-idempotency.ts';
import {
  createDistributedRateLimitStore,
  publicMenuCache,
  publicMenuCacheKey,
} from '../services/redis.ts';

const router = Router();
function isPersistentImageUrl(value: unknown): boolean {
  if (value === '' || value === null || value === undefined) return true;
  if (typeof value !== 'string') return false;
  if (value.startsWith('/') && !value.startsWith('//')) return true;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
  } catch { return false; }
}
router.use(authenticate, requireRole('OWNER', 'MANAGER', 'SUPER_ADMIN'));
router.use('/inventory', requirePlanFeature('inventory_enabled'));
router.use('/ingredients', requirePlanFeature('inventory_enabled'));
router.use('/games', requirePlanFeature('games_enabled'));
router.use('/reports', requirePlanFeature('analytics_enabled'));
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
        void publicMenuCache.invalidate(publicMenuCacheKey(restaurantId))
          .then(() => publishMenuChange(restaurantId))
          .catch(() => publishMenuChange(restaurantId));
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
  const imageBytes = req.file.buffer.length;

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

    const { ownerType, ownerId } = resolveImageAssetTarget(
      kind,
      restaurantId,
      req.user?.userId,
      req.body.ownerId
    );
    if (kind === 'menu') {
      const item = await db.prepare('SELECT id FROM menu_items WHERE id = ? AND restaurant_id = ?').get(ownerId, restaurantId);
      if (!item) {
        res.status(404).json({ error: 'Menu item not found' });
        return;
      }
    } else if (kind === 'category') {
      const category = await db.prepare('SELECT id FROM categories WHERE id = ? AND restaurant_id = ?').get(ownerId, restaurantId);
      if (!category) {
        res.status(404).json({ error: 'Category not found' });
        return;
      }
    }

    let previous = await db.prepare(
      'SELECT * FROM image_assets WHERE restaurant_id = ? AND owner_type = ? AND owner_id = ?'
    ).get(restaurantId, ownerType, ownerId) as Record<string, any> | undefined;
    // Preserve cleanup for rows created before logo/cover/branding used distinct owner_type values,
    // without touching a sibling slot's asset.
    if (!previous && (kind === 'logo' || kind === 'cover' || kind === 'branding')) {
      previous = await db.prepare(
        "SELECT * FROM image_assets WHERE restaurant_id = ? AND owner_type = 'RESTAURANT' AND owner_id = ? AND public_id LIKE ?"
      ).get(restaurantId, restaurantId, `%/${kind}/%`) as Record<string, any> | undefined;
    }

    const uploaded = await uploadImage({
      restaurantId,
      kind,
      buffer: req.file.buffer,
    });
    const publicId = String(uploaded.public_id || '');
    const secureUrl = getDeliveryUrl(String(uploaded.secure_url || uploaded.url || ''), kind);

    try {
      await withTransaction(async tx => {
      if (kind === 'logo') {
        await tx.prepare('UPDATE restaurants SET logo_url = ? WHERE id = ?').run(secureUrl, restaurantId);
      } else if (kind === 'cover') {
        await tx.prepare('UPDATE restaurants SET cover_image_url = ? WHERE id = ?').run(secureUrl, restaurantId);
      } else if (kind === 'menu') {
        await tx.prepare('UPDATE menu_items SET image_url = ? WHERE id = ? AND restaurant_id = ?').run(secureUrl, ownerId, restaurantId);
      } else if (kind === 'category') {
        await tx.prepare('UPDATE categories SET image_url = ? WHERE id = ? AND restaurant_id = ?').run(secureUrl, ownerId, restaurantId);
      }

      await tx.prepare(`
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
        uploaded.bytes ?? imageBytes
      );
      });
    } catch (databaseError) {
      await deleteImage(publicId).catch(() => undefined);
      throw databaseError;
    }

    if (previous?.public_id && previous.public_id !== publicId) {
      if (previous.owner_type === 'RESTAURANT') {
        await db.prepare('DELETE FROM image_assets WHERE id = ?').run(previous.id).catch(() => undefined);
      }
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
  if (!['logo', 'cover', 'menu', 'category', 'branding', 'profile'].includes(kind)) {
    res.status(400).json({ error: 'Unsupported image type' });
    return;
  }
  const { ownerType, ownerId } = resolveImageAssetTarget(
    kind,
    restaurantId,
    req.user?.userId,
    req.params.ownerId
  );
  const db = getDb();
  let asset = await db.prepare(
    'SELECT * FROM image_assets WHERE restaurant_id = ? AND owner_type = ? AND owner_id = ?'
  ).get(restaurantId, ownerType, ownerId) as Record<string, any> | undefined;
  let effectiveOwnerType = ownerType;
  if (!asset && (kind === 'logo' || kind === 'cover' || kind === 'branding')) {
    asset = await db.prepare(
      "SELECT * FROM image_assets WHERE restaurant_id = ? AND owner_type = 'RESTAURANT' AND owner_id = ? AND public_id LIKE ?"
    ).get(restaurantId, restaurantId, `%/${kind}/%`) as Record<string, any> | undefined;
    if (asset) effectiveOwnerType = 'RESTAURANT';
  }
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
    .run(restaurantId, effectiveOwnerType, ownerId);
  await deleteImage(String(asset.public_id)).catch(() => undefined);
  res.json({ removed: true });
});

const visibleNotifications = `
  n.restaurant_id = ? AND (
    n.target_user_id = ? OR (n.target_user_id IS NULL AND n.target_role IN ('ALL', ?))
  )
`;

async function getNotificationPage(restaurantId: string, userId: string, role: string, offset = 0, db = getDb()) {
  const row = await db.prepare(`
    WITH page AS (
      SELECT n.id, n.type, n.title, n.message, n.created_at, r.read_at
      FROM notifications n LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.user_id = ?
      WHERE ${visibleNotifications}
      ORDER BY n.created_at DESC, n.id DESC LIMIT 21 OFFSET ?
    ), unread AS (
      SELECT COUNT(*) AS total FROM notifications n
      WHERE ${visibleNotifications}
        AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id AND r.user_id = ?)
    )
    SELECT COALESCE((SELECT json_agg(to_jsonb(page) ORDER BY page.created_at DESC, page.id DESC) FROM page), '[]'::json) AS notifications,
      (SELECT total FROM unread) AS unread_count
  `).get(userId, restaurantId, userId, role, offset, restaurantId, userId, role, userId) as
    { notifications: Array<Record<string, unknown>>; unread_count: number | string };
  const notifications = row?.notifications ?? [];
  return { notifications: notifications.slice(0, 20), unreadCount: Number(row?.unread_count ?? 0), hasMore: notifications.length > 20 };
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
  return db.prepare(`
    SELECT o.*, t.table_number, COALESCE(items.rows, '[]'::json) AS items
    FROM orders o
    JOIN tables t ON t.id = o.table_id
    LEFT JOIN LATERAL (
      SELECT json_agg(to_jsonb(i)) AS rows
      FROM order_items i
      WHERE i.order_id = o.id
    ) items ON TRUE
    WHERE o.restaurant_id = ?
    ORDER BY o.created_at DESC
    LIMIT ?
  `).all(restaurantId, limit) as Promise<Array<Record<string, any> & { id: string }>>;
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

async function loadPaymentData(db: ReturnType<typeof getDb>, restaurantId: string) {
  return db.prepare(`
    SELECT
      COALESCE((
        SELECT json_agg(to_jsonb(breakdown)) FROM (
          SELECT method, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
          FROM payments WHERE restaurant_id = ? AND status = 'PAID'
          GROUP BY method
        ) breakdown
      ), '[]'::json) AS payment_breakdown,
      COALESCE((
        SELECT json_agg(to_jsonb(recent) ORDER BY recent.created_at DESC) FROM (
          SELECT p.*, b.bill_number, t.table_number
          FROM payments p
          JOIN bills b ON b.id = p.bill_id
          JOIN tables t ON t.id = b.table_id
          WHERE p.restaurant_id = ?
          ORDER BY p.created_at DESC LIMIT 30
        ) recent
      ), '[]'::json) AS recent_payments
  `).get(restaurantId, restaurantId) as Promise<{
    payment_breakdown: Array<Record<string, unknown>>;
    recent_payments: Array<Record<string, unknown>>;
  }>;
}

async function loadOverviewOperationalData(db: ReturnType<typeof getDb>, restaurantId: string, summary: boolean) {
  const limit = summary ? 10 : 30;
  return db.prepare(`
    SELECT
      COALESCE((
        SELECT json_agg(to_jsonb(active) ORDER BY active.created_at DESC) FROM (
          SELECT o.*, t.table_number,
            COALESCE(items.rows, '[]'::json) AS items
          FROM orders o
          JOIN tables t ON t.id = o.table_id
          LEFT JOIN LATERAL (
            SELECT json_agg(to_jsonb(i)) AS rows
            FROM order_items i WHERE i.order_id = o.id
          ) items ON TRUE
          WHERE o.restaurant_id = ?
          ORDER BY o.created_at DESC LIMIT ?
        ) active
      ), '[]'::json) AS active_orders,
      COALESCE((
        SELECT json_agg(to_jsonb(best) ORDER BY best.qty_sold DESC) FROM (
          SELECT oi.item_name, SUM(oi.quantity) AS qty_sold, SUM(oi.total_price) AS revenue
          FROM order_items oi JOIN orders o ON o.id = oi.order_id
          WHERE oi.restaurant_id = ? AND o.status NOT IN ('REJECTED','CANCELLED')
          GROUP BY oi.item_name ORDER BY qty_sold DESC LIMIT 6
        ) best
      ), '[]'::json) AS bestselling,
      ${summary ? "NULL::json AS low_stock" : `COALESCE((
        SELECT json_agg(to_jsonb(stock)) FROM (
          SELECT * FROM ingredients WHERE restaurant_id = ? AND stock_qty <= min_threshold
        ) stock
      ), '[]'::json) AS low_stock`},
      ${summary ? 'NULL::json AS peak_hours' : `COALESCE((
        SELECT json_agg(to_jsonb(hours) ORDER BY hours.hour ASC) FROM (
          SELECT to_char(created_at::timestamp, 'HH24:00') AS hour,
            COUNT(*) AS orders, COALESCE(SUM(total_amount),0) AS revenue
          FROM orders WHERE restaurant_id = ?
          GROUP BY to_char(created_at::timestamp, 'HH24:00')
          ORDER BY hour ASC
        ) hours
      ), '[]'::json) AS peak_hours`},
      ${summary
        ? '(SELECT COUNT(*) FROM ingredients WHERE restaurant_id = ? AND stock_qty <= min_threshold)'
        : 'NULL::bigint'} AS low_stock_count
  `).get(...(
    summary
      ? [restaurantId, limit, restaurantId, restaurantId]
      : [restaurantId, limit, restaurantId, restaurantId, restaurantId]
  )) as Promise<{
    active_orders: Array<Record<string, unknown>>;
    bestselling: Array<Record<string, unknown>>;
    low_stock: Array<Record<string, unknown>> | null;
    peak_hours: Array<Record<string, unknown>> | null;
    low_stock_count: number | string;
  }>;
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
    const payments = await loadPaymentData(db, restaurantId);
    res.json({ paymentBreakdown: payments.payment_breakdown, recentPayments: payments.recent_payments });
    return;
  }
  if (view === 'manager') {
    const [restaurant, kpis, activeOrders, paymentBreakdown, ent] = await Promise.all([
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
      getRestaurantEntitlement(restaurantId),
    ]);
    res.json({
      restaurant,
      kpis,
      activeOrders,
      paymentBreakdown,
      entitlement: ent
        ? {
            isOperational: ent.isOperational,
            gamesEnabled: ent.gamesEnabled,
            analyticsEnabled: ent.analyticsEnabled,
            inventoryEnabled: ent.inventoryEnabled,
          }
        : undefined,
    });
    return;
  }
  const summary = view === 'summary';
  const overview = await withTransaction(async (db) => {
  const base = await db.prepare(`
    SELECT to_jsonb(r) AS restaurant,
      CASE WHEN ? THEN jsonb_build_object('notification_prefs_json', s.notification_prefs_json)
        ELSE to_jsonb(s) END AS settings,
      to_jsonb(p) AS plan
    FROM restaurants r
    LEFT JOIN restaurant_settings s ON s.restaurant_id = r.id
    LEFT JOIN plans p ON p.id = r.subscription_plan_id
    WHERE r.id = ?
  `).get(summary, restaurantId) as {
    restaurant: Record<string, unknown>;
    settings: Record<string, any> | null;
    plan: Record<string, unknown> | null;
  } | undefined;
  const stats = await db.prepare(`
    WITH collected AS (
      SELECT p.amount, p.refund_amount,
        COALESCE(p.verified_at, p.created_at::timestamptz) AT TIME ZONE r.operational_timezone AS collected_at,
        p.refunded_at::timestamptz AT TIME ZONE r.operational_timezone AS refunded_at,
        CURRENT_TIMESTAMP AT TIME ZONE r.operational_timezone AS local_now
      FROM payments p JOIN restaurants r ON r.id = p.restaurant_id
      WHERE p.restaurant_id = ? AND p.status IN ('PAID','PARTIALLY_REFUND_PROCESSED','REFUND_PROCESSED')
    ), revenue_stats AS (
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
  ), order_stats AS (
    SELECT
        COUNT(*) as total_orders,
        COALESCE(AVG(total_amount), 0) as avg_order_value,
        COALESCE(AVG(CASE WHEN ready_at IS NOT NULL AND created_at IS NOT NULL THEN EXTRACT(EPOCH FROM (ready_at::timestamp - created_at::timestamp)) / 60.0 ELSE NULL END), 16) as avg_prep_mins
      FROM orders WHERE restaurant_id = ? AND status NOT IN ('REJECTED','CANCELLED')
  ), table_stats AS (
    SELECT COUNT(*) as total_tables,
              SUM(CASE WHEN status != 'AVAILABLE' THEN 1 ELSE 0 END) as occupied_tables
      FROM tables WHERE restaurant_id = ?
  ), game_metrics AS (
    SELECT COUNT(*) as total_plays,
              COUNT(DISTINCT loyalty_account_id) as unique_players,
              COALESCE(SUM(points_awarded), 0) as total_points_awarded
      FROM game_scores WHERE restaurant_id = ?
  )
  SELECT revenue_stats.*, order_stats.*, table_stats.*, game_metrics.*
  FROM revenue_stats CROSS JOIN order_stats CROSS JOIN table_stats CROSS JOIN game_metrics
  `).get(restaurantId, restaurantId, restaurantId, restaurantId);

  const couponsRedeemed = summary ? undefined : await db
    .prepare('SELECT COUNT(*) as cnt FROM coupon_redemptions WHERE restaurant_id = ?')
    .get(restaurantId) as { cnt: number };

  const notificationPage = await getNotificationPage(restaurantId, req.user!.userId, req.user!.role, 0, db);

  const [operational, payments] = await Promise.all([
    loadOverviewOperationalData(db, restaurantId, summary),
    summary ? undefined : loadPaymentData(db, restaurantId),
  ]);
  const gameMetrics = stats ? {
    total_plays: stats.total_plays,
    unique_players: stats.unique_players,
    total_points_awarded: stats.total_points_awarded,
  } : undefined;

  return {
    restaurant: base?.restaurant,
    settings: summary ? undefined : base?.settings,
    receiptEmailEnabled: JSON.parse(base?.settings?.notification_prefs_json || '{}')?.receiptEmail !== false,
    plan: base?.plan ?? undefined,
    kpis: {
      ...stats,
      total_plays: undefined,
      unique_players: undefined,
      total_points_awarded: undefined,
      gameMetrics,
      lowStockCount: summary
        ? Number(operational?.low_stock_count ?? 0)
        : operational?.low_stock?.length ?? 0,
      couponsRedeemed: couponsRedeemed?.cnt,
    },
    activeOrders: operational?.active_orders,
    paymentBreakdown: payments?.payment_breakdown,
    recentPayments: payments?.recent_payments,
    lowStock: summary ? undefined : operational?.low_stock,
    ...notificationPage,
    bestselling: operational?.bestselling,
    peakHours: summary ? undefined : operational?.peak_hours,
  };
  });
  res.json(overview);
});

// Categories & Menu Management
router.get('/menu', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const [categories, stations, itemRows] = await Promise.all([
    db.prepare('SELECT * FROM categories WHERE restaurant_id = ? ORDER BY sort_order ASC').all(restaurantId),
    db.prepare('SELECT * FROM kitchen_stations WHERE restaurant_id = ? ORDER BY sort_order ASC').all(restaurantId),
    db
    .prepare(
      `SELECT m.*, c.name as category_name, ks.name as station_name
       FROM menu_items m
       LEFT JOIN categories c ON c.id = m.category_id
       LEFT JOIN kitchen_stations ks ON ks.id = m.kitchen_station_id
       WHERE m.restaurant_id = ? ORDER BY c.sort_order ASC, m.name ASC`
    )
    .all(restaurantId),
  ]);
  const items = itemRows.map((m: any) => ({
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

router.post('/categories', requireActiveSubscription, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { name, description, sortOrder, dietaryType } = req.body as {
    name?: string;
    description?: string;
    sortOrder?: number;
    dietaryType?: string;
  };
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 160) {
    res.status(400).json({ error: 'Category name required' });
    return;
  }
  const db = getDb();
  const restaurant = await db.prepare('SELECT restaurant_type, vegetarian_confirmed FROM restaurants WHERE id = ?').get(restaurantId);
  const requestedCategoryType = String(dietaryType ?? 'VEGETARIAN').toUpperCase();
  const normalizedTags = requestedCategoryType === 'NON_VEG' || requestedCategoryType === 'BOTH'
    ? [requestedCategoryType]
    : normalizeVegetarianTags({ dietaryType: requestedCategoryType });
  if (!normalizedTags || (requestedCategoryType !== 'VEGETARIAN' &&
      isVegetarianOnlyRestaurant(restaurant?.restaurant_type, restaurant?.vegetarian_confirmed) &&
      (requestedCategoryType === 'NON_VEG' || requestedCategoryType === 'BOTH'))) {
    res.status(400).json({ error: 'This restaurant dietary configuration does not allow that category.' });
    return;
  }
  const category = await withTransaction(tx => idempotentAction(tx, {
    restaurantId, userId: req.user!.userId, operation: 'category.create',
    key: req.get('Idempotency-Key'), payload: req.body,
  }, async () => {
    await tx.prepare('SELECT pg_advisory_xact_lock(hashtext(?))').get('category-name:' + restaurantId + ':' + name.trim().toLowerCase());
    const duplicate = await tx.prepare('SELECT id FROM categories WHERE restaurant_id = ? AND lower(trim(name)) = lower(trim(?)) LIMIT 1').get(restaurantId, name);
    if (duplicate) return null;
    const maxRow = await tx.prepare('SELECT COALESCE(MAX(sort_order), 0) as max_ord FROM categories WHERE restaurant_id = ?').get(restaurantId) as { max_ord: number };
    return tx.prepare('INSERT INTO categories (id, restaurant_id, name, description, sort_order, dietary_type, is_active) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *').get(
      `cat_${crypto.randomBytes(6).toString('hex')}`, restaurantId, name.trim(), description ?? '',
      sortOrder ?? maxRow.max_ord + 1, normalizedTags[0], req.body.isActive === false ? 0 : 1
    );
  }));
  if (!category) {
    res.status(409).json({ error: 'A category with this name already exists.' });
    return;
  }
  res.status(201).json({ category });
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
  if (b.clearLegacyImage === true && await db.prepare(`
    SELECT id FROM image_assets WHERE restaurant_id = ? AND owner_type = 'CATEGORY' AND owner_id = ?
  `).get(restaurantId, req.params.categoryId)) {
    res.status(409).json({ error: 'Remove the managed image using the image removal action.' });
    return;
  }
  let nextCategoryDietary = existing.dietary_type || 'VEGETARIAN';
  if (b.dietaryType !== undefined) {
    const requestedType = String(b.dietaryType).toUpperCase();
    const normalized = requestedType === 'NON_VEG' || requestedType === 'BOTH'
      ? [requestedType]
      : normalizeVegetarianTags({ dietaryType: requestedType });
    const restaurant = await db.prepare('SELECT restaurant_type, vegetarian_confirmed FROM restaurants WHERE id = ?').get(restaurantId);
    if (!normalized || (isVegetarianOnlyRestaurant(restaurant?.restaurant_type, restaurant?.vegetarian_confirmed) &&
        (requestedType === 'NON_VEG' || requestedType === 'BOTH'))) {
      res.status(400).json({ error: 'This restaurant dietary configuration does not allow that category.' });
      return;
    }
    nextCategoryDietary = requestedType === 'NON_VEG' || requestedType === 'BOTH' ? requestedType : normalized[0];
  }
  const category = await db.prepare('UPDATE categories SET name = ?, description = ?, sort_order = ?, is_active = ?, dietary_type = ?, image_url = ? WHERE id = ? AND restaurant_id = ? RETURNING *').get(
    b.name ?? existing.name,
    b.description ?? existing.description,
    b.sortOrder !== undefined ? Number(b.sortOrder) : existing.sort_order,
    b.isActive !== undefined ? (b.isActive ? 1 : 0) : existing.is_active,
    nextCategoryDietary,
    b.clearLegacyImage === true ? '' : existing.image_url,
    req.params.categoryId,
    restaurantId
  );
  res.json({ category });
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
    await txDb.prepare(`
      UPDATE categories c SET sort_order = changes.sort_order
      FROM jsonb_to_recordset(?::jsonb) AS changes(id text, sort_order bigint)
      WHERE c.id = changes.id AND c.restaurant_id = ?
    `).run(JSON.stringify(categoryIds.map((id, index) => ({ id, sort_order: index + 1 }))), restaurantId);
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
  const deleted = await db.prepare(`
    DELETE FROM categories c
    WHERE c.id = ? AND c.restaurant_id = ?
      AND NOT EXISTS (SELECT 1 FROM menu_items mi JOIN order_items oi ON oi.menu_item_id = mi.id
        WHERE mi.category_id = c.id AND mi.restaurant_id = c.restaurant_id AND oi.restaurant_id = c.restaurant_id)
    RETURNING c.id
  `).get(req.params.categoryId, restaurantId);
  if (!deleted && await db.prepare(`
    SELECT 1 FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id
    WHERE mi.category_id = ? AND mi.restaurant_id = ? AND oi.restaurant_id = ? LIMIT 1
  `).get(req.params.categoryId, restaurantId, restaurantId)) {
    res.status(409).json({ error: 'Cannot delete a category whose items have historical orders. Disable or move the items instead.' });
    return;
  }
  res.json({ deleted: true });
});

router.post('/menu-items', requireActiveSubscription, async (req: AuthedRequest, res) => {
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
  if (!isPersistentImageUrl(imageUrl)) {
    res.status(400).json({ error: 'Use a permanent image URL or upload an image.' });
    return;
  }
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

  const vegetarianItem = isVeg !== false && isVeg !== 0;
  const category = await getDb().prepare(`
    SELECT c.id, c.dietary_type, r.restaurant_type, r.vegetarian_confirmed
    FROM categories c JOIN restaurants r ON r.id = c.restaurant_id
    WHERE c.id = ? AND c.restaurant_id = ?
  `).get(categoryId, restaurantId);
  if (!category) {
    res.status(400).json({ error: 'Category not found for this restaurant' });
    return;
  }
  if (!vegetarianItem && isVegetarianOnlyRestaurant(category.restaurant_type, category.vegetarian_confirmed)) {
    res.status(400).json({ error: 'This vegetarian restaurant does not permit non-vegetarian menu items.' });
    return;
  }

  const normalizedTags = vegetarianItem
    ? normalizeVegetarianTags({ dietaryTags, dietaryType })
    : (dietaryType && String(dietaryType).toUpperCase() !== 'NON_VEG') ||
        (Array.isArray(dietaryTags) && dietaryTags.some((tag: unknown) => String(tag).toUpperCase() !== 'NON_VEG'))
      ? null
      : ['NON_VEG'];
  if (!normalizedTags) {
    res.status(400).json({
      error: 'Invalid dietary classification. Only Vegetarian, Jain, Vegan, Swaminarayan, and No Onion No Garlic items are allowed.',
    });
    return;
  }
  const normalizedDietary = normalizedTags.includes('VEGAN') && normalizedTags.length === 1 ? 'VEGAN' : normalizedTags[0];

  const db = getDb();
  if (kitchenStationId) {
    const station = await db.prepare('SELECT id FROM kitchen_stations WHERE id = ? AND restaurant_id = ?').get(kitchenStationId, restaurantId);
    if (!station) {
      res.status(400).json({ error: 'Kitchen station not found for this restaurant' });
      return;
    }
  }
  const mid = `item_${crypto.randomBytes(6).toString('hex')}`;
  const created = await withTransaction(txDb => idempotentAction(txDb, {
    restaurantId, userId: req.user!.userId, operation: 'menu-item.create',
    key: req.get('Idempotency-Key'), payload: req.body,
  }, async () => {
    const plan = await lockPlanCapacity(txDb, restaurantId, 'menuItems');
    if (!plan.configured) return { kind: 'plan' as const };
    if (!plan.available) return { kind: 'limit' as const };
    const saved = await txDb.prepare(
      `INSERT INTO menu_items (
         id, restaurant_id, category_id, kitchen_station_id, name, description, price, discount_percent,
         image_url, is_veg, dietary_type, dietary_tags_json, is_available, prep_time_mins, spice_level, allergens,
         is_bestseller, is_todays_special, variants_json, addons_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING *`
    ).get(
      mid,
      restaurantId,
      categoryId,
      kitchenStationId ?? null,
      name,
      description ?? '',
      numPrice,
      numDiscount,
      imageUrl ?? '',
      vegetarianItem ? 1 : 0,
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
    return { kind: 'created' as const, saved };
  }, result => result.kind === 'created'));
  if (created.kind === 'plan') {
    res.status(409).json({ error: 'Your restaurant subscription plan is not configured. Contact SoftDine Support before adding menu items.' });
    return;
  }
  if (created.kind === 'limit') {
    res.status(403).json({
      error: 'Menu item limit reached for your current subscription plan. Upgrade your plan to add more menu items.',
      code: 'PLAN_LIMIT_REACHED',
      limitType: 'menuItems',
    });
    return;
  }

  res.status(201).json({ item: { ...created.saved, dietaryTags: normalizedTags } });
});

router.patch('/menu-items/:itemId', requireActiveSubscription, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const existing = await db.prepare(`
    SELECT m.*, r.restaurant_type, r.vegetarian_confirmed
    FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id
    WHERE m.id = ? AND m.restaurant_id = ?
  `).get(req.params.itemId, restaurantId) as
    | Record<string, any>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Menu item not found' });
    return;
  }

  const b = req.body as Record<string, any>;
  if (!isPersistentImageUrl(b.imageUrl)) {
    res.status(400).json({ error: 'Use a permanent image URL or upload an image.' });
    return;
  }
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
  const vegetarianItem = b.isVeg === undefined ? existing.is_veg === 1 : b.isVeg !== false && b.isVeg !== 0;
  if (!vegetarianItem && isVegetarianOnlyRestaurant(existing.restaurant_type, existing.vegetarian_confirmed)) {
    res.status(400).json({ error: 'This vegetarian restaurant does not permit non-vegetarian menu items.' });
    return;
  }

  const nextTags = vegetarianItem
    ? b.dietaryTags !== undefined || b.dietaryType !== undefined
      ? normalizeVegetarianTags({ dietaryTags: b.dietaryTags, dietaryType: b.dietaryType })
      : normalizeVegetarianTags({
          dietaryTags: existing.dietary_tags_json ? JSON.parse(existing.dietary_tags_json) : undefined,
          dietaryType: existing.is_veg === 1 ? existing.dietary_type : 'VEGETARIAN',
        })
    : b.dietaryType && String(b.dietaryType).toUpperCase() !== 'NON_VEG' ||
        (Array.isArray(b.dietaryTags) && b.dietaryTags.some((tag: unknown) => String(tag).toUpperCase() !== 'NON_VEG'))
      ? null
      : ['NON_VEG'];
  if (!nextTags) {
    res.status(400).json({
      error: 'Invalid dietary classification. Only Vegetarian, Jain, Vegan, Swaminarayan, and No Onion No Garlic items are allowed.',
    });
    return;
  }
  const nextDietary = nextTags.includes('VEGAN') && nextTags.length === 1 ? 'VEGAN' : nextTags[0];

  const updated = await db.prepare(
    `UPDATE menu_items SET
       category_id = ?, name = ?, description = ?, price = ?, discount_percent = ?, image_url = ?,
       is_veg = ?, dietary_type = ?, dietary_tags_json = ?, is_available = ?, is_bestseller = ?, is_todays_special = ?,
       spice_level = ?, prep_time_mins = ?, variants_json = ?, addons_json = ?
     WHERE id = ? AND restaurant_id = ?
     RETURNING *`
  ).get(
    b.categoryId ?? existing.category_id,
    b.name ?? existing.name,
    b.description ?? existing.description,
    b.price !== undefined ? Number(b.price) : existing.price,
    b.discountPercent !== undefined ? Number(b.discountPercent) : existing.discount_percent,
    b.imageUrl !== undefined ? b.imageUrl : existing.image_url,
    vegetarianItem ? 1 : 0,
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

  res.json({ item: { ...updated, dietaryTags: nextTags } });
});

router.delete('/menu-items/:itemId', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const deleted = await db.prepare(`
    DELETE FROM menu_items m WHERE m.id = ? AND m.restaurant_id = ?
      AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.menu_item_id = m.id AND oi.restaurant_id = m.restaurant_id)
    RETURNING m.id
  `).get(req.params.itemId, restaurantId);
  if (!deleted && await db.prepare('SELECT id FROM order_items WHERE menu_item_id = ? AND restaurant_id = ? LIMIT 1')
    .get(req.params.itemId, restaurantId)) {
    res.status(409).json({ error: 'Cannot delete a menu item that has historical orders. Mark it unavailable instead.' });
    return;
  }
  res.json({ deleted: true });
});

// Tables, Floors & QR Code Generator
router.get('/tables', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const [restaurant, floors, waiters, tables] = await Promise.all([
    db.prepare('SELECT slug, name FROM restaurants WHERE id = ?').get(restaurantId),
    db.prepare('SELECT * FROM floors WHERE restaurant_id = ? ORDER BY sort_order ASC').all(restaurantId),
    db
    .prepare("SELECT id, name, email FROM users WHERE restaurant_id = ? AND role IN ('WAITER','MANAGER') AND is_active = 1")
    .all(restaurantId),
    db
    .prepare(
      `SELECT t.*, f.name as floor_name, u.name as assigned_waiter_name
       FROM tables t
       LEFT JOIN floors f ON f.id = t.floor_id
       LEFT JOIN users u ON u.id = t.assigned_waiter_id
       WHERE t.restaurant_id = ? ORDER BY t.table_number ASC`
    )
    .all(restaurantId),
  ]);
  res.json({
    restaurant,
    floors,
    waiters,
    tables: tables.map((table: any) => {
      const { dining_pin_hash: _pinHash, ...safeTable } = table;
      return { ...safeTable, dining_pin: '',
        qr_url: tableQrUrl((restaurant as any).slug, table.table_number, table.qr_token) };
    }),
    developmentQr: process.env.NODE_ENV !== 'production',
  });
});

router.post('/tables', requireActiveSubscription, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { tableNumber, label, capacity, floorId, assignedWaiterId } = req.body as Record<string, any>;
  const number = typeof tableNumber === 'string' ? tableNumber.trim().toUpperCase() : '';
  const seats = Number(capacity ?? 4);
  if (!number || number.length > 40 || !Number.isInteger(seats) || seats < 1 || seats > 20) {
    res.status(400).json({ error: 'Enter a table number and a seat count between 1 and 20.' });
    return;
  }
  const tid = `tbl_${crypto.randomBytes(6).toString('hex')}`;
  const qrToken = `qr_${randomToken()}`;
  const diningPin = generateTablePin();
  const created = await withTransaction(async (txDb) => {
    const plan = await lockPlanCapacity(txDb, restaurantId, 'tables');
    if (!plan.configured) return { kind: 'plan' as const };
    if (!plan.available) return { kind: 'limit' as const };
    const assignments = await txDb.prepare(`
      SELECT EXISTS (SELECT 1 FROM floors WHERE id = ? AND restaurant_id = ?) AS floor_valid,
             EXISTS (SELECT 1 FROM users WHERE id = ? AND restaurant_id = ? AND role IN ('WAITER','MANAGER') AND is_active = 1) AS waiter_valid
    `).get(floorId ?? null, restaurantId, assignedWaiterId ?? null, restaurantId) as { floor_valid: boolean; waiter_valid: boolean };
    if (floorId && !assignments.floor_valid) return { kind: 'floor' as const };
    if (assignedWaiterId && !assignments.waiter_valid) return { kind: 'waiter' as const };
    const table = await txDb.prepare(
      `INSERT INTO tables (id, restaurant_id, floor_id, table_number, label, capacity, assigned_waiter_id, qr_token, dining_pin, dining_pin_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)
       ON CONFLICT (restaurant_id, table_number) DO NOTHING
       RETURNING *`
    ).get(
      tid,
      restaurantId,
      floorId ?? null,
      number,
      label ?? `Table ${number}`,
      seats,
      assignedWaiterId ?? null,
      qrToken,
      hashTablePin(diningPin)
    );
    return table ? { kind: 'created' as const, table } : { kind: 'duplicate' as const };
  });
  if (created.kind === 'plan') {
    res.status(409).json({ error: 'Your restaurant subscription plan is not configured. Contact SoftDine Support before adding tables.' });
    return;
  }
  if (created.kind === 'limit') {
    res.status(403).json({
      error: 'Table limit reached for your current subscription plan. Upgrade your plan to add more tables.',
      code: 'PLAN_LIMIT_REACHED',
      limitType: 'tables',
    });
    return;
  }
  if (created.kind === 'floor') {
    res.status(400).json({ error: 'Floor does not belong to this restaurant' });
    return;
  }
  if (created.kind === 'waiter') {
    res.status(400).json({ error: 'Assigned staff member does not belong to this restaurant' });
    return;
  }
  if (created.kind === 'duplicate') {
    res.status(409).json({ error: 'A table with this name already exists.' });
    return;
  }
  const table = created.table as any;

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
  const table = await db.prepare(`
    UPDATE tables SET dining_pin = '', dining_pin_hash = ?
    WHERE id = ? AND restaurant_id = ?
    RETURNING *
  `).get(hashTablePin(newPin), req.params.tableId, restaurantId) as any;
  if (!table) {
    res.status(404).json({ error: 'Table not found' });
    return;
  }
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
  const newToken = `qr_${randomToken()}`;
  const rotated = await getDb().prepare(`
    UPDATE tables SET previous_qr_token = qr_token, qr_token = ?, previous_qr_token_expires_at = CURRENT_TIMESTAMP
    WHERE id = ? AND restaurant_id = ?
    RETURNING id
  `).get(newToken, req.params.tableId, restaurantId);
  if (!rotated) {
    res.status(404).json({ error: 'Table not found' });
    return;
  }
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
    floorId: z.string().nullable().optional(),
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
    if (b.floorId && !await tx.prepare('SELECT id FROM floors WHERE id = ? AND restaurant_id = ?')
      .get(b.floorId, restaurantId)) return false;
    if (b.assignedWaiterId && !await tx.prepare(`
      SELECT id FROM users WHERE id = ? AND restaurant_id = ? AND role IN ('WAITER','MANAGER') AND is_active = 1
    `).get(b.assignedWaiterId, restaurantId)) return false;
    if (b.status) {
      if (await hasUnresolvedTableWork(tx, restaurantId, req.params.tableId)) return false;
      revoked = await closeTableSessions(tx, restaurantId, req.params.tableId);
    }
    const updated = await tx.prepare(`
      UPDATE tables SET label = COALESCE(?, label), capacity = COALESCE(?, capacity),
        assigned_waiter_id = CASE WHEN ? THEN ? ELSE assigned_waiter_id END,
        floor_id = CASE WHEN ? THEN ? ELSE floor_id END,
        status = COALESCE(?, status)
      WHERE id = ? AND restaurant_id = ?
      RETURNING *
    `).get(b.label ?? null, b.capacity ?? null, b.assignedWaiterId !== undefined, b.assignedWaiterId ?? null,
      b.floorId !== undefined, b.floorId ?? null,
      b.status ?? null, req.params.tableId, restaurantId);
    return updated ? { table: updated, revoked } : null;
  });
  if (!changed) {
    res.status(409).json({ error: 'Table changes conflict with an active workflow or an invalid waiter assignment' });
    return;
  }
  publishTableChange(restaurantId, String(req.params.tableId), changed.revoked);
  res.json({ table: changed.table });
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

router.post('/tables/qr-export', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { format, tableIds } = req.body as { format?: string; tableIds?: string[] };
  if (!['png', 'svg', 'pdf', 'zip'].includes(format || '') ||
      (tableIds !== undefined && (!Array.isArray(tableIds) || !tableIds.length ||
        tableIds.length > 250 || tableIds.some(id => typeof id !== 'string') ||
        new Set(tableIds).size !== tableIds.length))) {
    res.status(400).json({ error: 'Choose a valid format and up to 250 distinct tables.' });
    return;
  }
  const tables = await getDb().prepare(`
    SELECT t.table_number, t.qr_token, r.slug, r.name, r.logo_url
    FROM tables t JOIN restaurants r ON r.id = t.restaurant_id
    WHERE t.restaurant_id = ? AND t.status <> 'INACTIVE'
      AND (?::text[] IS NULL OR t.id = ANY(?::text[]))
    ORDER BY t.table_number
    LIMIT 251
  `).all(restaurantId, tableIds ?? null, tableIds ?? null) as Array<{ table_number: string; qr_token: string; slug: string; name: string }>;
  if (!tables.length || tables.length > 250 || (tableIds && tables.length !== tableIds.length) ||
      ((format === 'png' || format === 'svg') && tables.length !== 1)) {
    res.status(404).json({ error: 'Selected active tables were not found.' });
    return;
  }
  const result = await exportTableQrs(tables, format as 'png' | 'svg' | 'pdf' | 'zip');
  res.set('Cache-Control', 'no-store').json({ filename: result.filename, base64: result.data.toString('base64') });
});

router.get('/tables/:tableId/qr', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const table = await db.prepare(`
    SELECT t.table_number, t.label, t.qr_token, r.slug, r.name, r.logo_url
    FROM tables t JOIN restaurants r ON r.id = t.restaurant_id
    WHERE t.id = ? AND t.restaurant_id = ?
  `).get(req.params.tableId, restaurantId) as
    | { table_number: string; label: string; qr_token: string; slug: string; name: string; logo_url?: string }
    | undefined;
  if (!table) {
    res.status(404).json({ error: 'Table not found' });
    return;
  }

  const targetUrl = tableQrUrl(table.slug, table.table_number, table.qr_token);
  const { pngDataUrl, svgString } = await makeTableQr(targetUrl);
  res.set('Cache-Control', 'no-store').json({ targetUrl, pngDataUrl, svgString, tableNumber: table.table_number,
    restaurantName: table.name, logoUrl: table.logo_url,
    developmentOnly: process.env.NODE_ENV !== 'production' });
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
  const [sections, staffRows, invitationRows] = await Promise.all([
    db.prepare('SELECT * FROM staff_sections WHERE restaurant_id = ? ORDER BY sort_order ASC, created_at ASC').all(restaurantId),
    db.prepare(
      'SELECT id, name, email, phone, role, section_id, department_name, permissions_json, is_active, last_login_at, created_at FROM users WHERE restaurant_id = ? ORDER BY created_at ASC'
    )
    .all(restaurantId),
    db.prepare('SELECT * FROM staff_invitations WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 50').all(restaurantId),
  ]);
  const staff = staffRows.map((s: any) => ({
      ...s,
      permissions: JSON.parse(s.permissions_json || '[]'),
    }));
  const invitations = invitationRows.map((inv: any) => {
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
  const section = await db.prepare(
    'INSERT INTO staff_sections (id, restaurant_id, name, mapped_role, description, is_default, sort_order) VALUES (?, ?, ?, ?, ?, 0, ?) RETURNING *'
  ).get(sid, restaurantId, name.trim(), role, description ?? '', maxOrd.m + 1);
  res.status(201).json({ section });
});

router.delete('/staff-sections/:sectionId', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const deleted = await db.prepare(`
    DELETE FROM staff_sections WHERE id = ? AND restaurant_id = ? AND is_default <> 1 RETURNING id
  `).get(req.params.sectionId, restaurantId);
  if (deleted) {
    res.json({ deleted: true });
    return;
  }
  const sec = await db.prepare('SELECT is_default FROM staff_sections WHERE id = ? AND restaurant_id = ?')
    .get(req.params.sectionId, restaurantId) as { is_default: number } | undefined;
  if (!sec) {
    res.status(404).json({ error: 'Section not found' });
    return;
  }
  res.status(400).json({ error: 'Default staff sections cannot be deleted' });
});

router.post('/staff', ownerOnly, requireActiveSubscription, async (req: AuthedRequest, res) => {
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
  const validation = await db.prepare(`
    SELECT
      EXISTS (SELECT 1 FROM users WHERE lower(email) = lower(?)) AS email_exists,
      EXISTS (SELECT 1 FROM staff_sections WHERE id = ? AND restaurant_id = ?) AS section_valid
  `).get(email.trim(), sectionId ?? null, restaurantId) as { email_exists: boolean; section_valid: boolean };
  if (validation.email_exists) {
    res.status(409).json({ error: 'Email already exists' });
    return;
  }
  if (sectionId && !validation.section_valid) {
    res.status(400).json({ error: 'Staff section does not belong to this restaurant' });
    return;
  }
  const uid = `usr_${crypto.randomBytes(6).toString('hex')}`;
  const passwordHash = await hashPassword(password);
  const created = await withTransaction(async (txDb) => {
    const plan = await lockPlanCapacity(txDb, restaurantId, 'staff');
    if (!plan.configured) return { kind: 'plan' as const };
    if (!plan.available) return { kind: 'limit' as const };
    const staffMember = await txDb.prepare(
      `INSERT INTO users (id, restaurant_id, name, email, phone, password_hash, role, section_id, department_name, permissions_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING id, name, email, phone, role, section_id, department_name, permissions_json, is_active`
    ).get(
      uid,
      restaurantId,
      name,
      email,
      phone ?? '',
      passwordHash,
      role,
      sectionId ?? null,
      departmentName ?? '',
      JSON.stringify(Array.isArray(permissions) ? permissions : [])
    );
    return { kind: 'created' as const, staffMember };
  });
  if (created.kind === 'plan') {
    res.status(409).json({ error: 'Your restaurant subscription plan is not configured. Contact SoftDine Support before adding staff.' });
    return;
  }
  if (created.kind === 'limit') {
    res.status(403).json({
      error: 'Staff account limit reached for your current subscription plan. Upgrade your plan to add more team members.',
      code: 'PLAN_LIMIT_REACHED',
      limitType: 'staff',
    });
    return;
  }
  const staffMember = created.staffMember;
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
    staffMember,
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
  const updated = await withTransaction(async (txDb) => {
    if (b.isActive === true && existing.is_active !== 1) {
      const plan = await lockPlanCapacity(txDb, restaurantId, 'staff');
      if (!plan.configured || !plan.available) return undefined;
    }
    return await txDb.prepare(
    `UPDATE users SET name = ?, phone = ?, role = ?, section_id = ?, department_name = ?, permissions_json = ?, is_active = ?
     WHERE id = ? AND restaurant_id = ?
     RETURNING id, name, email, phone, role, section_id, department_name, permissions_json, is_active`
  ).get(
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
  });
  if (!updated) {
    res.status(403).json({
      error: 'Staff account limit reached for your current subscription plan. Upgrade your plan to add more team members.',
      code: 'PLAN_LIMIT_REACHED',
      limitType: 'staff',
    });
    return;
  }
  const staffMember = updated;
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
    staffMember,
  });
});

router.delete('/staff/:staffId', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const deleted = await db.prepare(`
    DELETE FROM users WHERE id = ? AND restaurant_id = ? AND role <> 'OWNER' RETURNING id
  `).get(req.params.staffId, restaurantId);
  if (!deleted) {
    const existing = await db.prepare('SELECT role FROM users WHERE id = ? AND restaurant_id = ?')
      .get(req.params.staffId, restaurantId) as { role: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Staff member not found' });
      return;
    }
    if (existing.role === 'OWNER') {
      res.status(400).json({ error: 'Cannot delete the restaurant owner account' });
      return;
    }
    res.status(404).json({ error: 'Staff member not found' });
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
  res.json({ deleted: true });
});

router.post('/staff/invite', ownerOnly, requireActiveSubscription, async (req: AuthedRequest, res) => {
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
    if (pending) return { kind: 'duplicate' as const };
    const plan = await lockPlanCapacity(txDb, restaurantId, 'staff');
    if (!plan.configured) return { kind: 'plan' as const };
    if (!plan.available) return { kind: 'limit' as const };
    const invitation = await txDb.prepare(
      `INSERT INTO staff_invitations
        (id, restaurant_id, section_id, department_name, full_name, email, phone, role,
         permissions_json, token_hash, status, invited_by_user_id, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, CURRENT_TIMESTAMP + INTERVAL '7 days')
       RETURNING id, restaurant_id, section_id, department_name, full_name, email, phone, role,
                 permissions_json, status, invited_by_user_id, expires_at, created_at`
    ).get(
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
      subject: `Your SoftDine staff invitation for ${restaurant.name}`,
      text: `Hello ${fullName.trim()},\n\nYou have been invited to join ${restaurant.name} as ${role}. Accept your invitation within 7 days: ${inviteUrl}\n\nIf you were not expecting this invitation, you can ignore this email.`,
    }, txDb);
    if (!invitation) throw new Error('Invitation was not created');
    return { kind: 'created' as const, invitation };
  });
  if (created.kind === 'duplicate') {
    res.status(409).json({ error: 'An active invitation already exists for this address' });
    return;
  }
  if (created.kind === 'plan') {
    res.status(409).json({ error: 'Your restaurant subscription plan is not configured. Contact SoftDine Support before inviting staff.' });
    return;
  }
  if (created.kind === 'limit') {
    res.status(403).json({
      error: 'Staff account limit reached for your current subscription plan. Upgrade your plan to invite more team members.',
      code: 'PLAN_LIMIT_REACHED',
      limitType: 'staff',
    });
    return;
  }
  const invitation = created.invitation;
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
      subject: `Your SoftDine staff invitation for ${invite.restaurant_name}`,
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
  const [ingredients, suppliers, recipes, transactions] = await Promise.all([
    db
    .prepare(
      `SELECT i.*, s.name as supplier_name
       FROM ingredients i LEFT JOIN suppliers s ON s.id = i.supplier_id
       WHERE i.restaurant_id = ? ORDER BY (i.stock_qty <= i.min_threshold) DESC, i.name ASC`
    )
    .all(restaurantId),
    db.prepare('SELECT * FROM suppliers WHERE restaurant_id = ?').all(restaurantId),
    db
    .prepare(
      `SELECT r.*, m.name as menu_item_name, i.name as ingredient_name, i.unit
       FROM recipes r
       JOIN menu_items m ON m.id = r.menu_item_id
       JOIN ingredients i ON i.id = r.ingredient_id
       WHERE r.restaurant_id = ?`
    )
    .all(restaurantId),
    db
    .prepare(
      `SELECT it.*, i.name as ingredient_name, i.unit
       FROM inventory_transactions it JOIN ingredients i ON i.id = it.ingredient_id
       WHERE it.restaurant_id = ? ORDER BY it.created_at DESC LIMIT 30`
    )
    .all(restaurantId),
  ]);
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
  const ingredient = await db
    .prepare(
      'INSERT INTO ingredients (id, restaurant_id, supplier_id, name, unit, stock_qty, min_threshold, cost_per_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *'
    )
    .get(iid, restaurantId, supplierId ?? null, name, unit, numStock, numThreshold, numCost);
  res.status(201).json({ ingredient });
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
    const current = await txDb.prepare(`
      SELECT i.stock_qty,
        (SELECT COALESCE(SUM(r.quantity), 0) FROM order_inventory_reservations r
          WHERE r.restaurant_id = i.restaurant_id AND r.ingredient_id = i.id AND r.status = 'RESERVED') AS reserved_qty
      FROM ingredients i WHERE i.restaurant_id = ? AND i.id = ? FOR UPDATE
    `)
      .get(restaurantId, req.params.ingredientId);
    if (!current || !Number.isFinite(Number(qtyDelta)) ||
        Number(current.stock_qty) + Number(qtyDelta) < Number(current.reserved_qty ?? 0)) return false;
    const updatedIngredient = await txDb.prepare("UPDATE ingredients SET stock_qty = stock_qty + ?, updated_at = CURRENT_TIMESTAMP::text WHERE id = ? AND restaurant_id = ? RETURNING *")
      .get(Number(qtyDelta), req.params.ingredientId, restaurantId);
    await txDb
      .prepare(
        'INSERT INTO inventory_transactions (id, restaurant_id, ingredient_id, type, qty_delta, note, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(`invt_${crypto.randomBytes(5).toString('hex')}`, restaurantId, req.params.ingredientId, type || 'ADJUSTMENT', Number(qtyDelta), note ?? '', req.user?.userId);
    return { ingredient: updatedIngredient };
  });
  if (!adjusted) {
    res.status(409).json({ error: 'Stock cannot be reduced below the quantity reserved for open orders' });
    return;
  }
  const ingredient = adjusted.ingredient as any;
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
  const [customers, coupons, reviews] = await Promise.all([
    db.prepare('SELECT * FROM customers WHERE restaurant_id = ? ORDER BY total_spent DESC').all(restaurantId),
    db.prepare('SELECT * FROM coupons WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 40').all(restaurantId),
    db.prepare('SELECT * FROM reviews WHERE restaurant_id = ? ORDER BY created_at DESC').all(restaurantId),
  ]);
  res.json({ customers, coupons, reviews });
});

router.post('/coupons', ownerOnly, requireActiveSubscription, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { code, title, rewardType, value, minOrderAmount, expiryDays } = req.body as Record<string, any>;
  if (!code || !title || !rewardType) {
    res.status(400).json({ error: 'code, title, and rewardType required' });
    return;
  }
  const cid = `cpn_${crypto.randomBytes(6).toString('hex')}`;
  const db = getDb();
  const coupon = await db
    .prepare(
      `INSERT INTO coupons (id, restaurant_id, code, title, reward_type, value, min_order_amount, expires_at, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text, 'OFFER')
       RETURNING *`
    )
    .get(cid, restaurantId, code.toUpperCase(), title, rewardType, Number(value ?? 10), Number(minOrderAmount ?? 0), Number(expiryDays ?? 30));
  res.status(201).json({ coupon });
});

router.post('/reviews/:reviewId/reply', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const reply = (req.body?.reply as string) || '';
  const db = getDb();
  const updated = await db
    .prepare("UPDATE reviews SET owner_reply = ?, replied_at = CURRENT_TIMESTAMP::text WHERE id = ? AND restaurant_id = ? RETURNING *")
    .get(reply, req.params.reviewId, restaurantId);
  if (!updated) {
    res.status(404).json({ error: 'Review not found' });
    return;
  }
  res.json({ review: updated });
});

// Owner Game Management Dashboard APIs
router.get('/games', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const db = getDb();
  const [games, questions, rewards, spinSlices, campaigns, leaderboard, analytics] = await Promise.all([
    db.prepare('SELECT * FROM games WHERE restaurant_id = ? ORDER BY title ASC').all(restaurantId),
    db.prepare('SELECT * FROM game_questions WHERE restaurant_id = ? ORDER BY game_code ASC').all(restaurantId),
    db.prepare('SELECT * FROM rewards WHERE restaurant_id = ?').all(restaurantId),
    db.prepare('SELECT * FROM spin_wheel_slices WHERE restaurant_id = ?').all(restaurantId),
    db.prepare('SELECT * FROM game_campaigns WHERE restaurant_id = ?').all(restaurantId),
    db
    .prepare(
      `SELECT player_name, game_code, MAX(score) as best_score, SUM(points_awarded) as points, COUNT(*) as plays
       FROM game_scores WHERE restaurant_id = ? GROUP BY player_name, game_code ORDER BY best_score DESC LIMIT 25`
    )
    .all(restaurantId),
    db
    .prepare(
      `SELECT game_code, COUNT(*) as plays, AVG(duration_secs) as avg_duration, SUM(points_awarded) as points_awarded
       FROM game_scores WHERE restaurant_id = ? GROUP BY game_code`
    )
    .all(restaurantId),
  ]);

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
  const updated = await db.prepare(
    'UPDATE games SET is_enabled = ?, duration_secs = ?, daily_limit = ?, base_points = ?, difficulty = ? WHERE id = ? AND restaurant_id = ? RETURNING *'
  ).get(
    b.isEnabled !== undefined ? (b.isEnabled ? 1 : 0) : g.is_enabled,
    b.durationSecs !== undefined ? Number(b.durationSecs) : g.duration_secs,
    b.dailyLimit !== undefined ? Number(b.dailyLimit) : g.daily_limit,
    b.basePoints !== undefined ? Number(b.basePoints) : g.base_points,
    b.difficulty ?? g.difficulty,
    req.params.gameId,
    restaurantId
  );
  res.json({ game: updated });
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
  const question = await db
    .prepare(
      `INSERT INTO game_questions (id, restaurant_id, game_code, category, difficulty, prompt, options_json, correct_index, explanation, hint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
    )
    .get(qid, restaurantId, gameCode, category ?? 'General', difficulty ?? 'MEDIUM', prompt, JSON.stringify(options ?? []), Number(correctIndex ?? 0), explanation ?? '', hint ?? '');
  res.status(201).json({ question });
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
  const reward = await db
    .prepare(
      `INSERT INTO rewards (id, restaurant_id, title, description, reward_type, value, points_cost, min_order_amount, expiry_days)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
    )
    .get(rid, restaurantId, title, description ?? '', rewardType, Number(value ?? 10), Number(pointsCost ?? 100), Number(minOrderAmount ?? 200), Number(expiryDays ?? 14));
  res.status(201).json({ reward });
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
  const updated = await db.prepare('UPDATE spin_wheel_slices SET weight = ?, label = ?, is_active = ? WHERE id = ? AND restaurant_id = ? RETURNING *').get(
    weight !== undefined ? Number(weight) : s.weight,
    label ?? s.label,
    isActive !== undefined ? (isActive ? 1 : 0) : s.is_active,
    req.params.sliceId,
    restaurantId
  );
  res.json({ slice: updated });
});

router.post('/games/campaigns', ownerOnly, requireActiveSubscription, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const { title, description, targetGameCode, rewardText, promoCode } = req.body as Record<string, string>;
  if (!title) {
    res.status(400).json({ error: 'Campaign title required' });
    return;
  }
  const cid = `cmp_${crypto.randomBytes(6).toString('hex')}`;
  const db = getDb();
  const campaign = await db
    .prepare(
      `INSERT INTO game_campaigns (id, restaurant_id, title, description, target_game_code, reward_text, promo_code, ends_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, (CURRENT_TIMESTAMP + INTERVAL '30 days')::text) RETURNING *`
    )
    .get(cid, restaurantId, title, description ?? '', targetGameCode ?? 'ALL', rewardText ?? '', promoCode ?? '');
  res.status(201).json({ campaign });
});

// Restaurant Settings & Subscription Management
router.put('/settings', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const b = req.body as Record<string, any>;
  const db = getDb();
  const loaded = await db.prepare(`
    SELECT r.*, row_to_json(s) AS settings_row
    FROM restaurants r
    LEFT JOIN restaurant_settings s ON s.restaurant_id = r.id
    WHERE r.id = ?
  `).get(restaurantId) as any;
  const existing = loaded;
  const existingSet = loaded?.settings_row;

  const nextRestaurantType = b.restaurantType !== undefined
    ? String(b.restaurantType).toUpperCase()
    : String(existing.restaurant_type || 'PURE_VEG').toUpperCase();
  if (b.restaurantType !== undefined && !isSupportedRestaurantType(nextRestaurantType)) {
    res.status(400).json({ error: 'Choose a supported vegetarian, non-vegetarian, or mixed restaurant type.' });
    return;
  }
  const nextVegetarianOnly = b.restaurantType !== undefined
    ? isEligibleVegetarianRestaurantType(nextRestaurantType)
    : isVegetarianOnlyRestaurant(nextRestaurantType, existing.vegetarian_confirmed);
  if (nextVegetarianOnly && b.vegetarianConfirmed === false) {
    res.status(400).json({ error: 'Vegetarian-only restaurants must keep the compliance confirmation enabled.' });
    return;
  }
  const nextConfirmed = nextVegetarianOnly ? (b.vegetarianConfirmed === true || existing.vegetarian_confirmed === 1 ? 1 : 0) : 0;
  if (b.onboardingCompleted && nextVegetarianOnly && nextConfirmed !== 1) {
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

  const updatedSettings = await withTransaction(async (txDb) => {
    const updatedRestaurant = await txDb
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
           upi_id = ?,
           wifi_ssid = ?, wifi_password = ?, wifi_visible = ?,
           onboarding_completed = ?, onboarding_step = ?
         WHERE id = ?
         RETURNING *`
      )
      .get(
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
        nextRestaurantType,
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
        b.wifiSsid !== undefined ? b.wifiSsid : existing.wifi_ssid,
        b.wifiPassword !== undefined ? b.wifiPassword : existing.wifi_password,
        b.wifiVisible !== undefined ? (b.wifiVisible ? 1 : 0) : existing.wifi_visible,
        b.onboardingCompleted !== undefined ? (b.onboardingCompleted ? 1 : 0) : existing.onboarding_completed,
        b.onboardingStep !== undefined ? Number(b.onboardingStep) : existing.onboarding_step,
        restaurantId
      );

    if (existingSet) {
      const settings = await txDb
        .prepare(
          `UPDATE restaurant_settings SET
             enabled_languages_json = ?, payment_methods_json = ?, notification_prefs_json = ?,
             auto_accept_orders = ?, whatsapp_enabled = ?, push_enabled = ?
           WHERE restaurant_id = ?
           RETURNING *`
        )
        .get(
          b.enabledLanguages !== undefined ? JSON.stringify(b.enabledLanguages) : existingSet.enabled_languages_json,
          Array.isArray(b.paymentMethods) ? JSON.stringify(b.paymentMethods.filter((m: unknown) => ['CASH', 'UPI', 'CARD'].includes(String(m)))) : existingSet.payment_methods_json,
          typeof b.receiptEmailEnabled === 'boolean'
            ? JSON.stringify({ ...JSON.parse(existingSet.notification_prefs_json || '{}'), receiptEmail: b.receiptEmailEnabled })
            : b.notificationPrefs !== undefined ? JSON.stringify(b.notificationPrefs) : existingSet.notification_prefs_json,
          b.autoAcceptOrders !== undefined ? (b.autoAcceptOrders ? 1 : 0) : existingSet.auto_accept_orders,
          b.whatsappEnabled !== undefined ? (b.whatsappEnabled ? 1 : 0) : existingSet.whatsapp_enabled,
          b.pushEnabled !== undefined ? (b.pushEnabled ? 1 : 0) : existingSet.push_enabled,
          restaurantId
        );
      return { restaurant: updatedRestaurant, settings };
    }
    if (b.onboardingCompleted === true && !existing.onboarding_completed && req.user?.role === 'OWNER') {
      await enqueueSecurityEmail({
        dedupKey: 'onboarding:' + restaurantId,
        category: 'onboarding',
        restaurantId,
        to: req.user.email,
        subject: 'Your SoftDine setup is complete',
        text: `${b.name ?? existing.name} has completed setup. Open your dashboard to manage menus, table QR codes, staff, orders, and billing.`,
        actionUrl: new URL('/dashboard', getSecurityConfig().appUrl).toString(),
      }, txDb);
    }
    return { restaurant: updatedRestaurant, settings: null };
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
    restaurant: updatedSettings.restaurant,
    settings: updatedSettings.settings,
  });
});

router.get('/subscription', async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const overview = await getSubscriptionOverview(restaurantId);
  if (!overview) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }
  res.json(overview);
});

router.post('/subscription/quote', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({
    targetPlanId: z.string().trim().min(1),
    actionType: z.enum(['NEW_SUBSCRIPTION', 'TRIAL_CONVERSION', 'RENEWAL', 'UPGRADE', 'DOWNGRADE', 'REACTIVATION', 'BILLING_CYCLE_CHANGE']),
    billingCycle: z.enum(['MONTHLY', 'YEARLY']).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid subscription quote request' });
    return;
  }
  try {
    const quote = await buildPlanChangeQuote({
      restaurantId,
      targetPlanIdOrCode: parsed.data.targetPlanId,
      actionType: parsed.data.actionType,
      billingCycle: parsed.data.billingCycle,
    });
    res.json(quote);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to generate quote' });
  }
});

router.post('/subscription/requests', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId || !req.user) return;
  const parsed = z.object({
    targetPlanId: z.string().trim().min(1),
    actionType: z.enum(['NEW_SUBSCRIPTION', 'TRIAL_CONVERSION', 'RENEWAL', 'UPGRADE', 'DOWNGRADE', 'REACTIVATION', 'BILLING_CYCLE_CHANGE']),
    billingCycle: z.enum(['MONTHLY', 'YEARLY']).optional(),
    ownerNote: z.string().trim().max(500).optional(),
    keepTableIds: z.array(z.string()).optional(),
    keepStaffIds: z.array(z.string()).optional(),
    idempotencyKey: z.string().trim().min(8).max(128),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid subscription request payload' });
    return;
  }
  try {
    const result = await submitSubscriptionRequest({
      restaurantId,
      userId: req.user.userId,
      targetPlanId: parsed.data.targetPlanId,
      actionType: parsed.data.actionType,
      billingCycle: parsed.data.billingCycle,
      ownerNote: parsed.data.ownerNote,
      keepTableIds: parsed.data.keepTableIds,
      keepStaffIds: parsed.data.keepStaffIds,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    const overview = await getSubscriptionOverview(restaurantId);
    res.status(result.deduplicated ? 200 : 201).json({
      ...result,
      overview,
      message: 'Your subscription request has been submitted successfully. Our team will contact you shortly.',
    });
  } catch (error) {
    res.status(409).json({ error: error instanceof Error ? error.message : 'Unable to submit subscription request' });
  }
});

router.post('/subscription/requests/:requestId/cancel', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId || !req.user) return;
  try {
    const cancelled = await cancelOwnerSubscriptionRequest({
      restaurantId,
      userId: req.user.userId,
      requestId: req.params.requestId,
    });
    const overview = await getSubscriptionOverview(restaurantId);
    res.json({ cancelled, overview });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to cancel request' });
  }
});

router.post('/subscription/order', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId || !req.user) return;
  const parsed = z.object({
    quotePayload: z.object({
      restaurantId: z.string(),
      actionType: z.enum(['NEW_SUBSCRIPTION', 'TRIAL_CONVERSION', 'RENEWAL', 'UPGRADE', 'DOWNGRADE']),
      currentPlanId: z.string().nullable(),
      targetPlanId: z.string(),
      billingCycle: z.enum(['MONTHLY', 'YEARLY']),
      amountPaise: z.number().int().nonnegative(),
      taxPaise: z.number().int().nonnegative(),
      totalPaise: z.number().int().positive(),
      effectiveAt: z.string(),
      expiresAt: z.string(),
      quoteExpiresAtMs: z.number().int(),
    }),
    quoteSignature: z.string().min(64),
    idempotencyKey: z.string().trim().min(8).max(128),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid subscription order request' });
    return;
  }
  try {
    const order = await createSubscriptionOrder({
      restaurantId,
      userId: req.user.userId,
      quotePayload: parsed.data.quotePayload,
      quoteSignature: parsed.data.quoteSignature,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    res.json(order);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to create subscription order' });
  }
});

router.post('/subscription/verify', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const parsed = z.object({
    razorpayOrderId: z.string().trim().min(1),
    razorpayPaymentId: z.string().trim().min(1),
    razorpaySignature: z.string().trim().min(64),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid payment verification payload' });
    return;
  }
  if (!verifyRazorpaySignature(parsed.data.razorpayOrderId, parsed.data.razorpayPaymentId, parsed.data.razorpaySignature)) {
    res.status(400).json({ error: 'Payment signature verification failed' });
    return;
  }
  try {
    const result = await applyVerifiedSubscriptionTransaction({
      restaurantId,
      razorpayOrderId: parsed.data.razorpayOrderId,
      razorpayPaymentId: parsed.data.razorpayPaymentId,
      razorpaySignature: parsed.data.razorpaySignature,
      source: 'CALLBACK',
    });
    const overview = await getSubscriptionOverview(restaurantId);
    res.json({ verified: true, alreadyProcessed: result.alreadyProcessed, transaction: result.transaction, overview });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to verify subscription payment' });
  }
});

router.post('/subscription/downgrade/schedule', ownerOnly, async (_req: AuthedRequest, res) => {
  res.status(403).json({ error: 'Plan downgrades must be submitted as a subscription request for Super Admin approval.' });
});

router.post('/subscription/downgrade/cancel', ownerOnly, async (_req: AuthedRequest, res) => {
  res.status(403).json({ error: 'Scheduled plan changes are managed by Nirvaan Tech Super Admin. Submit or cancel a subscription request instead.' });
});

router.get('/subscription/transactions/:txId/invoice', ownerOnly, async (req: AuthedRequest, res) => {
  const restaurantId = resolveTenantRestaurantId(req, res);
  if (!restaurantId) return;
  const row = await getDb()
    .prepare(
      `SELECT st.*, p.name AS plan_name, r.name AS restaurant_name, r.gst_number, r.address, r.email AS restaurant_email, r.timezone
       FROM subscription_transactions st
       JOIN plans p ON p.id = st.plan_id
       JOIN restaurants r ON r.id = st.restaurant_id
       WHERE st.id = ? AND st.restaurant_id = ?`
    )
    .get(req.params.txId, restaurantId) as Record<string, any> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Subscription invoice not found' });
    return;
  }
  res.json({ invoice: row });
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

router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (error instanceof IdempotencyConflict) {
    res.status(409).json({ error: error.message });
    return;
  }
  next(error);
});

export default router;

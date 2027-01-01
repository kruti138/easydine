import crypto from 'node:crypto';
import type { Database } from '../db/database.ts';
import { setDatabaseSystemAccess, withDatabaseTenant } from '../db/tenant-context.ts';
import { generateTablePin } from '../lib/vegetarian.ts';
import { hashTablePin, randomToken } from '../lib/secure-tokens.ts';
import { OtpError } from './owner-email-otp.ts';
import { getConfiguredTrialDays } from './subscription-billing.ts';

export interface PendingOwnerRegistration {
  restaurantName: string; slug: string; ownerName: string; email: string; passwordHash: string;
  phone: string; planCode: string; restaurantType: string; foodCategory: string; vegetarianConfirmed: boolean;
}
const id = (prefix: string) => prefix + '_' + crypto.randomBytes(12).toString('hex');

// Called only inside the transaction that consumes the verified registration code.
export async function completeOwnerRegistration(db: Database, data: PendingOwnerRegistration) {
  await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))').get('register-email:' + data.email);
  await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))').get('register-slug:' + data.slug);
  const existing = await db.prepare(`SELECT
    EXISTS(SELECT 1 FROM users WHERE lower(email) = lower(?)) AS email_exists,
    EXISTS(SELECT 1 FROM restaurants WHERE slug = ?) AS slug_exists`).get<{ email_exists: boolean; slug_exists: boolean }>(data.email, data.slug);
  if (existing?.email_exists || existing?.slug_exists) throw new OtpError('This email or restaurant URL is already registered.', 409);
  const plan = await db.prepare('SELECT id, trial_days FROM plans WHERE code = ? AND is_active = 1')
    .get<{ id: string; trial_days: number }>(data.planCode);
  if (!plan) throw new OtpError('Selected plan is unavailable.');
  const trialDays = getConfiguredTrialDays(plan.trial_days);
  const restaurantId = id('rest'), userId = id('usr'), floorId = id('flr'), stationId = id('st');
  await withDatabaseTenant(restaurantId, async () => {
    setDatabaseSystemAccess(true);
    await db.prepare(`INSERT INTO restaurants
      (id, slug, name, email, phone, restaurant_type, food_category, vegetarian_confirmed, subscription_plan_id,
       subscription_status, trial_ends_at, subscription_ends_at, subscription_activated_at, current_period_start,
       trial_used, onboarding_completed, onboarding_step)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'TRIAL', CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'),
        CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'), CURRENT_TIMESTAMP::text, CURRENT_TIMESTAMP::text, 1, 0, 1)`)
      .run(restaurantId, data.slug, data.restaurantName, data.email, data.phone, data.restaurantType,
        data.foodCategory, data.vegetarianConfirmed ? 1 : 0, plan.id, trialDays, trialDays);
    await db.prepare('INSERT INTO restaurant_settings (id, restaurant_id) VALUES (?, ?)').run(id('set'), restaurantId);
    await db.prepare(`INSERT INTO subscriptions (id, restaurant_id, plan_id, billing_cycle, status, amount, expires_at)
      VALUES (?, ?, ?, 'MONTHLY', 'TRIAL', 0, (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text)`)
      .run(id('sub'), restaurantId, plan.id, trialDays);
    await db.prepare(`INSERT INTO subscription_periods
      (id, restaurant_id, plan_id, billing_cycle, status, started_at, ends_at, amount_paise, is_trial, source)
      VALUES (?, ?, ?, 'MONTHLY', 'TRIAL', CURRENT_TIMESTAMP::text, (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text, 0, 1, 'REGISTRATION')`)
      .run(id('sper'), restaurantId, plan.id, trialDays);
    await db.prepare(`INSERT INTO subscription_events
      (id, restaurant_id, event_type, previous_status, new_status, previous_plan_id, new_plan_id, actor_type, actor_id, metadata_json)
      VALUES (?, ?, 'TRIAL_ACTIVATED', '', 'TRIAL', '', ?, 'SYSTEM', ?, ?)`)
      .run(id('sev'), restaurantId, plan.id, userId, JSON.stringify({ trialDays }));
    await db.prepare(`INSERT INTO users
      (id, restaurant_id, name, email, phone, password_hash, role, email_verified, email_verified_at, email_otp_enabled_at, owner_consent_at)
      VALUES (?, ?, ?, ?, ?, ?, 'OWNER', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
      .run(userId, restaurantId, data.ownerName, data.email, data.phone, data.passwordHash);
    const sections = [
      ['Manager', 'MANAGER', 'Operations & shift supervisors', 1], ['Cashier', 'CASHIER', 'Billing, receipts & payment desk', 2],
      ['Waiter', 'WAITER', 'Floor service & table requests', 3], ['Kitchen', 'KITCHEN_STAFF', 'Chefs & kitchen prep stations', 4],
    ];
    await db.prepare(`INSERT INTO staff_sections (id, restaurant_id, name, mapped_role, description, is_default, sort_order)
      VALUES ${sections.map(() => '(?,?,?,?,?,1,?)').join(',')}`)
      .run(...sections.flatMap(([name, role, description, sort]) => [id('sec'), restaurantId, name, role, description, sort]));
    await db.prepare('INSERT INTO floors (id, restaurant_id, name, sort_order) VALUES (?, ?, ?, 1)').run(floorId, restaurantId, 'Main Dining');
    await db.prepare("INSERT INTO kitchen_stations (id, restaurant_id, name, code, sort_order) VALUES (?, ?, 'Main Kitchen', 'MAIN', 1)").run(stationId, restaurantId);
    await db.prepare("INSERT INTO categories (id, restaurant_id, name, sort_order, dietary_type) VALUES (?, ?, 'Popular Plates', 1, 'VEGETARIAN')").run(id('cat'), restaurantId);
    await db.prepare(`INSERT INTO tables (id, restaurant_id, floor_id, table_number, label, capacity, qr_token, dining_pin, dining_pin_hash)
      VALUES ${[1, 2, 3, 4].map(() => "(?,?,?,?,?,4,?,'',?)").join(',')}`)
      .run(...[1, 2, 3, 4].flatMap(i => [id('tbl'), restaurantId, floorId, 'T0' + i, 'Table ' + i,
        'qr_' + randomToken(), hashTablePin(generateTablePin())]));
    const games = [
      ['SPICE_QUIZ', 'Spice Quiz', 'QUIZ'], ['GUESS_THE_DISH', 'Guess the Dish', 'VISUAL'],
      ['FOOD_TRIVIA', 'Food Trivia', 'QUIZ'], ['SPIN_WIN', 'Spin & Win', 'REWARD'],
      ['MEMORY_MATCH', 'Memory Match', 'PUZZLE'], ['FOOD_PUZZLE', 'Food Puzzle', 'PUZZLE'],
      ['TABLE_CHALLENGE', 'Table Challenge', 'MULTIPLAYER'], ['QUICK_TAP', 'Quick Tap Challenge', 'ARCADE'],
      ['CATCH_FOOD', 'Catch the Food', 'ARCADE'], ['WORD_SCRAMBLE', 'Word Scramble', 'WORD'],
    ];
    await db.prepare(`INSERT INTO games (id, restaurant_id, code, title, category)
      VALUES ${games.map(() => '(?,?,?,?,?)').join(',')}`)
      .run(...games.flatMap(game => [id('gm'), restaurantId, ...game]));
  });
  return { userId, restaurantId };
}

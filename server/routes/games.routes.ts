import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb, withTransaction } from '../db/database.ts';
import { dispatchNotification } from '../services/notification.ts';
import { resolveCustomerSession } from '../services/customer-session.ts';
import { setDatabasePublicLookup, setDatabaseTenantId } from '../db/tenant-context.ts';
import { getRestaurantEntitlement } from '../services/subscription-lifecycle.ts';

const router = Router();
type GameRestaurant = { id: string; name?: string; slug?: string; is_active: number };

function getGameRestaurant(res: { locals: Record<string, any> }, activeOnly = false): GameRestaurant | undefined {
  const restaurant = res.locals.gameRestaurant as GameRestaurant | undefined;
  return restaurant && (!activeOnly || restaurant.is_active === 1) ? restaurant : undefined;
}

router.use('/:slug', async (req, res, next) => {
  setDatabasePublicLookup(true);
  const restaurant = await getDb().prepare(`
    SELECT r.id, r.name, r.slug, r.is_active, p.games_enabled
    FROM restaurants r LEFT JOIN plans p ON p.id = r.subscription_plan_id WHERE r.slug = ?
  `)
    .get(req.params.slug) as GameRestaurant | undefined;
  if (restaurant) {
    const ent = await getRestaurantEntitlement(restaurant.id);
    if (!ent || !ent.isOperational) {
      res.status(403).json({
        error: 'This feature is currently unavailable at this restaurant.',
        code: 'FEATURE_UNAVAILABLE',
      });
      return;
    }
    if (!ent.gamesEnabled) {
      res.status(403).json({
        error: 'This feature is currently unavailable at this restaurant.',
        code: 'FEATURE_UNAVAILABLE',
      });
      return;
    }
  }
  res.locals.gameRestaurant = restaurant;
  if (restaurant) {
    setDatabaseTenantId(restaurant.id);
    setDatabasePublicLookup(false);
  }
  next();
});

async function authenticateTableSession(req: Parameters<typeof resolveCustomerSession>[3], restaurantId: string, tableSessionId: string | undefined) {
  if (!tableSessionId) return undefined;
  return resolveCustomerSession(getDb(), restaurantId, tableSessionId, req);
}

async function getOrCreateLoyaltyAccount(restaurantId: string, guestKey: string, displayName: string): Promise<{
  id: string;
  points: number;
  lifetime_points: number;
  level: string;
  daily_streak: number;
}> {
  const db = getDb();
  const cleanKey = guestKey.trim().slice(0, 64) || 'guest_default';
  const existing = await db
    .prepare('SELECT * FROM loyalty_accounts WHERE restaurant_id = ? AND guest_key = ?')
    .get(restaurantId, cleanKey) as
    | { id: string; points: number; lifetime_points: number; level: string; daily_streak: number; last_played_date: string }
    | undefined;

  if (existing) {
    const today = new Date().toISOString().slice(0, 10);
    if (existing.last_played_date !== today) {
      const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const nextStreak = existing.last_played_date === yesterday ? existing.daily_streak + 1 : 1;
      await db.prepare("UPDATE loyalty_accounts SET daily_streak = ?, last_played_date = ?, display_name = ?, updated_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(
        nextStreak,
        today,
        displayName || 'Guest Foodie',
        existing.id
      );
      existing.daily_streak = nextStreak;
    }
    return existing;
  }

  const accId = `loy_${crypto.randomBytes(6).toString('hex')}`;
  const today = new Date().toISOString().slice(0, 10);
  await db.prepare(
    `INSERT INTO loyalty_accounts (id, restaurant_id, guest_key, display_name, points, lifetime_points, level, daily_streak, last_played_date)
     VALUES (?, ?, ?, ?, 50, 50, 'Bronze Diner', 1, ?)`
  ).run(accId, restaurantId, cleanKey, displayName || 'Guest Foodie', today);

  await db.prepare(
    `INSERT INTO loyalty_transactions (id, restaurant_id, loyalty_account_id, type, points_delta, source, note)
     VALUES (?, ?, ?, 'BONUS', 50, 'WELCOME', 'Welcome Wait & Play bonus points')`
  ).run(`lt_${crypto.randomBytes(5).toString('hex')}`, restaurantId, accId);

  return { id: accId, points: 50, lifetime_points: 50, level: 'Bronze Diner', daily_streak: 1 };
}

function computeLevel(lifetimePoints: number): string {
  if (lifetimePoints >= 1000) return 'Platinum Royal';
  if (lifetimePoints >= 500) return 'Gold Gourmet';
  if (lifetimePoints >= 200) return 'Silver Foodie';
  return 'Bronze Diner';
}

async function unlockAchievementIfEligible(
  txDb: ReturnType<typeof getDb>,
  restaurantId: string,
  loyaltyAccountId: string,
  code: string
): Promise<{ title: string; pointsBonus: number } | null> {
  const ach = await txDb.prepare('SELECT * FROM achievements WHERE code = ?').get(code) as
    | { id: string; title: string; points_bonus: number }
    | undefined;
  if (!ach) return null;

  const already = await txDb
    .prepare('SELECT id FROM customer_achievements WHERE loyalty_account_id = ? AND achievement_id = ?')
    .get(loyaltyAccountId, ach.id);
  if (already) return null;

  await txDb
    .prepare('INSERT INTO customer_achievements (id, restaurant_id, loyalty_account_id, achievement_id) VALUES (?, ?, ?, ?)')
    .run(`ca_${crypto.randomBytes(5).toString('hex')}`, restaurantId, loyaltyAccountId, ach.id);

  await txDb
    .prepare('UPDATE loyalty_accounts SET points = points + ?, lifetime_points = lifetime_points + ? WHERE id = ?')
    .run(ach.points_bonus, ach.points_bonus, loyaltyAccountId);

  await txDb
    .prepare(
      `INSERT INTO loyalty_transactions (id, restaurant_id, loyalty_account_id, type, points_delta, source, reference_id, note)
       VALUES (?, ?, ?, 'BONUS', ?, 'ACHIEVEMENT', ?, ?)`
    )
    .run(`lt_${crypto.randomBytes(5).toString('hex')}`, restaurantId, loyaltyAccountId, ach.points_bonus, ach.id, `Unlocked: ${ach.title}`);

  return { title: ach.title, pointsBonus: ach.points_bonus };
}

// Get Wait & Play Hub data (enabled games, campaigns, rewards, spin wheel slices, wallet, leaderboard)
router.get('/:slug/hub', async (req, res) => {
  const tableSessionId = typeof req.query.tableSessionId === 'string' ? req.query.tableSessionId : undefined;
  const playerName = (req.query.playerName as string) || 'Guest Foodie';
  const period = (req.query.period as string) || 'ALL';
  const gameFilter = (req.query.gameCode as string) || '';

  const db = getDb();
  const rest = getGameRestaurant(res, true) as (GameRestaurant & { name: string; slug: string }) | undefined;
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }

  const customerSession = await authenticateTableSession(req, rest.id, tableSessionId);
  if (!customerSession) {
    res.status(403).json({ error: 'Customer session expired or unauthorized' });
    return;
  }
  const wallet = await getOrCreateLoyaltyAccount(rest.id, customerSession.id, playerName);
  let dateClause = '';
  if (period === 'DAILY') dateClause = " AND gs.created_at::timestamp::date = CURRENT_DATE";
  else if (period === 'WEEKLY') dateClause = " AND gs.created_at::timestamp >= CURRENT_TIMESTAMP - INTERVAL '7 days'";
  else if (period === 'MONTHLY') dateClause = " AND gs.created_at::timestamp >= CURRENT_TIMESTAMP - INTERVAL '30 days'";

  const gameClause = gameFilter ? ' AND gs.game_code = ?' : '';
  const lbParams: unknown[] = gameFilter ? [rest.id, gameFilter] : [rest.id];

  const [catalogue, customerData, leaderboard] = await Promise.all([
    db.prepare(`
      SELECT
        COALESCE((SELECT json_agg(g ORDER BY g.title) FROM games g WHERE g.restaurant_id = ?), '[]'::json) AS games,
        COALESCE((SELECT json_agg(c) FROM game_campaigns c WHERE c.restaurant_id = ? AND c.is_active = 1), '[]'::json) AS campaigns,
        COALESCE((SELECT json_agg(r ORDER BY r.points_cost) FROM rewards r WHERE r.restaurant_id = ? AND r.is_active = 1), '[]'::json) AS rewards,
        COALESCE((SELECT json_agg(s) FROM spin_wheel_slices s WHERE s.restaurant_id = ? AND s.is_active = 1), '[]'::json) AS spin_slices,
        COALESCE((SELECT json_agg(a) FROM achievements a), '[]'::json) AS all_achievements,
        (SELECT daily_limit FROM games WHERE restaurant_id = ? AND code = 'SPIN_WIN') AS spin_daily_limit
    `).get(rest.id, rest.id, rest.id, rest.id, rest.id),
    db.prepare(`
      SELECT
        COALESCE((SELECT json_agg(c ORDER BY c.is_used ASC, c.created_at DESC) FROM (
          SELECT * FROM coupons WHERE restaurant_id = ? AND (loyalty_account_id = ? OR source = 'CAMPAIGN')
          ORDER BY is_used ASC, created_at DESC LIMIT 20
        ) c), '[]'::json) AS coupons,
        COALESCE((SELECT json_agg(h) FROM (
          SELECT * FROM loyalty_transactions WHERE loyalty_account_id = ? ORDER BY created_at DESC LIMIT 20
        ) h), '[]'::json) AS points_history,
        COALESCE((SELECT json_agg(h) FROM (
          SELECT * FROM game_scores WHERE loyalty_account_id = ? ORDER BY created_at DESC LIMIT 20
        ) h), '[]'::json) AS game_history,
        COALESCE((SELECT json_agg(a) FROM (
          SELECT a.*, ca.unlocked_at FROM customer_achievements ca JOIN achievements a ON a.id = ca.achievement_id
          WHERE ca.loyalty_account_id = ?
        ) a), '[]'::json) AS unlocked_achievements,
        (SELECT COUNT(*) FROM loyalty_transactions
          WHERE loyalty_account_id = ? AND source = 'SPIN_WIN' AND created_at::timestamp::date = CURRENT_DATE) AS spins_today
    `).get(rest.id, wallet.id, wallet.id, wallet.id, wallet.id, wallet.id),
    db
    .prepare(
      `SELECT gs.player_name, gs.game_code, MAX(gs.score) as best_score, SUM(gs.points_awarded) as total_points, COUNT(*) as games_played
       FROM game_scores gs
       WHERE gs.restaurant_id = ? ${dateClause} ${gameClause}
       GROUP BY gs.player_name, gs.game_code
       ORDER BY best_score DESC LIMIT 20`
    )
    .all(...lbParams),
  ]) as [any, any, any];

  res.json({
    wallet,
    games: catalogue?.games ?? [],
    campaigns: catalogue?.campaigns ?? [],
    rewards: catalogue?.rewards ?? [],
    spinSlices: catalogue?.spin_slices ?? [],
    remainingSpins: Math.max(0, Number(catalogue?.spin_daily_limit ?? 3) - Number(customerData?.spins_today ?? 0)),
    coupons: customerData?.coupons ?? [],
    pointsHistory: customerData?.points_history ?? [],
    gameHistory: customerData?.game_history ?? [],
    unlockedAchievements: customerData?.unlocked_achievements ?? [],
    allAchievements: catalogue?.all_achievements ?? [],
    leaderboard,
  });
});

// Start a server-validated game session
router.post('/:slug/start', async (req, res) => {
  const parsed = z.object({
    gameCode: z.string().min(1).max(64),
    playerName: z.string().max(80).optional(),
    difficulty: z.enum(['EASY', 'MEDIUM', 'HARD']).optional(),
    tableSessionId: z.string().min(3).max(100),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid game start request' });
    return;
  }
  const { gameCode, playerName, difficulty, tableSessionId } = parsed.data;
  const db = getDb();
  const rest = getGameRestaurant(res, true);
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }
  const customerSession = await authenticateTableSession(req, rest.id, tableSessionId);
  if (!customerSession) {
    res.status(403).json({ error: 'Customer session expired or unauthorized' });
    return;
  }

  const game = await db
    .prepare('SELECT * FROM games WHERE restaurant_id = ? AND code = ?')
    .get(rest.id, gameCode) as { code: string; is_enabled: number; daily_limit: number; duration_secs: number; base_points: number } | undefined;

  if (!game || game.is_enabled !== 1) {
    res.status(403).json({ error: 'This game is currently disabled by the restaurant' });
    return;
  }

  const wallet = await getOrCreateLoyaltyAccount(rest.id, customerSession.id, playerName || 'Guest');

  // Check daily play limit
  const todayPlays = await db
    .prepare(
      `SELECT COUNT(*) as cnt FROM game_sessions
       WHERE restaurant_id = ? AND loyalty_account_id = ? AND game_code = ? AND started_at::timestamp::date = CURRENT_DATE`
    )
    .get(rest.id, wallet.id, gameCode) as { cnt: number };

  if (todayPlays.cnt >= game.daily_limit) {
    res.status(429).json({ error: `Daily play limit (${game.daily_limit}) reached for ${gameCode}` });
    return;
  }

  const sessionId = `gs_${crypto.randomBytes(6).toString('hex')}`;
  const nonce = crypto.randomBytes(12).toString('hex');

  await db.prepare(
    `INSERT INTO game_sessions
       (id, restaurant_id, table_session_id, customer_session_id, loyalty_account_id, game_code, player_name, difficulty, nonce, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'STARTED')`
  ).run(sessionId, rest.id, tableSessionId, customerSession.id, wallet.id, gameCode, playerName || 'Guest', difficulty || 'MEDIUM', nonce);

  // Fetch questions without revealing correct_index for quiz/trivia/guess games
  let questions: any[] = [];
  if (['SPICE_QUIZ', 'GUESS_THE_DISH', 'FOOD_TRIVIA'].includes(gameCode)) {
    const diffFilter = difficulty && ['EASY', 'MEDIUM', 'HARD'].includes(difficulty) ? difficulty : null;
    const rows = diffFilter
      ? (await db
          .prepare(
            'SELECT id, category, difficulty, prompt, options_json, image_url, hint, is_daily_challenge FROM game_questions WHERE restaurant_id = ? AND game_code = ? AND difficulty = ? ORDER BY RANDOM() LIMIT 6'
          )
          .all(rest.id, gameCode, diffFilter) as any[])
      : [];
    const fallbackRows =
      rows.length >= 4
        ? rows
        : (await db
            .prepare(
              'SELECT id, category, difficulty, prompt, options_json, image_url, hint, is_daily_challenge FROM game_questions WHERE restaurant_id = ? AND game_code = ? ORDER BY RANDOM() LIMIT 6'
            )
            .all(rest.id, gameCode) as any[]);

    questions = fallbackRows.map((q) => ({
      id: q.id,
      category: q.category,
      difficulty: q.difficulty,
      prompt: q.prompt,
      options: JSON.parse(q.options_json || '[]'),
      imageUrl: q.image_url,
      hint: q.hint,
      isDailyChallenge: q.is_daily_challenge === 1,
    }));
  } else if (gameCode === 'WORD_SCRAMBLE') {
    const words = await db
      .prepare('SELECT id, difficulty, prompt, hint FROM game_questions WHERE restaurant_id = ? AND game_code = ? ORDER BY RANDOM() LIMIT 5')
      .all(rest.id, 'WORD_SCRAMBLE') as Array<{ id: string; difficulty: string; prompt: string; hint: string }>;

    questions = words.map((w) => {
      const letters = w.prompt.split('');
      for (let i = letters.length - 1; i > 0; i--) {
        const j = crypto.randomInt(0, i + 1);
        [letters[i], letters[j]] = [letters[j], letters[i]];
      }
      if (letters.join('') === w.prompt && letters.length > 1) {
        [letters[0], letters[1]] = [letters[1], letters[0]];
      }
      return {
        id: w.id,
        difficulty: w.difficulty,
        scrambled: letters.join(''),
        length: w.prompt.length,
        hint: w.hint,
      };
    });
  }

  res.json({
    gameSession: { id: sessionId, nonce, gameCode, durationSecs: game.duration_secs, basePoints: game.base_points },
    questions,
  });
});

// Server-side answer check for quiz / trivia / guess / scramble
// Establish the signed customer context before reading a game session under RLS.
async function ownedGameSession(req: Parameters<typeof authenticateTableSession>[0], restaurantId: string, id: string, nonce: string) {
  const names = (req.headers.cookie || '').split(';').map(part => part.trim().split('=', 1)[0])
    .filter(name => /^easydine_customer_sess_[a-zA-Z0-9_-]+$/.test(name)).slice(0, 16);
  for (const name of names) {
    const tableSessionId = name.slice('easydine_customer_'.length);
    const customer = await authenticateTableSession(req, restaurantId, tableSessionId);
    if (!customer) continue;
    const game = await getDb().prepare(`SELECT * FROM game_sessions
      WHERE id = ? AND restaurant_id = ? AND nonce = ? AND customer_session_id = ?`)
      .get(id, restaurantId, nonce, customer.id);
    if (game) return game;
  }
  return undefined;
}

router.post('/:slug/check-answer', async (req, res) => {
  const { gameSessionId, nonce, questionId, selectedIndex, wordGuess } = req.body as {
    gameSessionId?: string;
    nonce?: string;
    questionId?: string;
    selectedIndex?: number;
    wordGuess?: string;
  };
  const db = getDb();
  const rest = getGameRestaurant(res);
  if (!rest || !gameSessionId || !nonce || !questionId) {
    res.status(400).json({ error: 'Missing required fields' });
    return;
  }

  const gs = await ownedGameSession(req, rest.id, gameSessionId, nonce);
  if (!gs || gs.status !== 'STARTED') {
    res.status(403).json({ error: 'Invalid or completed game session' });
    return;
  }

  const q = await db
    .prepare('SELECT * FROM game_questions WHERE id = ? AND restaurant_id = ? AND game_code = ?')
    .get(questionId, rest.id, gs.game_code) as
    | { game_code: string; prompt: string; correct_index: number; explanation: string }
    | undefined;
  if (!q) {
    res.status(404).json({ error: 'Question not found' });
    return;
  }

  if (q.game_code === 'WORD_SCRAMBLE') {
    const cleanGuess = (wordGuess || '').trim().toUpperCase();
    const correct = cleanGuess === q.prompt.toUpperCase();
    res.json({ correct, explanation: q.explanation });
    return;
  }

  const correct = selectedIndex === q.correct_index;
  res.json({ correct, explanation: q.explanation });
});

// Complete game session with anti-cheat validation
const completeGameSchema = z.object({
  gameSessionId: z.string().min(4),
  nonce: z.string().min(6),
  score: z.number().int().min(0).max(5000),
  durationSecs: z.number().int().min(1).max(1800),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

router.post('/:slug/complete', async (req, res) => {
  const parsed = completeGameSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid game completion payload' });
    return;
  }

  const db = getDb();
  const rest = getGameRestaurant(res);
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }

  const gs = await ownedGameSession(req, rest.id, parsed.data.gameSessionId, parsed.data.nonce) as
    | {
        id: string;
        loyalty_account_id: string;
        table_session_id: string | null;
        customer_session_id: string | null;
        game_code: string;
        player_name: string;
        status: string;
        started_at: string;
      }
    | undefined;

  if (!gs) {
    res.status(403).json({ error: 'Invalid game session' });
    return;
  }
  if (gs.status === 'COMPLETED') {
    res.status(409).json({ error: 'Duplicate score submission blocked' });
    return;
  }

  const gameCfg = await db
    .prepare('SELECT base_points, duration_secs FROM games WHERE restaurant_id = ? AND code = ?')
    .get(rest.id, gs.game_code) as { base_points: number; duration_secs: number } | undefined;

  // Anti-cheat score cap based on game type
  const maxAllowedScore = 1500;
  const validatedScore = Math.min(maxAllowedScore, Math.max(0, parsed.data.score));
  const pointsAwarded = Math.min(120, Math.max(5, Math.round((gameCfg?.base_points ?? 25) + validatedScore / 15)));

  const outcome = await withTransaction(async (txDb) => {
    await txDb.prepare("UPDATE game_sessions SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP::text WHERE id = ?").run(gs.id);

    await txDb
      .prepare(
        `INSERT INTO game_scores (id, restaurant_id, game_session_id, loyalty_account_id, table_session_id, game_code, player_name, score, points_awarded, duration_secs, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `sc_${crypto.randomBytes(6).toString('hex')}`,
        rest.id,
        gs.id,
        gs.loyalty_account_id,
        gs.table_session_id,
        gs.game_code,
        gs.player_name,
        validatedScore,
        pointsAwarded,
        parsed.data.durationSecs,
        JSON.stringify(parsed.data.metadata ?? {})
      );

    await txDb
      .prepare("UPDATE loyalty_accounts SET points = points + ?, lifetime_points = lifetime_points + ?, updated_at = CURRENT_TIMESTAMP::text WHERE id = ?")
      .run(pointsAwarded, pointsAwarded, gs.loyalty_account_id);

    const updatedAcc = await txDb.prepare('SELECT * FROM loyalty_accounts WHERE id = ?').get(gs.loyalty_account_id) as {
      id: string;
      points: number;
      lifetime_points: number;
    };
    const newLevel = computeLevel(updatedAcc.lifetime_points);
    await txDb.prepare('UPDATE loyalty_accounts SET level = ? WHERE id = ?').run(newLevel, gs.loyalty_account_id);

    await txDb
      .prepare(
        `INSERT INTO loyalty_transactions (id, restaurant_id, loyalty_account_id, type, points_delta, source, reference_id, note)
         VALUES (?, ?, ?, 'EARN', ?, ?, ?, ?)`
      )
      .run(
        `lt_${crypto.randomBytes(5).toString('hex')}`,
        rest.id,
        gs.loyalty_account_id,
        pointsAwarded,
        gs.game_code,
        gs.id,
        `Earned from ${gs.game_code} (score ${validatedScore})`
      );

    const unlocked: Array<{ title: string; pointsBonus: number }> = [];
    const a1 = await unlockAchievementIfEligible(txDb, rest.id, gs.loyalty_account_id, 'FIRST_PLAY');
    if (a1) unlocked.push(a1);
    if (gs.game_code === 'SPICE_QUIZ' && validatedScore >= 80) {
      const a2 = await unlockAchievementIfEligible(txDb, rest.id, gs.loyalty_account_id, 'SPICE_MASTER');
      if (a2) unlocked.push(a2);
    }
    if ((gs.game_code === 'CATCH_FOOD' || gs.game_code === 'QUICK_TAP') && validatedScore >= 150) {
      const a3 = await unlockAchievementIfEligible(txDb, rest.id, gs.loyalty_account_id, 'ARCADE_PRO');
      if (a3) unlocked.push(a3);
    }

    const finalWallet = await txDb.prepare('SELECT * FROM loyalty_accounts WHERE id = ?').get(gs.loyalty_account_id);
    return { score: validatedScore, pointsAwarded, unlockedAchievements: unlocked, wallet: finalWallet };
  });

  res.json(outcome);
});

// Server-authoritative Spin & Win wheel RNG + coupon generation
router.post('/:slug/spin', async (req, res) => {
  const parsed = z.object({
    playerName: z.string().max(80).optional(),
    tableSessionId: z.string().min(3).max(100),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid spin request' });
    return;
  }
  const { playerName, tableSessionId } = parsed.data;
  const db = getDb();
  const rest = getGameRestaurant(res, true);
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }
  const customerSession = await authenticateTableSession(req, rest.id, tableSessionId);
  if (!customerSession) {
    res.status(403).json({ error: 'Customer session expired or unauthorized' });
    return;
  }

  const spinCfg = await db
    .prepare("SELECT is_enabled, daily_limit FROM games WHERE restaurant_id = ? AND code = 'SPIN_WIN'")
    .get(rest.id) as { is_enabled: number; daily_limit: number } | undefined;

  if (!spinCfg || spinCfg.is_enabled !== 1) {
    res.status(403).json({ error: 'Spin & Win is disabled by this restaurant' });
    return;
  }

  const wallet = await getOrCreateLoyaltyAccount(rest.id, customerSession.id, playerName || 'Guest');

  const spinsToday = await db
    .prepare(
      `SELECT COUNT(*) as cnt FROM loyalty_transactions
       WHERE loyalty_account_id = ? AND source = 'SPIN_WIN' AND created_at::timestamp::date = CURRENT_DATE`
    )
    .get(wallet.id) as { cnt: number };

  const dailyLimit = spinCfg.daily_limit || 3;
  if (spinsToday.cnt >= dailyLimit) {
    res.status(429).json({ error: `Daily spin limit (${dailyLimit}) reached. Come back tomorrow!` });
    return;
  }

  const slices = await db
    .prepare('SELECT * FROM spin_wheel_slices WHERE restaurant_id = ? AND is_active = 1')
    .all(rest.id) as Array<{
    id: string;
    label: string;
    reward_type: string;
    value: number;
    color: string;
    weight: number;
  }>;

  if (slices.length === 0) {
    res.status(400).json({ error: 'No spin wheel prizes configured' });
    return;
  }

  // Cryptographically secure weighted random selection on server
  const totalWeight = slices.reduce((acc, s) => acc + Math.max(1, s.weight), 0);
  let roll = crypto.randomInt(0, totalWeight);
  let chosenIdx = 0;
  for (let i = 0; i < slices.length; i++) {
    roll -= Math.max(1, slices[i].weight);
    if (roll < 0) {
      chosenIdx = i;
      break;
    }
  }
  const winningSlice = slices[chosenIdx];

  const result = await withTransaction(async (txDb) => {
    let generatedCoupon: Record<string, unknown> | null = null;
    let pointsWon = 0;

    if (winningSlice.reward_type === 'BONUS_POINTS') {
      pointsWon = Math.round(winningSlice.value);
      await txDb
        .prepare("UPDATE loyalty_accounts SET points = points + ?, lifetime_points = lifetime_points + ?, updated_at = CURRENT_TIMESTAMP::text WHERE id = ?")
        .run(pointsWon, pointsWon, wallet.id);
    } else if (winningSlice.reward_type !== 'NONE') {
      const cpnCode = `SPIN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const cpnId = `cpn_${crypto.randomBytes(6).toString('hex')}`;
      await txDb
        .prepare(
          `INSERT INTO coupons (id, restaurant_id, code, title, reward_type, value, min_order_amount, loyalty_account_id, table_session_id, expires_at, source)
           VALUES (?, ?, ?, ?, ?, ?, 200, ?, ?, (CURRENT_TIMESTAMP + INTERVAL '7 days')::text, 'SPIN_WIN')`
        )
        .run(cpnId, rest.id, cpnCode, winningSlice.label, winningSlice.reward_type, winningSlice.value, wallet.id, tableSessionId ?? null);
      generatedCoupon = await txDb.prepare('SELECT * FROM coupons WHERE id = ?').get(cpnId) as Record<string, unknown>;
    }

    await txDb
      .prepare(
        `INSERT INTO loyalty_transactions (id, restaurant_id, loyalty_account_id, type, points_delta, source, reference_id, note)
         VALUES (?, ?, ?, 'EARN', ?, 'SPIN_WIN', ?, ?)`
      )
      .run(`lt_${crypto.randomBytes(5).toString('hex')}`, rest.id, wallet.id, pointsWon, winningSlice.id, `Spin & Win: ${winningSlice.label}`);

    const unlocked = await unlockAchievementIfEligible(txDb, rest.id, wallet.id, 'SPIN_LUCKY');
    const updatedWallet = await txDb.prepare('SELECT * FROM loyalty_accounts WHERE id = ?').get(wallet.id);

    return {
      sliceIndex: chosenIdx,
      slice: {
        id: winningSlice.id,
        label: winningSlice.label,
        reward_type: winningSlice.reward_type,
        value: winningSlice.value,
        color: winningSlice.color,
      },
      coupon: generatedCoupon,
      pointsAwarded: pointsWon,
      unlockedAchievement: unlocked,
      remainingSpins: Math.max(0, dailyLimit - (spinsToday.cnt + 1)),
      wallet: updatedWallet,
    };
  });

  if (result.coupon) {
    await dispatchNotification({
      restaurantId: rest.id,
      tableSessionId: tableSessionId ?? null,
      type: 'GAME_REWARD',
      title: `Won ${winningSlice.label}!`,
      message: `Coupon ${(result.coupon as any).code} added to your Wait & Play wallet.`,
    });
  }

  res.json(result);
});

// Redeem loyalty points for a restaurant reward -> issues unique single-use coupon
router.post('/:slug/redeem', async (req, res) => {
  const parsed = z.object({
    rewardId: z.string().min(1).max(100),
    guestKey: z.string().max(120).optional(),
    tableSessionId: z.string().min(3).max(100),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid reward redemption request' });
    return;
  }
  const { rewardId, tableSessionId } = parsed.data;

  const rest = getGameRestaurant(res);
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }
  const customerSession = await authenticateTableSession(req, rest.id, tableSessionId);
  if (!customerSession) {
    res.status(403).json({ error: 'Customer session expired or unauthorized' });
    return;
  }

  try {
    const out = await withTransaction(async (txDb) => {
      const reward = await txDb
        .prepare('SELECT * FROM rewards WHERE id = ? AND restaurant_id = ? AND is_active = 1')
        .get(rewardId, rest.id) as
        | {
            id: string;
            title: string;
            reward_type: string;
            value: number;
            points_cost: number;
            min_order_amount: number;
            expiry_days: number;
            max_redemptions: number;
            redeemed_count: number;
          }
        | undefined;
      if (!reward) throw new Error('Reward not available');
      if (reward.redeemed_count >= reward.max_redemptions) throw new Error('Reward redemption cap reached');

      const wallet = await txDb
        .prepare('SELECT * FROM loyalty_accounts WHERE restaurant_id = ? AND guest_key = ?')
        .get(rest.id, customerSession.id) as { id: string; points: number } | undefined;
      if (!wallet) throw new Error('Loyalty wallet not found');
      if (wallet.points < reward.points_cost) {
        throw new Error(`Need ${reward.points_cost} points (you have ${wallet.points})`);
      }

      await txDb.prepare('UPDATE loyalty_accounts SET points = points - ? WHERE id = ?').run(reward.points_cost, wallet.id);
      await txDb.prepare('UPDATE rewards SET redeemed_count = redeemed_count + 1 WHERE id = ?').run(reward.id);

      const cpnCode = `RWD-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const cpnId = `cpn_${crypto.randomBytes(6).toString('hex')}`;
      await txDb
        .prepare(
          `INSERT INTO coupons (id, restaurant_id, code, title, reward_type, value, min_order_amount, loyalty_account_id, table_session_id, expires_at, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (CURRENT_TIMESTAMP + (?::int * INTERVAL '1 day'))::text, 'REWARD')`
        )
        .run(
          cpnId,
          rest.id,
          cpnCode,
          reward.title,
          reward.reward_type,
          reward.value,
          reward.min_order_amount,
          wallet.id,
          tableSessionId ?? null,
          reward.expiry_days
        );

      await txDb
        .prepare(
          `INSERT INTO loyalty_transactions (id, restaurant_id, loyalty_account_id, type, points_delta, source, reference_id, note)
           VALUES (?, ?, ?, 'REDEEM', ?, 'REWARD_REDEEM', ?, ?)`
        )
        .run(`lt_${crypto.randomBytes(5).toString('hex')}`, rest.id, wallet.id, -reward.points_cost, cpnId, `Redeemed: ${reward.title}`);

      return {
        coupon: await txDb.prepare('SELECT * FROM coupons WHERE id = ?').get(cpnId),
        wallet: await txDb.prepare('SELECT * FROM loyalty_accounts WHERE id = ?').get(wallet.id),
      };
    });

    res.status(201).json(out);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Redemption failed' });
  }
});

// Create or list Multiplayer Table Challenge rooms strictly scoped to active table session
router.get('/:slug/rooms', async (req, res) => {
  const tableSessionId = typeof req.query.tableSessionId === 'string' ? req.query.tableSessionId : undefined;
  const db = getDb();
  const rest = getGameRestaurant(res);
  if (!rest || !tableSessionId) {
    res.status(400).json({ error: 'Table session required' });
    return;
  }

  const session = await authenticateTableSession(req, rest.id, tableSessionId);
  if (!session) {
    res.status(403).json({ error: 'Unauthorized table session' });
    return;
  }

  const rooms = await db
    .prepare(
      `SELECT gr.*, (SELECT COUNT(*) FROM game_room_players grp WHERE grp.room_id = gr.id) as player_count
       FROM game_rooms gr
       WHERE gr.restaurant_id = ? AND gr.table_session_id = ? AND gr.status IN ('LOBBY','PLAYING')
       ORDER BY gr.created_at DESC LIMIT 10`
    )
    .all(rest.id, tableSessionId);

  res.json({ rooms });
});

router.post('/:slug/rooms', async (req, res) => {
  const parsed = z.object({
    tableSessionId: z.string().min(3).max(100),
    hostName: z.string().max(24).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid room request' });
    return;
  }
  const { tableSessionId, hostName } = parsed.data;
  const db = getDb();
  const rest = getGameRestaurant(res);
  if (!rest) {
    res.status(400).json({ error: 'Table session required' });
    return;
  }

  const session = await authenticateTableSession(req, rest.id, tableSessionId);
  if (!session) {
    res.status(403).json({ error: 'Unauthorized table session' });
    return;
  }

  const roomId = `room_${crypto.randomBytes(6).toString('hex')}`;
  const roomCode = crypto.randomBytes(2).toString('hex').toUpperCase() + crypto.randomInt(10, 99);

  await db.prepare(
    `INSERT INTO game_rooms (id, restaurant_id, table_id, table_session_id, room_code, game_code, host_name, status)
     VALUES (?, ?, ?, ?, ?, 'TABLE_CHALLENGE', ?, 'LOBBY')`
  ).run(roomId, rest.id, session.table_id, tableSessionId, roomCode, (hostName || 'Host').slice(0, 24));

  const room = await db.prepare('SELECT * FROM game_rooms WHERE id = ?').get(roomId);
  res.status(201).json({ room });
});

export default router;

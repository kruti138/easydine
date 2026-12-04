import {
  Award,
  Flame,
  Gamepad2,
  Gift,
  Sparkles,
  Ticket,
  Trophy,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { isSoundMuted, setSoundMuted } from '../../lib/sound';
import { ArcadeGames } from './ArcadeGames';
import { FoodPuzzleGame } from './FoodPuzzleGame';
import { MemoryMatchGame } from './MemoryMatchGame';
import { QuizGames } from './QuizGames';
import { SpinWinGame, type SpinSlice } from './SpinWinGame';
import { TableChallengeGame } from './TableChallengeGame';
import { WordScrambleGame } from './WordScrambleGame';

interface HubData {
  wallet: {
    id: string;
    points: number;
    lifetime_points: number;
    level: string;
    daily_streak: number;
  };
  games: Array<{
    id: string;
    code: string;
    title: string;
    tagline: string;
    category: string;
    description: string;
    is_enabled: number;
    base_points: number;
    difficulty: string;
  }>;
  campaigns: Array<{
    id: string;
    title: string;
    description: string;
    reward_text: string;
    promo_code: string;
  }>;
  rewards: Array<{
    id: string;
    title: string;
    description: string;
    reward_type: string;
    value: number;
    points_cost: number;
    min_order_amount: number;
  }>;
  spinSlices: SpinSlice[];
  remainingSpins: number;
  coupons: Array<{
    id: string;
    code: string;
    title: string;
    reward_type: string;
    value: number;
    min_order_amount: number;
    is_used: number;
    expires_at: string;
  }>;
  unlockedAchievements: Array<{ id: string; title: string; description: string; points_bonus: number }>;
  allAchievements: Array<{ id: string; title: string; description: string; points_bonus: number }>;
  leaderboard: Array<{ player_name: string; game_code: string; best_score: number; total_points: number }>;
}

interface WaitAndPlayHubProps {
  slug: string;
  tableNumber: string;
  tableSessionId: string;
  onApplyCoupon?: (code: string) => void;
}

export function WaitAndPlayHub({
  slug,
  tableNumber,
  tableSessionId,
  onApplyCoupon,
}: WaitAndPlayHubProps) {
  const [guestKey] = useState(() => `table_${tableSessionId.slice(0, 12)}`);
  const [playerName, setPlayerName] = useState(`Table ${tableNumber} Guest`);
  const [hub, setHub] = useState<HubData | null>(null);
  const [activeGame, setActiveGame] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<'GAMES' | 'WALLET' | 'LEADERBOARD'>('GAMES');
  const [lbPeriod, setLbPeriod] = useState<'ALL' | 'DAILY' | 'WEEKLY' | 'MONTHLY'>('ALL');
  const [muted, setMuted] = useState(isSoundMuted());
  const [redeemMsg, setRedeemMsg] = useState('');

  const loadHub = async (period = lbPeriod) => {
    try {
      const data = await apiFetch<HubData>(
        `/api/games/${slug}/hub?tableSessionId=${encodeURIComponent(tableSessionId)}&playerName=${encodeURIComponent(
          playerName
        )}&period=${period}`
      );
      setHub(data);
    } catch {
      // handled gracefully
    }
  };

  useEffect(() => {
    loadHub();
  }, [slug, lbPeriod]);

  const toggleSound = () => {
    const next = !muted;
    setMuted(next);
    setSoundMuted(next);
  };

  const handleRedeem = async (rewardId: string) => {
    setRedeemMsg('');
    try {
      const res = await apiFetch<{ coupon: { code: string; title: string } }>(`/api/games/${slug}/redeem`, {
        method: 'POST',
        body: JSON.stringify({ rewardId, guestKey, tableSessionId }),
      });
      setRedeemMsg(`Unlocked coupon ${res.coupon.code} (${res.coupon.title})!`);
      loadHub();
    } catch (err) {
      setRedeemMsg(err instanceof Error ? err.message : 'Unable to redeem reward');
    }
  };

  if (!hub) {
    return <div className="p-8 text-center text-zinc-400 text-sm">Loading Wait &amp; Play Arcade...</div>;
  }

  const renderActiveGame = () => {
    const back = () => {
      setActiveGame(null);
      loadHub();
    };
    const refresh = () => loadHub();

    switch (activeGame) {
      case 'SPICE_QUIZ':
      case 'GUESS_THE_DISH':
      case 'FOOD_TRIVIA': {
        const meta = hub.games.find((g) => g.code === activeGame);
        return (
          <QuizGames
            slug={slug}
            gameCode={activeGame}
            title={meta?.title || activeGame}
            guestKey={guestKey}
            playerName={playerName}
            tableSessionId={tableSessionId}
            onFinished={refresh}
            onBack={back}
          />
        );
      }
      case 'SPIN_WIN':
        return (
          <SpinWinGame
            slug={slug}
            slices={hub.spinSlices}
            remainingSpins={hub.remainingSpins}
            guestKey={guestKey}
            playerName={playerName}
            tableSessionId={tableSessionId}
            onSpinComplete={refresh}
            onBack={back}
          />
        );
      case 'MEMORY_MATCH':
        return (
          <MemoryMatchGame
            slug={slug}
            guestKey={guestKey}
            playerName={playerName}
            tableSessionId={tableSessionId}
            onFinished={refresh}
            onBack={back}
          />
        );
      case 'FOOD_PUZZLE':
        return (
          <FoodPuzzleGame
            slug={slug}
            guestKey={guestKey}
            playerName={playerName}
            tableSessionId={tableSessionId}
            onFinished={refresh}
            onBack={back}
          />
        );
      case 'TABLE_CHALLENGE':
        return (
          <TableChallengeGame
            slug={slug}
            tableNumber={tableNumber}
            tableSessionId={tableSessionId}
            defaultPlayerName={playerName}
            onBack={back}
          />
        );
      case 'QUICK_TAP':
      case 'CATCH_FOOD':
        return (
          <ArcadeGames
            slug={slug}
            mode={activeGame}
            guestKey={guestKey}
            playerName={playerName}
            tableSessionId={tableSessionId}
            onFinished={refresh}
            onBack={back}
          />
        );
      case 'WORD_SCRAMBLE':
        return (
          <WordScrambleGame
            slug={slug}
            guestKey={guestKey}
            playerName={playerName}
            tableSessionId={tableSessionId}
            onFinished={refresh}
            onBack={back}
          />
        );
      default:
        return null;
    }
  };

  if (activeGame) {
    return <div className="py-2">{renderActiveGame()}</div>;
  }

  const enabledGames = hub.games.filter((g) => g.is_enabled === 1);
  const unlockedIds = new Set(hub.unlockedAchievements.map((a) => a.id));

  return (
    <div className="space-y-6">
      {/* Arcade Hero Header */}
      <div className="rounded-2xl bg-gradient-to-br from-zinc-900 via-zinc-900 to-orange-950/50 border border-orange-500/25 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-xs font-semibold tracking-wider text-orange-400 mb-1">WAIT &amp; PLAY ARCADE</div>
            <h2 className="text-2xl font-extrabold text-white tracking-tight">DON&apos;T JUST WAIT. HAVE FUN!</h2>
            <p className="text-xs text-zinc-400 mt-1">
              Play solo or challenge Table {tableNumber} friends while our chefs fire your dishes.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <input
              type="text"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              aria-label="Player Display Name"
              className="w-36 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white focus:outline-none focus:border-orange-500"
            />
            <button
              onClick={toggleSound}
              className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-300 hover:text-white"
              title={muted ? 'Unmute Sound FX' : 'Mute Sound FX'}
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-orange-400" />}
            </button>
          </div>
        </div>

        {/* Loyalty Wallet Bar */}
        <div className="grid grid-cols-3 gap-3 mt-5 pt-4 border-t border-zinc-800/80">
          <div>
            <div className="text-[11px] text-zinc-400">Loyalty Points</div>
            <div className="text-xl font-bold font-mono text-orange-400">{hub.wallet.points}</div>
          </div>
          <div>
            <div className="text-[11px] text-zinc-400">Player Tier</div>
            <div className="text-sm font-semibold text-white mt-0.5">{hub.wallet.level}</div>
          </div>
          <div>
            <div className="text-[11px] text-zinc-400">Daily Streak</div>
            <div className="text-sm font-semibold text-amber-300 flex items-center gap-1 mt-0.5">
              <Flame className="w-4 h-4" /> {hub.wallet.daily_streak} day(s)
            </div>
          </div>
        </div>
      </div>

      {/* Active Campaigns */}
      {hub.campaigns.length > 0 && (
        <div className="grid sm:grid-cols-3 gap-3">
          {hub.campaigns.map((c) => (
            <div key={c.id} className="p-3.5 rounded-xl bg-zinc-900 border border-zinc-800">
              <div className="text-xs font-semibold text-orange-400 mb-0.5">{c.reward_text}</div>
              <div className="text-sm font-bold text-white">{c.title}</div>
              <p className="text-xs text-zinc-400 mt-1">{c.description}</p>
            </div>
          ))}
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex items-center gap-2 bg-zinc-900 p-1 rounded-xl border border-zinc-800 w-fit">
        {[
          { key: 'GAMES', label: `Games (${enabledGames.length})`, icon: Gamepad2 },
          { key: 'WALLET', label: `Rewards & Coupons (${hub.coupons.filter((c) => !c.is_used).length})`, icon: Gift },
          { key: 'LEADERBOARD', label: 'Leaderboard', icon: Trophy },
        ].map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.key}
              onClick={() => setSubTab(tab.key as any)}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                subTab === tab.key ? 'bg-orange-500 text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {tab.label}
            </button>
          );
        })}
      </div>

      {subTab === 'GAMES' && (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {enabledGames.map((g) => (
            <div
              key={g.id}
              className="bg-zinc-900 border border-zinc-800 hover:border-orange-500/50 rounded-2xl p-4 flex flex-col justify-between transition-colors"
            >
              <div>
                <div className="flex items-center justify-between text-xs text-zinc-400 mb-2">
                  <span>{g.category}</span>
                  <span className="font-mono text-emerald-400">+{g.base_points} pts</span>
                </div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  {g.code === 'TABLE_CHALLENGE' && <Users className="w-4 h-4 text-orange-400" />}
                  {g.code === 'SPIN_WIN' && <Sparkles className="w-4 h-4 text-amber-400" />}
                  {g.title}
                </h3>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed">{g.description}</p>
              </div>
              <button
                onClick={() => setActiveGame(g.code)}
                className="mt-4 w-full py-2.5 rounded-xl bg-zinc-950 hover:bg-orange-500 border border-zinc-800 hover:border-orange-500 text-zinc-100 text-xs font-semibold transition-colors"
              >
                Play {g.title}
              </button>
            </div>
          ))}
        </div>
      )}

      {subTab === 'WALLET' && (
        <div className="space-y-6">
          {redeemMsg && (
            <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-sm">
              {redeemMsg}
            </div>
          )}

          {/* Redeem Rewards */}
          <div>
            <h3 className="text-base font-bold text-white mb-3">Redeem Loyalty Points</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              {hub.rewards.map((r) => (
                <div key={r.id} className="p-4 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-bold text-white">{r.title}</div>
                    <p className="text-xs text-zinc-400 mt-0.5">{r.description}</p>
                    <div className="text-[11px] font-mono text-orange-400 mt-1.5">{r.points_cost} pts required</div>
                  </div>
                  <button
                    disabled={hub.wallet.points < r.points_cost}
                    onClick={() => handleRedeem(r.id)}
                    className="px-3.5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white text-xs font-semibold shrink-0"
                  >
                    Redeem
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Coupon Wallet */}
          <div>
            <h3 className="text-base font-bold text-white mb-3">My Coupon Wallet</h3>
            {hub.coupons.length === 0 ? (
              <p className="text-xs text-zinc-500">Play games or spin the wheel to earn table coupons.</p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-3">
                {hub.coupons.map((c) => (
                  <div
                    key={c.id}
                    className={`p-4 rounded-xl border flex items-center justify-between gap-3 ${
                      c.is_used ? 'bg-zinc-950 border-zinc-800 opacity-50' : 'bg-zinc-900 border-emerald-500/30'
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-1.5 font-mono text-sm font-bold text-emerald-400">
                        <Ticket className="w-4 h-4" /> {c.code}
                      </div>
                      <div className="text-xs text-white font-medium mt-0.5">{c.title}</div>
                      <div className="text-[11px] text-zinc-400">Min order ₹{c.min_order_amount}</div>
                    </div>
                    {!c.is_used && onApplyCoupon ? (
                      <button
                        onClick={() => onApplyCoupon(c.code)}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                      >
                        Apply
                      </button>
                    ) : (
                      <span className="text-xs text-zinc-500">{c.is_used ? 'Used' : 'Active'}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Achievements */}
          <div>
            <h3 className="text-base font-bold text-white mb-3">Achievements</h3>
            <div className="grid sm:grid-cols-3 gap-2.5">
              {hub.allAchievements.map((a) => {
                const unlocked = unlockedIds.has(a.id);
                return (
                  <div
                    key={a.id}
                    className={`p-3.5 rounded-xl border ${
                      unlocked ? 'bg-amber-500/10 border-amber-500/30' : 'bg-zinc-950 border-zinc-800 opacity-60'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-bold text-white">
                      <Award className={`w-4 h-4 ${unlocked ? 'text-amber-400' : 'text-zinc-600'}`} />
                      {a.title}
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-1">{a.description}</p>
                    <div className="text-[11px] font-mono text-amber-300 mt-1.5">
                      {unlocked ? 'Unlocked' : `+${a.points_bonus} pts`}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {subTab === 'LEADERBOARD' && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h3 className="text-base font-bold text-white">Table &amp; Restaurant Leaderboard</h3>
            <div className="flex gap-1 bg-zinc-950 p-1 rounded-lg border border-zinc-800">
              {(['ALL', 'DAILY', 'WEEKLY', 'MONTHLY'] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => setLbPeriod(p)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium ${
                    lbPeriod === p ? 'bg-orange-500 text-white' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            {hub.leaderboard.length === 0 ? (
              <p className="text-xs text-zinc-500 py-4 text-center">No scores recorded in this period yet.</p>
            ) : (
              hub.leaderboard.map((row, idx) => (
                <div
                  key={`${row.player_name}-${row.game_code}-${idx}`}
                  className="flex items-center justify-between px-4 py-3 rounded-xl bg-zinc-950 border border-zinc-800 text-sm"
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs text-zinc-500 w-6">#{idx + 1}</span>
                    <div>
                      <div className="font-semibold text-white">{row.player_name}</div>
                      <div className="text-[11px] text-zinc-400">{row.game_code.replace(/_/g, ' ')}</div>
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-orange-400 font-bold">{row.best_score}</div>
                    <div className="text-[11px] text-emerald-400">+{row.total_points} pts</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

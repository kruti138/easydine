import { EdButton as GlobalButton } from '../ui/Primitives';
import { FeatureLocked } from '../ui/FeatureLocked';
import type { LanguageCode } from '../../lib/i18n';
import { classifySubscriptionError } from '../../lib/subscription-restrictions';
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
  lang?: LanguageCode;
  onBackToMenu?: () => void;
  onApplyCoupon?: (code: string) => void;
}

export function WaitAndPlayHub({
  slug,
  tableNumber,
  tableSessionId,
  lang,
  onBackToMenu,
  onApplyCoupon,
}: WaitAndPlayHubProps) {
  const [guestKey] = useState(() => `table_${tableSessionId.slice(0, 12)}`);
  const [playerName, setPlayerName] = useState(`Table ${tableNumber} Guest`);
  const [hub, setHub] = useState<HubData | null>(null);
  const [hubUnavailable, setHubUnavailable] = useState(false);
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
      setHubUnavailable(false);
      setHub(data);
    } catch (error) {
      const classified = classifySubscriptionError(error, 'CUSTOMER_GAMES', lang);
      if (
        classified.kind === 'CUSTOMER_FEATURE_UNAVAILABLE' ||
        classified.kind === 'FEATURE_LOCKED' ||
        classified.kind === 'SUBSCRIPTION_EXPIRED' ||
        classified.kind === 'SUBSCRIPTION_SUSPENDED' ||
        classified.kind === 'PERMISSION_DENIED'
      ) {
        setHubUnavailable(true);
      }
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

  if (hubUnavailable) {
    return (
      <FeatureLocked
        feature="CUSTOMER_GAMES"
        role="CUSTOMER"
        lang={lang}
        onBackToMenu={onBackToMenu}
      />
    );
  }

  if (!hub) {
    return (
      <div className="p-8 rounded-2xl bg-white border border-[#E5E7EB] text-center text-[#686B78] text-sm">
        Loading Wait &amp; Play Arcade...
      </div>
    );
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
    return (
      <div className="py-2 rounded-3xl bg-[#202124] p-4 sm:p-6 text-[#202124]">
        {renderActiveGame()}
      </div>
    );
  }

  const enabledGames = hub.games.filter((g) => g.is_enabled === 1);
  const unlockedIds = new Set(hub.unlockedAchievements.map((a) => a.id));

  return (
    <div className="space-y-6">
      {/* Arcade Hero Header */}
      <div className="rounded-3xl bg-gradient-to-br from-[#FFF3E8] via-white to-[#ECFDF5] border border-[#FC8019]/25 p-5 sm:p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-xs font-bold tracking-wider text-[#C45100] mb-1 uppercase">Wait &amp; Play Arcade</div>
            <h2 className="text-xl sm:text-2xl font-extrabold text-[#202124] tracking-tight">
              Good Food Takes Time. Enjoy a Game While You Wait!
            </h2>
            <p className="text-xs text-[#686B78] mt-1">
              Play solo or challenge Table {tableNumber} friends while our chefs prepare your dishes.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              aria-label="Player Display Name"
              className="w-36 px-3 py-2 rounded-xl bg-white border border-[#E5E7EB] text-xs font-semibold text-[#202124] focus:outline-none focus:border-[#FC8019]"
            />
            <GlobalButton unstyled
              type="button"
              onClick={toggleSound}
              className="p-2.5 rounded-xl bg-white border border-[#E5E7EB] text-[#686B78] hover:text-[#202124] cursor-pointer"
              title={muted ? 'Unmute Sound FX' : 'Mute Sound FX'}
              aria-label={muted ? 'Unmute Sound FX' : 'Mute Sound FX'}
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-[#FC8019]" />}
            </GlobalButton>
          </div>
        </div>

        {/* Loyalty Wallet Bar */}
        <div className="grid grid-cols-3 gap-3 mt-5 pt-4 border-t border-[#E5E7EB]">
          <div>
            <div className="text-[11px] text-[#686B78]">Loyalty Points</div>
            <div className="text-xl font-extrabold font-mono text-[#C45100]">{hub.wallet.points}</div>
          </div>
          <div>
            <div className="text-[11px] text-[#686B78]">Player Tier</div>
            <div className="text-sm font-bold text-[#202124] mt-0.5">{hub.wallet.level}</div>
          </div>
          <div>
            <div className="text-[11px] text-[#686B78]">Daily Streak</div>
            <div className="text-sm font-bold text-[#15803D] flex items-center gap-1 mt-0.5">
              <Flame className="w-4 h-4 text-[#FC8019]" /> {hub.wallet.daily_streak} day(s)
            </div>
          </div>
        </div>
      </div>

      {/* Active Campaigns */}
      {hub.campaigns.length > 0 && (
        <div className="grid sm:grid-cols-3 gap-3">
          {hub.campaigns.map((c) => (
            <div key={c.id} className="p-4 rounded-2xl bg-white border border-[#E5E7EB] shadow-xs">
              <div className="text-xs font-bold text-[#C45100] mb-0.5">{c.reward_text}</div>
              <div className="text-sm font-bold text-[#202124]">{c.title}</div>
              <p className="text-xs text-[#686B78] mt-1">{c.description}</p>
            </div>
          ))}
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex items-center gap-1.5 bg-white p-1.5 rounded-2xl border border-[#E5E7EB] w-fit overflow-x-auto max-w-full">
        {[
          { key: 'GAMES', label: `Games (${enabledGames.length})`, icon: Gamepad2 },
          { key: 'WALLET', label: `Rewards (${hub.coupons.filter((c) => !c.is_used).length})`, icon: Gift },
          { key: 'LEADERBOARD', label: 'Leaderboard', icon: Trophy },
        ].map((tab) => {
          const Icon = tab.icon;
          return (
            <GlobalButton unstyled
              key={tab.key}
              type="button"
              onClick={() => setSubTab(tab.key as any)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                subTab === tab.key ? 'bg-[#FC8019] text-white' : 'text-[#686B78] hover:text-[#202124]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {tab.label}
            </GlobalButton>
          );
        })}
      </div>

      {subTab === 'GAMES' && (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {enabledGames.map((g) => (
            <div
              key={g.id}
              className="bg-white border border-[#E5E7EB] hover:border-[#FC8019] rounded-2xl p-4 flex flex-col justify-between transition-all shadow-xs"
            >
              <div>
                <div className="flex items-center justify-between text-xs text-[#686B78] mb-2">
                  <span className="font-semibold">{g.category}</span>
                  <span className="font-mono font-bold text-[#15803D]">+{g.base_points} pts</span>
                </div>
                <h3 className="text-base font-bold text-[#202124] flex items-center gap-2">
                  {g.code === 'TABLE_CHALLENGE' && <Users className="w-4 h-4 text-[#FC8019]" />}
                  {g.code === 'SPIN_WIN' && <Sparkles className="w-4 h-4 text-[#FC8019]" />}
                  {g.title}
                </h3>
                <p className="text-xs text-[#686B78] mt-1 leading-relaxed">{g.description}</p>
              </div>
              <GlobalButton unstyled
                type="button"
                onClick={() => setActiveGame(g.code)}
                className="mt-4 w-full py-2.5 rounded-xl bg-[#FFF3E8] hover:bg-[#FC8019] border border-[#FC8019]/25 text-[#C45100] hover:text-[#202124] text-xs font-bold transition-colors cursor-pointer"
              >
                Play {g.title}
              </GlobalButton>
            </div>
          ))}
        </div>
      )}

      {subTab === 'WALLET' && (
        <div className="space-y-6">
          {redeemMsg && (
            <div className="p-3 rounded-xl bg-[#ECFDF5] border border-[#16803C]/25 text-[#15803D] text-sm font-medium">
              {redeemMsg}
            </div>
          )}

          <div>
            <h3 className="text-base font-bold text-[#202124] mb-3">Redeem Loyalty Points</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              {hub.rewards.map((r) => (
                <div key={r.id} className="p-4 rounded-2xl bg-white border border-[#E5E7EB] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-bold text-[#202124]">{r.title}</div>
                    <p className="text-xs text-[#686B78] mt-0.5">{r.description}</p>
                    <div className="text-[11px] font-mono font-bold text-[#C45100] mt-1.5">{r.points_cost} pts required</div>
                  </div>
                  <GlobalButton unstyled
                    type="button"
                    disabled={hub.wallet.points < r.points_cost}
                    onClick={() => handleRedeem(r.id)}
                    className="px-3.5 py-2 rounded-xl bg-[#FC8019] hover:bg-[#E86D0C] disabled:opacity-40 text-white text-xs font-bold shrink-0 cursor-pointer"
                  >
                    Redeem
                  </GlobalButton>
                </div>
              ))}
            </div>
          </div>

          <div>
            <h3 className="text-base font-bold text-[#202124] mb-3">My Coupon Wallet</h3>
            {hub.coupons.length === 0 ? (
              <p className="text-xs text-[#686B78]">Play games or spin the wheel to earn table coupons.</p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-3">
                {hub.coupons.map((c) => (
                  <div
                    key={c.id}
                    className={`p-4 rounded-2xl border flex items-center justify-between gap-3 ${
                      c.is_used ? 'bg-[#F7F8FA] border-[#E5E7EB] opacity-55' : 'bg-[#ECFDF5] border-[#16803C]/25'
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-1.5 font-mono text-sm font-bold text-[#15803D]">
                        <Ticket className="w-4 h-4" /> {c.code}
                      </div>
                      <div className="text-xs text-[#202124] font-semibold mt-0.5">{c.title}</div>
                      <div className="text-[11px] text-[#686B78]">Min order ₹{c.min_order_amount}</div>
                    </div>
                    {!c.is_used && onApplyCoupon ? (
                      <GlobalButton unstyled
                        type="button"
                        onClick={() => onApplyCoupon(c.code)}
                        className="px-3 py-1.5 rounded-lg bg-[#16803C] hover:bg-[#15803D] text-white text-xs font-bold cursor-pointer"
                      >
                        Apply
                      </GlobalButton>
                    ) : (
                      <span className="text-xs text-[#686B78]">{c.is_used ? 'Used' : 'Active'}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <h3 className="text-base font-bold text-[#202124] mb-3">Achievements</h3>
            <div className="grid sm:grid-cols-3 gap-2.5">
              {hub.allAchievements.map((a) => {
                const unlocked = unlockedIds.has(a.id);
                return (
                  <div
                    key={a.id}
                    className={`p-3.5 rounded-2xl border ${
                      unlocked ? 'bg-[#FFF3E8] border-[#FC8019]/30' : 'bg-white border-[#E5E7EB] opacity-65'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-bold text-[#202124]">
                      <Award className={`w-4 h-4 ${unlocked ? 'text-[#FC8019]' : 'text-[#8A8D98]'}`} />
                      {a.title}
                    </div>
                    <p className="text-[11px] text-[#686B78] mt-1">{a.description}</p>
                    <div className="text-[11px] font-mono font-bold text-[#C45100] mt-1.5">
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
        <div className="bg-white border border-[#E5E7EB] rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h3 className="text-base font-bold text-[#202124]">Table &amp; Restaurant Leaderboard</h3>
            <div className="flex gap-1 bg-[#F7F8FA] p-1 rounded-xl border border-[#E5E7EB]">
              {(['ALL', 'DAILY', 'WEEKLY', 'MONTHLY'] as const).map((p) => (
                <GlobalButton unstyled
                  key={p}
                  type="button"
                  onClick={() => setLbPeriod(p)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                    lbPeriod === p ? 'bg-[#FC8019] text-white' : 'text-[#686B78] hover:text-[#202124]'
                  }`}
                >
                  {p}
                </GlobalButton>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            {hub.leaderboard.length === 0 ? (
              <p className="text-xs text-[#686B78] py-4 text-center">No scores recorded in this period yet.</p>
            ) : (
              hub.leaderboard.map((row, idx) => (
                <div
                  key={`${row.player_name}-${row.game_code}-${idx}`}
                  className="flex items-center justify-between px-4 py-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-sm"
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs text-[#686B78] w-6">#{idx + 1}</span>
                    <div>
                      <div className="font-bold text-[#202124]">{row.player_name}</div>
                      <div className="text-[11px] text-[#686B78]">{row.game_code.replace(/_/g, ' ')}</div>
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-[#C45100] font-bold">{row.best_score}</div>
                    <div className="text-[11px] text-[#15803D]">+{row.total_points} pts</div>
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

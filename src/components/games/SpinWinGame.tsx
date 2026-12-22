import { EdButton as GlobalButton } from '../ui/Primitives';
import { Gift, RotateCw, Sparkles, Ticket } from 'lucide-react';
import { useState } from 'react';
import { apiFetch } from '../../lib/api';
import { soundFx } from '../../lib/sound';

export interface SpinSlice {
  id: string;
  label: string;
  reward_type: string;
  value: number;
  color: string;
}

interface SpinWinGameProps {
  slug: string;
  slices: SpinSlice[];
  remainingSpins: number;
  guestKey: string;
  playerName: string;
  tableSessionId?: string;
  onSpinComplete: () => void;
  onBack: () => void;
}

export function SpinWinGame({
  slug,
  slices,
  remainingSpins,
  guestKey,
  playerName,
  tableSessionId,
  onSpinComplete,
  onBack,
}: SpinWinGameProps) {
  const [spinning, setSpinning] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [spinsLeft, setSpinsLeft] = useState(remainingSpins);
  const [result, setResult] = useState<{
    slice: SpinSlice;
    coupon: { code: string; title: string; expires_at: string } | null;
    pointsAwarded: number;
  } | null>(null);
  const [error, setError] = useState('');

  const count = Math.max(1, slices.length);
  const segAngle = 360 / count;

  const handleSpin = async () => {
    if (spinning || spinsLeft <= 0) return;
    setError('');
    setResult(null);
    setSpinning(true);
    soundFx.tap();

    try {
      const res = await apiFetch<{
        sliceIndex: number;
        slice: SpinSlice;
        coupon: { code: string; title: string; expires_at: string } | null;
        pointsAwarded: number;
        remainingSpins: number;
      }>(`/api/games/${slug}/spin`, {
        method: 'POST',
        body: JSON.stringify({ guestKey, playerName, tableSessionId }),
      });

      // Align winning slice to top pointer (0 deg)
      const targetCenterAngle = res.sliceIndex * segAngle + segAngle / 2;
      const desiredMod = (360 - targetCenterAngle) % 360;
      const currentMod = rotation % 360;
      const extraSpins = 5 * 360;
      const nextRot = rotation + extraSpins + ((desiredMod - currentMod + 360) % 360);

      setRotation(nextRot);
      setSpinsLeft(res.remainingSpins);

      setTimeout(() => {
        setSpinning(false);
        setResult({
          slice: res.slice,
          coupon: res.coupon,
          pointsAwarded: res.pointsAwarded,
        });
        if (res.slice.reward_type !== 'NONE') {
          soundFx.win();
        } else {
          soundFx.wrong();
        }
        onSpinComplete();
      }, 4200);
    } catch (err) {
      setSpinning(false);
      setError(err instanceof Error ? err.message : 'Unable to spin right now');
    }
  };

  const polarToCartesian = (cx: number, cy: number, r: number, angleDeg: number) => {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad),
    };
  };

  return (
    <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-xl mx-auto">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-xl font-bold text-[#202124]">Spin &amp; Win Rewards</h3>
          <p className="text-xs text-[#686B78]">Server-verified prize wheel · {spinsLeft} spins left today</p>
        </div>
        <GlobalButton unstyled onClick={onBack} className="text-sm text-[#686B78] hover:text-[#202124] px-3 py-1.5 rounded-lg bg-[#F3F4F6]">
          Back
        </GlobalButton>
      </div>

      <div className="relative flex flex-col items-center my-6">
        {/* Top Pointer */}
        <div className="w-0 h-0 border-l-[12px] border-l-transparent border-r-[12px] border-r-transparent border-t-[20px] border-t-orange-400 z-10 -mb-2 drop-shadow" />

        <div className="relative w-72 h-72 sm:w-80 sm:h-80 rounded-full p-2 bg-[#F9FAFB] border-4 border-[#E5E7EB] shadow-2xl">
          <svg
            viewBox="0 0 300 300"
            className="w-full h-full"
            style={{
              transform: `rotate(${rotation}deg)`,
              transition: spinning ? 'transform 4.1s cubic-bezier(0.15, 0.85, 0.15, 1)' : 'none',
            }}
          >
            {slices.map((s, idx) => {
              const startAngle = idx * segAngle;
              const endAngle = startAngle + segAngle;
              const p1 = polarToCartesian(150, 150, 145, endAngle);
              const p2 = polarToCartesian(150, 150, 145, startAngle);
              const largeArc = segAngle > 180 ? 1 : 0;
              const d = `M 150 150 L ${p1.x} ${p1.y} A 145 145 0 ${largeArc} 0 ${p2.x} ${p2.y} Z`;
              const midAngle = startAngle + segAngle / 2;

              return (
                <g key={s.id}>
                  <path d={d} fill={s.color} stroke="#09090b" strokeWidth="2" />
                  <text
                    x="150"
                    y="45"
                    fill="#ffffff"
                    fontSize="10.5"
                    fontWeight="700"
                    textAnchor="middle"
                    transform={`rotate(${midAngle} 150 150)`}
                  >
                    {s.label.length > 15 ? s.label.slice(0, 14) + '…' : s.label}
                  </text>
                </g>
              );
            })}
            <circle cx="150" cy="150" r="24" fill="#18181b" stroke="#f97316" strokeWidth="3" />
          </svg>
        </div>
      </div>

      {error && <p className="text-sm text-[#D92D20] text-center mb-4">{error}</p>}

      <GlobalButton unstyled
        onClick={handleSpin}
        disabled={spinning || spinsLeft <= 0}
        className="w-full py-3.5 rounded-xl bg-[#FC8019] hover:bg-orange-600 disabled:opacity-50 text-white font-semibold flex items-center justify-center gap-2 transition-colors"
      >
        <RotateCw className={`w-4 h-4 ${spinning ? 'animate-spin' : ''}`} />
        {spinning ? 'Spinning Wheel...' : spinsLeft > 0 ? `Spin Now (${spinsLeft} left)` : 'Daily Spin Limit Reached'}
      </GlobalButton>

      {result && (
        <div className="mt-5 p-4 rounded-xl bg-[#F9FAFB] border border-orange-500/40 text-center">
          <div className="flex items-center justify-center gap-2 text-[#FC8019] font-bold text-lg mb-1">
            {result.slice.reward_type === 'NONE' ? <Sparkles className="w-5 h-5" /> : <Gift className="w-5 h-5" />}
            {result.slice.label}
          </div>
          {result.coupon && (
            <div className="mt-2 inline-flex items-center gap-2 bg-emerald-500/15 border border-emerald-500/30 text-[#15803D] px-3 py-1.5 rounded-lg font-mono text-sm">
              <Ticket className="w-4 h-4" />
              Coupon Code: <span className="font-bold">{result.coupon.code}</span>
            </div>
          )}
          {result.pointsAwarded > 0 && (
            <p className="text-sm text-[#16803C] mt-1">+{result.pointsAwarded} Loyalty Points credited to your wallet!</p>
          )}
          <p className="text-xs text-[#686B78] mt-2">Saved automatically to your Wait &amp; Play wallet for checkout.</p>
        </div>
      )}
    </div>
  );
}

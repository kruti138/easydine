import { EdButton as GlobalButton } from '../ui/Primitives';
import { Clock, Flame, Heart, Sparkles, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { soundFx } from '../../lib/sound';

interface ArcadeProps {
  slug: string;
  mode: 'QUICK_TAP' | 'CATCH_FOOD';
  guestKey: string;
  playerName: string;
  tableSessionId?: string;
  onFinished: () => void;
  onBack: () => void;
}

const TARGET_FOODS = [
  { id: 'tikka', label: 'Paneer Tikka', points: 15, isGood: true, color: '#f97316' },
  { id: 'biryani', label: 'Biryani', points: 20, isGood: true, color: '#eab308' },
  { id: 'lassi', label: 'Mango Lassi', points: 15, isGood: true, color: '#10b981' },
  { id: 'jamun', label: 'Gulab Jamun', points: 25, isGood: true, color: '#ec4899' },
  { id: 'burnt', label: 'Burnt Chili', points: -20, isGood: false, color: '#ef4444' },
];

export function ArcadeGames({
  slug,
  mode,
  guestKey,
  playerName,
  tableSessionId,
  onFinished,
  onBack,
}: ArcadeProps) {
  if (mode === 'QUICK_TAP') {
    return (
      <QuickTapChallenge
        slug={slug}
        guestKey={guestKey}
        playerName={playerName}
        tableSessionId={tableSessionId}
        onFinished={onFinished}
        onBack={onBack}
      />
    );
  }
  return (
    <CatchTheFoodCanvas
      slug={slug}
      guestKey={guestKey}
      playerName={playerName}
      tableSessionId={tableSessionId}
      onFinished={onFinished}
      onBack={onBack}
    />
  );
}

function QuickTapChallenge({
  slug,
  guestKey,
  playerName,
  tableSessionId,
  onFinished,
  onBack,
}: Omit<ArcadeProps, 'mode'>) {
  const [phase, setPhase] = useState<'SETUP' | 'PLAYING' | 'RESULT'>('SETUP');
  const [timeLeft, setTimeLeft] = useState(30);
  const [score, setScore] = useState(0);
  const [targetName, setTargetName] = useState('Paneer Tikka');
  const [tiles, setTiles] = useState<Array<{ id: number; label: string; isTarget: boolean; x: number; y: number }>>([]);
  const [avgReaction, setAvgReaction] = useState(0);
  const [session, setSession] = useState<{ id: string; nonce: string } | null>(null);
  const [result, setResult] = useState<{ score: number; pointsAwarded: number } | null>(null);
  const [error, setError] = useState('');
  const spawnTimeRef = useRef<number>(Date.now());
  const reactionsRef = useRef<number[]>([]);
  const scoreRef = useRef(0);

  const spawnBoard = () => {
    const goodPool = TARGET_FOODS.filter((f) => f.isGood);
    const chosenTarget = goodPool[Math.floor(Math.random() * goodPool.length)];
    setTargetName(chosenTarget.label);

    const nextTiles = Array.from({ length: 6 }, (_, i) => {
      const isTarget = i === 0 || (i === 1 && Math.random() > 0.5);
      const decoy = TARGET_FOODS.filter((f) => f.label !== chosenTarget.label)[
        Math.floor(Math.random() * (TARGET_FOODS.length - 1))
      ];
      return {
        id: Math.random(),
        label: isTarget ? chosenTarget.label : decoy.label,
        isTarget,
        x: 8 + (i % 3) * 31 + Math.random() * 6,
        y: 12 + Math.floor(i / 3) * 44 + Math.random() * 6,
      };
    }).sort(() => Math.random() - 0.5);

    setTiles(nextTiles);
    spawnTimeRef.current = Date.now();
  };

  const startGame = async () => {
    setError('');
    try {
      const data = await apiFetch<{ gameSession: { id: string; nonce: string } }>(`/api/games/${slug}/start`, {
        method: 'POST',
        body: JSON.stringify({ gameCode: 'QUICK_TAP', guestKey, playerName, difficulty: 'MEDIUM', tableSessionId }),
      });
      setSession(data.gameSession);
      scoreRef.current = 0;
      reactionsRef.current = [];
      setScore(0);
      setTimeLeft(30);
      setPhase('PLAYING');
      spawnBoard();
      soundFx.tap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Quick Tap');
    }
  };

  useEffect(() => {
    if (phase !== 'PLAYING') return;
    if (timeLeft <= 0) {
      finishGame();
      return;
    }
    const t = setTimeout(() => setTimeLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [phase, timeLeft]);

  const finishGame = async () => {
    const avg = reactionsRef.current.length
      ? Math.round(reactionsRef.current.reduce((a, b) => a + b, 0) / reactionsRef.current.length)
      : 650;
    setAvgReaction(avg);
    if (session) {
      try {
        const res = await apiFetch<{ score: number; pointsAwarded: number }>(`/api/games/${slug}/complete`, {
          method: 'POST',
          body: JSON.stringify({
            gameSessionId: session.id,
            nonce: session.nonce,
            score: Math.max(0, scoreRef.current),
            durationSecs: 30,
            metadata: { avgReactionMs: avg },
          }),
        });
        setResult(res);
      } catch {
        setResult({ score: scoreRef.current, pointsAwarded: 20 });
      }
    }
    soundFx.win();
    setPhase('RESULT');
    onFinished();
  };

  const handleTapTile = (isTarget: boolean) => {
    if (phase !== 'PLAYING') return;
    const rt = Date.now() - spawnTimeRef.current;
    if (isTarget) {
      reactionsRef.current.push(rt);
      const bonus = rt < 600 ? 25 : rt < 1100 ? 18 : 12;
      scoreRef.current += bonus;
      setScore(scoreRef.current);
      soundFx.correct();
      spawnBoard();
    } else {
      scoreRef.current = Math.max(0, scoreRef.current - 10);
      setScore(scoreRef.current);
      soundFx.wrong();
    }
  };

  if (phase === 'SETUP') {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-xl mx-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-xl font-bold text-[#202124]">Quick Tap Challenge</h3>
          <GlobalButton unstyled onClick={onBack} className="text-sm text-[#686B78] hover:text-[#202124] px-3 py-1.5 rounded-lg bg-[#F3F4F6]">
            Back
          </GlobalButton>
        </div>
        <p className="text-sm text-[#686B78] mb-6">
          30-second chef reflex sprint! Tap only the requested dish as fast as possible to boost your reaction score.
        </p>
        {error && <p className="text-sm text-[#D92D20] mb-3">{error}</p>}
        <GlobalButton unstyled onClick={startGame} className="w-full py-3.5 rounded-xl bg-[#FC8019] hover:bg-orange-600 text-white font-semibold">
          Start 30s Sprint
        </GlobalButton>
      </div>
    );
  }

  if (phase === 'RESULT') {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-xl mx-auto text-center">
        <Zap className="w-10 h-10 text-[#FC8019] mx-auto mb-3" />
        <h3 className="text-2xl font-bold text-[#202124] mb-1">Lightning Reflexes!</h3>
        <p className="text-sm text-[#686B78] mb-5">Average reaction speed: {avgReaction} ms</p>
        <div className="grid grid-cols-2 gap-3 mb-6">
          <div className="bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl p-4">
            <div className="text-xs text-[#686B78]">Final Score</div>
            <div className="text-2xl font-bold font-mono text-[#202124]">{result?.score ?? score}</div>
          </div>
          <div className="bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl p-4">
            <div className="text-xs text-[#686B78]">Points Earned</div>
            <div className="text-2xl font-bold font-mono text-[#16803C]">+{result?.pointsAwarded ?? 0}</div>
          </div>
        </div>
        <div className="flex gap-3">
          <GlobalButton unstyled onClick={startGame} className="flex-1 py-3 rounded-xl bg-[#FC8019] text-white font-semibold">
            Play Again
          </GlobalButton>
          <GlobalButton unstyled onClick={onBack} className="flex-1 py-3 rounded-xl bg-[#F3F4F6] text-[#202124] font-semibold">
            Back to Arcade
          </GlobalButton>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#E5E7EB] rounded-2xl p-5 max-w-xl mx-auto">
      <div className="flex items-center justify-between pb-3 mb-4 border-b border-[#E5E7EB]">
        <div>
          <span className="text-xs text-[#686B78]">TAP NOW:</span>
          <div className="text-lg font-bold text-[#FC8019]">{targetName}</div>
        </div>
        <div className="flex items-center gap-4 font-mono">
          <span className="text-base font-bold text-[#202124]">{score} pts</span>
          <span className={`flex items-center gap-1 font-bold ${timeLeft <= 7 ? 'text-[#D92D20]' : 'text-[#16803C]'}`}>
            <Clock className="w-4 h-4" /> {timeLeft}s
          </span>
        </div>
      </div>

      <div className="relative h-72 bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl overflow-hidden">
        {tiles.map((tile) => (
          <GlobalButton unstyled
            key={tile.id}
            onClick={() => handleTapTile(tile.isTarget)}
            style={{ left: `${tile.x}%`, top: `${tile.y}%` }}
            className={`absolute px-3.5 py-2.5 rounded-xl text-xs font-bold border shadow-lg active:scale-95 transition-transform ${
              tile.isTarget
                ? 'bg-orange-500/20 border-orange-500 text-orange-200'
                : 'bg-white border-[#D1D5DB] text-[#4B5563]'
            }`}
          >
            {tile.label}
          </GlobalButton>
        ))}
      </div>
    </div>
  );
}

function CatchTheFoodCanvas({
  slug,
  guestKey,
  playerName,
  tableSessionId,
  onFinished,
  onBack,
}: Omit<ArcadeProps, 'mode'>) {
  const [phase, setPhase] = useState<'SETUP' | 'PLAYING' | 'RESULT'>('SETUP');
  const [score, setScore] = useState(0);
  const [lives, setLives] = useState(3);
  const [timeLeft, setTimeLeft] = useState(45);
  const [session, setSession] = useState<{ id: string; nonce: string } | null>(null);
  const [result, setResult] = useState<{ score: number; pointsAwarded: number } | null>(null);
  const [error, setError] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const basketXRef = useRef(150);
  const scoreRef = useRef(0);
  const livesRef = useRef(3);
  const activeRef = useRef(false);

  const startCatch = async () => {
    setError('');
    try {
      const data = await apiFetch<{ gameSession: { id: string; nonce: string } }>(`/api/games/${slug}/start`, {
        method: 'POST',
        body: JSON.stringify({ gameCode: 'CATCH_FOOD', guestKey, playerName, difficulty: 'MEDIUM', tableSessionId }),
      });
      setSession(data.gameSession);
      scoreRef.current = 0;
      livesRef.current = 3;
      setScore(0);
      setLives(3);
      setTimeLeft(45);
      activeRef.current = true;
      setPhase('PLAYING');
      soundFx.tap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Catch the Food');
    }
  };

  const endCatch = async () => {
    if (!activeRef.current) return;
    activeRef.current = false;
    if (session) {
      try {
        const res = await apiFetch<{ score: number; pointsAwarded: number }>(`/api/games/${slug}/complete`, {
          method: 'POST',
          body: JSON.stringify({
            gameSessionId: session.id,
            nonce: session.nonce,
            score: Math.max(0, scoreRef.current),
            durationSecs: 45,
          }),
        });
        setResult(res);
      } catch {
        setResult({ score: scoreRef.current, pointsAwarded: 25 });
      }
    }
    soundFx.win();
    setPhase('RESULT');
    onFinished();
  };

  useEffect(() => {
    if (phase !== 'PLAYING') return;
    if (timeLeft <= 0) {
      endCatch();
      return;
    }
    const t = setTimeout(() => setTimeLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [phase, timeLeft]);

  useEffect(() => {
    if (phase !== 'PLAYING') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    basketXRef.current = W / 2;

    interface FallingObj {
      x: number;
      y: number;
      vy: number;
      label: string;
      short: string;
      color: string;
      isGood: boolean;
      points: number;
    }

    const items: FallingObj[] = [];
    let frame = 0;
    let rafId = 0;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'a') basketXRef.current = Math.max(36, basketXRef.current - 26);
      if (e.key === 'ArrowRight' || e.key === 'd') basketXRef.current = Math.min(W - 36, basketXRef.current + 26);
    };
    window.addEventListener('keydown', onKey);

    const loop = () => {
      if (!activeRef.current) return;
      frame++;

      if (frame % 32 === 0) {
        const tpl = TARGET_FOODS[Math.floor(Math.random() * TARGET_FOODS.length)];
        items.push({
          x: 24 + Math.random() * (W - 48),
          y: -16,
          vy: 2.3 + Math.min(3.0, frame / 500) + Math.random() * 1.1,
          label: tpl.label,
          short: tpl.isGood ? tpl.label.split(' ')[0].slice(0, 6) : 'SPOILED',
          color: tpl.color,
          isGood: tpl.isGood,
          points: tpl.points,
        });
      }

      ctx.fillStyle = '#09090b';
      ctx.fillRect(0, 0, W, H);

      // Subtle kitchen grid lines
      ctx.strokeStyle = 'rgba(255,255,255,0.04)';
      ctx.lineWidth = 1;
      for (let gx = 0; gx < W; gx += 40) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, H);
        ctx.stroke();
      }

      // Draw Basket (Copper Handi)
      const bx = basketXRef.current;
      const by = H - 30;
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.roundRect(bx - 36, by, 72, 18, 9);
      ctx.fill();
      ctx.strokeStyle = '#fed7aa';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Update & draw falling items
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        it.y += it.vy;

        ctx.fillStyle = it.color;
        ctx.beginPath();
        ctx.arc(it.x, it.y, 18, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(it.short, it.x, it.y + 3);

        // Collision check
        if (it.y + 16 >= by && it.y - 16 <= by + 18 && Math.abs(it.x - bx) < 44) {
          if (it.isGood) {
            scoreRef.current += it.points;
            setScore(scoreRef.current);
            soundFx.correct();
          } else {
            livesRef.current -= 1;
            setLives(livesRef.current);
            soundFx.wrong();
            if (livesRef.current <= 0) {
              items.splice(i, 1);
              endCatch();
              return;
            }
          }
          items.splice(i, 1);
          continue;
        }

        if (it.y > H + 25) {
          items.splice(i, 1);
        }
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKey);
    };
  }, [phase]);

  const movePointer = (clientX: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const relX = ((clientX - rect.left) / rect.width) * canvas.width;
    basketXRef.current = Math.max(36, Math.min(canvas.width - 36, relX));
  };

  if (phase === 'SETUP') {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-xl mx-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-xl font-bold text-[#202124]">Catch the Food</h3>
          <GlobalButton unstyled onClick={onBack} className="text-sm text-[#686B78] hover:text-[#202124] px-3 py-1.5 rounded-lg bg-[#F3F4F6]">
            Back
          </GlobalButton>
        </div>
        <p className="text-sm text-[#686B78] mb-6">
          Slide your copper handi with touch, mouse, or arrow keys to catch delicious dishes and dodge spoiled hazards!
        </p>
        {error && <p className="text-sm text-[#D92D20] mb-3">{error}</p>}
        <GlobalButton unstyled onClick={startCatch} className="w-full py-3.5 rounded-xl bg-[#FC8019] hover:bg-orange-600 text-white font-semibold">
          Start Arcade Game
        </GlobalButton>
      </div>
    );
  }

  if (phase === 'RESULT') {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-xl mx-auto text-center">
        <Sparkles className="w-10 h-10 text-[#FC8019] mx-auto mb-3" />
        <h3 className="text-2xl font-bold text-[#202124] mb-1">Arcade Run Complete!</h3>
        <div className="grid grid-cols-2 gap-3 my-5">
          <div className="bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl p-4">
            <div className="text-xs text-[#686B78]">Final Score</div>
            <div className="text-2xl font-bold font-mono text-[#202124]">{result?.score ?? score}</div>
          </div>
          <div className="bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl p-4">
            <div className="text-xs text-[#686B78]">Points Earned</div>
            <div className="text-2xl font-bold font-mono text-[#16803C]">+{result?.pointsAwarded ?? 0}</div>
          </div>
        </div>
        <div className="flex gap-3">
          <GlobalButton unstyled onClick={startCatch} className="flex-1 py-3 rounded-xl bg-[#FC8019] text-white font-semibold">
            Play Again
          </GlobalButton>
          <GlobalButton unstyled onClick={onBack} className="flex-1 py-3 rounded-xl bg-[#F3F4F6] text-[#202124] font-semibold">
            Back to Arcade
          </GlobalButton>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#E5E7EB] rounded-2xl p-5 max-w-xl mx-auto">
      <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#E5E7EB] text-xs font-mono">
        <span className="flex items-center gap-1 text-[#D92D20]">
          <Heart className="w-4 h-4 fill-rose-400" /> {lives} Lives
        </span>
        <span className="flex items-center gap-1 text-[#FC8019] font-bold text-sm">
          <Flame className="w-4 h-4" /> {score} pts
        </span>
        <span className="flex items-center gap-1 text-[#16803C]">
          <Clock className="w-3.5 h-3.5" /> {timeLeft}s
        </span>
      </div>

      <canvas
        ref={canvasRef}
        width={360}
        height={340}
        onMouseMove={(e) => movePointer(e.clientX)}
        onTouchMove={(e) => {
          if (e.touches[0]) movePointer(e.touches[0].clientX);
        }}
        className="w-full max-w-[360px] mx-auto block rounded-xl border border-[#E5E7EB] touch-none cursor-ew-resize"
      />
      <p className="text-[11px] text-[#8A8D98] text-center mt-2">Drag finger/mouse across canvas or use Left/Right keys</p>
    </div>
  );
}

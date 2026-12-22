import { EdButton as GlobalButton } from '../ui/Primitives';
import { Clock, Eye, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { soundFx } from '../../lib/sound';

const PUZZLE_IMAGES = [
  { label: 'Smoked Paneer Tikka', url: '/src/assets/images/dish_paneer_tikka_1796100277273.webp' },
  { label: 'Alphonso Mango Lassi', url: '/src/assets/images/dish_mango_lassi_1796100279516.webp' },
  { label: 'Hyderabadi Dum Biryani', url: '/src/assets/images/dish_biryani_pot_1796100277940.webp' },
  { label: 'Warm Gulab Jamun', url: '/src/assets/images/dish_gulab_jamun_1796100278277.webp' },
];

interface FoodPuzzleGameProps {
  slug: string;
  guestKey: string;
  playerName: string;
  tableSessionId?: string;
  onFinished: () => void;
  onBack: () => void;
}

export function FoodPuzzleGame({
  slug,
  guestKey,
  playerName,
  tableSessionId,
  onFinished,
  onBack,
}: FoodPuzzleGameProps) {
  const [phase, setPhase] = useState<'SETUP' | 'PLAYING' | 'RESULT'>('SETUP');
  const [gridSize, setGridSize] = useState<3 | 4>(3);
  const [imageIdx, setImageIdx] = useState(0);
  const [tiles, setTiles] = useState<number[]>([]);
  const [selectedSlot, setSelectedSlot] = useState<number | null>(null);
  const [moves, setMoves] = useState(0);
  const [timeLeft, setTimeLeft] = useState(120);
  const [showHint, setShowHint] = useState(false);
  const [session, setSession] = useState<{ id: string; nonce: string } | null>(null);
  const [result, setResult] = useState<{ score: number; pointsAwarded: number; solved: boolean } | null>(null);
  const [error, setError] = useState('');

  const totalTiles = gridSize * gridSize;

  const isSolved = (arr: number[]) => arr.every((val, idx) => val === idx);

  const startPuzzle = async () => {
    setError('');
    try {
      const data = await apiFetch<{ gameSession: { id: string; nonce: string } }>(`/api/games/${slug}/start`, {
        method: 'POST',
        body: JSON.stringify({
          gameCode: 'FOOD_PUZZLE',
          guestKey,
          playerName,
          difficulty: gridSize === 3 ? 'MEDIUM' : 'HARD',
          tableSessionId,
        }),
      });
      setSession(data.gameSession);

      let shuffled = Array.from({ length: totalTiles }, (_, i) => i);
      do {
        shuffled = [...shuffled].sort(() => Math.random() - 0.5);
      } while (isSolved(shuffled));

      setTiles(shuffled);
      setSelectedSlot(null);
      setMoves(0);
      setTimeLeft(gridSize === 3 ? 90 : 140);
      setShowHint(false);
      setPhase('PLAYING');
      soundFx.tap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start puzzle');
    }
  };

  const completePuzzle = async (solved: boolean, finalMoves: number) => {
    if (!session) return;
    const score = solved ? Math.max(50, gridSize * 60 + timeLeft - finalMoves * 2) : 15;
    try {
      const res = await apiFetch<{ score: number; pointsAwarded: number }>(`/api/games/${slug}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          gameSessionId: session.id,
          nonce: session.nonce,
          score,
          durationSecs: Math.max(2, (gridSize === 3 ? 90 : 140) - timeLeft),
          metadata: { solved, moves: finalMoves, gridSize },
        }),
      });
      setResult({ ...res, solved });
    } catch {
      setResult({ score, pointsAwarded: 20, solved });
    }
    if (solved) soundFx.win();
    setPhase('RESULT');
    onFinished();
  };

  useEffect(() => {
    if (phase !== 'PLAYING') return;
    if (timeLeft <= 0) {
      completePuzzle(false, moves);
      return;
    }
    const t = setTimeout(() => setTimeLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [phase, timeLeft]);

  const swapTiles = (a: number, b: number) => {
    if (a === b) return;
    const next = [...tiles];
    [next[a], next[b]] = [next[b], next[a]];
    const nextMoves = moves + 1;
    setTiles(next);
    setMoves(nextMoves);
    setSelectedSlot(null);
    soundFx.flip();

    if (isSolved(next)) {
      completePuzzle(true, nextMoves);
    }
  };

  const handleTileClick = (slotIdx: number) => {
    if (selectedSlot === null) {
      setSelectedSlot(slotIdx);
    } else {
      swapTiles(selectedSlot, slotIdx);
    }
  };

  const activeImg = PUZZLE_IMAGES[imageIdx];

  if (phase === 'SETUP') {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-xl mx-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-xl font-bold text-[#202124]">Food Photo Puzzle</h3>
          <GlobalButton unstyled onClick={onBack} className="text-sm text-[#686B78] hover:text-[#202124] px-3 py-1.5 rounded-lg bg-[#F3F4F6]">
            Back
          </GlobalButton>
        </div>
        <p className="text-sm text-[#686B78] mb-4">Drag and drop or tap two tiles to swap and assemble the signature dish!</p>

        <div className="grid grid-cols-2 gap-2.5 mb-5">
          {PUZZLE_IMAGES.map((img, i) => (
            <GlobalButton unstyled
              key={img.label}
              onClick={() => setImageIdx(i)}
              className={`rounded-xl overflow-hidden border text-left transition-all ${
                imageIdx === i ? 'border-orange-500 ring-2 ring-orange-500/30' : 'border-[#E5E7EB] opacity-75 hover:opacity-100'
              }`}
            >
              <img src={img.url} alt={img.label} referrerPolicy="no-referrer" className="w-full h-24 object-cover" />
              <div className="p-2 text-xs font-medium text-[#202124] truncate">{img.label}</div>
            </GlobalButton>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2 mb-6">
          <GlobalButton unstyled
            onClick={() => setGridSize(3)}
            className={`py-2.5 rounded-xl text-sm font-semibold border ${
              gridSize === 3 ? 'bg-[#FC8019] text-white border-orange-400' : 'bg-[#F9FAFB] text-[#4B5563] border-[#E5E7EB]'
            }`}
          >
            3 × 3 Classic
          </GlobalButton>
          <GlobalButton unstyled
            onClick={() => setGridSize(4)}
            className={`py-2.5 rounded-xl text-sm font-semibold border ${
              gridSize === 4 ? 'bg-[#FC8019] text-white border-orange-400' : 'bg-[#F9FAFB] text-[#4B5563] border-[#E5E7EB]'
            }`}
          >
            4 × 4 Master Chef
          </GlobalButton>
        </div>

        {error && <p className="text-sm text-[#D92D20] mb-3">{error}</p>}
        <GlobalButton unstyled onClick={startPuzzle} className="w-full py-3.5 rounded-xl bg-[#FC8019] hover:bg-orange-600 text-white font-semibold">
          Start Puzzle
        </GlobalButton>
      </div>
    );
  }

  if (phase === 'RESULT') {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-xl mx-auto text-center">
        <Sparkles className="w-10 h-10 text-[#FC8019] mx-auto mb-3" />
        <h3 className="text-2xl font-bold text-[#202124] mb-1">
          {result?.solved ? 'Plating Masterpiece!' : "Time's Up!"}
        </h3>
        <p className="text-sm text-[#686B78] mb-5">
          {activeImg.label} · {moves} swaps
        </p>
        <div className="grid grid-cols-2 gap-3 mb-6">
          <div className="bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl p-4">
            <div className="text-xs text-[#686B78]">Score</div>
            <div className="text-2xl font-bold font-mono text-[#202124]">{result?.score ?? 0}</div>
          </div>
          <div className="bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl p-4">
            <div className="text-xs text-[#686B78]">Points Earned</div>
            <div className="text-2xl font-bold font-mono text-[#16803C]">+{result?.pointsAwarded ?? 0}</div>
          </div>
        </div>
        <div className="flex gap-3">
          <GlobalButton unstyled onClick={startPuzzle} className="flex-1 py-3 rounded-xl bg-[#FC8019] text-white font-semibold">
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
        <span className="text-sm font-semibold text-[#202124]">{activeImg.label}</span>
        <div className="flex items-center gap-3 text-xs font-mono">
          <GlobalButton unstyled
            onClick={() => setShowHint((h) => !h)}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F3F4F6] text-[#B45309]"
          >
            <Eye className="w-3.5 h-3.5" /> {showHint ? 'Hide' : 'Hint'}
          </GlobalButton>
          <span className="text-[#4B5563]">Swaps: {moves}</span>
          <span className="flex items-center gap-1 text-[#16803C]">
            <Clock className="w-3.5 h-3.5" /> {timeLeft}s
          </span>
        </div>
      </div>

      {showHint && (
        <div className="mb-4 rounded-xl overflow-hidden border border-amber-500/40 h-32">
          <img src={activeImg.url} alt="Reference hint" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
        </div>
      )}

      <div
        className="grid gap-1.5 mx-auto w-full max-w-[360px] aspect-square bg-[#F9FAFB] p-1.5 rounded-xl border border-[#E5E7EB]"
        style={{ gridTemplateColumns: `repeat(${gridSize}, minmax(0, 1fr))` }}
      >
        {tiles.map((tileVal, slotIdx) => {
          const row = Math.floor(tileVal / gridSize);
          const col = tileVal % gridSize;
          const pctX = gridSize > 1 ? (col / (gridSize - 1)) * 100 : 0;
          const pctY = gridSize > 1 ? (row / (gridSize - 1)) * 100 : 0;
          const isCorrectPos = tileVal === slotIdx;

          return (
            <GlobalButton unstyled
              key={slotIdx}
              draggable
              onDragStart={() => setSelectedSlot(slotIdx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (selectedSlot !== null) swapTiles(selectedSlot, slotIdx);
              }}
              onClick={() => handleTileClick(slotIdx)}
              className={`relative rounded-lg overflow-hidden transition-transform ${
                selectedSlot === slotIdx ? 'ring-2 ring-orange-400 scale-[0.96]' : ''
              } ${isCorrectPos ? 'ring-1 ring-emerald-500/40' : ''}`}
              style={{
                backgroundImage: `url(${activeImg.url})`,
                backgroundSize: `${gridSize * 100}% ${gridSize * 100}%`,
                backgroundPosition: `${pctX}% ${pctY}%`,
              }}
              aria-label={`Puzzle tile ${tileVal + 1}`}
            >
              <span className="absolute bottom-1 right-1 bg-black/65 text-[10px] font-mono text-white px-1 rounded">
                {tileVal + 1}
              </span>
            </GlobalButton>
          );
        })}
      </div>
    </div>
  );
}

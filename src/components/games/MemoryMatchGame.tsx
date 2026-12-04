import { Clock, RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { soundFx } from '../../lib/sound';

const CARD_POOL = [
  { key: 'tikka', label: 'Paneer Tikka', bg: 'bg-orange-500/20 text-orange-300 border-orange-500/40' },
  { key: 'biryani', label: 'Dum Biryani', bg: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  { key: 'naan', label: 'Garlic Naan', bg: 'bg-yellow-500/20 text-yellow-300 border-yellow-500/40' },
  { key: 'lassi', label: 'Mango Lassi', bg: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  { key: 'jamun', label: 'Gulab Jamun', bg: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
  { key: 'chai', label: 'Masala Chai', bg: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' },
  { key: 'samosa', label: 'Samosa', bg: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40' },
  { key: 'dhokla', label: 'Dhokla', bg: 'bg-lime-500/20 text-lime-300 border-lime-500/40' },
  { key: 'dosa', label: 'Masala Dosa', bg: 'bg-teal-500/20 text-teal-300 border-teal-500/40' },
  { key: 'rasmalai', label: 'Rasmalai', bg: 'bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/40' },
];

interface CardItem {
  uid: number;
  key: string;
  label: string;
  bg: string;
  flipped: boolean;
  matched: boolean;
}

interface MemoryMatchGameProps {
  slug: string;
  guestKey: string;
  playerName: string;
  tableSessionId?: string;
  onFinished: () => void;
  onBack: () => void;
}

export function MemoryMatchGame({
  slug,
  guestKey,
  playerName,
  tableSessionId,
  onFinished,
  onBack,
}: MemoryMatchGameProps) {
  const [phase, setPhase] = useState<'SETUP' | 'PLAYING' | 'RESULT'>('SETUP');
  const [difficulty, setDifficulty] = useState<'EASY' | 'MEDIUM' | 'HARD'>('EASY');
  const [cards, setCards] = useState<CardItem[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [moves, setMoves] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [session, setSession] = useState<{ id: string; nonce: string } | null>(null);
  const [result, setResult] = useState<{ score: number; pointsAwarded: number } | null>(null);
  const [error, setError] = useState('');
  const lockedRef = useRef(false);

  const pairCount = difficulty === 'EASY' ? 6 : difficulty === 'MEDIUM' ? 8 : 10;

  const startGame = async () => {
    setError('');
    try {
      const data = await apiFetch<{ gameSession: { id: string; nonce: string } }>(`/api/games/${slug}/start`, {
        method: 'POST',
        body: JSON.stringify({ gameCode: 'MEMORY_MATCH', guestKey, playerName, difficulty, tableSessionId }),
      });
      setSession(data.gameSession);

      const chosen = CARD_POOL.slice(0, pairCount);
      const deck: CardItem[] = [...chosen, ...chosen]
        .sort(() => Math.random() - 0.5)
        .map((c, idx) => ({ ...c, uid: idx, flipped: false, matched: false }));

      setCards(deck);
      setSelected([]);
      setMoves(0);
      setElapsed(0);
      lockedRef.current = false;
      setPhase('PLAYING');
      soundFx.tap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Memory Match');
    }
  };

  useEffect(() => {
    if (phase !== 'PLAYING') return;
    const timer = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  const handleFlip = async (uid: number) => {
    if (lockedRef.current || phase !== 'PLAYING') return;
    const target = cards.find((c) => c.uid === uid);
    if (!target || target.flipped || target.matched) return;

    soundFx.flip();
    const updated = cards.map((c) => (c.uid === uid ? { ...c, flipped: true } : c));
    setCards(updated);

    const nextSelected = [...selected, uid];
    setSelected(nextSelected);

    if (nextSelected.length === 2) {
      lockedRef.current = true;
      const nextMoves = moves + 1;
      setMoves(nextMoves);
      const [id1, id2] = nextSelected;
      const c1 = updated.find((c) => c.uid === id1)!;
      const c2 = updated.find((c) => c.uid === id2)!;

      if (c1.key === c2.key) {
        soundFx.correct();
        const matchedDeck = updated.map((c) => (c.uid === id1 || c.uid === id2 ? { ...c, matched: true } : c));
        setCards(matchedDeck);
        setSelected([]);
        lockedRef.current = false;

        if (matchedDeck.every((c) => c.matched) && session) {
          const finalScore = Math.max(40, pairCount * 35 - nextMoves * 4 - elapsed);
          try {
            const res = await apiFetch<{ score: number; pointsAwarded: number }>(`/api/games/${slug}/complete`, {
              method: 'POST',
              body: JSON.stringify({
                gameSessionId: session.id,
                nonce: session.nonce,
                score: finalScore,
                durationSecs: Math.max(2, elapsed),
                metadata: { moves: nextMoves, difficulty },
              }),
            });
            setResult(res);
          } catch {
            setResult({ score: finalScore, pointsAwarded: 25 });
          }
          soundFx.win();
          setPhase('RESULT');
          onFinished();
        }
      } else {
        setTimeout(() => {
          setCards((prev) => prev.map((c) => (c.uid === id1 || c.uid === id2 ? { ...c, flipped: false } : c)));
          setSelected([]);
          lockedRef.current = false;
        }, 700);
      }
    }
  };

  if (phase === 'SETUP') {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-xl mx-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-xl font-bold text-white">Memory Match</h3>
          <button onClick={onBack} className="text-sm text-zinc-400 hover:text-white px-3 py-1.5 rounded-lg bg-zinc-800">
            Back
          </button>
        </div>
        <p className="text-sm text-zinc-400 mb-5">Flip and pair matching signature dishes in as few moves as possible.</p>
        <div className="grid grid-cols-3 gap-2 mb-6">
          {(['EASY', 'MEDIUM', 'HARD'] as const).map((lvl) => (
            <button
              key={lvl}
              onClick={() => setDifficulty(lvl)}
              className={`py-2.5 rounded-xl text-sm font-semibold border ${
                difficulty === lvl ? 'bg-orange-500 text-white border-orange-400' : 'bg-zinc-950 text-zinc-300 border-zinc-800'
              }`}
            >
              {lvl} ({lvl === 'EASY' ? '12' : lvl === 'MEDIUM' ? '16' : '20'})
            </button>
          ))}
        </div>
        {error && <p className="text-sm text-rose-400 mb-3">{error}</p>}
        <button onClick={startGame} className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold">
          Start Memory Match
        </button>
      </div>
    );
  }

  if (phase === 'RESULT') {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-xl mx-auto text-center">
        <Sparkles className="w-10 h-10 text-orange-400 mx-auto mb-3" />
        <h3 className="text-2xl font-bold text-white mb-1">All Dishes Matched!</h3>
        <p className="text-sm text-zinc-400 mb-5">
          Completed in {moves} moves and {elapsed}s
        </p>
        <div className="grid grid-cols-2 gap-3 mb-6">
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4">
            <div className="text-xs text-zinc-400">Score</div>
            <div className="text-2xl font-bold font-mono text-white">{result?.score ?? 0}</div>
          </div>
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4">
            <div className="text-xs text-zinc-400">Points Earned</div>
            <div className="text-2xl font-bold font-mono text-emerald-400">+{result?.pointsAwarded ?? 0}</div>
          </div>
        </div>
        <div className="flex gap-3">
          <button onClick={startGame} className="flex-1 py-3 rounded-xl bg-orange-500 text-white font-semibold">
            Play Again
          </button>
          <button onClick={onBack} className="flex-1 py-3 rounded-xl bg-zinc-800 text-zinc-200 font-semibold">
            Back to Arcade
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 max-w-xl mx-auto">
      <div className="flex items-center justify-between pb-3 mb-4 border-b border-zinc-800">
        <span className="text-sm font-semibold text-white">Memory Match · {difficulty}</span>
        <div className="flex items-center gap-4 text-xs font-mono">
          <span className="text-zinc-300">Moves: {moves}</span>
          <span className="flex items-center gap-1 text-emerald-400">
            <Clock className="w-3.5 h-3.5" /> {elapsed}s
          </span>
          <button onClick={startGame} className="text-zinc-400 hover:text-white" title="Restart">
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className={`grid gap-2.5 ${difficulty === 'HARD' ? 'grid-cols-5' : 'grid-cols-4'}`}>
        {cards.map((card) => {
          const isOpen = card.flipped || card.matched;
          return (
            <button
              key={card.uid}
              onClick={() => handleFlip(card.uid)}
              className="aspect-square perspective-1000 focus:outline-none"
            >
              <div
                className={`relative w-full h-full transition-transform duration-300 transform-style-3d ${
                  isOpen ? 'rotate-y-180' : ''
                }`}
              >
                <div className="absolute inset-0 backface-hidden rounded-xl bg-zinc-950 border border-zinc-800 hover:border-orange-500/50 flex items-center justify-center text-orange-500/70 font-display font-bold text-lg">
                  ?
                </div>
                <div
                  className={`absolute inset-0 backface-hidden rotate-y-180 rounded-xl border flex items-center justify-center p-1.5 text-center text-xs font-semibold ${
                    card.bg
                  } ${card.matched ? 'ring-2 ring-emerald-400/50' : ''}`}
                >
                  {card.label}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

import { Clock, HelpCircle, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { soundFx } from '../../lib/sound';

interface ScrambleWord {
  id: string;
  difficulty: string;
  scrambled: string;
  length: number;
  hint: string;
}

interface WordScrambleProps {
  slug: string;
  guestKey: string;
  playerName: string;
  tableSessionId?: string;
  onFinished: () => void;
  onBack: () => void;
}

export function WordScrambleGame({
  slug,
  guestKey,
  playerName,
  tableSessionId,
  onFinished,
  onBack,
}: WordScrambleProps) {
  const [phase, setPhase] = useState<'SETUP' | 'PLAYING' | 'RESULT'>('SETUP');
  const [words, setWords] = useState<ScrambleWord[]>([]);
  const [idx, setIdx] = useState(0);
  const [guess, setGuess] = useState('');
  const [score, setScore] = useState(0);
  const [solvedCount, setSolvedCount] = useState(0);
  const [timeLeft, setTimeLeft] = useState(60);
  const [showHint, setShowHint] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [session, setSession] = useState<{ id: string; nonce: string } | null>(null);
  const [result, setResult] = useState<{ score: number; pointsAwarded: number } | null>(null);
  const [error, setError] = useState('');

  const startScramble = async () => {
    setError('');
    try {
      const data = await apiFetch<{
        gameSession: { id: string; nonce: string };
        questions: ScrambleWord[];
      }>(`/api/games/${slug}/start`, {
        method: 'POST',
        body: JSON.stringify({ gameCode: 'WORD_SCRAMBLE', guestKey, playerName, difficulty: 'MEDIUM', tableSessionId }),
      });
      setSession(data.gameSession);
      setWords(data.questions);
      setIdx(0);
      setGuess('');
      setScore(0);
      setSolvedCount(0);
      setTimeLeft(60);
      setShowHint(false);
      setFeedback('');
      setPhase('PLAYING');
      soundFx.tap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Word Scramble');
    }
  };

  const finishScramble = async (finalScore: number) => {
    if (!session) return;
    try {
      const res = await apiFetch<{ score: number; pointsAwarded: number }>(`/api/games/${slug}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          gameSessionId: session.id,
          nonce: session.nonce,
          score: finalScore,
          durationSecs: Math.max(2, 60 - timeLeft),
          metadata: { solvedCount },
        }),
      });
      setResult(res);
    } catch {
      setResult({ score: finalScore, pointsAwarded: 20 });
    }
    soundFx.win();
    setPhase('RESULT');
    onFinished();
  };

  useEffect(() => {
    if (phase !== 'PLAYING') return;
    if (timeLeft <= 0) {
      finishScramble(score);
      return;
    }
    const t = setTimeout(() => setTimeLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [phase, timeLeft]);

  const submitGuess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !words[idx] || !guess.trim()) return;
    try {
      const check = await apiFetch<{ correct: boolean; answer: string }>(`/api/games/${slug}/check-answer`, {
        method: 'POST',
        body: JSON.stringify({
          gameSessionId: session.id,
          nonce: session.nonce,
          questionId: words[idx].id,
          wordGuess: guess,
        }),
      });

      if (check.correct) {
        const nextScore = score + (showHint ? 20 : 30);
        setScore(nextScore);
        setSolvedCount((c) => c + 1);
        setFeedback(`Correct! ${check.answer}`);
        soundFx.correct();
        setTimeout(() => {
          if (idx + 1 >= words.length) {
            finishScramble(nextScore);
          } else {
            setIdx((i) => i + 1);
            setGuess('');
            setShowHint(false);
            setFeedback('');
          }
        }, 900);
      } else {
        setFeedback('Not quite — try rearranging the letters!');
        soundFx.wrong();
      }
    } catch {
      setFeedback('Could not check answer');
    }
  };

  if (phase === 'SETUP') {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-xl mx-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-xl font-bold text-white">Culinary Word Scramble</h3>
          <button onClick={onBack} className="text-sm text-zinc-400 hover:text-white px-3 py-1.5 rounded-lg bg-zinc-800">
            Back
          </button>
        </div>
        <p className="text-sm text-zinc-400 mb-6">
          Unscramble popular dishes and spices (like <span className="font-mono text-orange-400">ZAZIP → PIZZA</span>) before the timer runs out.
        </p>
        {error && <p className="text-sm text-rose-400 mb-3">{error}</p>}
        <button onClick={startScramble} className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold">
          Start Word Scramble
        </button>
      </div>
    );
  }

  if (phase === 'RESULT') {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-xl mx-auto text-center">
        <Sparkles className="w-10 h-10 text-orange-400 mx-auto mb-3" />
        <h3 className="text-2xl font-bold text-white mb-1">Word Chef Complete!</h3>
        <p className="text-sm text-zinc-400 mb-5">
          Unscrambled {solvedCount} of {words.length} culinary words
        </p>
        <div className="grid grid-cols-2 gap-3 mb-6">
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4">
            <div className="text-xs text-zinc-400">Score</div>
            <div className="text-2xl font-bold font-mono text-white">{result?.score ?? score}</div>
          </div>
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4">
            <div className="text-xs text-zinc-400">Points Earned</div>
            <div className="text-2xl font-bold font-mono text-emerald-400">+{result?.pointsAwarded ?? 0}</div>
          </div>
        </div>
        <div className="flex gap-3">
          <button onClick={startScramble} className="flex-1 py-3 rounded-xl bg-orange-500 text-white font-semibold">
            Play Again
          </button>
          <button onClick={onBack} className="flex-1 py-3 rounded-xl bg-zinc-800 text-zinc-200 font-semibold">
            Back to Arcade
          </button>
        </div>
      </div>
    );
  }

  const w = words[idx];

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-xl mx-auto">
      <div className="flex items-center justify-between pb-3 mb-5 border-b border-zinc-800 text-xs font-mono">
        <span className="text-zinc-400">
          Word {idx + 1}/{words.length} · {w.difficulty}
        </span>
        <div className="flex items-center gap-4">
          <span className="text-white font-bold">{score} pts</span>
          <span className="flex items-center gap-1 text-emerald-400 font-bold">
            <Clock className="w-3.5 h-3.5" /> {timeLeft}s
          </span>
        </div>
      </div>

      <div className="flex flex-wrap justify-center gap-2 my-6">
        {w.scrambled.split('').map((ch, i) => (
          <button
            key={i}
            type="button"
            onClick={() => setGuess((g) => g + ch)}
            className="w-11 h-12 rounded-xl bg-zinc-950 border border-orange-500/40 text-orange-300 font-mono text-xl font-bold hover:bg-orange-500/15"
          >
            {ch}
          </button>
        ))}
      </div>

      <div className="mb-4 text-center">
        {!showHint ? (
          <button
            type="button"
            onClick={() => setShowHint(true)}
            className="inline-flex items-center gap-1 text-xs text-amber-400"
          >
            <HelpCircle className="w-3.5 h-3.5" /> Show Culinary Clue (-10 pts)
          </button>
        ) : (
          <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
            {w.hint}
          </p>
        )}
      </div>

      <form onSubmit={submitGuess} className="space-y-3">
        <input
          type="text"
          value={guess}
          onChange={(e) => setGuess(e.target.value.toUpperCase())}
          placeholder="Type or tap letters..."
          className="w-full px-4 py-3 rounded-xl bg-zinc-950 border border-zinc-800 text-white font-mono text-center text-lg tracking-widest uppercase focus:outline-none focus:border-orange-500"
        />
        {feedback && <p className="text-xs text-center text-amber-300">{feedback}</p>}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setGuess('')}
            className="px-4 py-3 rounded-xl bg-zinc-800 text-zinc-300 text-sm font-medium"
          >
            Clear
          </button>
          <button type="submit" className="flex-1 py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold">
            Submit Word
          </button>
        </div>
      </form>
    </div>
  );
}

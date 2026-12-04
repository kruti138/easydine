import { CheckCircle2, Clock, Flame, HelpCircle, Sparkles, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { soundFx } from '../../lib/sound';

interface QuizQuestion {
  id: string;
  category: string;
  difficulty: string;
  prompt: string;
  options: string[];
  imageUrl?: string;
  hint?: string;
  isDailyChallenge?: boolean;
}

interface QuizGamesProps {
  slug: string;
  gameCode: 'SPICE_QUIZ' | 'GUESS_THE_DISH' | 'FOOD_TRIVIA';
  title: string;
  guestKey: string;
  playerName: string;
  tableSessionId?: string;
  onFinished: () => void;
  onBack: () => void;
}

export function QuizGames({
  slug,
  gameCode,
  title,
  guestKey,
  playerName,
  tableSessionId,
  onFinished,
  onBack,
}: QuizGamesProps) {
  const [phase, setPhase] = useState<'SETUP' | 'PLAYING' | 'RESULT'>('SETUP');
  const [difficulty, setDifficulty] = useState<'EASY' | 'MEDIUM' | 'HARD'>('MEDIUM');
  const [session, setSession] = useState<{ id: string; nonce: string; durationSecs: number } | null>(null);
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [timeLeft, setTimeLeft] = useState(60);
  const [score, setScore] = useState(0);
  const [streak, setStreak] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [showHint, setShowHint] = useState(false);
  const [feedback, setFeedback] = useState<{
    selectedIdx: number;
    correct: boolean;
    correctIndex: number;
    explanation: string;
  } | null>(null);
  const [resultSummary, setResultSummary] = useState<{
    score: number;
    pointsAwarded: number;
    unlockedAchievements: Array<{ title: string; pointsBonus: number }>;
  } | null>(null);
  const [error, setError] = useState('');
  const startedAtRef = useRef<number>(Date.now());
  const completingRef = useRef(false);

  const startQuiz = async () => {
    setError('');
    try {
      const data = await apiFetch<{
        gameSession: { id: string; nonce: string; durationSecs: number };
        questions: QuizQuestion[];
      }>(`/api/games/${slug}/start`, {
        method: 'POST',
        body: JSON.stringify({ gameCode, guestKey, playerName, difficulty, tableSessionId }),
      });
      if (!data.questions || data.questions.length === 0) {
        setError('No questions available for this game yet.');
        return;
      }
      setSession(data.gameSession);
      setQuestions(data.questions);
      setCurrentIdx(0);
      setScore(0);
      setStreak(0);
      setCorrectCount(0);
      setFeedback(null);
      setShowHint(false);
      setTimeLeft(data.gameSession.durationSecs || 60);
      startedAtRef.current = Date.now();
      completingRef.current = false;
      setPhase('PLAYING');
      soundFx.tap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start game');
    }
  };

  const finishQuiz = async (finalScore: number) => {
    if (!session || completingRef.current) return;
    completingRef.current = true;
    const elapsed = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
    try {
      const res = await apiFetch<{
        score: number;
        pointsAwarded: number;
        unlockedAchievements: Array<{ title: string; pointsBonus: number }>;
      }>(`/api/games/${slug}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          gameSessionId: session.id,
          nonce: session.nonce,
          score: finalScore,
          durationSecs: elapsed,
          metadata: { correctCount, total: questions.length, difficulty },
        }),
      });
      setResultSummary(res);
      setPhase('RESULT');
      soundFx.win();
      onFinished();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save score');
      setPhase('RESULT');
    }
  };

  useEffect(() => {
    if (phase !== 'PLAYING') return;
    if (timeLeft <= 0) {
      finishQuiz(score);
      return;
    }
    const t = setTimeout(() => setTimeLeft((prev) => prev - 1), 1000);
    return () => clearTimeout(t);
  }, [phase, timeLeft]);

  const handleSelectOption = async (optIdx: number) => {
    if (!session || feedback || phase !== 'PLAYING') return;
    const q = questions[currentIdx];
    try {
      const check = await apiFetch<{ correct: boolean; correctIndex: number; explanation: string }>(
        `/api/games/${slug}/check-answer`,
        {
          method: 'POST',
          body: JSON.stringify({
            gameSessionId: session.id,
            nonce: session.nonce,
            questionId: q.id,
            selectedIndex: optIdx,
          }),
        }
      );

      let nextScore = score;
      if (check.correct) {
        const nextStreak = streak + 1;
        const gained = 25 + nextStreak * 5 + (difficulty === 'HARD' ? 10 : 0) - (showHint ? 5 : 0);
        nextScore = score + Math.max(10, gained);
        setScore(nextScore);
        setStreak(nextStreak);
        setCorrectCount((c) => c + 1);
        soundFx.correct();
      } else {
        setStreak(0);
        soundFx.wrong();
      }

      setFeedback({
        selectedIdx: optIdx,
        correct: check.correct,
        correctIndex: check.correctIndex,
        explanation: check.explanation,
      });

      setTimeout(() => {
        if (currentIdx + 1 >= questions.length) {
          finishQuiz(nextScore);
        } else {
          setCurrentIdx((i) => i + 1);
          setFeedback(null);
          setShowHint(false);
        }
      }, 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error verifying answer');
    }
  };

  if (phase === 'SETUP') {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-xl mx-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-xl font-bold text-white">{title}</h3>
          <button onClick={onBack} className="text-sm text-zinc-400 hover:text-white px-3 py-1.5 rounded-lg bg-zinc-800">
            Back to Arcade
          </button>
        </div>
        <p className="text-sm text-zinc-400 mb-6">
          Answer fast to build streaks and earn loyalty points for restaurant discounts and free treats.
        </p>

        <div className="mb-6">
          <span className="block text-xs font-medium text-zinc-400 mb-2">Select Difficulty</span>
          <div className="grid grid-cols-3 gap-2">
            {(['EASY', 'MEDIUM', 'HARD'] as const).map((lvl) => (
              <button
                key={lvl}
                onClick={() => setDifficulty(lvl)}
                className={`py-2.5 px-3 rounded-xl text-sm font-semibold border transition-colors ${
                  difficulty === lvl
                    ? 'bg-orange-500 text-white border-orange-400'
                    : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>
        </div>

        {error && <p className="text-sm text-rose-400 mb-4">{error}</p>}

        <button
          onClick={startQuiz}
          className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold transition-colors"
        >
          Start {title}
        </button>
      </div>
    );
  }

  if (phase === 'RESULT') {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 max-w-xl mx-auto text-center">
        <div className="w-14 h-14 rounded-2xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400 mx-auto mb-4">
          <Sparkles className="w-7 h-7" />
        </div>
        <h3 className="text-2xl font-bold text-white mb-1">Challenge Complete!</h3>
        <p className="text-sm text-zinc-400 mb-6">
          You answered {correctCount} of {questions.length} correctly
        </p>

        <div className="grid grid-cols-2 gap-3 mb-6">
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4">
            <div className="text-xs text-zinc-400">Final Score</div>
            <div className="text-2xl font-bold font-mono text-white mt-1">{resultSummary?.score ?? score}</div>
          </div>
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4">
            <div className="text-xs text-zinc-400">Points Earned</div>
            <div className="text-2xl font-bold font-mono text-emerald-400 mt-1">
              +{resultSummary?.pointsAwarded ?? 0}
            </div>
          </div>
        </div>

        {resultSummary?.unlockedAchievements && resultSummary.unlockedAchievements.length > 0 && (
          <div className="mb-6 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-left">
            <div className="text-xs font-semibold text-amber-300 mb-1">Achievement Unlocked!</div>
            {resultSummary.unlockedAchievements.map((a) => (
              <div key={a.title} className="text-sm text-white">
                {a.title} (+{a.pointsBonus} bonus pts)
              </div>
            ))}
          </div>
        )}

        <div className="flex gap-3">
          <button
            onClick={startQuiz}
            className="flex-1 py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold"
          >
            Play Again
          </button>
          <button onClick={onBack} className="flex-1 py-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-semibold">
            Back to Arcade
          </button>
        </div>
      </div>
    );
  }

  const q = questions[currentIdx];

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 max-w-xl mx-auto">
      <div className="flex items-center justify-between gap-4 pb-4 border-b border-zinc-800 mb-4">
        <div className="text-xs text-zinc-400 font-mono">
          Q {currentIdx + 1}/{questions.length} · {q.category}
        </div>
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1 text-xs font-mono text-amber-400">
            <Flame className="w-3.5 h-3.5" /> {streak}x
          </span>
          <span className="text-sm font-bold font-mono text-white">{score} pts</span>
          <span
            className={`flex items-center gap-1 text-sm font-mono font-bold ${
              timeLeft <= 10 ? 'text-rose-400' : 'text-emerald-400'
            }`}
          >
            <Clock className="w-4 h-4" /> {timeLeft}s
          </span>
        </div>
      </div>

      {q.imageUrl && (
        <div className="mb-4 rounded-xl overflow-hidden border border-zinc-800 h-48 bg-zinc-950">
          <img src={q.imageUrl} alt="Guess the dish" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
        </div>
      )}

      <h4 className="text-lg font-semibold text-white mb-4 leading-snug">{q.prompt}</h4>

      {q.hint && !feedback && (
        <div className="mb-4">
          {!showHint ? (
            <button
              onClick={() => setShowHint(true)}
              className="inline-flex items-center gap-1.5 text-xs text-amber-400 hover:text-amber-300"
            >
              <HelpCircle className="w-3.5 h-3.5" /> Reveal Chef Hint (-5 pts)
            </button>
          ) : (
            <div className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
              Hint: {q.hint}
            </div>
          )}
        </div>
      )}

      <div className="space-y-2.5">
        {q.options.map((opt, idx) => {
          let cls = 'bg-zinc-950 border-zinc-800 text-zinc-200 hover:border-orange-500/60';
          if (feedback) {
            if (idx === feedback.correctIndex) {
              cls = 'bg-emerald-500/15 border-emerald-500 text-emerald-200';
            } else if (idx === feedback.selectedIdx && !feedback.correct) {
              cls = 'bg-rose-500/15 border-rose-500 text-rose-200';
            } else {
              cls = 'bg-zinc-950 border-zinc-800 text-zinc-500 opacity-60';
            }
          }
          return (
            <button
              key={idx}
              disabled={!!feedback}
              onClick={() => handleSelectOption(idx)}
              className={`w-full text-left px-4 py-3.5 rounded-xl border text-sm font-medium transition-colors flex items-center justify-between min-h-[48px] ${cls}`}
            >
              <span>
                <span className="font-mono text-xs text-zinc-500 mr-2.5">{String.fromCharCode(65 + idx)}.</span>
                {opt}
              </span>
              {feedback && idx === feedback.correctIndex && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
              {feedback && idx === feedback.selectedIdx && !feedback.correct && (
                <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
              )}
            </button>
          );
        })}
      </div>

      {feedback && (
        <div className="mt-4 p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-300 leading-relaxed">
          <span className={`font-semibold mr-1.5 ${feedback.correct ? 'text-emerald-400' : 'text-rose-400'}`}>
            {feedback.correct ? 'Correct!' : 'Not quite!'}
          </span>
          {feedback.explanation}
        </div>
      )}
    </div>
  );
}

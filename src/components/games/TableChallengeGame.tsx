import { EdButton as GlobalButton } from '../ui/Primitives';
import { Check, Clock, Crown, Play, RefreshCw, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiFetch, getSocket } from '../../lib/api';
import { soundFx } from '../../lib/sound';

interface RoomPlayer {
  id: string;
  playerName: string;
  score: number;
  isReady: boolean;
  hasAnswered: boolean;
}

interface RoomState {
  id: string;
  roomCode: string;
  hostName: string;
  status: 'LOBBY' | 'PLAYING' | 'FINISHED';
  currentQuestionIdx: number;
  totalQuestions: number;
  currentQuestion: {
    id: string;
    index: number;
    total: number;
    category: string;
    prompt: string;
    options: string[];
  } | null;
  countdownEndsAt: number | null;
  players: RoomPlayer[];
}

interface TableChallengeGameProps {
  slug: string;
  tableNumber: string;
  tableSessionId: string;
  defaultPlayerName: string;
  onBack: () => void;
}

export function TableChallengeGame({
  slug,
  tableNumber,
  tableSessionId,
  defaultPlayerName,
  onBack,
}: TableChallengeGameProps) {
  const [playerName, setPlayerName] = useState(defaultPlayerName || 'Diner 1');
  const [activeRooms, setActiveRooms] = useState<Array<{ id: string; room_code: string; host_name: string; player_count: number; status: string }>>([]);
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [winnerInfo, setWinnerInfo] = useState<{ winner: { player_name: string; score: number } | null } | null>(null);
  const [selectedAns, setSelectedAns] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(15);
  const [error, setError] = useState('');

  const loadRooms = async () => {
    try {
      const res = await apiFetch<{ rooms: typeof activeRooms }>(
        `/api/games/${slug}/rooms?tableSessionId=${encodeURIComponent(tableSessionId)}`
      );
      setActiveRooms(res.rooms);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadRooms();
    const socket = getSocket();

    const onState = (state: RoomState) => {
      setRoomState(state);
      setSelectedAns(null);
      if (state.status === 'PLAYING') setWinnerInfo(null);
    };
    const onFinished = (payload: { winner: { player_name: string; score: number } | null }) => {
      setWinnerInfo(payload);
      soundFx.win();
    };
    const onErr = (payload: { error: string }) => {
      setError(payload.error);
    };

    socket.on('gameroom:state', onState);
    socket.on('gameroom:finished', onFinished);
    socket.on('gameroom:error', onErr);

    return () => {
      socket.off('gameroom:state', onState);
      socket.off('gameroom:finished', onFinished);
      socket.off('gameroom:error', onErr);
    };
  }, [slug, tableSessionId]);

  useEffect(() => {
    if (!roomState || roomState.status !== 'PLAYING' || !roomState.countdownEndsAt) return;
    const interval = setInterval(() => {
      const left = Math.max(0, Math.ceil((roomState.countdownEndsAt! - Date.now()) / 1000));
      setSecondsLeft(left);
    }, 250);
    return () => clearInterval(interval);
  }, [roomState]);

  const handleCreateRoom = async () => {
    setError('');
    try {
      const res = await apiFetch<{ room: { id: string } }>(`/api/games/${slug}/rooms`, {
        method: 'POST',
        body: JSON.stringify({ tableSessionId, hostName: playerName }),
      });
      joinRoom(res.room.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create room');
    }
  };

  const joinRoom = (roomId: string) => {
    setError('');
    const socket = getSocket();
    socket.emit('gameroom:join', {
      roomId,
      playerName: playerName.trim() || 'Player',
      tableSessionId,
    });
    soundFx.tap();
  };

  const toggleReady = (ready: boolean) => {
    if (!roomState) return;
    getSocket().emit('gameroom:ready', {
      roomId: roomState.id,
      playerName: playerName.trim() || 'Player',
      ready,
    });
  };

  const startMatch = () => {
    if (!roomState) return;
    getSocket().emit('gameroom:start', { roomId: roomState.id });
  };

  const submitAnswer = (idx: number) => {
    if (!roomState || selectedAns !== null) return;
    setSelectedAns(idx);
    soundFx.tap();
    getSocket().emit('gameroom:answer', {
      roomId: roomState.id,
      playerName: playerName.trim() || 'Player',
      answerIdx: idx,
    });
  };

  const requestRematch = () => {
    if (!roomState) return;
    getSocket().emit('gameroom:rematch', { roomId: roomState.id });
  };

  if (!roomState) {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-xl mx-auto">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-xl font-bold text-[#202124]">Table Challenge · Multiplayer</h3>
            <p className="text-xs text-[#686B78]">Private real-time arena locked to Table {tableNumber}</p>
          </div>
          <GlobalButton unstyled onClick={onBack} className="text-sm text-[#686B78] hover:text-[#202124] px-3 py-1.5 rounded-lg bg-[#F3F4F6]">
            Back
          </GlobalButton>
        </div>

        <div className="mb-5">
          <label className="block text-xs font-medium text-[#686B78] mb-1.5">Your Player Nickname</label>
          <input
            type="text"
            value={playerName}
            onChange={(e) => setPlayerName(e.target.value)}
            maxLength={24}
            placeholder="Enter your name"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-[#202124] text-sm focus:outline-none focus:border-orange-500"
          />
        </div>

        <div className="flex gap-3 mb-6">
          <GlobalButton unstyled
            onClick={handleCreateRoom}
            className="flex-1 py-3 rounded-xl bg-[#FC8019] hover:bg-orange-600 text-white font-semibold text-sm flex items-center justify-center gap-2"
          >
            <Users className="w-4 h-4" /> Create Table Room
          </GlobalButton>
          <GlobalButton unstyled
            onClick={loadRooms}
            className="px-4 py-3 rounded-xl bg-[#F3F4F6] hover:bg-[#E5E7EB] text-[#202124] text-sm flex items-center gap-1.5"
          >
            <RefreshCw className="w-4 h-4" /> Refresh
          </GlobalButton>
        </div>

        {error && <p className="text-sm text-[#D92D20] mb-4">{error}</p>}

        <div>
          <h4 className="text-xs font-semibold text-[#686B78] mb-2">Active Rooms at Table {tableNumber}</h4>
          {activeRooms.length === 0 ? (
            <div className="p-4 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs text-[#686B78] text-center">
              No active rooms at your table yet. Create one and ask friends at Table {tableNumber} to join!
            </div>
          ) : (
            <div className="space-y-2">
              {activeRooms.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]"
                >
                  <div>
                    <div className="text-sm font-semibold text-[#202124] font-mono">Room {r.room_code}</div>
                    <div className="text-xs text-[#686B78]">
                      Host: {r.host_name} · {r.player_count} joined · {r.status}
                    </div>
                  </div>
                  <GlobalButton unstyled
                    onClick={() => joinRoom(r.id)}
                    className="px-4 py-2 rounded-lg bg-[#FC8019] hover:bg-orange-600 text-white text-xs font-semibold"
                  >
                    Join Room
                  </GlobalButton>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const me = roomState.players.find((p) => p.playerName === (playerName.trim() || 'Player'));

  return (
    <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 max-w-xl mx-auto">
      <div className="flex items-center justify-between pb-3 mb-4 border-b border-[#E5E7EB]">
        <div>
          <span className="text-xs font-mono text-[#FC8019]">ROOM {roomState.roomCode}</span>
          <h3 className="text-lg font-bold text-[#202124]">Table {tableNumber} Live Battle</h3>
        </div>
        <GlobalButton unstyled
          onClick={() => setRoomState(null)}
          className="text-xs text-[#686B78] hover:text-[#202124] px-3 py-1.5 rounded-lg bg-[#F3F4F6]"
        >
          Leave Room
        </GlobalButton>
      </div>

      {roomState.status === 'LOBBY' && (
        <div>
          <p className="text-xs text-[#686B78] mb-3">
            Share Room <span className="font-mono text-[#202124] font-bold">{roomState.roomCode}</span> with friends sitting at Table{' '}
            {tableNumber}.
          </p>
          <div className="space-y-2 mb-5">
            {roomState.players.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-sm"
              >
                <span className="text-[#202124] font-medium">{p.playerName}</span>
                <span className={`text-xs font-semibold ${p.isReady ? 'text-[#16803C]' : 'text-[#8A8D98]'}`}>
                  {p.isReady ? 'Ready' : 'Waiting'}
                </span>
              </div>
            ))}
          </div>

          <div className="flex gap-3">
            <GlobalButton unstyled
              onClick={() => toggleReady(!me?.isReady)}
              className={`flex-1 py-3 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 ${
                me?.isReady ? 'bg-emerald-600 text-white' : 'bg-[#F3F4F6] text-[#202124]'
              }`}
            >
              <Check className="w-4 h-4" /> {me?.isReady ? 'Ready!' : 'Mark Ready'}
            </GlobalButton>
            <GlobalButton unstyled
              onClick={startMatch}
              className="flex-1 py-3 rounded-xl bg-[#FC8019] hover:bg-orange-600 text-white font-semibold text-sm flex items-center justify-center gap-2"
            >
              <Play className="w-4 h-4" /> Start Match
            </GlobalButton>
          </div>
        </div>
      )}

      {roomState.status === 'PLAYING' && roomState.currentQuestion && (
        <div>
          <div className="flex items-center justify-between text-xs font-mono mb-4">
            <span className="text-[#686B78]">
              Question {roomState.currentQuestion.index + 1} / {roomState.currentQuestion.total}
            </span>
            <span className={`flex items-center gap-1 font-bold ${secondsLeft <= 5 ? 'text-[#D92D20]' : 'text-[#16803C]'}`}>
              <Clock className="w-3.5 h-3.5" /> {secondsLeft}s
            </span>
          </div>

          <h4 className="text-base font-semibold text-[#202124] mb-4">{roomState.currentQuestion.prompt}</h4>

          <div className="space-y-2 mb-5">
            {roomState.currentQuestion.options.map((opt, idx) => (
              <GlobalButton unstyled
                key={idx}
                disabled={selectedAns !== null}
                onClick={() => submitAnswer(idx)}
                className={`w-full text-left px-4 py-3 rounded-xl border text-sm font-medium transition-colors ${
                  selectedAns === idx
                    ? 'bg-orange-500/20 border-orange-500 text-orange-200'
                    : 'bg-[#F9FAFB] border-[#E5E7EB] text-[#202124] hover:border-orange-500/50'
                }`}
              >
                {opt}
              </GlobalButton>
            ))}
          </div>

          <div className="border-t border-[#E5E7EB] pt-3">
            <div className="text-xs text-[#686B78] mb-2">Live Table Scoreboard</div>
            <div className="grid grid-cols-2 gap-2">
              {roomState.players.map((p) => (
                <div key={p.id} className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#F9FAFB] text-xs">
                  <span className="text-[#202124] truncate">{p.playerName}</span>
                  <span className="font-mono font-bold text-[#FC8019]">{p.score}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {roomState.status === 'FINISHED' && (
        <div className="text-center">
          <Crown className="w-10 h-10 text-[#B45309] mx-auto mb-2" />
          <h4 className="text-xl font-bold text-[#202124] mb-1">
            {winnerInfo?.winner ? `${winnerInfo.winner.player_name} Wins!` : 'Match Finished!'}
          </h4>
          <p className="text-xs text-[#686B78] mb-4">Final Table {tableNumber} Standings</p>
          <div className="space-y-2 mb-5 text-left">
            {roomState.players.map((p, idx) => (
              <div
                key={p.id}
                className={`flex items-center justify-between p-3 rounded-xl border ${
                  idx === 0 ? 'bg-amber-500/10 border-amber-500/40' : 'bg-[#F9FAFB] border-[#E5E7EB]'
                }`}
              >
                <span className="text-sm font-semibold text-[#202124]">
                  #{idx + 1} {p.playerName}
                </span>
                <span className="font-mono font-bold text-[#FC8019]">{p.score} pts</span>
              </div>
            ))}
          </div>
          <GlobalButton unstyled
            onClick={requestRematch}
            className="w-full py-3 rounded-xl bg-[#FC8019] hover:bg-orange-600 text-white font-semibold text-sm"
          >
            Rematch with Table
          </GlobalButton>
        </div>
      )}
    </div>
  );
}

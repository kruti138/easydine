import crypto from 'node:crypto';
import type { Server as HttpServer } from 'http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import type Redis from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';
import { getSecurityConfig } from '../config/security.ts';
import { getDb } from '../db/database.ts';
import {
  runWithDatabaseTenantContext,
  setDatabaseAuthLookup,
  setDatabaseCustomerSessionId,
  setDatabaseTableSessionId,
  setDatabaseCustomerTokenHash,
  setDatabaseSystemAccess,
  setDatabaseTenantId,
  setDatabaseUserId,
} from '../db/tenant-context.ts';
import { verifyAuthToken } from '../middleware/auth.ts';
import { resolveCustomerSessionToken } from './customer-session.ts';
import { sha256 } from '../lib/secure-tokens.ts';
import { getRedisClient, verifyRedisPubSub } from './redis.ts';

export function publishTableChange(restaurantId: string, tableId: string,
  revoked: { id: string; table_session_id: string }[] = []) {
  const io = getIO();
  if (!io) return;
  const rooms = ['waiter','cashier','owner','kitchen'].map(role => `restaurant:${restaurantId}:${role}`);
  io.to(rooms).emit('table:changed', { tableId });
  for (const customer of revoked) {
    io.to('customer:' + customer.id).emit('session:closed', { tableSessionId: customer.table_session_id });
  }
}

export function publishMenuChange(restaurantId: string) {
  getIO()?.to('restaurant:' + restaurantId + ':customer-menu').emit('menu:changed');
}

export function publishPlanCatalogChange() {
  getIO()?.emit('plan_catalog:updated');
}

let ioInstance: SocketIOServer | null = null;
let socketRedisClients: Redis[] = [];

interface LiveRoomTimer {
  timer: NodeJS.Timeout | null;
  countdownEndsAt: number;
}

const roomTimers = new Map<string, LiveRoomTimer>();

function withSocketDatabaseContext<T>(socket: Socket, work: () => Promise<T> | T): Promise<T> {
  return runWithDatabaseTenantContext(async () => {
    const user = socket.data.user as
      | { userId: string; restaurantId: string | null; role: string }
      | undefined;
    if (user) {
      setDatabaseTenantId(user.restaurantId);
      setDatabaseUserId(user.userId);
      setDatabaseSystemAccess(user.role === 'SUPER_ADMIN');
    } else {
      setDatabaseTenantId((socket.data.restaurantId as string | undefined) ?? null);
      setDatabaseTableSessionId((socket.data.tableSessionId as string | undefined) ?? null);
      setDatabaseCustomerSessionId((socket.data.customerSessionId as string | undefined) ?? null);
    }
    return await work();
  });
}

function logSocketFailure(event: string, error: unknown): void {
  console.error('Socket operation failed', {
    event,
    errorType: error instanceof Error ? error.name : 'UnknownError',
  });
}

function withRoomDatabaseContext<T>(
  restaurantId: string,
  tableSessionId: string,
  work: () => Promise<T>
): Promise<T> {
  return runWithDatabaseTenantContext(async () => {
    setDatabaseTenantId(restaurantId);
    setDatabaseTableSessionId(tableSessionId);
    return work();
  });
}

function isAllowedOrigin(origin: string | undefined): boolean {
  return !origin || getSecurityConfig().allowedOrigins.includes(origin);
}

function readCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

function consumeEventLimit(socket: Socket, event: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const rateLimits = (socket.data.rateLimits ??= {}) as Record<string, number[]>;
  const recent = (rateLimits[event] ?? []).filter((timestamp) => now - timestamp < windowMs);
  if (recent.length >= limit) {
    rateLimits[event] = recent;
    return false;
  }
  recent.push(now);
  rateLimits[event] = recent;
  return true;
}

async function socketCustomerIsActive(socket: Socket): Promise<boolean> {
  const customerSessionId = socket.data.customerSessionId as string | undefined;
  const tableSessionId = socket.data.tableSessionId as string | undefined;
  if (!customerSessionId || !tableSessionId) return false;
  const active = await getDb().prepare(`
    SELECT cs.id FROM customer_sessions cs
    JOIN table_sessions ts ON ts.id = cs.table_session_id
    WHERE cs.id = ? AND cs.table_session_id = ? AND cs.revoked_at IS NULL
      AND cs.expires_at > CURRENT_TIMESTAMP AND ts.status = 'ACTIVE' AND ts.expires_at > CURRENT_TIMESTAMP
  `).get(customerSessionId, tableSessionId);
  return Boolean(active);
}

export function getIO(): SocketIOServer | null {
  return ioInstance;
}

async function broadcastRoomState(
  io: SocketIOServer,
  roomId: string,
  restaurantId: string,
  tableSessionId: string
): Promise<void> {
  return withRoomDatabaseContext(restaurantId, tableSessionId, async () => {
  const db = getDb();
  const room = await db
    .prepare('SELECT * FROM game_rooms WHERE id = ?')
    .get(roomId) as
    | {
        id: string;
        restaurant_id: string;
        table_id: string;
        table_session_id: string;
        room_code: string;
        game_code: string;
        host_name: string;
        status: string;
        current_question_idx: number;
        question_ids_json: string;
        started_at: string | null;
      }
    | undefined;

  if (!room) return;

  const players = await db
    .prepare(
      'SELECT id, player_name, score, is_ready, last_answer_idx, answered_at FROM game_room_players WHERE room_id = ? ORDER BY score DESC, joined_at ASC'
    )
    .all(roomId) as Array<{
    id: string;
    player_name: string;
    score: number;
    is_ready: number;
    last_answer_idx: number | null;
    answered_at: string | null;
  }>;

  const questionIds: string[] = JSON.parse(room.question_ids_json || '[]');
  let currentQuestion: Record<string, unknown> | null = null;

  if (room.status === 'PLAYING' && questionIds[room.current_question_idx]) {
    const qRow = await db
      .prepare('SELECT id, category, difficulty, prompt, options_json FROM game_questions WHERE id = ?')
      .get(questionIds[room.current_question_idx]) as
      | { id: string; category: string; difficulty: string; prompt: string; options_json: string }
      | undefined;

    if (qRow) {
      currentQuestion = {
        id: qRow.id,
        index: room.current_question_idx,
        total: questionIds.length,
        category: qRow.category,
        difficulty: qRow.difficulty,
        prompt: qRow.prompt,
        options: JSON.parse(qRow.options_json),
      };
    }
  }

  const timerInfo = roomTimers.get(roomId);
  io.to(`gameroom:${roomId}`).emit('gameroom:state', {
    id: room.id,
    roomCode: room.room_code,
    hostName: room.host_name,
    status: room.status,
    currentQuestionIdx: room.current_question_idx,
    totalQuestions: questionIds.length,
    currentQuestion,
    countdownEndsAt: timerInfo?.countdownEndsAt ?? null,
    players: players.map((p) => ({
      id: p.id,
      playerName: p.player_name,
      score: p.score,
      isReady: p.is_ready === 1,
      hasAnswered: p.last_answer_idx !== null,
    })),
  });
  });
}

async function advanceMultiplayerQuestion(
  io: SocketIOServer,
  roomId: string,
  restaurantId: string,
  tableSessionId: string
): Promise<void> {
  return withRoomDatabaseContext(restaurantId, tableSessionId, async () => {
  const existing = roomTimers.get(roomId);
  if (existing?.timer) {
    clearTimeout(existing.timer);
  }

  const db = getDb();
  const room = await db.prepare('SELECT * FROM game_rooms WHERE id = ?').get(roomId) as
    | {
        id: string;
        restaurant_id: string;
        table_session_id: string;
        current_question_idx: number;
        question_ids_json: string;
        status: string;
      }
    | undefined;

  if (!room || room.status !== 'PLAYING') return;

  const questionIds: string[] = JSON.parse(room.question_ids_json || '[]');
  const nextIdx = room.current_question_idx + 1;

  if (nextIdx >= questionIds.length) {
    // Finish match and announce winner
    await db.prepare("UPDATE game_rooms SET status = 'FINISHED' WHERE id = ?").run(roomId);
    roomTimers.delete(roomId);

    const leaderboard = await db
      .prepare('SELECT player_name, score FROM game_room_players WHERE room_id = ? ORDER BY score DESC')
      .all(roomId) as Array<{ player_name: string; score: number }>;

    await broadcastRoomState(io, roomId, room.restaurant_id, room.table_session_id);
    io.to(`gameroom:${roomId}`).emit('gameroom:finished', {
      winner: leaderboard[0] ?? null,
      leaderboard,
    });
    return;
  }

  await db.prepare('UPDATE game_room_players SET last_answer_idx = NULL, answered_at = NULL WHERE room_id = ?').run(roomId);
  await db.prepare('UPDATE game_rooms SET current_question_idx = ? WHERE id = ?').run(nextIdx, roomId);

  const countdownEndsAt = Date.now() + 15000;
  const timer = setTimeout(() => {
    void advanceMultiplayerQuestion(io, roomId, room.restaurant_id, room.table_session_id).catch((error) => {
      console.error('Failed to advance multiplayer question', { errorType: error instanceof Error ? error.name : 'UnknownError' });
    });
  }, 15000);

  roomTimers.set(roomId, { timer, countdownEndsAt });
  await broadcastRoomState(io, roomId, room.restaurant_id, room.table_session_id);
  });
}

export function initSocketIO(httpServer: HttpServer): SocketIOServer {
  const allowedOrigins = getSecurityConfig().allowedOrigins;
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
      methods: ['GET', 'POST'],
    },
    allowRequest: (request, callback) => {
      callback(null, isAllowedOrigin(request.headers.origin));
    },
  });

  io.use((socket, next) => {
    void runWithDatabaseTenantContext(async () => {
      try {
      if (!isAllowedOrigin(socket.handshake.headers.origin)) {
        next(new Error('Origin is not allowed'));
        return;
      }

      const token = typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : '';
      if (token) {
        const claims = verifyAuthToken(token);
        if (!claims) {
          next(new Error('Authentication required'));
          return;
        }
        setDatabaseAuthLookup(true);
        const user = await getDb().prepare(`
          SELECT u.id, u.restaurant_id, u.role, u.is_active, r.is_active AS restaurant_active,
                 s.id AS session_id, m.enabled_at AS mfa_enabled_at
          FROM users u
          JOIN auth_sessions s ON s.user_id = u.id
          LEFT JOIN restaurants r ON r.id = u.restaurant_id
          LEFT JOIN user_mfa m ON m.user_id = u.id
          WHERE u.id = ? AND s.id = ? AND s.revoked_at IS NULL AND s.expires_at > CURRENT_TIMESTAMP
        `).get(claims.userId, claims.sessionId) as
          | { id: string; restaurant_id: string | null; role: string; is_active: number; restaurant_active: number | null; session_id: string; mfa_enabled_at: string | null }
          | undefined;
        setDatabaseAuthLookup(false);
        if (
          !user || user.is_active !== 1 ||
          (user.restaurant_id && user.restaurant_active !== 1) ||
          (['OWNER', 'SUPER_ADMIN'].includes(user.role) && !user.mfa_enabled_at)
        ) {
          next(new Error('Authentication required'));
          return;
        }
        socket.data.user = {
          userId: user.id,
          restaurantId: user.restaurant_id,
          role: user.role,
          sessionId: user.session_id,
        };
        setDatabaseTenantId(user.restaurant_id);
        setDatabaseUserId(user.id);
        setDatabaseSystemAccess(user.role === 'SUPER_ADMIN');
        next();
        return;
      }

      const cookieHeader = socket.handshake.headers.cookie;
      const requestedTableSessionId = typeof socket.handshake.auth?.tableSessionId === 'string'
        ? socket.handshake.auth.tableSessionId
        : '';
      // Anonymous sockets are limited to public catalog broadcasts. A normal
      // browser may carry CSRF or preference cookies, so cookie presence alone
      // must not force customer authentication.
      if (!requestedTableSessionId) {
        socket.data.publicCatalog = true;
        next();
        return;
      }
      const customerCookie = cookieHeader?.split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`easydine_customer_${requestedTableSessionId}=`));
      if (!customerCookie || !requestedTableSessionId) {
        next(new Error('Authentication required'));
        return;
      }
      const separator = customerCookie.indexOf('=');
      const tableSessionId = requestedTableSessionId;
      const tokenValue = readCookie(cookieHeader, customerCookie.slice(0, separator));
      if (!tokenValue) {
        next(new Error('Authentication required'));
        return;
      }
      setDatabaseTableSessionId(tableSessionId);
      setDatabaseCustomerTokenHash(sha256(tokenValue));
      const table = await getDb().prepare(`
        SELECT restaurant_id FROM table_sessions
        WHERE id = ? AND status = 'ACTIVE' AND expires_at > CURRENT_TIMESTAMP
      `).get(tableSessionId) as { restaurant_id: string } | undefined;
      if (!table) {
        next(new Error('Authentication required'));
        return;
      }
      const customer = await resolveCustomerSessionToken(getDb(), table.restaurant_id, tableSessionId, tokenValue);
      if (!customer) {
        next(new Error('Authentication required'));
        return;
      }
      socket.data.customerSessionId = customer.id;
      socket.data.tableSessionId = tableSessionId;
      socket.data.restaurantId = table.restaurant_id;
      next();
      } catch {
        next(new Error('Authentication required'));
      }
    }).catch(() => next(new Error('Authentication required')));
  });

  io.on('connection', (socket: Socket) => {
    const user = socket.data.user as
      | { userId: string; restaurantId: string | null; role: string; sessionId: string }
      | undefined;
    const runWithContext = (event: string, work: () => Promise<void>): void => {
      void withSocketDatabaseContext(socket, async () => {
        if (event.startsWith('gameroom:')) {
          const enabled = await getDb().prepare(`
            SELECT p.games_enabled FROM restaurants r JOIN plans p ON p.id = r.subscription_plan_id
            WHERE r.id = ? AND r.is_active = 1
          `).get(socket.data.restaurantId ?? null);
          if (enabled?.games_enabled !== 1) {
            socket.emit('gameroom:error', { error: 'Games are unavailable for this restaurant plan' });
            return;
          }
        }
        await work();
      }).catch((error) => {
        logSocketFailure(event, error);
        socket.emit('socket:error', { error: 'Unable to process request' });
      });
    };
    const sessionCheck = setInterval(() => {
      runWithContext('session-check', async () => {
        try {
          if (user) {
            const current = await getDb().prepare(`
              SELECT s.id FROM auth_sessions s
              JOIN users u ON u.id = s.user_id
              LEFT JOIN restaurants r ON r.id = u.restaurant_id
              WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL
                AND s.expires_at > CURRENT_TIMESTAMP AND u.is_active = 1
                AND (u.restaurant_id IS NULL OR r.is_active = 1)
                AND u.role = ? AND u.restaurant_id IS NOT DISTINCT FROM ?
            `).get(user.sessionId, user.userId, user.role, user.restaurantId);
            if (!current) socket.disconnect(true);
          } else if (!await socketCustomerIsActive(socket)) {
            socket.disconnect(true);
          }
        } catch (error) {
          logSocketFailure('session-check', error);
          socket.disconnect(true);
        }
      });
    }, 30_000);
    if (user?.restaurantId) {
      const rid = user.restaurantId;
      const notifications = `restaurant:${rid}:notifications`;
      socket.join([
        `${notifications}:role:ALL`,
        `${notifications}:role:${user.role}`,
        `${notifications}:user:${user.userId}`,
      ]);
      if (user.role === 'KITCHEN_STAFF' || user.role === 'OWNER' || user.role === 'MANAGER') {
        socket.join(`restaurant:${rid}:kitchen`);
      }
      if (user.role === 'WAITER' || user.role === 'OWNER' || user.role === 'MANAGER') {
        socket.join(`restaurant:${rid}:waiter`);
      }
      if (user.role === 'CASHIER' || user.role === 'OWNER' || user.role === 'MANAGER') {
        socket.join(`restaurant:${rid}:cashier`);
      }
      if (user.role === 'OWNER' || user.role === 'MANAGER') {
        socket.join(`restaurant:${rid}:owner`);
      }
      socket.emit('joined:staff', { restaurantId: rid, role: user.role });
    }

    // Customer table session room subscription
    socket.on('join:staff', () => {
      if (!user) socket.emit('socket:error', { error: 'Authentication required' });
    });

    socket.on('join:table', (payload: { tableSessionId?: string }) => {
      runWithContext('join:table', async () => {
        if (!consumeEventLimit(socket, 'join:table', 10, 60_000)) return;
        if (
          !payload || payload.tableSessionId !== socket.data.tableSessionId ||
          !await socketCustomerIsActive(socket)
        ) {
          socket.emit('socket:error', { error: 'Invalid table session' });
          return;
        }
        socket.join(`customer:${socket.data.customerSessionId}`);
        socket.join('restaurant:' + socket.data.restaurantId + ':customer-menu');
        socket.emit('joined:table', { tableSessionId: payload.tableSessionId });
      });
    });

    // Multiplayer rooms remain bound to the authenticated customer table session.
    socket.on('gameroom:join', (payload: { roomId?: string; playerName?: string; tableSessionId?: string }) => {
      runWithContext('gameroom:join', async () => {
        try {
        if (!consumeEventLimit(socket, 'gameroom:join', 10, 60_000)) return;
        if (
          user || typeof payload?.roomId !== 'string' || payload.roomId.length > 100 ||
          payload.tableSessionId !== socket.data.tableSessionId ||
          !await socketCustomerIsActive(socket)
        ) {
          socket.emit('gameroom:error', { error: 'Unauthorized table session' });
          return;
        }
        const db = getDb();
        const room = await db.prepare('SELECT * FROM game_rooms WHERE id = ?').get(payload.roomId) as
          | { id: string; restaurant_id: string; table_id: string; table_session_id: string; status: string }
          | undefined;
        if (
          !room ||
          room.restaurant_id !== socket.data.restaurantId ||
          room.table_session_id !== socket.data.tableSessionId ||
          !['LOBBY', 'PLAYING'].includes(room.status)
        ) {
          socket.emit('gameroom:error', { error: 'Access denied' });
          return;
        }
        const name = typeof payload.playerName === 'string'
          ? payload.playerName.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 24)
          : '';
        const baseName = name || 'Player';
        const duplicateName = await db.prepare(`
          SELECT id FROM game_room_players WHERE room_id = ? AND player_name = ? LIMIT 1
        `).get(room.id, baseName);
        const cleanName = duplicateName ? `${baseName.slice(0, 17)}-${socket.id.slice(-6)}` : baseName;
        await db.prepare(`
          INSERT INTO game_room_players (id, room_id, player_name, socket_id, score, is_ready)
          VALUES (?, ?, ?, ?, 0, 0)
        `).run(`grp_${crypto.randomUUID()}`, room.id, cleanName, socket.id);

        socket.join(`gameroom:${room.id}`);
        socket.data.roomId = room.id;
        socket.data.playerName = cleanName;
        socket.data.playerId = socket.id;
        await broadcastRoomState(io, room.id, room.restaurant_id, room.table_session_id);
        } catch {
          socket.emit('gameroom:error', { error: 'Unable to join game room' });
        }
      });
    });

    socket.on('gameroom:ready', (payload: { roomId?: string; ready?: boolean }) => {
      runWithContext('gameroom:ready', async () => {
        try {
        if (
          !consumeEventLimit(socket, 'gameroom:ready', 30, 60_000) ||
          user ||
          typeof payload?.roomId !== 'string' ||
          payload.roomId !== socket.data.roomId ||
          typeof payload.ready !== 'boolean' ||
          !await socketCustomerIsActive(socket)
        ) return;
        const db = getDb();
        await db.prepare('UPDATE game_room_players SET is_ready = ? WHERE room_id = ? AND socket_id = ?').run(
          payload.ready ? 1 : 0,
          payload.roomId,
          socket.id
        );
        await broadcastRoomState(
          io,
          payload.roomId,
          socket.data.restaurantId as string,
          socket.data.tableSessionId as string
        );
        } catch {
          socket.emit('gameroom:error', { error: 'Unable to update player status' });
        }
      });
    });

    socket.on('gameroom:start', (payload: { roomId: string }) => {
      runWithContext('gameroom:start', async () => {
      if (!consumeEventLimit(socket, 'gameroom:start', 5, 60_000) || user || !await socketCustomerIsActive(socket)) return;
      const db = getDb();
      if (socket.data.roomId !== payload?.roomId) return;
      const room = await db.prepare('SELECT * FROM game_rooms WHERE id = ?').get(payload.roomId) as
        | { id: string; restaurant_id: string; table_session_id: string; status: string }
        | undefined;
      if (!room || room.restaurant_id !== socket.data.restaurantId || room.status === 'PLAYING') return;

      const questions = await db
        .prepare(
          "SELECT id FROM game_questions WHERE restaurant_id = ? AND game_code IN ('SPICE_QUIZ','FOOD_TRIVIA') ORDER BY RANDOM() LIMIT 5"
        )
        .all(room.restaurant_id) as Array<{ id: string }>;

      if (questions.length === 0) {
        socket.emit('gameroom:error', { error: 'No trivia questions configured' });
        return;
      }

      await db.prepare('UPDATE game_room_players SET score = 0, last_answer_idx = NULL, answered_at = NULL WHERE room_id = ?').run(
        room.id
      );
      await db.prepare(
        "UPDATE game_rooms SET status = 'PLAYING', current_question_idx = 0, question_ids_json = ?, started_at = CURRENT_TIMESTAMP::text WHERE id = ?"
      ).run(JSON.stringify(questions.map((q) => q.id)), room.id);

      const countdownEndsAt = Date.now() + 15000;
      const timer = setTimeout(() => {
        void advanceMultiplayerQuestion(io, room.id, room.restaurant_id, room.table_session_id).catch((error) => {
          console.error('Failed to advance multiplayer question', { errorType: error instanceof Error ? error.name : 'UnknownError' });
        });
      }, 15000);
      roomTimers.set(room.id, { timer, countdownEndsAt });

      await broadcastRoomState(io, room.id, room.restaurant_id, room.table_session_id);
      });
    });

    socket.on('gameroom:answer', (payload: { roomId?: string; answerIdx?: number }) => {
      runWithContext('gameroom:answer', async () => {
      try {
      if (
        !consumeEventLimit(socket, 'gameroom:answer', 20, 60_000) ||
        user ||
        typeof payload?.roomId !== 'string' ||
        payload.roomId !== socket.data.roomId ||
        typeof payload.answerIdx !== 'number' ||
        !Number.isInteger(payload.answerIdx) ||
        (payload.answerIdx as number) < 0 ||
        (payload.answerIdx as number) > 3 ||
        !await socketCustomerIsActive(socket)
      ) return;
      const db = getDb();

      const room = await db.prepare('SELECT * FROM game_rooms WHERE id = ?').get(payload.roomId) as
        | { id: string; restaurant_id: string; table_session_id: string; status: string; current_question_idx: number; question_ids_json: string }
        | undefined;
      if (!room || room.status !== 'PLAYING') return;

      const player = await db
        .prepare('SELECT id, last_answer_idx FROM game_room_players WHERE room_id = ? AND socket_id = ?')
        .get(room.id, socket.id) as { id: string; last_answer_idx: number | null } | undefined;

      if (!player || player.last_answer_idx !== null) return;

      const qIds: string[] = JSON.parse(room.question_ids_json || '[]');
      const qId = qIds[room.current_question_idx];
      const question = await db.prepare('SELECT correct_index FROM game_questions WHERE id = ?').get(qId) as
        | { correct_index: number }
        | undefined;

      let delta = 0;
      if (question && question.correct_index === payload.answerIdx) {
        const timerInfo = roomTimers.get(room.id);
        const secsLeft = timerInfo ? Math.max(0, Math.floor((timerInfo.countdownEndsAt - Date.now()) / 1000)) : 5;
        delta = 100 + secsLeft * 10;
      }

      await db.prepare(
        "UPDATE game_room_players SET last_answer_idx = ?, answered_at = CURRENT_TIMESTAMP::text, score = score + ? WHERE id = ?"
      ).run(payload.answerIdx, delta, player.id);

      // Check if all players have answered
      const pending = await db
        .prepare('SELECT COUNT(*) as cnt FROM game_room_players WHERE room_id = ? AND last_answer_idx IS NULL')
        .get(room.id) as { cnt: number };

      await broadcastRoomState(io, room.id, room.restaurant_id, room.table_session_id);
      if (pending.cnt === 0) {
        setTimeout(() => {
          void advanceMultiplayerQuestion(io, room.id, room.restaurant_id, room.table_session_id).catch((error) => {
            console.error('Failed to advance multiplayer question', { errorType: error instanceof Error ? error.name : 'UnknownError' });
          });
        }, 1200);
      }
      } catch {
        socket.emit('gameroom:error', { error: 'Unable to submit answer' });
      }
      });
    });

    socket.on('gameroom:rematch', (payload: { roomId: string }) => {
      runWithContext('gameroom:rematch', async () => {
      if (!consumeEventLimit(socket, 'gameroom:rematch', 3, 60_000) || user || !await socketCustomerIsActive(socket)) return;
      const db = getDb();
      if (socket.data.roomId !== payload?.roomId) return;
      const existing = roomTimers.get(payload.roomId);
      if (existing?.timer) clearTimeout(existing.timer);
      roomTimers.delete(payload.roomId);

      await db.prepare("UPDATE game_rooms SET status = 'LOBBY', current_question_idx = 0 WHERE id = ?").run(payload.roomId);
      await db.prepare(
        'UPDATE game_room_players SET score = 0, is_ready = 0, last_answer_idx = NULL, answered_at = NULL WHERE room_id = ?'
      ).run(payload.roomId);
      await broadcastRoomState(
        io,
        payload.roomId,
        socket.data.restaurantId as string,
        socket.data.tableSessionId as string
      );
      });
    });

    socket.on('disconnect', () => {
      clearInterval(sessionCheck);
      const roomId = socket.data.roomId as string | undefined;
      if (roomId) {
        runWithContext('disconnect', async () => {
          await getDb().prepare('DELETE FROM game_room_players WHERE room_id = ? AND socket_id = ?')
            .run(roomId, socket.id);
          await broadcastRoomState(
            io,
            roomId,
            socket.data.restaurantId as string,
            socket.data.tableSessionId as string
          );
        });
      }
    });
  });

  ioInstance = io;
  return io;
}

export async function initializeSocketRedisAdapter(io: SocketIOServer): Promise<void> {
  const redis = getRedisClient();
  if (!redis) return;

  const pubClient = redis.duplicate();
  const subClient = redis.duplicate();
  try {
    await Promise.all([pubClient.connect(), subClient.connect()]);
    await verifyRedisPubSub(redis);
    io.adapter(createAdapter(pubClient, subClient));
    socketRedisClients = [pubClient, subClient];
  } catch (error) {
    pubClient.disconnect();
    subClient.disconnect();
    console.error(process.env.NODE_ENV === 'production'
      ? 'Socket.IO Redis adapter unavailable; production startup will stop'
      : 'Socket.IO Redis adapter unavailable; using single-instance sockets', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Socket.IO Redis adapter failed its production startup check');
    }
  }
}

export async function closeSocketRedisAdapter(): Promise<void> {
  const clients = socketRedisClients;
  socketRedisClients = [];
  await Promise.all(clients.map(async (client) => {
    if (client.status === 'ready') await client.quit();
    else client.disconnect();
  }));
}

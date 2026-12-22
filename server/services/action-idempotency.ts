import type { Database } from '../db/database.ts';
import { sha256 } from '../lib/secure-tokens.ts';

export class IdempotencyConflict extends Error {}
export interface ActionScope {
  restaurantId: string;
  userId: string;
  operation: string;
  key?: string;
  payload: unknown;
}

// Call inside the same authorized transaction as the mutation.
export async function idempotentAction<T>(db: Database, scope: ActionScope, action: () => Promise<T>, shouldStore: (result: T) => boolean = () => true): Promise<T> {
  if (!scope.key) return action();
  if (!/^[a-zA-Z0-9_-]{16,128}$/.test(scope.key)) throw new IdempotencyConflict('Invalid action key.');
  const hash = sha256(JSON.stringify(scope.payload));
  const identity = [scope.restaurantId, scope.userId, scope.operation, scope.key];
  await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))')
    .get(JSON.stringify(identity));
  const previous = await db.prepare(`SELECT payload_hash, response_json FROM action_idempotency
    WHERE restaurant_id = ? AND user_id = ? AND operation = ? AND request_key = ?`).get(...identity) as
    { payload_hash: string; response_json: T } | undefined;
  if (previous) {
    if (previous.payload_hash !== hash) throw new IdempotencyConflict('This action key was used with different details.');
    return previous.response_json;
  }
  const result = await action();
  if (!shouldStore(result)) return result;
  await db.prepare(`INSERT INTO action_idempotency
    (restaurant_id, user_id, operation, request_key, payload_hash, response_json)
    VALUES (?, ?, ?, ?, ?, ?::jsonb)`).run(...identity, hash, JSON.stringify(result));
  return result;
}

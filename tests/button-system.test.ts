import { afterEach, describe, expect, it, vi } from 'vitest';
import { formAction, loadingLabel } from '../src/lib/async-action';
import { actionErrorMessage, dismissNotice, getNotices, notifyAction } from '../src/lib/action-feedback';
import { idempotentAction, IdempotencyConflict } from '../server/services/action-idempotency';
import type { Database } from '../server/db/database';

afterEach(() => {
  vi.unstubAllGlobals();
  for (const notice of getNotices()) dismissNotice(notice.id);
});

describe('button action feedback', () => {
  it('locks a form synchronously and restores the submitter after failure', async () => {
    class Button {
      dataset: Record<string, string> = {};
      disabled = false;
      textContent = 'Add Table';
      attributes = new Map<string, string>();
      setAttribute(k: string, v: string) { this.attributes.set(k, v); }
      removeAttribute(k: string) { this.attributes.delete(k); }
    }
    vi.stubGlobal('HTMLButtonElement', Button);
    const button = new Button();
    const form = {};
    const event = { preventDefault: vi.fn(), currentTarget: form, nativeEvent: { submitter: button } };
    let fail!: (error: Error) => void;
    const handler = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    const submit = formAction(handler);
    const first = submit(event as any);
    expect(button.disabled).toBe(true);
    expect(button.dataset.loadingLabel).toBe('Adding Table...');
    await submit(event as any);
    expect(handler).toHaveBeenCalledTimes(1);
    fail(new Error('network'));
    await first;
    expect(button.disabled).toBe(false);
    expect(button.dataset.edLoading).toBeUndefined();
    expect(getNotices()[0].type).toBe('error');
  });
  it('deduplicates notifications and maps errors without exposing server details', () => {
    notifyAction({ type: 'success', message: 'Saved', persistent: true });
    notifyAction({ type: 'success', message: 'Saved', persistent: true });
    expect(getNotices()).toHaveLength(1);
    expect(actionErrorMessage({ status: 500, message: 'private details' })).not.toContain('private');
    expect(actionErrorMessage({ status: 409, message: 'Table is in use' })).toBe('Table is in use');
    expect(loadingLabel('Place Order')).toBe('Placing Order...');
  });
});

describe('idempotency scope', () => {
  it('replays matching payloads and rejects conflicting reuse', async () => {
    const stored = new Map<string, any>();
    const db = { prepare(sql: string) {
      return {
        get: async (...args: unknown[]) => {
          if (sql.includes('advisory')) return null;
          return stored.get(JSON.stringify(args));
        },
        run: async (...args: unknown[]) => {
          stored.set(JSON.stringify(args.slice(0, 4)), { payload_hash: args[4], response_json: JSON.parse(args[5] as string) });
        },
      };
    } } as unknown as Database;
    const scope = { restaurantId: 'r1', userId: 'u1', operation: 'category.create', key: '1234567890123456', payload: { name: 'Lunch' } };
    const action = vi.fn(async () => ({ id: 'c1' }));
    expect(await idempotentAction(db, scope, action)).toEqual({ id: 'c1' });
    expect(await idempotentAction(db, scope, action)).toEqual({ id: 'c1' });
    await expect(idempotentAction(db, { ...scope, payload: { name: 'Dinner' } }, action)).rejects.toBeInstanceOf(IdempotencyConflict);
    expect(action).toHaveBeenCalledTimes(1);
    await idempotentAction(db, { ...scope, userId: 'u2' }, action);
    expect(action).toHaveBeenCalledTimes(2);
  });
});

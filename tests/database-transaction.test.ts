import { afterEach, describe, expect, it, vi } from 'vitest';
import { Database } from '../server/db/database.ts';
import {
  runWithDatabaseTenantContext,
  setDatabaseTenantId,
  setDatabaseUserId,
} from '../server/db/tenant-context.ts';

function fakePool() {
  const clients: Array<{ commands: Array<{ text: string; values?: unknown[] }>; released: boolean }> = [];
  const pool = {
    connect: vi.fn(async () => {
      const state = { commands: [] as Array<{ text: string; values?: unknown[] }>, released: false };
      clients.push(state);
      return {
        query: async (text: string, values?: unknown[]) => {
          state.commands.push({ text, values });
          return { rows: [], rowCount: 1 };
        },
        release: () => { state.released = true; },
      };
    }),
  };
  return { pool, clients };
}

describe('database transaction command reuse', () => {
  const previousSecret = process.env.RLS_CONTEXT_SECRET;
  afterEach(() => {
    if (previousSecret === undefined) delete process.env.RLS_CONTEXT_SECRET;
    else process.env.RLS_CONTEXT_SECRET = previousSecret;
  });

  it('installs one signed context per transaction and releases the client after commit', async () => {
    process.env.RLS_CONTEXT_SECRET = 'test-only-rls-context-secret-32-bytes';
    const { pool, clients } = fakePool();
    const db = new Database(pool as never);

    await runWithDatabaseTenantContext(async () => {
      setDatabaseTenantId('tenant-a');
      setDatabaseUserId('user-a');
      await db.transaction(async (tx) => {
        await tx.prepare('SELECT 1').get();
        await tx.prepare('SELECT 2').get();
      })();
    });

    expect(clients).toHaveLength(1);
    expect(clients[0].commands.map((command) => command.text)).toEqual([
      'BEGIN',
      expect.stringContaining("set_config('app.tenant_id'"),
      'SELECT 1',
      'SELECT 2',
      'COMMIT',
    ]);
    expect(clients[0].released).toBe(true);
  });

  it('rolls back and releases the client when the transaction callback fails', async () => {
    process.env.RLS_CONTEXT_SECRET = 'test-only-rls-context-secret-32-bytes';
    const { pool, clients } = fakePool();
    const db = new Database(pool as never);

    await expect(db.transaction(async (tx) => {
      await tx.prepare('SELECT 1').get();
      throw new Error('expected failure');
    })()).rejects.toThrow('expected failure');

    expect(clients[0].commands.map((command) => command.text)).toContain('ROLLBACK');
    expect(clients[0].commands.map((command) => command.text)).not.toContain('COMMIT');
    expect(clients[0].released).toBe(true);
  });

  it('keeps tenant context values isolated across concurrent async contexts', async () => {
    process.env.RLS_CONTEXT_SECRET = 'test-only-rls-context-secret-32-bytes';
    const { pool, clients } = fakePool();
    const db = new Database(pool as never);

    await Promise.all(['tenant-a', 'tenant-b'].map((tenantId) => runWithDatabaseTenantContext(async () => {
      setDatabaseTenantId(tenantId);
      setDatabaseUserId(`user-${tenantId}`);
      await db.prepare('SELECT 1').get();
    })));

    expect(clients).toHaveLength(2);
    const tenantValues = clients.map((client) => client.commands.find((command) => command.values)?.values?.[0]);
    expect(tenantValues.sort()).toEqual(['tenant-a', 'tenant-b']);
    expect(clients.every((client) => client.released)).toBe(true);
  });
});

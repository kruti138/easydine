import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ prepare: vi.fn(), send: vi.fn() }));
vi.mock('../server/db/database.ts', () => ({ getDb: () => ({ prepare: mock.prepare }) }));
vi.mock('resend', () => ({ Resend: class { emails = { send: mock.send }; } }));

import { startEmailWorker } from '../server/services/email.ts';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('VITEST', 'false');
  vi.stubEnv('RESEND_API_KEY', 'mock-only');
  vi.stubEnv('EMAIL_FROM', 'EasyDine <fixture@example.com>');
});
afterEach(() => vi.unstubAllEnvs());

function mockJob(attempt: number, suppressed = false) {
  const updates: Array<{ sql: string; args: unknown[] }> = [];
  const claim = vi.fn().mockResolvedValueOnce({
    id: 'seo_fixture', recipient: 'guest@example.com', subject: 'Receipt', text_body: 'Paid',
    action_url: null, attempt_count: attempt, max_attempts: 3,
  }).mockResolvedValue(undefined);
  mock.prepare.mockImplementation((sql: string) => ({
    get: sql.includes('WITH candidate') ? claim : async () => suppressed ? { found: 1 } : undefined,
    run: async (...args: unknown[]) => {
      updates.push({ sql, args });
      return { changes: 1 };
    },
  }));
  return { updates, claim };
}

describe('durable email worker', () => {
  it('supplies a stable provider idempotency key and drains active work when stopped', async () => {
    const { updates, claim } = mockJob(1);
    let finish!: (value: unknown) => void;
    mock.send.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const stop = startEmailWorker();
    await vi.waitFor(() => expect(mock.send).toHaveBeenCalledOnce());
    const shutdown = stop();
    finish({ data: { id: 'provider-fixture' }, error: null });
    await shutdown;
    expect(mock.send.mock.calls[0][1]).toEqual(expect.objectContaining({ idempotencyKey: 'seo_fixture', signal: expect.any(AbortSignal) }));
    const accepted = updates.find((update) => update.sql.includes("status = 'SENT'"));
    expect(accepted?.args).toEqual(['provider-fixture', 'seo_fixture', claim.mock.calls[0][0]]);
    expect(accepted?.sql).toContain("text_body = ''");
    expect(claim).toHaveBeenCalledOnce();
  });

  it.each([
    [1, 429, 'rate_limit_exceeded', 'PENDING'],
    [3, 503, 'service_unavailable', 'FAILED'],
    [1, 400, 'validation_error', 'FAILED'],
    [1, 409, 'concurrent_idempotent_requests', 'PENDING'],
  ])('handles provider error on attempt %i and HTTP status %i', async (attempt, statusCode, name, next) => {
    const { updates } = mockJob(attempt);
    mock.send.mockResolvedValue({ data: null, error: { statusCode, name } });
    const stop = startEmailWorker();
    await vi.waitFor(() => expect(mock.send).toHaveBeenCalledOnce());
    await stop();
    expect(updates.find((update) => update.sql.includes('SET status = ?'))?.args.slice(0, 2))
      .toEqual([next, 'provider_' + statusCode]);
  });

  it('terminates suppressed recipient jobs before contacting the provider', async () => {
    const { updates } = mockJob(1, true);
    const stop = startEmailWorker();
    await vi.waitFor(() => expect(updates.some((update) => update.args[1] === 'recipient_unavailable')).toBe(true));
    await stop();
    expect(mock.send).not.toHaveBeenCalled();
  });
});

import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => ({
  prepare: vi.fn(),
  transaction: vi.fn(),
  io: vi.fn(),
}));
vi.mock('../server/db/database.ts', () => ({
  getDb: () => database,
  withTransaction: (fn: (db: typeof database) => unknown) => database.transaction(fn),
}));
vi.mock('../server/services/socket.ts', () => ({ getIO: database.io }));

import { emailRecipient, renderEmail } from '../server/services/email-template.ts';
import { claimEmailSql, clearTestEmailOutbox, emailRetrySeconds, enqueueSecurityEmail, getTestEmailOutbox } from '../server/services/email.ts';
import { advancesDelivery, resendWebhook } from '../server/routes/resend-webhook.ts';
import { dispatchNotification } from '../server/services/notification.ts';

beforeEach(() => {
  vi.resetAllMocks();
  clearTestEmailOutbox();
});
afterEach(() => vi.unstubAllEnvs());

describe('transactional email', () => {
  it('normalizes recipients, rejects header injection, and escapes template text and subjects', () => {
    expect(emailRecipient.parse(' Owner@Example.COM ')).toBe('owner@example.com');
    expect(emailRecipient.safeParse('owner@example.com\r\nBcc: bad@example.com').success).toBe(false);
    const email = renderEmail({
      to: 'owner@example.com', subject: 'שלום\r\n<img src=x>', text: 'રસીદ\n\n<script>alert(1)</script>',
      actionUrl: 'https://app.example.com/path?one=1&two=2',
    });
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(email.html).toContain('one=1&amp;two=2');
    expect(email.text).toContain('રસીદ');
    expect(email.text).toContain('https://nirvaantech.in');
  });

  it('enqueues a duplicate only once without invoking a provider', async () => {
    const run = vi.fn().mockResolvedValueOnce({ changes: 1 }).mockResolvedValueOnce({ changes: 0 });
    database.prepare.mockReturnValue({ run });
    const message = { dedupKey: 'receipt:one', to: 'guest@example.com', subject: 'Paid receipt', text: 'Paid' };
    expect(await enqueueSecurityEmail(message)).toBe(true);
    expect(await enqueueSecurityEmail(message)).toBe(false);
    expect(database.prepare.mock.calls[0][0]).toContain('ON CONFLICT(dedup_key) DO NOTHING');
    expect(run.mock.calls[0][1]).toMatch(/^[0-9a-f]{64}$/);
    expect(getTestEmailOutbox()).toHaveLength(1);
    await expect(enqueueSecurityEmail({ ...message, actionUrl: 'https://untrusted.example/verify' })).rejects.toThrow('Invalid');
  });

  it('bounds retries and reclaims only eligible leases with an atomic statement', () => {
    expect(emailRetrySeconds(1, 0)).toBe(30);
    expect(emailRetrySeconds(3, 0.2)).toBe(126);
    expect(emailRetrySeconds(50, 1)).toBeLessThanOrEqual(1125);
    expect(claimEmailSql).toMatch(/FOR UPDATE SKIP LOCKED/);
    expect(claimEmailSql).toMatch(/lease_until <= CURRENT_TIMESTAMP/);
    expect(claimEmailSql).toMatch(/attempt_count < max_attempts/);
    expect(claimEmailSql).toMatch(/INTERVAL '23 hours'/);
  });
});

describe('Resend webhook', () => {
  const key = Buffer.from('01234567890123456789012345678901');
  const app = express().post('/callback', express.raw({ type: 'application/json' }), resendWebhook);
  function postEvent(type: string, id: string, timestamp = Math.floor(Date.now() / 1000), valid = true) {
    const payload = JSON.stringify({
      type, created_at: new Date().toISOString(),
      data: { email_id: 'provider-fixture', bounce: { type: 'Permanent' } },
    });
    const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${payload}`).digest('base64');
    return request(app).post('/callback').type('json').set({
      'svix-id': id, 'svix-timestamp': String(timestamp), 'svix-signature': 'v1,' + (valid ? signature : 'invalid'),
    }).send(payload);
  }

  it('rejects missing, invalid, and stale signatures without accessing persistence', async () => {
    vi.stubEnv('RESEND_WEBHOOK_SECRET', '');
    await postEvent('email.delivered', 'event-fixture').expect(404);
    vi.stubEnv('RESEND_WEBHOOK_SECRET', 'whsec_' + key.toString('base64'));
    await request(app).post('/callback').type('json').send('{}').expect(400);
    await postEvent('email.delivered', 'event-fixture', undefined, false).expect(400);
    await postEvent('email.delivered', 'event-fixture', Math.floor(Date.now() / 1000) - 3600).expect(400);
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it('records signed events only once and suppresses permanent bounces', async () => {
    vi.stubEnv('RESEND_WEBHOOK_SECRET', 'whsec_' + key.toString('base64'));
    const run = vi.fn().mockResolvedValue({ changes: 1 });
    const event = vi.fn().mockResolvedValueOnce({ changes: 1 }).mockResolvedValueOnce({ changes: 0 });
    database.transaction.mockImplementation((fn) => fn(database));
    database.prepare.mockImplementation((sql: string) => ({
      get: async () => ({ id: 'seo_fixture', recipient: 'guest@example.com', delivery_status: 'accepted', delivery_event_at: null }),
      run: sql.includes('INSERT INTO email_delivery_events') ? event : run,
    }));
    await postEvent('email.bounced', 'event-fixture').expect(204);
    await postEvent('email.bounced', 'event-fixture').expect(204);
    expect(event).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), 'bounced']);
  });

  it('ignores stale failures and delayed events after delivery', () => {
    const old = new Date('2026-12-04T00:00:00Z');
    const newer = new Date(old.getTime() + 1000);
    expect(advancesDelivery('delivered', newer, 'failed', old)).toBe(false);
    expect(advancesDelivery('delivered', old, 'delayed', newer)).toBe(false);
    expect(advancesDelivery('delivered', old, 'complained', newer)).toBe(true);
  });
});

describe('notification routing', () => {
  it('emits a deduplicated private alert to only its authenticated user and authorized customer rooms', async () => {
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    database.io.mockReturnValue({ to });
    const run = vi.fn().mockResolvedValueOnce({ changes: 1 }).mockResolvedValueOnce({ changes: 0 });
    database.prepare.mockReturnValue({ run });
    const alert = {
      restaurantId: 'restaurant-a', targetRole: 'WAITER', targetUserId: 'staff-a', tableSessionId: 'shared-table',
      customerSessionId: 'customer-a', type: 'ORDER_READY', title: 'Order ready', message: 'Ready',
      dedupKey: 'order-1', payload: { sensitive: 'do not send' },
    };
    await dispatchNotification(alert);
    await dispatchNotification(alert);
    expect(to.mock.calls).toEqual([['restaurant:restaurant-a:notifications:user:staff-a'], ['customer:customer-a']]);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[0][1]).not.toHaveProperty('payload');
    expect(run.mock.calls[0][0]).toBe(run.mock.calls[1][0]);
  });
});

import crypto from 'node:crypto';
import { Resend } from 'resend';
import { getDb, type Database } from '../db/database.ts';
import { getSecurityConfig } from '../config/security.ts';
import { emailRecipient, renderEmail, type OutboundEmail } from './email-template.ts';

const testOutbox: OutboundEmail[] = [];
const isTest = () => process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
export const emailHash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

export function getTestEmailOutbox(): OutboundEmail[] {
  if (!isTest()) throw new Error('Email outbox is available only in the test environment');
  return testOutbox;
}

export function clearTestEmailOutbox(): void {
  getTestEmailOutbox().length = 0;
}

type EnqueueEmail = OutboundEmail & { dedupKey: string; restaurantId?: string | null; expiresInMinutes?: number; referenceId?: string };

export async function enqueueSecurityEmail(params: EnqueueEmail, db: Database = getDb()): Promise<boolean> {
  const to = emailRecipient.parse(params.to);
  if (params.actionUrl) {
    const url = new URL(params.actionUrl);
    if (url.origin !== getSecurityConfig().appUrl.origin || url.username || url.password) {
      throw new Error('Invalid transactional email action origin');
    }
  }
  const result = await db.prepare(`
    INSERT INTO security_email_outbox
      (id, dedup_key, recipient, subject, text_body, restaurant_id, category, action_url, reference_id, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP + (?::int * INTERVAL '1 minute'))
    ON CONFLICT(dedup_key) DO NOTHING
  `).run(
    'seo_' + crypto.randomBytes(12).toString('hex'), emailHash(params.dedupKey), to,
    params.subject, params.text, params.restaurantId ?? null, params.category ?? 'security',
    params.actionUrl ?? null, params.referenceId ?? null, params.expiresInMinutes ?? 720,
  );
  if (isTest() && result.changes === 1) {
    testOutbox.push({ to, subject: params.subject, text: params.text });
  }
  return result.changes === 1;
}

type ClaimedEmail = {
  id: string; recipient: string; subject: string; text_body: string; action_url: string | null;
  attempt_count: number; max_attempts: number;
};

export const claimEmailSql = `
  WITH candidate AS (
    SELECT id FROM security_email_outbox
    WHERE ((status = 'PENDING' AND next_attempt_at <= CURRENT_TIMESTAMP)
        OR (status = 'PROCESSING' AND lease_until <= CURRENT_TIMESTAMP))
      AND attempt_count < max_attempts
      AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
      AND (first_attempt_at IS NULL OR first_attempt_at > CURRENT_TIMESTAMP - INTERVAL '23 hours')
    ORDER BY next_attempt_at, created_at
    LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE security_email_outbox AS job
  SET status = 'PROCESSING', lease_token = ?, lease_until = CURRENT_TIMESTAMP + INTERVAL '90 seconds',
      attempt_count = attempt_count + 1, first_attempt_at = COALESCE(first_attempt_at, CURRENT_TIMESTAMP),
      updated_at = CURRENT_TIMESTAMP
  FROM candidate WHERE job.id = candidate.id
  RETURNING job.id, job.recipient, job.subject, job.text_body, job.action_url, job.attempt_count, job.max_attempts
`;

export function emailRetrySeconds(attempt: number, random = Math.random()): number {
  return Math.floor(Math.min(900, 30 * 2 ** Math.max(0, attempt - 1)) * (1 + random * 0.25));
}

function permanentProviderError(status: number | null | undefined, name: string): boolean {
  return !!status && status >= 400 && status < 500 &&
    ![408, 429].includes(status) && name !== 'concurrent_idempotent_requests';
}

async function finishFailure(db: Database, item: ClaimedEmail, lease: string, code: string, permanent: boolean) {
  const terminal = permanent || item.attempt_count >= item.max_attempts;
  await db.prepare(`
    UPDATE security_email_outbox SET status = ?, last_error = ?, next_attempt_at = CURRENT_TIMESTAMP + (?::int * INTERVAL '1 second'),
      lease_token = NULL, lease_until = NULL, updated_at = CURRENT_TIMESTAMP,
      text_body = CASE WHEN ? THEN '' ELSE text_body END, action_url = CASE WHEN ? THEN NULL ELSE action_url END
    WHERE id = ? AND lease_token = ?
  `).run(terminal ? 'FAILED' : 'PENDING', code, emailRetrySeconds(item.attempt_count), terminal, terminal, item.id, lease);
  if (terminal) console.warn('Email job failed', { jobId: item.id, code });
}

export function startEmailWorker(): () => Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (isTest() || !apiKey || !from) return async () => undefined;
  const resend = new Resend(apiKey);
  const db = getDb();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void>;
  const tick = async () => {
    await db.prepare(`
      UPDATE security_email_outbox
      SET status = 'FAILED', last_error = 'expired_or_exhausted', text_body = '', action_url = NULL,
          lease_token = NULL, lease_until = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE (status = 'PENDING' OR (status = 'PROCESSING' AND lease_until <= CURRENT_TIMESTAMP))
        AND (expires_at <= CURRENT_TIMESTAMP OR attempt_count >= max_attempts
             OR first_attempt_at <= CURRENT_TIMESTAMP - INTERVAL '23 hours')
    `).run();
    for (let count = 0; count < 8 && !stopped; count++) {
      const lease = crypto.randomUUID();
      const item = await db.prepare(claimEmailSql).get<ClaimedEmail>(lease);
      if (!item) break;
      const to = emailRecipient.safeParse(item.recipient);
      if (!to.success || await db.prepare('SELECT 1 FROM email_recipient_suppressions WHERE recipient_hash = ?')
        .get(emailHash(to.success ? to.data : ''))) {
        await finishFailure(db, item, lease, 'recipient_unavailable', true);
        continue;
      }
      const content = renderEmail({ to: to.data, subject: item.subject, text: item.text_body, actionUrl: item.action_url ?? undefined });
      const result = await resend.emails.send({ from, to: to.data, ...content }, {
        idempotencyKey: item.id,
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      if (!result?.data) {
        const error = result?.error;
        await finishFailure(db, item, lease, error?.statusCode ? 'provider_' + error.statusCode : 'provider_unavailable',
          permanentProviderError(error?.statusCode, error?.name ?? ''));
        continue;
      }
      await db.prepare(`
        UPDATE security_email_outbox SET status = 'SENT', provider_message_id = ?, delivery_status = 'accepted',
          sent_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP, last_error = '',
          text_body = '', action_url = NULL, lease_token = NULL, lease_until = NULL
        WHERE id = ? AND lease_token = ?
      `).run(result.data.id, item.id, lease);
    }
  };
  const schedule = () => {
    active = tick().catch(() => console.error('Email worker tick failed')).finally(() => {
      if (!stopped) {
        timer = setTimeout(schedule, 15_000);
        timer.unref();
      }
    });
  };
  schedule();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}

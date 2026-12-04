import crypto from 'node:crypto';
import { getDb } from '../db/database.ts';

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
}

const testOutbox: OutboundEmail[] = [];

export async function sendTransactionalEmail(message: OutboundEmail): Promise<void> {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
    testOutbox.push(message);
    return;
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) throw new Error('Transactional email delivery is not configured');

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [message.to],
      subject: message.subject,
      text: message.text,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Transactional email delivery failed with status ${response.status}`);
  }
}

export function getTestEmailOutbox(): OutboundEmail[] {
  if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
    throw new Error('Email outbox is available only in the test environment');
  }
  return testOutbox;
}

export function clearTestEmailOutbox(): void {
  if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
    throw new Error('Email outbox is available only in the test environment');
  }
  testOutbox.length = 0;
}

export async function enqueueSecurityEmail(params: {
  dedupKey: string;
  to: string;
  subject: string;
  text: string;
}): Promise<boolean> {
  const dedupKey = crypto
    .createHash('sha256')
    .update(params.dedupKey)
    .digest('hex');
  const result = await getDb().prepare(`
    INSERT INTO security_email_outbox
      (id, dedup_key, recipient, subject, text_body)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(dedup_key) DO NOTHING
  `).run(
    `seo_${crypto.randomBytes(12).toString('hex')}`,
    dedupKey,
    params.to,
    params.subject,
    params.text
  );
  if (result.changes !== 1) return false;
  await processSecurityEmailOutbox();
  return true;
}

export async function processSecurityEmailOutbox(): Promise<number> {
  const db = getDb();
  const pending = await db.prepare(`
    SELECT id, recipient, subject, text_body
    FROM security_email_outbox
    WHERE status = 'PENDING' AND next_attempt_at <= CURRENT_TIMESTAMP
      AND attempt_count < max_attempts
    ORDER BY created_at ASC
    LIMIT 25
  `).all() as Array<{ id: string; recipient: string; subject: string; text_body: string }>;

  let sentCount = 0;
  for (const item of pending) {
    const attempted = await db.prepare(`
      UPDATE security_email_outbox
      SET attempt_count = attempt_count + 1, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'PENDING'
    `).run(item.id);
    if (attempted.changes !== 1) continue;
    try {
      await sendTransactionalEmail({
        to: item.recipient,
        subject: item.subject,
        text: item.text_body,
      });
      await db.prepare(`
        UPDATE security_email_outbox
        SET status = 'SENT', sent_at = CURRENT_TIMESTAMP,
          last_error = '', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(item.id);
      sentCount += 1;
    } catch (error) {
      const row = await db.prepare(`
        SELECT attempt_count, max_attempts FROM security_email_outbox WHERE id = ?
      `).get(item.id) as { attempt_count: number; max_attempts: number } | undefined;
      const exhausted = Boolean(row && row.attempt_count >= row.max_attempts);
      const nextAttempt = exhausted ? 'FAILED' : 'PENDING';
      await db.prepare(`
        UPDATE security_email_outbox
        SET status = ?,
          last_error = ?,
          next_attempt_at = CURRENT_TIMESTAMP + INTERVAL '15 minutes',
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        nextAttempt,
        error instanceof Error ? error.name : 'DeliveryError',
        item.id
      );
    }
  }
  return sentCount;
}

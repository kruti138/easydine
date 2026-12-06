import type { RequestHandler } from 'express';
import { Resend } from 'resend';
import { withTransaction } from '../db/database.ts';
import { emailHash } from '../services/email.ts';

const deliveryStatus = {
  'email.sent': 'accepted',
  'email.delivery_delayed': 'delayed',
  'email.delivered': 'delivered',
  'email.failed': 'failed',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.suppressed': 'suppressed',
} as const;

const deliveryRank: Record<string, number> = {
  accepted: 1, delayed: 2, delivered: 3, failed: 4, bounced: 5, suppressed: 6, complained: 7,
};

export function advancesDelivery(previous: string, previousAt: Date | null, current: string, currentAt: Date): boolean {
  const oldRank = deliveryRank[previous] ?? 0;
  const newRank = deliveryRank[current] ?? 0;
  if ((previous === 'complained' || previous === 'suppressed') && newRank < oldRank) return false;
  if (oldRank >= deliveryRank.delivered && newRank < deliveryRank.delivered) return false;
  const elapsed = currentAt.getTime() - (previousAt?.getTime() ?? 0);
  return elapsed > 0 || (elapsed === 0 && newRank > oldRank);
}

export const resendWebhook: RequestHandler = async (req, res) => {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) {
    res.sendStatus(404);
    return;
  }
  const id = req.get('svix-id');
  const timestamp = req.get('svix-timestamp');
  const signature = req.get('svix-signature');
  if (!id || !timestamp || !signature || !Buffer.isBuffer(req.body)) {
    res.sendStatus(400);
    return;
  }

  let event;
  try {
    event = new Resend('webhook-verification').webhooks.verify({
      payload: req.body.toString('utf8'), headers: { id, timestamp, signature }, webhookSecret: secret,
    });
  } catch {
    console.warn('Resend webhook signature rejected');
    res.sendStatus(400);
    return;
  }

  if (!event || !Object.hasOwn(deliveryStatus, event.type) || !event.data || !('email_id' in event.data)) {
    res.sendStatus(204);
    return;
  }
  const status = deliveryStatus[event.type as keyof typeof deliveryStatus];
  const at = new Date(event.created_at);
  if (!Number.isFinite(at.getTime()) || typeof event.data.email_id !== 'string') {
    res.sendStatus(400);
    return;
  }
  const messageId = event.data.email_id;
  const suppress = status === 'complained' || status === 'suppressed' ||
    (event.type === 'email.bounced' && event.data.bounce?.type?.toLowerCase() === 'permanent');

  const matched = await withTransaction(async (db) => {
    const job = await db.prepare(`
      SELECT id, recipient, delivery_status, delivery_event_at
      FROM security_email_outbox WHERE provider_message_id = ? FOR UPDATE
    `).get<{ id: string; recipient: string; delivery_status: string; delivery_event_at: Date | null }>(messageId);
    // An event can arrive before the worker records the provider ID.
    if (!job) return false;
    const inserted = await db.prepare(`
      INSERT INTO email_delivery_events (id, outbox_id, event_type, event_at)
      VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING
    `).run(id, job.id, event.type, at);
    if (!inserted.changes) return true;

    if (advancesDelivery(job.delivery_status, job.delivery_event_at, status, at)) {
      await db.prepare(`
        UPDATE security_email_outbox SET delivery_status = ?, delivery_event_at = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(status, at, job.id);
    }
    if (suppress) {
      await db.prepare(`
        INSERT INTO email_recipient_suppressions (recipient_hash, reason)
        VALUES (?, ?) ON CONFLICT(recipient_hash) DO NOTHING
      `).run(emailHash(job.recipient.trim().toLowerCase()), status);
    }
    return true;
  });
  res.sendStatus(matched ? 204 : 503);
};

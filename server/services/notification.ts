import crypto from 'crypto';
import { getDb } from '../db/database.ts';
import { getIO } from './socket.ts';

export interface NotificationPayload {
  restaurantId: string;
  targetRole?: string;
  targetUserId?: string | null;
  tableSessionId?: string | null;
  type: string;
  dedupKey?: string;
  customerSessionId?: string;
  title: string;
  message: string;
  payload?: Record<string, unknown>;
}

export async function dispatchNotification(input: NotificationPayload): Promise<void> {
  const db = getDb();
  const id = 'not_' + (input.dedupKey
    ? crypto.createHash('sha256').update(JSON.stringify([input.restaurantId, input.type, input.dedupKey])).digest('hex')
    : crypto.randomBytes(12).toString('hex'));
  const role = input.targetRole ?? 'ALL';

  try {
    const persisted = await db.prepare(`
      INSERT INTO notifications (id, restaurant_id, target_role, target_user_id, table_session_id, type, title, message, payload_json, channel)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'IN_APP') ON CONFLICT(id) DO NOTHING
    `).run(id, input.restaurantId, role, input.targetUserId ?? null, input.tableSessionId ?? null,
      input.type, input.title, input.message, JSON.stringify(input.payload ?? {}));
    if (!persisted.changes) return;

    const io = getIO();
    if (!io) return;
    const prefix = `restaurant:${input.restaurantId}:notifications`;
    const room = input.targetUserId ? `${prefix}:user:${input.targetUserId}` : `${prefix}:role:${role}`;
    const event = { id, type: input.type, title: input.title, message: input.message, createdAt: new Date().toISOString() };
    io.to(room).emit('notification:new', event);
    if (input.customerSessionId) io.to(`customer:${input.customerSessionId}`).emit('notification:new', event);
  } catch {
    // Operational state has already committed. An alert failure must not turn it into a failed API response.
    console.error('In-app notification dispatch failed', { id, type: input.type });
  }
}

/**
 * WhatsApp Business Cloud API integration architecture.
 * Executes real outbound template notifications only when WHATSAPP_API_TOKEN and WHATSAPP_PHONE_NUMBER_ID are configured.
 */
export async function sendWhatsAppNotification(params: {
  restaurantId: string;
  toPhone: string;
  templateName: string;
  variables: string[];
}): Promise<{ dispatched: boolean; reason?: string }> {
  const token = process.env.WHATSAPP_API_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    return { dispatched: false, reason: 'WhatsApp Business API credentials not configured' };
  }

  try {
    const res = await fetch(`https://graph.facebook.com/v20.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: params.toPhone,
        type: 'template',
        template: {
          name: params.templateName,
          language: { code: 'en' },
          components: [
            {
              type: 'body',
              parameters: params.variables.map((v) => ({ type: 'text', text: v })),
            },
          ],
        },
      }),
    });
    return { dispatched: res.ok };
  } catch (err) {
    return { dispatched: false, reason: err instanceof Error ? err.message : 'WhatsApp dispatch error' };
  }
}

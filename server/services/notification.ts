import crypto from 'crypto';
import { getDb } from '../db/database.ts';
import { getIO } from './socket.ts';

export interface NotificationPayload {
  restaurantId: string;
  targetRole?: string;
  targetUserId?: string | null;
  tableSessionId?: string | null;
  type: string;
  title: string;
  message: string;
  payload?: Record<string, unknown>;
}

export async function dispatchNotification(input: NotificationPayload): Promise<void> {
  const db = getDb();
  const notifId = `not_${crypto.randomBytes(6).toString('hex')}`;
  const targetRole = input.targetRole ?? 'ALL';

  await db.prepare(`
    INSERT INTO notifications (id, restaurant_id, target_role, target_user_id, table_session_id, type, title, message, payload_json, channel)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'IN_APP')
  `).run(
    notifId,
    input.restaurantId,
    targetRole,
    input.targetUserId ?? null,
    input.tableSessionId ?? null,
    input.type,
    input.title,
    input.message,
    JSON.stringify(input.payload ?? {})
  );

  const io = getIO();
  if (io) {
    const eventData = {
      id: notifId,
      restaurantId: input.restaurantId,
      targetRole,
      type: input.type,
      title: input.title,
      message: input.message,
      payload: input.payload ?? {},
      createdAt: new Date().toISOString(),
    };

    if (targetRole === 'ALL' || targetRole === 'OWNER' || targetRole === 'MANAGER') {
      io.to(`restaurant:${input.restaurantId}:owner`).emit('notification:new', eventData);
    }
    if (targetRole === 'ALL' || targetRole === 'KITCHEN_STAFF') {
      io.to(`restaurant:${input.restaurantId}:kitchen`).emit('notification:new', eventData);
    }
    if (targetRole === 'ALL' || targetRole === 'WAITER') {
      io.to(`restaurant:${input.restaurantId}:waiter`).emit('notification:new', eventData);
    }
    if (targetRole === 'ALL' || targetRole === 'CASHIER') {
      io.to(`restaurant:${input.restaurantId}:cashier`).emit('notification:new', eventData);
    }
    if (input.tableSessionId) {
      io.to(`table:${input.tableSessionId}`).emit('notification:new', eventData);
    }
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

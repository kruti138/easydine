import { z } from 'zod';

export const emailRecipient = z.string().trim().max(254).email().transform((email) => email.toLowerCase());

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  category?: 'security' | 'invitation' | 'onboarding' | 'receipt' | 'account';
  actionUrl?: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
}

export function renderEmail(message: OutboundEmail) {
  const subject = message.subject.replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').slice(0, 180);
  const text = message.text + '\n\nEasyDine by Nirvaan Tech\nhttps://nirvaantech.in';
  const paragraphs = message.text.split(/\n\n/).map((paragraph) =>
    '<p style="margin:0 0 16px">' + escapeHtml(paragraph).replace(/\n/g, '<br>') + '</p>').join('');
  const button = message.actionUrl
    ? '<p><a style="display:inline-block;background:#c2410c;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px" href="' +
      escapeHtml(message.actionUrl) + '">Continue to EasyDine</a></p>'
    : '';
  const html = '<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>' +
    '<body style="margin:0;background:#f4f4f5;color:#18181b;font:16px/1.6 Arial,sans-serif">' +
    '<table role="presentation" width="100%"><tr><td align="center" style="padding:24px 12px">' +
    '<table role="presentation" width="100%" style="max-width:600px;background:#fff;border-radius:12px"><tr><td style="padding:28px">' +
    '<div style="font-weight:bold;color:#c2410c">EasyDine</div><h1 style="font-size:24px;line-height:1.25">' +
    escapeHtml(subject) + '</h1>' + paragraphs + button +
    '<p style="border-top:1px solid #e4e4e7;padding-top:16px;font-size:13px;color:#52525b">EasyDine by ' +
    '<a href="https://nirvaantech.in">Nirvaan Tech</a></p></td></tr></table></td></tr></table></body></html>';
  return { subject, text, html };
}

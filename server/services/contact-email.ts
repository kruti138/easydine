import { Resend } from 'resend';
import { z } from 'zod';
import { emailRecipient } from './email-template.ts';

const singleLine = (max: number) => z.string().trim().min(1).max(max)
  .refine(value => !/[\u0000-\u001f\u007f]/.test(value), 'Invalid characters');

export const contactSubmission = z.object({
  name: singleLine(100),
  restaurant: singleLine(160),
  email: emailRecipient,
  mobile: z.string().trim().regex(/^\+?[0-9 ()-]{7,25}$/)
    .refine(value => value.replace(/\D/g, '').length >= 7, 'Enter a valid mobile number'),
  subject: singleLine(150),
  message: z.string().trim().min(1).max(5000)
    .refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value), 'Invalid characters'),
  submissionId: z.string().uuid(),
  website: z.string().max(0).optional(),
});

export async function sendContactEmail(input: z.infer<typeof contactSubmission>): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  const receiver = emailRecipient.safeParse(process.env.CONTACT_RECEIVER_EMAIL);
  if (!apiKey || !from || !receiver.success) throw new Error('Contact email is not configured');

  const result = await new Resend(apiKey).emails.send({
    from,
    to: receiver.data,
    replyTo: input.email,
    subject: 'EasyDine enquiry: ' + input.subject,
    text: [
      'Name: ' + input.name, 'Restaurant / Business: ' + input.restaurant,
      'Email: ' + input.email, 'Mobile: ' + input.mobile, 'Subject: ' + input.subject,
      '', input.message,
    ].join('\n'),
  }, { idempotencyKey: 'contact/' + input.submissionId, signal: AbortSignal.timeout(10000) });
  if (result.error || !result.data?.id) throw new Error('Email provider did not accept the message');
}

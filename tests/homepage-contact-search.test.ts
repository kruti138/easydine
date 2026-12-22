import { afterEach, describe, expect, it, vi } from 'vitest';
import { containsPattern, directoryQuery, suggestionQuery } from '../server/lib/public-directory';
import { contactSubmission, sendContactEmail } from '../server/services/contact-email';

const send = vi.hoisted(() => vi.fn());
vi.mock('resend', () => ({
  Resend: class { emails = { send }; },
}));

const valid = {
  name: 'Test Owner', restaurant: 'Test Restaurant', email: 'owner@example.com',
  mobile: '+91 9876543210', subject: 'Getting started', message: 'Please contact me.',
  submissionId: '123e4567-e89b-42d3-a456-426614174000',
};

afterEach(() => { vi.unstubAllEnvs(); send.mockReset(); });

describe('public directory validation', () => {
  it('requires bounded search terms and escapes LIKE wildcards', () => {
    expect(suggestionQuery.safeParse({ q: ' a ' }).success).toBe(false);
    expect(suggestionQuery.parse({ q: ' Cafe ' }).q).toBe('Cafe');
    expect(containsPattern('50%_off')).toBe('%50\\%\\_off%');
    expect(directoryQuery.safeParse({ offset: -1 }).success).toBe(false);
  });
});

describe('contact email', () => {
  it('rejects invalid fields, header injection and filled honeypots', () => {
    expect(contactSubmission.safeParse(valid).success).toBe(true);
    for (const change of [{ email: 'bad' }, { subject: 'hello\r\nBcc: other' },
      { mobile: '-------' }, { website: 'spam' }, { message: '' }]) {
      expect(contactSubmission.safeParse({ ...valid, ...change }).success).toBe(false);
    }
  });

  it('uses the configured receiver, reply address and idempotency key', async () => {
    vi.stubEnv('RESEND_API_KEY', 'test-key');
    vi.stubEnv('EMAIL_FROM', 'sender@example.com');
    vi.stubEnv('CONTACT_RECEIVER_EMAIL', 'team@example.com');
    send.mockResolvedValue({ data: { id: 'accepted' } });
    await sendContactEmail(contactSubmission.parse(valid));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      to: 'team@example.com', replyTo: 'owner@example.com',
      text: expect.stringContaining('Test Restaurant'),
    }), expect.objectContaining({ idempotencyKey: 'contact/' + valid.submissionId }));
  });

  it('fails closed when configuration or provider acceptance is missing', async () => {
    vi.stubEnv('RESEND_API_KEY', '');
    await expect(sendContactEmail(valid)).rejects.toThrow();
    vi.stubEnv('RESEND_API_KEY', 'test-key');
    vi.stubEnv('EMAIL_FROM', 'sender@example.com');
    vi.stubEnv('CONTACT_RECEIVER_EMAIL', 'team@example.com');
    send.mockResolvedValue({ error: { message: 'Rejected' } });
    await expect(sendContactEmail(valid)).rejects.toThrow();
  });
});

import { formAction as globalFormAction } from '../lib/async-action';
import { EdButton as GlobalButton } from './ui/Primitives';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../lib/api';
import { EdButton } from './ui/Primitives';

export type EmailOtpFlow = {
  challengeToken: string; purpose: 'REGISTER' | 'LOGIN' | 'MIGRATE' | 'RESET'; maskedEmail: string; resendAfter?: number;
};

export function EmailOtpForm({ flow, onChange, onVerified, onBack }: {
  flow: EmailOtpFlow; onChange: (flow: EmailOtpFlow) => void;
  onVerified: (result: any) => void; onBack: () => void;
}) {
  const [digits, setDigits] = useState<string[]>(Array(6).fill(''));
  const [seconds, setSeconds] = useState(flow.resendAfter ?? 60);
  const [expires, setExpires] = useState(300);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('Verification code requested.');
  const [changing, setChanging] = useState(false);
  const [email, setEmail] = useState('');
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const pending = useRef(false);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds(s => Math.max(0, s - 1));
      setExpires(s => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  const fill = (index: number, value: string) => {
    const chars = value.replace(/\D/g, '').slice(0, 6 - index).split('');
    setDigits(previous => {
      const next = [...previous];
      if (!chars.length) next[index] = '';
      chars.forEach((char, offset) => { next[index + offset] = char; });
      return next;
    });
    if (chars.length) inputs.current[Math.min(5, index + chars.length)]?.focus();
  };
  const run = async (work: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Verification unavailable.'); }
    finally { pending.current = false; setBusy(false); }
  };
  const verify = (event: FormEvent) => {
    event.preventDefault();
    if (digits.join('').length !== 6) { setError('Enter all six digits.'); return; }
    void run(async () => {
      const result = await apiFetch('/api/auth/owner-otp/verify', { method: 'POST',
        body: JSON.stringify({ challengeToken: flow.challengeToken, purpose: flow.purpose, code: digits.join('') }) });
      onVerified(result);
    });
  };
  const resend = () => void run(async () => {
    await apiFetch('/api/auth/owner-otp/resend', { method: 'POST',
      body: JSON.stringify({ challengeToken: flow.challengeToken, purpose: flow.purpose }) });
    setSeconds(60); setExpires(300); setDigits(Array(6).fill('')); setNotice('If eligible, a new code has been requested.');
    inputs.current[0]?.focus();
  });
  return (
    <form onSubmit={globalFormAction(verify)} className="space-y-4">
      <p className="text-sm text-[#686B78]">Enter the six-digit code for {flow.maskedEmail}. Codes expire after 5 minutes.</p>
      <div className="flex gap-1.5 sm:gap-2">
        {digits.map((digit, index) => <input key={index} ref={el => { inputs.current[index] = el; }}
          aria-label={'Verification digit ' + (index + 1)} inputMode="numeric" autoComplete={index === 0 ? 'one-time-code' : 'off'}
          value={digit} maxLength={6} disabled={busy}
          className="min-w-0 w-full rounded-xl border border-[#E5E7EB] py-3 text-center text-lg font-bold focus:outline-[#FC8019]"
          onChange={event => fill(index, event.target.value)}
          onPaste={event => { event.preventDefault(); fill(index, event.clipboardData.getData('text')); }}
          onKeyDown={event => {
            if (event.key === 'Backspace' && !digit && index > 0) inputs.current[index - 1]?.focus();
            if (event.key === 'ArrowLeft' && index > 0) inputs.current[index - 1]?.focus();
            if (event.key === 'ArrowRight' && index < 5) inputs.current[index + 1]?.focus();
          }} />)}
      </div>
      <p className="text-xs text-[#686B78]">{expires ? 'Code expires in ' + Math.floor(expires / 60) + ':' + String(expires % 60).padStart(2, '0') : 'Code expired. Request a new code.'}</p>
      {error && <p role="alert" className="text-sm text-[#B42318]">{error}</p>}
      {notice && <p role="status" className="text-xs text-[#15803D]">{notice}</p>}
      <EdButton type="submit" disabled={busy || !expires} className="w-full">{busy ? 'Please wait…' : 'Verify Email'}</EdButton>
      <GlobalButton unstyled type="button" disabled={busy || seconds > 0} onClick={resend} className="text-sm font-semibold text-[#C45100] disabled:opacity-60">
        {seconds ? 'Resend code in ' + seconds + 's' : 'Resend Code'}
      </GlobalButton>
      {flow.purpose === 'REGISTER' && <div className="space-y-2">
        <GlobalButton unstyled type="button" onClick={() => setChanging(!changing)} className="block text-sm font-semibold">Change Email</GlobalButton>
        {changing && <><input type="email" value={email} onChange={e => setEmail(e.target.value)}
          placeholder="New email address" className="w-full rounded-xl border border-[#E5E7EB] p-2.5" />
          <GlobalButton unstyled type="button" disabled={busy || !email.includes('@')} onClick={() => void run(async () => {
            const result = await apiFetch<EmailOtpFlow>('/api/auth/owner-otp/change-registration-email', {
              method: 'POST', body: JSON.stringify({ challengeToken: flow.challengeToken, email }),
            });
            onChange(result);
          })} className="text-sm font-semibold text-[#C45100]">Send to new email</GlobalButton></>}
      </div>}
      <GlobalButton unstyled type="button" disabled={busy} onClick={onBack} className="block text-sm text-[#686B78]">Back to Login</GlobalButton>
    </form>
  );
}

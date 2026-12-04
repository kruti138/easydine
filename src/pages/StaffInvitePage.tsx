import { ArrowRight, CheckCircle2, Flame, Lock, ShieldCheck, Store } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch } from '../lib/api';
import { roleDefaultPath, type AuthUser } from './LandingHub';

interface StaffInvitePageProps {
  token: string;
  onAuthSuccess: (payload: { token: string; user: AuthUser; restaurant: any }, redirectTo?: string) => void;
  onNavigateHome: () => void;
}

export function StaffInvitePage({ token, onAuthSuccess, onNavigateHome }: StaffInvitePageProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [inviteData, setInviteData] = useState<{
    invitation: {
      fullName: string;
      email: string;
      phone: string;
      role: string;
      departmentName: string;
      permissions: string[];
    };
    restaurant: { id: string; name: string; slug: string; logoUrl?: string };
  } | null>(null);

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setLoading(true);
    setError('');
    apiFetch<any>(`/api/auth/invitation/${encodeURIComponent(token)}`)
      .then((res) => {
        setInviteData(res);
        setFullName(res.invitation.fullName || '');
        setPhone(res.invitation.phone || '');
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message || 'Invalid or expired staff invitation');
        setLoading(false);
      });
  }, [token]);

  const handleAccept = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (new TextEncoder().encode(password).length < 12 || new TextEncoder().encode(password).length > 1024) {
      setError('Password must be between 12 and 1024 UTF-8 bytes');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser; restaurant: any }>('/api/auth/accept-invitation', {
        method: 'POST',
        body: JSON.stringify({ token, password, currentPassword: currentPassword || undefined, fullName, phone }),
      });
      onAuthSuccess(res, roleDefaultPath(res.user.role, res.restaurant));
    } catch (err: any) {
      setError(err.message || 'Could not accept invitation');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#09090b] flex items-center justify-center text-zinc-400 text-sm">
        Verifying your restaurant staff invitation...
      </div>
    );
  }

  if (error && !inviteData) {
    return (
      <div className="min-h-screen bg-[#09090b] flex flex-col items-center justify-center p-6 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
          <Lock className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-bold text-white">Invitation Unavailable</h1>
        <p className="text-sm text-zinc-400 max-w-md">{error}</p>
        <button
          onClick={onNavigateHome}
          className="px-5 py-2.5 rounded-xl bg-orange-500 text-zinc-950 font-bold text-sm"
        >
          Back to RestaurantOS Home
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-3xl p-7 space-y-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-orange-500 flex items-center justify-center text-zinc-950">
              <Flame className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-white">RestaurantOS</div>
              <div className="text-[11px] text-zinc-400">Staff Onboarding</div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" /> Verified Invite
          </span>
        </div>

        {inviteData && (
          <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-2">
            <div className="flex items-center gap-2.5">
              <Store className="w-4 h-4 text-orange-400 shrink-0" />
              <div className="font-bold text-white text-sm">{inviteData.restaurant.name}</div>
            </div>
            <div className="text-xs text-zinc-400">
              Assigned Department:{' '}
              <span className="text-white font-semibold">{inviteData.invitation.departmentName || inviteData.invitation.role}</span>
            </div>
            <div className="text-xs text-zinc-400 flex items-center justify-between">
              <span>Assigned Role (Locked):</span>
              <span className="font-mono text-orange-400 font-bold px-2 py-0.5 rounded bg-orange-500/10 border border-orange-500/30">
                {inviteData.invitation.role}
              </span>
            </div>
          </div>
        )}

        {error && <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{error}</div>}

        <form onSubmit={handleAccept} className="space-y-3.5">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Invited Email</label>
            <input
              readOnly
              value={inviteData?.invitation.email || ''}
              className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950/60 border border-zinc-800 text-xs font-mono text-zinc-400"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Full Name</label>
            <input
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Phone Number</label>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
              className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Create Account Password</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Confirm Password</label>
            <input
              type="password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter password"
              className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Existing account password (if already registered)</label>
            <input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4" />
            {submitting ? 'Activating Account...' : 'Accept Invitation & Open Workspace'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
}

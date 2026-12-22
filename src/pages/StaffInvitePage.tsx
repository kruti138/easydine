import { formAction as globalFormAction } from '../lib/async-action';
import { EdButton as GlobalButton } from '../components/ui/Primitives';
import { ArrowRight, CheckCircle2, Eye, EyeOff, Lock, ShieldCheck, Store } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { BrandLogo } from '../components/ui/BrandLogo';
import { EdBadge, EdButton, EdCard, EdSkeleton } from '../components/ui/Primitives';
import { apiFetch } from '../lib/api';
import { roleDefaultPath, type AuthUser } from '../lib/auth-user';

interface StaffInvitePageProps {
  token: string;
  onAuthSuccess: (payload: { token: string; user: AuthUser; restaurant: any }, redirectTo?: string) => void;
  onNavigateHome: () => void;
}

const inputCls =
  'w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E7EB] text-sm text-[#202124] placeholder:text-[#8A8D98] focus:outline-none focus:border-[#FC8019] focus:ring-2 focus:ring-[#FC8019]/15';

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
  const [showPw, setShowPw] = useState(false);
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
      <div className="min-h-screen bg-[#FFF9F3] flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-4">
          <EdSkeleton className="h-24" />
          <EdSkeleton className="h-80" />
        </div>
      </div>
    );
  }

  if (error && !inviteData) {
    return (
      <div className="min-h-screen bg-[#FFF9F3] flex flex-col items-center justify-center p-6 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-[#FEF2F2] border border-[#D92D20]/25 flex items-center justify-center text-[#D92D20]">
          <Lock className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-extrabold text-[#202124]">Invitation Unavailable</h1>
        <p className="text-sm text-[#686B78] max-w-md">{error}</p>
        <EdButton onClick={onNavigateHome}>Back to EasyDine Home</EdButton>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FFF9F3] text-[#202124] flex items-center justify-center p-4">
      <EdCard className="w-full max-w-md p-6 sm:p-7 space-y-6 shadow-[0_14px_40px_rgba(32,33,36,0.08)]">
        <div className="flex items-center justify-between gap-2">
          <BrandLogo size="sm" subtitle="Staff Onboarding" showTagline={false} />
          <EdBadge tone="green">
            <ShieldCheck className="w-3.5 h-3.5" /> Verified Invite
          </EdBadge>
        </div>

        {inviteData && (
          <div className="p-4 rounded-2xl bg-[#FFF9F3] border border-[#E5E7EB] space-y-2">
            <div className="flex items-center gap-2">
              <Store className="w-4 h-4 text-[#FC8019] shrink-0" />
              <div className="font-bold text-[#202124] text-sm">{inviteData.restaurant.name}</div>
            </div>
            <div className="text-xs text-[#686B78]">
              Assigned Department:{' '}
              <span className="text-[#202124] font-semibold">
                {inviteData.invitation.departmentName || inviteData.invitation.role}
              </span>
            </div>
            <div className="text-xs text-[#686B78] flex items-center justify-between">
              <span>Assigned Role (Locked):</span>
              <EdBadge tone="orange">{inviteData.invitation.role}</EdBadge>
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs font-medium">
            {error}
          </div>
        )}

        <form onSubmit={globalFormAction(handleAccept)} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Invited Email</label>
            <input
              readOnly
              value={inviteData?.invitation.email || ''}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-xs font-mono text-[#686B78]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Full Name</label>
            <input
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Phone Number</label>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Create Account Password (min 12 chars)</label>
            <div className="relative">
              <input
                type={showPw ? 'text' : 'password'}
                required
                minLength={12}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 12 characters"
                className={`${inputCls} pr-10`}
              />
              <GlobalButton unstyled
                type="button"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#686B78] hover:text-[#202124]"
              >
                {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </GlobalButton>
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Confirm Password</label>
            <input
              type="password"
              required
              minLength={12}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter password"
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#686B78] mb-1">
              Existing account password (if already registered)
            </label>
            <input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className={inputCls}
            />
          </div>

          <EdButton type="submit" disabled={submitting} className="w-full" size="lg">
            <CheckCircle2 className="w-4 h-4" />
            {submitting ? 'Activating Account...' : 'Accept Invitation & Open Workspace'}
            <ArrowRight className="w-4 h-4" />
          </EdButton>
        </form>
      </EdCard>
    </div>
  );
}

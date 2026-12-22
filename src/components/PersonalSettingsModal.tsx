import { formAction as globalFormAction } from '../lib/async-action';
import { EdButton as GlobalButton } from './ui/Primitives';
import { Bell, Check, Globe, Lock, Palette, User } from 'lucide-react';
import { useState, type CSSProperties, type FormEvent } from 'react';
import { EdButton, EdDialog } from './ui/Primitives';
import { apiFetch } from '../lib/api';

export interface UserPreferences {
  themeMode: 'dark' | 'light';
  themeColor: string;
  language: 'en' | 'gu' | 'hi';
  notifications: {
    soundEnabled: boolean;
    orderAlerts: boolean;
    serviceAlerts: boolean;
  };
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  themeMode: 'light',
  themeColor: '#FC8019',
  language: 'en',
  notifications: {
    soundEnabled: true,
    orderAlerts: true,
    serviceAlerts: true,
  },
};

export function getDashboardThemeProps(prefs?: UserPreferences): {
  className: string;
  style?: CSSProperties;
  'data-ros-custom-accent'?: string;
} {
  const mode = prefs?.themeMode || 'light';
  const color = prefs?.themeColor || '#FC8019';
  const isCustomColor = color.toLowerCase() !== '#fc8019' && color.toLowerCase() !== '#f97316';
  return {
    className: mode === 'dark' ? 'ros-theme-dark' : '',
    style: isCustomColor ? ({ '--ros-accent': color } as CSSProperties) : undefined,
    ...(isCustomColor ? { 'data-ros-custom-accent': 'true' } : {}),
  };
}

interface PersonalSettingsModalProps {
  open: boolean;
  onClose: () => void;
  user: {
    id?: string;
    name: string;
    email?: string;
    phone?: string;
    role: string;
    preferences?: UserPreferences;
  };
  onUserUpdated: (updated: { name?: string; phone?: string; preferences?: UserPreferences }) => void;
}

const COLOR_PRESETS = ['#FC8019', '#16803C', '#0EA5E9', '#8B5CF6', '#D92D20', '#B45309'];
const inputCls =
  'w-full px-3 py-2 rounded-xl bg-white border border-[#E5E7EB] text-xs text-[#202124] focus:outline-none focus:border-[#FC8019]';

export function PersonalSettingsModal({ open, onClose, user, onUserUpdated }: PersonalSettingsModalProps) {
  const prefs = user.preferences || DEFAULT_USER_PREFERENCES;

  const [tab, setTab] = useState<'PROFILE' | 'THEME' | 'PREFS' | 'PASSWORD'>('PROFILE');
  const [name, setName] = useState(user.name || '');
  const [phone, setPhone] = useState(user.phone || '');

  const [themeMode, setThemeMode] = useState<'dark' | 'light'>(prefs.themeMode || 'light');
  const [themeColor, setThemeColor] = useState(prefs.themeColor || '#FC8019');
  const [language, setLanguage] = useState<'en' | 'gu' | 'hi'>(prefs.language || 'en');
  const [notifications, setNotifications] = useState(
    prefs.notifications || { soundEnabled: true, orderAlerts: true, serviceAlerts: true }
  );

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');

  if (!open) return null;

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErrMsg('');
    setSaving(true);
    try {
      const res = await apiFetch<{ user: any }>('/api/auth/profile', {
        method: 'PUT',
        body: JSON.stringify({ name, phone }),
      });
      onUserUpdated({ name: res.user.name, phone: res.user.phone });
      setMsg('Profile updated');
    } catch (err: any) {
      setErrMsg(err.message || 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  };

  const savePreferences = async (nextOverrides?: Partial<UserPreferences>) => {
    setMsg('');
    setErrMsg('');
    setSaving(true);
    const payload: UserPreferences = {
      themeMode: nextOverrides?.themeMode ?? themeMode,
      themeColor: nextOverrides?.themeColor ?? themeColor,
      language: nextOverrides?.language ?? language,
      notifications: nextOverrides?.notifications ?? notifications,
    };
    try {
      const res = await apiFetch<{ preferences: UserPreferences }>('/api/auth/preferences', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      onUserUpdated({ preferences: res.preferences });
      setMsg('Personal preferences saved');
    } catch (err: any) {
      setErrMsg(err.message || 'Failed to save preferences');
    } finally {
      setSaving(false);
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErrMsg('');
    if (newPassword !== confirmPassword) {
      setErrMsg('New passwords do not match');
      return;
    }
    setSaving(true);
    try {
      await apiFetch('/api/auth/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setMsg('Password changed successfully');
    } catch (err: any) {
      setErrMsg(err.message || 'Could not change password');
    } finally {
      setSaving(false);
    }
  };

  return (
    <EdDialog
      open={open}
      onClose={onClose}
      title="Personal Settings"
      subtitle={`${user.name} · ${user.role.replace('_', ' ')} (applies only to your account)`}
      maxWidth="max-w-lg"
    >
      <div className="space-y-4">
        <div className="grid grid-cols-4 gap-1.5 bg-[#F7F8FA] p-1 rounded-xl border border-[#E5E7EB] text-xs font-semibold">
          {[
            { id: 'PROFILE', label: 'Profile', icon: User },
            { id: 'THEME', label: 'Theme', icon: Palette },
            { id: 'PREFS', label: 'Alerts', icon: Bell },
            { id: 'PASSWORD', label: 'Password', icon: Lock },
          ].map((tItem) => {
            const Icon = tItem.icon;
            return (
              <GlobalButton unstyled
                key={tItem.id}
                type="button"
                onClick={() => {
                  setMsg('');
                  setErrMsg('');
                  setTab(tItem.id as any);
                }}
                className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer ${
                  tab === tItem.id ? 'bg-[#FC8019] text-white' : 'text-[#686B78] hover:text-[#202124]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {tItem.label}
              </GlobalButton>
            );
          })}
        </div>

        {msg && <div role="status" className="p-2.5 rounded-xl bg-[#ECFDF5] border border-[#16803C]/25 text-[#15803D] text-xs font-medium">{msg}</div>}
        {errMsg && <div role="alert" className="p-2.5 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs font-medium">{errMsg}</div>}

        {tab === 'PROFILE' && (
          <form onSubmit={globalFormAction(saveProfile)} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1">Full Name</label>
              <input required value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1">Email</label>
              <input readOnly value={user.email || ''} className="w-full px-3 py-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-xs font-mono text-[#686B78]" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1">Phone Number</label>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98250 00000" className={inputCls} />
            </div>
            <EdButton type="submit" disabled={saving} className="w-full">
              {saving ? 'Saving...' : 'Save Profile'}
            </EdButton>
          </form>
        )}

        {tab === 'THEME' && (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-2">Dashboard Appearance</label>
              <div className="grid grid-cols-2 gap-2.5">
                {(['light', 'dark'] as const).map((m) => (
                  <GlobalButton unstyled
                    key={m}
                    type="button"
                    onClick={() => {
                      setThemeMode(m);
                      savePreferences({ themeMode: m });
                    }}
                    className={`p-3 rounded-xl border text-xs font-bold flex items-center justify-between cursor-pointer ${
                      themeMode === m ? 'bg-[#FFF3E8] border-[#FC8019] text-[#C45100]' : 'bg-[#F9FAFB] border-[#E5E7EB] text-[#686B78]'
                    }`}
                  >
                    <span>{m === 'dark' ? 'Dark Mode' : 'Light Mode (Default)'}</span>
                    {themeMode === m && <Check className="w-3.5 h-3.5 text-[#FC8019]" />}
                  </GlobalButton>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-2">Personal Accent Color</label>
              <div className="flex flex-wrap items-center gap-2.5">
                {COLOR_PRESETS.map((c) => (
                  <GlobalButton unstyled
                    key={c}
                    type="button"
                    onClick={() => {
                      setThemeColor(c);
                      savePreferences({ themeColor: c });
                    }}
                    style={{ backgroundColor: c }}
                    className={`w-8 h-8 rounded-full border-2 cursor-pointer ${
                      themeColor.toLowerCase() === c.toLowerCase() ? 'border-[#202124] scale-110' : 'border-white shadow-xs'
                    }`}
                    aria-label={`Color ${c}`}
                  />
                ))}
                <input type="color" value={themeColor} onChange={(e) => setThemeColor(e.target.value)} className="w-9 h-9 rounded-lg bg-transparent cursor-pointer" />
                <EdButton type="button" variant="outline" size="sm" onClick={() => savePreferences({ themeColor })}>
                  Apply Custom
                </EdButton>
              </div>
            </div>
          </div>
        )}

        {tab === 'PREFS' && (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1.5 flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-[#FC8019]" /> Preferred Interface Language
              </label>
              <select value={language} onChange={(e) => setLanguage(e.target.value as 'en' | 'gu' | 'hi')} className={inputCls}>
                <option value="en">English</option>
                <option value="gu">ગુજરાતી (Gujarati)</option>
                <option value="hi">हिन्दी (Hindi)</option>
              </select>
            </div>

            <div className="space-y-2 text-xs">
              <label className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between cursor-pointer">
                <span className="font-medium text-[#202124]">Notification Sound Alerts</span>
                <input type="checkbox" checked={notifications.soundEnabled} onChange={(e) => setNotifications({ ...notifications, soundEnabled: e.target.checked })} className="accent-[#FC8019]" />
              </label>
              <label className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between cursor-pointer">
                <span className="font-medium text-[#202124]">Live Order Updates</span>
                <input type="checkbox" checked={notifications.orderAlerts} onChange={(e) => setNotifications({ ...notifications, orderAlerts: e.target.checked })} className="accent-[#FC8019]" />
              </label>
              <label className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between cursor-pointer">
                <span className="font-medium text-[#202124]">Guest Service &amp; Help Alerts</span>
                <input type="checkbox" checked={notifications.serviceAlerts} onChange={(e) => setNotifications({ ...notifications, serviceAlerts: e.target.checked })} className="accent-[#FC8019]" />
              </label>
            </div>

            <EdButton type="button" disabled={saving} onClick={() => savePreferences()} className="w-full">
              {saving ? 'Saving...' : 'Save Preferences'}
            </EdButton>
          </div>
        )}

        {tab === 'PASSWORD' && (
          <form onSubmit={globalFormAction(changePassword)} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1">Current Password</label>
              <input type="password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1">New Password (min 12 chars)</label>
              <input type="password" required minLength={12} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1">Confirm New Password</label>
              <input type="password" required minLength={12} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className={inputCls} />
            </div>
            <EdButton type="submit" disabled={saving} className="w-full">
              {saving ? 'Updating...' : 'Update Password'}
            </EdButton>
          </form>
        )}
      </div>
    </EdDialog>
  );
}

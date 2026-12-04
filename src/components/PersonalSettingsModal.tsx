import { Bell, Check, Globe, Lock, Palette, User, X } from 'lucide-react';
import { useState, type CSSProperties, type FormEvent } from 'react';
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
  themeMode: 'dark',
  themeColor: '#f97316',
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
  const mode = prefs?.themeMode || 'dark';
  const color = prefs?.themeColor || '#f97316';
  const isCustomColor = color.toLowerCase() !== '#f97316';
  return {
    className: mode === 'light' ? 'ros-theme-light' : '',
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

const COLOR_PRESETS = ['#f97316', '#10b981', '#0ea5e9', '#8b5cf6', '#ef4444', '#eab308'];

export function PersonalSettingsModal({ open, onClose, user, onUserUpdated }: PersonalSettingsModalProps) {
  const prefs = user.preferences || DEFAULT_USER_PREFERENCES;

  const [tab, setTab] = useState<'PROFILE' | 'THEME' | 'PREFS' | 'PASSWORD'>('PROFILE');
  const [name, setName] = useState(user.name || '');
  const [phone, setPhone] = useState(user.phone || '');

  const [themeMode, setThemeMode] = useState<'dark' | 'light'>(prefs.themeMode || 'dark');
  const [themeColor, setThemeColor] = useState(prefs.themeColor || '#f97316');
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
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-800 rounded-2xl w-full max-w-lg p-6 space-y-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-white">Personal Settings</h3>
            <p className="text-[11px] text-zinc-400">
              {user.name} · {user.role.replace('_', ' ')} (applies only to your account)
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg bg-zinc-800 text-zinc-300 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-1.5 bg-zinc-950 p-1 rounded-xl border border-zinc-800 text-xs font-semibold">
          {[
            { id: 'PROFILE', label: 'Profile', icon: User },
            { id: 'THEME', label: 'Theme', icon: Palette },
            { id: 'PREFS', label: 'Alerts', icon: Bell },
            { id: 'PASSWORD', label: 'Password', icon: Lock },
          ].map((tItem) => {
            const Icon = tItem.icon;
            return (
              <button
                key={tItem.id}
                type="button"
                onClick={() => {
                  setMsg('');
                  setErrMsg('');
                  setTab(tItem.id as any);
                }}
                className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 ${
                  tab === tItem.id ? 'bg-orange-500 text-white' : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {tItem.label}
              </button>
            );
          })}
        </div>

        {msg && <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs">{msg}</div>}
        {errMsg && <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{errMsg}</div>}

        {tab === 'PROFILE' && (
          <form onSubmit={saveProfile} className="space-y-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Full Name</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Email</label>
              <input
                readOnly
                value={user.email || ''}
                className="w-full px-3 py-2 rounded-xl bg-zinc-950/60 border border-zinc-800 text-xs font-mono text-zinc-400"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Phone Number</label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98250 00000"
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="w-full py-2.5 rounded-xl bg-orange-500 text-white text-xs font-bold"
            >
              {saving ? 'Saving...' : 'Save Profile'}
            </button>
          </form>
        )}

        {tab === 'THEME' && (
          <div className="space-y-4">
            <div>
              <label className="block text-xs text-zinc-400 mb-2">Dashboard Appearance</label>
              <div className="grid grid-cols-2 gap-2.5">
                {(['dark', 'light'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setThemeMode(m);
                      savePreferences({ themeMode: m });
                    }}
                    className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between ${
                      themeMode === m
                        ? 'bg-orange-500/15 border-orange-500 text-white'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                    }`}
                  >
                    <span>{m === 'dark' ? 'Dark Mode' : 'Light Mode'}</span>
                    {themeMode === m && <Check className="w-3.5 h-3.5 text-orange-400" />}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-2">Personal Theme Accent Color</label>
              <div className="flex flex-wrap items-center gap-2.5">
                {COLOR_PRESETS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => {
                      setThemeColor(c);
                      savePreferences({ themeColor: c });
                    }}
                    style={{ backgroundColor: c }}
                    className={`w-8 h-8 rounded-full border-2 ${
                      themeColor.toLowerCase() === c ? 'border-white scale-110' : 'border-transparent'
                    }`}
                    aria-label={`Color ${c}`}
                  />
                ))}
                <input
                  type="color"
                  value={themeColor}
                  onChange={(e) => setThemeColor(e.target.value)}
                  className="w-9 h-9 rounded-lg bg-transparent cursor-pointer"
                />
                <button
                  type="button"
                  onClick={() => savePreferences({ themeColor })}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 text-xs text-white font-semibold"
                >
                  Apply Custom
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === 'PREFS' && (
          <div className="space-y-4">
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5 flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5" /> Preferred Interface Language
              </label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as 'en' | 'gu' | 'hi')}
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
              >
                <option value="en">English</option>
                <option value="gu">ગુજરાતી (Gujarati)</option>
                <option value="hi">हिन्दी (Hindi)</option>
              </select>
            </div>

            <div className="space-y-2 text-xs">
              <label className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between">
                <span>Notification Sound Alerts</span>
                <input
                  type="checkbox"
                  checked={notifications.soundEnabled}
                  onChange={(e) => setNotifications({ ...notifications, soundEnabled: e.target.checked })}
                  className="accent-orange-500"
                />
              </label>
              <label className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between">
                <span>Live Order Updates</span>
                <input
                  type="checkbox"
                  checked={notifications.orderAlerts}
                  onChange={(e) => setNotifications({ ...notifications, orderAlerts: e.target.checked })}
                  className="accent-orange-500"
                />
              </label>
              <label className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between">
                <span>Guest Service &amp; Help Alerts</span>
                <input
                  type="checkbox"
                  checked={notifications.serviceAlerts}
                  onChange={(e) => setNotifications({ ...notifications, serviceAlerts: e.target.checked })}
                  className="accent-orange-500"
                />
              </label>
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={() => savePreferences()}
              className="w-full py-2.5 rounded-xl bg-orange-500 text-white text-xs font-bold"
            >
              {saving ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        )}

        {tab === 'PASSWORD' && (
          <form onSubmit={changePassword} className="space-y-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Current Password</label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">New Password (min 6 chars)</label>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Confirm New Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="w-full py-2.5 rounded-xl bg-orange-500 text-white text-xs font-bold"
            >
              {saving ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

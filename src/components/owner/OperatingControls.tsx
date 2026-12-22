import { formAction as globalFormAction } from '../../lib/async-action';
import { EdButton as GlobalButton } from '../ui/Primitives';
import { Clock, Globe, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { EdBadge, EdButton, EdCard } from '../ui/Primitives';
import { apiFetch } from '../../lib/api';

interface Hours {
  day: number;
  start: string;
  end: string;
}

interface OperatingRestaurant {
  operational_status?: string;
  operational_timezone?: string;
  operational_hours?: Hours[];
}

const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const statuses = {
  OPEN: 'Open',
  CLOSED: 'Closed',
  UNAVAILABLE: 'Temporarily unavailable',
  CLOSING: 'Finish existing orders',
  SCHEDULE: 'Follow weekly schedule',
};
const field =
  'px-3 py-2 rounded-xl bg-white border border-[#E5E7EB] text-xs font-medium text-[#202124] focus:outline-none focus:border-[#FC8019]';

export function OperatingControls({ restaurant }: { restaurant: OperatingRestaurant }) {
  const [savedStatus, setSavedStatus] = useState(restaurant.operational_status ?? 'OPEN');
  const [status, setStatus] = useState(savedStatus);
  const [timezone, setTimezone] = useState(restaurant.operational_timezone ?? 'Asia/Kolkata');
  const [hours, setHours] = useState<Hours[]>(restaurant.operational_hours ?? []);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const update = (index: number, change: Partial<Hours>) => {
    setHours((slots) => slots.map((slot, position) => (position === index ? { ...slot, ...change } : slot)));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/api/owner/operating-status', {
        method: 'PUT',
        body: JSON.stringify({ status, timezone, hours }),
      });
      setSavedStatus(status);
      setMessage('Restaurant operating status saved');
      setEditing(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to save operating status');
    } finally {
      setSaving(false);
    }
  };

  const statusTone =
    savedStatus === 'OPEN'
      ? 'green'
      : savedStatus === 'CLOSED' || savedStatus === 'UNAVAILABLE'
      ? 'danger'
      : 'warning';

  return (
    <EdCard className="p-4 sm:p-5 text-xs space-y-3">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-[#FFF3E8] text-[#FC8019] flex items-center justify-center shrink-0">
            <Clock className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-sm text-[#202124] ed-ink">Operating Controls</span>
              <EdBadge tone={statusTone}>{statuses[savedStatus as keyof typeof statuses] || savedStatus}</EdBadge>
            </div>
            <p className="text-[11px] text-[#686B78] ed-muted mt-0.5 flex items-center gap-1">
              <Globe className="w-3 h-3" /> {timezone} · Closing blocks new orders while existing orders and bills continue.
            </p>
          </div>
        </div>
        <EdButton type="button" variant="outline" size="sm" onClick={() => setEditing((open) => !open)}>
          {editing ? 'Hide settings' : 'Set operating hours or status'}
        </EdButton>
      </div>

      {editing && (
        <form onSubmit={globalFormAction(save)} className="space-y-3 pt-3 border-t border-[#E5E7EB]">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-[#686B78] mb-1">Operating Status</label>
              <select className={`${field} w-full`} aria-label="Operating status" value={status} onChange={(event) => setStatus(event.target.value)}>
                {Object.entries(statuses).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#686B78] mb-1">Restaurant Timezone (IANA)</label>
              <input
                className={`${field} w-full font-mono`}
                aria-label="Restaurant timezone"
                value={timezone}
                required
                onChange={(event) => setTimezone(event.target.value)}
                placeholder="Asia/Kolkata"
              />
            </div>
          </div>

          {status === 'SCHEDULE' && (
            <div className="space-y-2 p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
              <div className="text-[11px] font-bold text-[#202124]">Weekly Opening Slots</div>
              {hours.map((slot, index) => (
                <div key={index} className="flex flex-wrap items-center gap-2">
                  <select className={field} aria-label="Day" value={slot.day} onChange={(event) => update(index, { day: Number(event.target.value) })}>
                    {days.map((day, number) => (
                      <option key={day} value={number}>{day}</option>
                    ))}
                  </select>
                  <input className={field} type="time" required aria-label="Opening time" value={slot.start} onChange={(event) => update(index, { start: event.target.value })} />
                  <span className="text-[#686B78]">to</span>
                  <input className={field} type="time" required aria-label="Closing time" value={slot.end} onChange={(event) => update(index, { end: event.target.value })} />
                  <GlobalButton unstyled
                    type="button"
                    aria-label="Remove slot"
                    className="p-2 rounded-lg bg-white border border-[#E5E7EB] text-[#686B78] hover:text-[#D92D20]"
                    onClick={() => setHours((slots) => slots.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </GlobalButton>
                </div>
              ))}
              <GlobalButton unstyled
                type="button"
                className="inline-flex items-center gap-1 text-xs font-bold text-[#C45100] hover:underline pt-1"
                disabled={hours.length >= 28}
                onClick={() => setHours((slots) => [...slots, { day: 1, start: '11:00', end: '23:00' }])}
              >
                <Plus className="w-3.5 h-3.5" /> Add opening hours
              </GlobalButton>
            </div>
          )}

          <div className="flex justify-end">
            <EdButton size="sm" disabled={saving} type="submit">
              {saving ? 'Saving...' : 'Save operating settings'}
            </EdButton>
          </div>
        </form>
      )}
      {message && <p role="status" className="text-xs font-semibold text-[#15803D]">{message}</p>}
    </EdCard>
  );
}

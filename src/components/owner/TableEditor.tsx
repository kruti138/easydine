import { useState } from 'react';
import { EdButton } from '../ui/Primitives';
import { formAction as globalFormAction } from '../../lib/async-action';
import { apiFetch } from '../../lib/api';
import { notifyAction } from '../../lib/action-feedback';

export function TableEditor({ table, floors, onClose, onSaved }: {
  table: { id: string; table_number: string; label?: string; capacity: number; floor_id?: string };
  floors: Array<{ id: string; name: string }>; onClose: () => void; onSaved: () => void;
}) {
  const [label, setLabel] = useState(table.label || '');
  const [capacity, setCapacity] = useState(table.capacity);
  const [floorId, setFloorId] = useState(table.floor_id || '');
  return <div role="dialog" aria-modal="true" aria-label="Edit table" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
    <form onSubmit={globalFormAction(async () => {
      await apiFetch('/api/owner/tables/' + table.id, { method: 'PATCH', body: JSON.stringify({ label, capacity, floorId: floorId || null }) });
      notifyAction({ type: 'success', message: 'Table updated' }); onSaved(); onClose();
    })} className="bg-white rounded-2xl p-5 w-full max-w-sm space-y-3">
      <h3 className="font-bold text-lg">Edit Table {table.table_number}</h3>
      <label className="block text-sm">Display name<input className="block w-full border rounded-lg p-2" value={label} onChange={e => setLabel(e.target.value)} /></label>
      <label className="block text-sm">Seats<input type="number" min={1} max={100} required className="block w-full border rounded-lg p-2" value={capacity} onChange={e => setCapacity(Number(e.target.value))} /></label>
      <label className="block text-sm">Dining area<select className="block w-full border rounded-lg p-2" value={floorId} onChange={e => setFloorId(e.target.value)}>
        <option value="">Unassigned</option>{floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select></label>
      <div className="flex gap-2"><EdButton type="button" variant="outline" onClick={onClose}>Cancel</EdButton><EdButton type="submit">Save Table</EdButton></div>
    </form>
  </div>;
}

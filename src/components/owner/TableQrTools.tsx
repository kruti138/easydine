import { useEffect, useState } from 'react';
import { EdButton } from '../ui/Primitives';
import { apiFetch } from '../../lib/api';
import { notifyAction } from '../../lib/action-feedback';

type Table = { id: string; table_number: string; qr_url: string; status: string };
type Format = 'png' | 'svg' | 'pdf' | 'zip';

export function QrPreview({ url }: { url: string }) {
  const [image, setImage] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setImage(''); setFailed(false);
    void import('qrcode').then(qr => (qr.default || qr).toDataURL(url, { width: 320, margin: 4, errorCorrectionLevel: 'M' }))
      .then(data => { if (active) setImage(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [url]);
  return failed ? <span role="alert" className="text-xs text-red-700">QR preview unavailable</span>
    : image ? <img src={image} alt="Scannable table QR code" className="w-24 h-24 bg-white" />
    : <span className="w-24 h-24 bg-[#F7F8FA] animate-pulse" aria-label="Loading QR code" />;
}

async function downloadQrs(format: Format, tableIds: string[]) {
  const pdfTab = format === 'pdf' ? window.open('', '_blank') : null;
  const result = await apiFetch<{ filename: string; base64: string }>('/api/owner/tables/qr-export', {
    method: 'POST', body: JSON.stringify({ format, tableIds }),
  });
  const bytes = Uint8Array.from(atob(result.base64), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes]));
  if (pdfTab && format === 'pdf') {
    pdfTab.location.href = url;
    notifyAction({ type: 'success', message: 'QR PDF opened' });
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  const link = document.createElement('a');
  link.href = url; link.download = result.filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notifyAction({ type: 'success', message: 'QR download prepared' });
}

export function TableQrTools({ tables, development, initialId, onClose }: {
  tables: Table[]; development?: boolean; initialId?: string; onClose: () => void;
}) {
  const active = tables.filter(t => t.status !== 'INACTIVE');
  const [selected, setSelected] = useState<string[]>(initialId ? [initialId] : active.map(t => t.id));
  return <div role="dialog" aria-modal="true" aria-label="Table QR codes" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
    <div className="bg-white rounded-2xl p-5 w-full max-w-md max-h-[90vh] overflow-y-auto space-y-3">
      <div className="flex justify-between items-center">
        <h3 className="font-bold text-lg">{initialId ? 'Table QR Code' : 'Download Table QR Codes'}</h3>
        <EdButton variant="ghost" size="sm" onClick={onClose}>Close</EdButton>
      </div>
      {development && <p role="status" className="text-sm text-amber-800 bg-amber-50 p-2 rounded-lg">Development QR. Configure the public production APP_URL before printing for customers.</p>}
      {initialId ? (() => {
        const table = active.find(t => t.id === initialId);
        if (!table) return <p>Table unavailable.</p>;
        return <>
          <div className="flex items-center gap-3"><QrPreview url={table.qr_url} /><strong>Table {table.table_number}</strong></div>
          <EdButton size="sm" onClick={() => downloadQrs('pdf', [table.id])}>Download QR PDF</EdButton>
        </>;
      })() : <>
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={selected.length === active.length && !!active.length}
          onChange={e => setSelected(e.target.checked ? active.map(t => t.id) : [])} /> Select all active tables</label>
        <div className="space-y-1 max-h-56 overflow-y-auto">
          {active.map(t => <label key={t.id} className="flex gap-2 text-sm"><input type="checkbox" checked={selected.includes(t.id)}
            onChange={e => setSelected(ids => e.target.checked ? [...ids, t.id] : ids.filter(id => id !== t.id))} /> Table {t.table_number}</label>)}
        </div>
        <div className="flex gap-2">
          <EdButton disabled={!selected.length} onClick={() => downloadQrs('pdf', selected)}>Download PDF</EdButton>
          <EdButton disabled={!selected.length} variant="outline" onClick={() => downloadQrs('zip', selected)}>Download ZIP</EdButton>
        </div>
      </>}
    </div>
  </div>;
}


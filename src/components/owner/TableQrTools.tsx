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
  const result = await apiFetch<{ filename: string; base64: string }>('/api/owner/tables/qr-export', {
    method: 'POST', body: JSON.stringify({ format, tableIds }),
  });
  const bytes = Uint8Array.from(atob(result.base64), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes]));
  const link = document.createElement('a');
  link.href = url; link.download = result.filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notifyAction({ type: 'success', message: 'QR download prepared' });
}

export function TableQrTools({ tables, restaurantName, logoUrl, development, initialId, onClose }: {
  tables: Table[]; restaurantName: string; logoUrl?: string; development?: boolean; initialId?: string; onClose: () => void;
}) {
  const active = tables.filter(t => t.status !== 'INACTIVE');
  const [selected, setSelected] = useState<string[]>(initialId ? [initialId] : active.map(t => t.id));
  const [printTable, setPrintTable] = useState<Table | null>(null);
  const [paper, setPaper] = useState<'a6' | 'a4'>('a6');
  function copy(url: string) {
    return navigator.clipboard.writeText(url).then(() => notifyAction({ type: 'success', message: 'QR link copied' }));
  }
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
          <div className="flex flex-wrap gap-2">
            {(['png', 'svg', 'pdf'] as const).map(f => <EdButton key={f} size="sm" onClick={() => downloadQrs(f, [table.id])}>Download {f.toUpperCase()}</EdButton>)}
            <EdButton size="sm" variant="outline" onClick={() => copy(table.qr_url)}>Copy QR Link</EdButton>
          </div>
          <label className="text-sm">Print layout <select className="border rounded-lg p-1" value={paper} onChange={e => setPaper(e.target.value as 'a6' | 'a4')}>
            <option value="a6">A6 card</option><option value="a4">A4 page</option>
          </select></label>
          <EdButton variant="secondary" onClick={() => setPrintTable(table)}>Print QR</EdButton>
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
    {printTable && <>
      <style>{'@media print { @page { size: ' + paper + '; margin: 8mm; } body * { visibility: hidden !important; } .table-qr-print, .table-qr-print * { visibility: visible !important; } .table-qr-print { display: flex !important; position: absolute !important; top: 0 !important; left: 0 !important; width: 100% !important; color: black !important; background: white !important; } }'}</style>
      <div className="table-qr-print hidden flex-col items-center text-center gap-3 p-3">
        {logoUrl && <img src={logoUrl} alt="" className="w-12 h-12 object-contain" />}
        <h1 className="text-xl font-bold">{restaurantName}</h1><p>Table {printTable.table_number}</p>
        <PrintQr url={printTable.qr_url} onReady={() => { window.print(); setPrintTable(null); }} />
        <h2 className="text-2xl font-bold">Scan to Order</h2>
        <p>Scan the QR code to explore our menu and place your order.</p><small>Powered by EasyDine</small>
      </div>
    </>}
  </div>;
}

function PrintQr({ url, onReady }: { url: string; onReady: () => void }) {
  const [image, setImage] = useState('');
  useEffect(() => {
    let active = true;
    void import('qrcode').then(qr => (qr.default || qr).toDataURL(url, { width: 1024, margin: 4 }))
      .then(data => { if (active) setImage(data); }).catch(() => { if (active) notifyAction({ type: 'error', message: 'Unable to generate print QR.' }); });
    return () => { active = false; };
  }, [url]);
  return image ? <img src={image} alt="Table QR" className="w-52 h-52" onLoad={onReady} /> : null;
}

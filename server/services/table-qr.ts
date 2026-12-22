import QRCode from 'qrcode';
import AdmZip from 'adm-zip';
import { jsPDF } from 'jspdf';
import sharp from 'sharp';
import { isIP } from 'node:net';
import { getSecurityConfig } from '../config/security.ts';

export function tableQrUrl(slug: string, number: string, token: string): string {
  const { appUrl, production } = getSecurityConfig();
  const host = appUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (production && (isIP(host) || host.endsWith('.localhost') || host.endsWith('.local'))) {
    throw new Error('Production QR codes require a public HTTPS domain in APP_URL');
  }
  const url = new URL('/r/' + encodeURIComponent(slug) + '/table/' + encodeURIComponent(number), appUrl.origin);
  url.searchParams.set('qr', token);
  return url.toString();
}

export function qrFilename(restaurant: string, table: string): string {
  const clean = (value: string) => value.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'Table';
  return clean(restaurant) + '-Table-' + clean(table) + '-QR';
}

export async function makeTableQr(targetUrl: string) {
  const options = { margin: 4, errorCorrectionLevel: 'M' as const };
  const [pngDataUrl, svgString] = await Promise.all([
    QRCode.toDataURL(targetUrl, { ...options, width: 1024 }),
    QRCode.toString(targetUrl, { ...options, type: 'svg' }),
  ]);
  return { pngDataUrl, svgString };
}

// Only fetch Cloudinary image delivery URLs. Never follow redirects to arbitrary hosts.
async function pdfLogo(value?: string): Promise<Buffer | undefined> {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'res.cloudinary.com' || !url.pathname.includes('/image/upload/')) return undefined;
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (!response.ok || !response.body || Number(response.headers.get('content-length') || 0) > 5_000_000) return undefined;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 5_000_000) { await reader.cancel(); return undefined; }
      chunks.push(part.value);
    }
    return await sharp(Buffer.concat(chunks), { limitInputPixels: 40_000_000 }).resize(128, 128, { fit: 'contain' }).png().toBuffer();
  } catch { return undefined; }
}

export async function exportTableQrs(
  tables: Array<{ table_number: string; qr_token: string; slug: string; name: string; logo_url?: string }>,
  format: 'pdf' | 'zip' | 'png' | 'svg'
) {
  if (!tables.length || ((format === 'png' || format === 'svg') && tables.length !== 1)) throw new Error('Invalid QR selection');
  const zip = new AdmZip();
  const pdf = format === 'pdf' ? new jsPDF({ unit: 'mm', format: 'a6' }) : null;
  const logo = pdf ? await pdfLogo(tables[0].logo_url) : undefined;
  for (const [index, table] of tables.entries()) {
    const target = tableQrUrl(table.slug, table.table_number, table.qr_token);
    const name = qrFilename(table.name, table.table_number);
    const { pngDataUrl, svgString } = await makeTableQr(target);
    const png = Buffer.from(pngDataUrl.split(',')[1], 'base64');
    if (format === 'png') return { filename: name + '.png', data: png };
    if (format === 'svg') return { filename: name + '.svg', data: Buffer.from(svgString) };
    if (format === 'zip') zip.addFile(name + '.png', png);
    if (pdf) {
      if (index) pdf.addPage('a6');
      if (logo) pdf.addImage(logo.toString('base64'), 'PNG', 46, 3, 13, 13);
      pdf.setFontSize(15); pdf.text(table.name.slice(0, 42), 52.5, 22, { align: 'center' });
      pdf.setFontSize(11); pdf.text('Table ' + table.table_number, 52.5, 29, { align: 'center' });
      pdf.addImage(pngDataUrl, 'PNG', 15, 33, 75, 75);
      pdf.setFontSize(17); pdf.text('Scan to Order', 52.5, 112, { align: 'center' });
      pdf.setFontSize(8); pdf.text('Scan the QR code to explore our menu', 52.5, 120, { align: 'center' });
      pdf.text('and place your order.', 52.5, 124, { align: 'center' });
      pdf.text('Powered by EasyDine', 52.5, 140, { align: 'center' });
    }
  }
  return { filename: qrFilename(tables[0].name, 'All') + '.' + format,
    data: pdf ? Buffer.from(pdf.output('arraybuffer')) : zip.toBuffer() };
}

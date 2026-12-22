import { afterEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import jsQR from 'jsqr';
import AdmZip from 'adm-zip';
import { exportTableQrs, makeTableQr, qrFilename, tableQrUrl } from '../server/services/table-qr.ts';

afterEach(() => vi.unstubAllEnvs());

describe('table QR exports', () => {
  it('uses the configured origin and safely encodes table identifiers', () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('APP_URL', 'https://dining.example');
    const url = new URL(tableQrUrl('restaurant-a', 'T 01', 'qr_secret'));
    expect(url.origin).toBe('https://dining.example');
    expect(url.pathname).toBe('/r/restaurant-a/table/T%2001');
    expect(url.searchParams.get('qr')).toBe('qr_secret');
    expect(qrFilename('../Dining Hall', 'T/01')).toBe('Dining-Hall-Table-T-01-QR');
  });

  it('rejects insecure production origins', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('APP_URL', 'http://localhost:3000');
    expect(() => tableQrUrl('a', 'T01', 'token')).toThrow();
    vi.stubEnv('APP_URL', 'https://192.168.1.10');
    expect(() => tableQrUrl('a', 'T01', 'token')).toThrow();
  });

  it('generates a decodable PNG and scalable SVG', async () => {
    const target = 'https://dining.example/r/a/table/T01?qr=qr_test';
    const { pngDataUrl, svgString } = await makeTableQr(target);
    const { data, info } = await sharp(Buffer.from(pngDataUrl.split(',')[1], 'base64')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const result = jsQR(new Uint8ClampedArray(data), info.width, info.height);
    expect(result?.data).toBe(target);
    expect(svgString).toContain('<svg');
  });

  it('exports distinct files and a printable PDF', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('APP_URL', 'https://dining.example');
    const tables = ['A01', 'A02'].map(table_number => ({ table_number, qr_token: 'qr_' + table_number, slug: 'a', name: 'Dining Hall' }));
    const zip = await exportTableQrs(tables, 'zip');
    expect(new AdmZip(zip.data).getEntries()).toHaveLength(2);
    const pdf = await exportTableQrs(tables, 'pdf');
    expect(pdf.data.subarray(0, 4).toString()).toBe('%PDF');
    await expect(exportTableQrs(tables, 'png')).rejects.toThrow();
  });
});

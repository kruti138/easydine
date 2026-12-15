import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../src/lib/api';
import { validateCustomerTableBootstrap } from '../src/lib/customer-bootstrap';

describe('Task 9 UI/UX regression guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects HTML fallback responses on /api/ routes instead of returning raw HTML', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<!doctype html><html><body>SPA</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
      ),
    );

    await expect(apiFetch('/api/public/r/demo/table/1')).rejects.toThrow(/HTML instead of JSON/i);
  });

  it('rejects malformed JSON bodies on application/json responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('{invalid-json', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(apiFetch('/api/public/r/demo/table/1')).rejects.toThrow(/Invalid JSON/i);
  });

  it('preserves requiresPin and error messages on unsuccessful QR responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'Table PIN required', requiresPin: true }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(apiFetch('/api/public/r/demo/table/1')).rejects.toMatchObject({
      message: 'Table PIN required',
      status: 403,
      requiresPin: true,
    });
  });

  it('validates customer table bootstrap payloads and rejects missing/malformed structures', () => {
    expect(() => validateCustomerTableBootstrap('<!doctype html>')).toThrow(/invalid server response/i);
    expect(() => validateCustomerTableBootstrap(null)).toThrow(/invalid server response/i);
    expect(() => validateCustomerTableBootstrap({})).toThrow(/restaurant details/i);
    expect(() =>
      validateCustomerTableBootstrap({ restaurant: { name: 'Saffron' } }),
    ).toThrow(/table details/i);
    expect(() =>
      validateCustomerTableBootstrap({ restaurant: { name: 'Saffron' }, table: { tableNumber: 'T01' } }),
    ).toThrow(/dining session/i);
    expect(() =>
      validateCustomerTableBootstrap({
        restaurant: { name: 'Saffron' },
        table: { tableNumber: 'T01' },
        tableSession: { id: 'ts_1', customerSessionId: 'cs_1' },
      }),
    ).toThrow(/menu data/i);

    const valid = validateCustomerTableBootstrap({
      restaurant: { name: 'Saffron', slug: 'saffron' },
      table: { tableNumber: 'T01' },
      tableSession: { id: 'ts_1', customerSessionId: 'cs_1' },
      menuItems: [{ id: 'm1', name: 'Paneer Tikka' }],
    });
    expect(valid.categories).toEqual([]);
    expect(valid.campaigns).toEqual([]);
    expect(valid.reviews).toEqual([]);
    expect(valid.menuItems).toHaveLength(1);
  });

  it('prevents EdButton inline-flex from overriding hidden and isolates mobile/desktop header controls', () => {
    const primitives = fs.readFileSync(path.resolve('src/components/ui/Primitives.tsx'), 'utf8');
    const landing = fs.readFileSync(path.resolve('src/pages/LandingHub.tsx'), 'utf8');
    const main = fs.readFileSync(path.resolve('src/main.tsx'), 'utf8');

    expect(primitives).toMatch(/hasHidden/);
    expect(landing).toContain('className="hidden sm:flex items-center gap-2"');
    expect(landing).toContain('className="sm:hidden"');
    expect(main).not.toContain('bg-[#09090b]');
    expect(main).toContain('bg-[#FFF9F3]');
  });
});

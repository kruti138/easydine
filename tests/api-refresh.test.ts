import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, getAuthToken, restoreAuthSession, setAuthToken } from '../src/lib/api.ts';

const json = (body: unknown, status = 200) => Response.json(body, { status });

describe('staff session refresh', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setAuthToken(null);
  });

  it('rotates once for concurrent expired requests and preserves JSON headers on retry', async () => {
    setAuthToken('old-token');
    const responses: Array<(value: Response) => void> = [];
    const refresh = vi.fn(async () => json({ token: 'new-token', csrfToken: 'new-csrf' }));
    const fetchMock = vi.fn(async (path: string, options: RequestInit) => {
      if (path === '/api/auth/refresh') return refresh();
      const headers = new Headers(options.headers);
      if (headers.get('Authorization') === 'Bearer old-token') {
        return new Promise<Response>((resolve) => responses.push(resolve));
      }
      expect(headers.get('Authorization')).toBe('Bearer new-token');
      expect(headers.get('Content-Type')).toBe('application/json');
      expect(headers.get('X-CSRF-Token')).toBe('new-csrf');
      return json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = apiFetch('/api/owner/one', { method: 'POST', body: '{}' });
    const second = apiFetch('/api/owner/two', { method: 'POST', body: '{}' });
    const late = apiFetch('/api/owner/three', { method: 'POST', body: '{}' });
    responses[0](json({ error: 'Expired' }, 401));
    responses[1](json({ error: 'Expired' }, 401));
    await expect(Promise.all([first, second])).resolves.toEqual([{ ok: true }, { ok: true }]);
    responses[2](json({ error: 'Expired' }, 401));
    await expect(late).resolves.toEqual({ ok: true });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('discards a late refresh result after the current account changes', async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
    setAuthToken('account-a');
    const restore = restoreAuthSession();
    setAuthToken('account-b');
    finish(json({ token: 'rotated-account-a', csrfToken: 'csrf-a' }));
    await expect(restore).resolves.toBeNull();
    expect(getAuthToken()).toBe('account-b');
  });
});

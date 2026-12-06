import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, setAuthToken } from '../src/lib/api.ts';

describe('API request deduplication', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setAuthToken(null);
  });

  it('shares concurrent GET requests within a session but not across sessions', async () => {
    const resolveFetches: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
      resolveFetches.push(resolve);
    }));
    vi.stubGlobal('fetch', fetchMock);
    setAuthToken('session-a');

    const first = apiFetch('/api/public/restaurants');
    const duplicate = apiFetch('/api/public/restaurants');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    setAuthToken('session-b');
    const otherSession = apiFetch('/api/public/restaurants');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const response = () => new Response(JSON.stringify({ restaurants: [] }), {
      headers: { 'content-type': 'application/json' },
    });
    resolveFetches.forEach((resolve) => resolve(response()));
    await expect(Promise.all([first, duplicate, otherSession])).resolves.toEqual([
      { restaurants: [] },
      { restaurants: [] },
      { restaurants: [] },
    ]);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, setAuthToken } from '../src/lib/api.ts';

  it('preserves actionable release conflicts without a retry', async () => {
    const conflict={code:'TABLE_HAS_UNRESOLVED_ITEMS',error:'Finish service.',details:{activeOrders:1}};
    const fetchMock=vi.fn(async()=>new Response(JSON.stringify(conflict),{status:409,headers:{'content-type':'application/json'}}));
    vi.stubGlobal('fetch',fetchMock);
    vi.stubGlobal('document',{cookie:''});
    await expect(apiFetch('/api/waiter/tables/example/status',{method:'POST'}))
      .rejects.toMatchObject({status:409,message:conflict.error,details:conflict.details,code:conflict.code});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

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

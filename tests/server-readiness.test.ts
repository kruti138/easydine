import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import * as database from '../server/db/database.ts';

describe('health and readiness endpoints', () => {
  it('reports process liveness separately from unavailable dependencies', async () => {
    const app = createApp();
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    const unavailable = vi.spyOn(database, 'getDb').mockImplementation(() => { throw new Error('Database unavailable'); });
    try {
      const readiness = await request(app).get('/api/ready');
      expect(readiness.status).toBe(503);
      expect(readiness.body).toEqual({ status: 'not_ready' });
    } finally { unavailable.mockRestore(); }
  });
});

import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ prepare: vi.fn(), run: vi.fn(), userId: 'owner-a', restaurantId: 'restaurant-a' }));
vi.mock('../server/db/database.ts', async (load) => ({
  ...await load<typeof import('../server/db/database.ts')>(),
  getDb: () => db,
}));
vi.mock('../server/middleware/auth.ts', async (load) => ({
  ...await load<typeof import('../server/middleware/auth.ts')>(),
  authenticate: (req: any, _res: any, next: () => void) => {
    req.user = { userId: db.userId, restaurantId: db.restaurantId, role: 'OWNER' };
    next();
  },
}));

import ownerRoutes from '../server/routes/owner.routes.ts';
const app = express().use(express.json()).use('/api/owner', ownerRoutes);

beforeEach(() => {
  vi.resetAllMocks();
  db.prepare.mockImplementation((sql: string) => ({
    get: vi.fn().mockResolvedValue({
      total: 2,
      unread_count: 2,
      notifications: Array.from({ length: 21 }, (_, index) => ({ id: String(index) })),
    }),
    all: vi.fn().mockResolvedValue(Array.from({ length: 21 }, (_, index) => ({ id: String(index) }))),
    run: db.run,
    sql,
  }));
  db.run.mockResolvedValue({ changes: 1 });
});

describe('tenant notification history', () => {
  it('paginates and filters by restaurant and authenticated recipient', async () => {
    const result = await request(app).get('/api/owner/notifications?offset=20').expect(200);
    expect(result.body).toMatchObject({ unreadCount: 2, hasMore: true });
    expect(result.body.notifications).toHaveLength(20);
    const page = db.prepare.mock.results[0].value;
    expect(page.sql).toContain('n.target_user_id = ?');
    expect(page.sql).toContain('n.restaurant_id = ?');
    expect(page.get).toHaveBeenCalledWith('owner-a', 'restaurant-a', 'owner-a', 'OWNER', 20,
      'restaurant-a', 'owner-a', 'OWNER', 'owner-a');
    await request(app).get('/api/owner/notifications?restaurantId=restaurant-b').expect(403);
  });

  it('marks only authenticated, visible rows and ignores client-provided identities', async () => {
    await request(app).post('/api/owner/notifications/read').send({ id: 'notice-a' }).expect(200);
    expect(db.run).toHaveBeenCalledWith('owner-a', 'restaurant-a', 'owner-a', 'OWNER', 'notice-a', 'notice-a');
    expect(db.prepare.mock.calls[0][0]).toContain('ON CONFLICT (notification_id, user_id) DO NOTHING');
    await request(app).post('/api/owner/notifications/read').send({ all: true }).expect(200);
    expect(db.run).toHaveBeenLastCalledWith('owner-a', 'restaurant-a', 'owner-a', 'OWNER', null, null);
    await request(app).post('/api/owner/notifications/read').send({ all: true, userId: 'owner-b' }).expect(400);
    expect(db.run).toHaveBeenCalledTimes(2);
  });
});

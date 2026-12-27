import express from 'express';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strictCors } from '../server/middleware/security.ts';
import { mountProductionAssets } from '../server/middleware/static-assets.ts';

describe('production asset delivery', () => {
  const app = express();
  const filename = 'index-12345678.js';
  const script = 'console.log("SoftDine");\n';
  let dist: string;

  beforeAll(async () => {
    dist = await mkdtemp(path.join(tmpdir(), 'softdine-static-'));
    await mkdir(path.join(dist, 'assets'));
    await mkdir(path.join(dist, '.gzip', 'assets'), { recursive: true });
    await Promise.all([
      writeFile(path.join(dist, 'index.html'), '<!doctype html><title>SoftDine</title>'),
      writeFile(path.join(dist, 'assets', filename), script),
      writeFile(path.join(dist, '.gzip', 'assets', filename), gzipSync(script)),
    ]);
    app.use(strictCors);
    mountProductionAssets(app, dist);
  });

  afterAll(async () => {
    if (dist) await rm(dist, { recursive: true, force: true });
  });

  it('resolves old seeded food photo URLs to the bundled WebP files', async () => {
    const photo = '/src/assets/images/dish_paneer_tikka_1796100277273';
    await request(app).get(photo + '.jpg').expect(301).expect('Location', photo + '.webp');
  });

  it('negotiates gzip with the original MIME type and immutable caching', async () => {
    const compressed = await request(app).get('/assets/' + filename).set('Accept-Encoding', 'gzip').expect(200);
    expect(compressed.headers['content-encoding']).toBe('gzip');
    expect(compressed.headers.vary).toBe('Accept-Encoding');
    expect(compressed.headers['content-type']).toMatch(/javascript/);
    expect(compressed.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(compressed.text).toBe(script);
    await request(app).get('/assets/' + filename).set('Accept-Encoding', 'gzip')
      .set('If-None-Match', compressed.headers.etag).expect(304);

    const identity = await request(app).get('/assets/' + filename).set('Accept-Encoding', 'gzip;q=0').expect(200);
    expect(identity.headers['content-encoding']).toBeUndefined();
    expect(identity.headers.vary).toBe('Accept-Encoding');
    expect(identity.text).toBe(script);
  });

  it('revalidates SPA HTML and returns 404 for missing or private asset paths', async () => {
    await request(app).get('/r/fixture/table/T01').expect('Cache-Control', 'no-cache').expect(200);
    await request(app).get('/assets/missing-12345678.js').expect(404);
    await request(app).get('/.gzip/assets/' + filename).expect(404);
    await request(app).get('/api/private').expect(404);
  });

  it('serves static assets with Origin header without 403 while still blocking disallowed API origins', async () => {
    const assetRes = await request(app)
      .get('/assets/' + filename)
      .set('Origin', 'https://softdine.nirvaantech.in')
      .expect(200);
    expect(assetRes.headers['access-control-allow-origin']).toBeUndefined();

    await request(app)
      .get('/api/private')
      .set('Origin', 'https://evil.example.test')
      .expect(403);
  });
});

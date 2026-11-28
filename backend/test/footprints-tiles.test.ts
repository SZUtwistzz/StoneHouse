import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { makeApp } from './helpers.js';

afterEach(() => vi.unstubAllEnvs());

it('serves installed base-map tiles by byte range behind the owner session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sh-tiles-'));
  writeFileSync(join(dir, 'basemap.pmtiles'), Buffer.from(Array.from({ length: 64 }, (_, i) => i)));
  writeFileSync(join(dir, 'notes.txt'), 'not a tile file');
  vi.stubEnv('TILES_DIR', dir);
  const t = await makeApp();
  try {
    expect((await t.get('/v1/life/tiles')).body).toEqual({ items: ['basemap.pmtiles'] });
    const part = await t.app.inject({ method: 'GET', url: '/v1/life/tiles/basemap.pmtiles', headers: { range: 'bytes=10-13' } });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 10-13/64');
    expect([...part.rawPayload]).toEqual([10, 11, 12, 13]);
    const head = await t.app.inject({ method: 'HEAD', url: '/v1/life/tiles/basemap.pmtiles' });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-length']).toBe('64');
    expect((await t.app.inject({ method: 'GET', url: '/v1/life/tiles/basemap.pmtiles' })).statusCode).toBe(416);
    expect((await t.app.inject({ method: 'GET', url: '/v1/life/tiles/missing.pmtiles', headers: { range: 'bytes=0-1' } })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: '/v1/life/tiles/..%2Fnotes.txt', headers: { range: 'bytes=0-1' } })).statusCode).toBe(404);
  } finally {
    await t.close();
  }
  const anon = await makeApp({ devAutoLogin: false });
  try {
    expect((await anon.app.inject({ method: 'GET', url: '/v1/life/tiles/basemap.pmtiles', headers: { range: 'bytes=0-1' } })).statusCode).toBe(401);
    expect((await anon.get('/v1/life/tiles')).status).toBe(401);
  } finally {
    await anon.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('reports no tiles when none are installed', async () => {
  const t = await makeApp();
  try {
    expect((await t.get('/v1/life/tiles')).body).toEqual({ items: [] });
  } finally {
    await t.close();
  }
});

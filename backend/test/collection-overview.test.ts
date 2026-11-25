import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';
import { seedCollectionShowcase } from '../src/scenarios/collection-showcase.js';
import { collectionOverview, minutesLabel, readState } from '../src/modules/collections/overview.js';

let t: TestApp;
beforeEach(async () => { t = await makeApp(); });
afterEach(async () => { await t.close(); });

describe('收藏库概览 /v1/collections/overview', () => {
  it('demo library: topics, shared topics, reading states and the continue-reading list', async () => {
    const r = await t.get('/v1/collections/overview');
    expect(r.status).toBe(200);
    expect(r.body.total.items).toBe(5);
    expect(r.body.cooccurrence).toEqual([{ a: '技术', b: 'AI', count: 2 }]);
    // BPE 34% read (reading), 指数基金 12% (reading), 数据库索引笔记 restricted (linkOnly), two videos unread.
    expect(r.body.reading).toMatchObject({ unread: 2, reading: 2, done: 0, linkOnly: 1 });
    expect(r.body.states).toHaveLength(5);
    expect(r.body.continue.map((c: any) => `${c.title} ${c.progressLabel} ${c.deviceName}`)).toEqual(['从零实现 BPE 34% MacBook Air', '指数基金投资入门 12% MacBook Air']);
    expect(r.body.continue[0].href).toMatch(/^\/collection\/article\//);
    expect(r.body.rhythm.weeks).toHaveLength(52);
    expect(r.body.rhythm.weeks.at(-1).weekStart).toBe('2026-11-16');
    expect(r.body.rhythm.thisWeek).toBe(3); // saved 11-16 (video), 11-18 (BPE), 11-19 (index note)
    expect(r.body.rhythm.weeks.reduce((n: number, w: any) => n + w.count, 0)).toBe(5);
    expect(r.body.formats.reduce((n: number, f: any) => n + f.count, 0)).toBe(5);
    expect(r.body.sources[0]).toMatchObject({ platform: 'bilibili', name: '哔哩哔哩', count: 2 });
  });

  it('reading progress is personal state: saving a position moves an item between groups without touching the item', async () => {
    const before = (await t.get('/v1/collections/col_bpe')).body;
    await t.send('PUT', '/v1/collections/col_bpe/reading-position', { blockIndex: 6, blockOffset: 1, progress: 1, deviceName: 'iPhone' });
    const r = (await t.get('/v1/collections/overview')).body;
    expect(r.reading).toMatchObject({ reading: 1, done: 1 });
    expect((await t.get('/v1/collections/col_bpe')).body.version).toBe(before.version);
  });

  it('rules and labels', () => {
    expect(readState({ format: 'link', extraction_status: 'restricted' }, null)).toBe('linkOnly');
    expect(readState({ format: 'video', extraction_status: 'not_applicable' }, 0.5)).toBe('reading');
    expect(readState({ format: 'article', extraction_status: 'ok' }, 0.96)).toBe('done');
    expect(minutesLabel(400)).toBe('约 6 小时 40 分');
    expect(minutesLabel(45)).toBe('约 45 分钟');
  });

  it('showcase seed adds a richer library once', async () => {
    const owner = t.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!.id;
    expect(seedCollectionShowcase(t.ctx, owner).added).toBe(true);
    expect(seedCollectionShowcase(t.ctx, owner).added).toBe(false);
    const r = (await t.get('/v1/collections/overview')).body;
    expect(r.total.items).toBeGreaterThanOrEqual(60);
    expect(r.total.topics).toBeGreaterThanOrEqual(8);
    expect(r.cooccurrence.length).toBeGreaterThan(8);
    expect(r.reading.done).toBeGreaterThan(5);
  });
});

it('returns seconds and the corresponding timestamp label on collection summaries', async () => {
  const { items } = (await t.get('/v1/collections')).body;
  expect(items.find((i: any) => i.id === 'col_tokenizer_video')).toMatchObject({ durationSec: 1117, durationLabel: '18:37' });
  expect(items.find((i: any) => i.id === 'col_bpe')).toMatchObject({ durationSec: null, durationLabel: null });
});

it('preserves the full pre-batching showcase overview, including array order', async () => {
  const owner = t.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!.id;
  seedCollectionShowcase(t.ctx, owner);
  const overview = (await t.get('/v1/collections/overview')).body;
  // Replace generated IDs with their stable fixture names, including IDs in continue-reading links.
  const names = new Map(t.ctx.db.all<{ id: string; name: string }>(
    'SELECT id, title AS name FROM collection_items UNION ALL SELECT id, name FROM collection_categories',
  ).map(({ id, name }) => [id, name]));
  const normalized = JSON.stringify(overview).replace(/(?:col|cat)_[0-9a-z]{26}/g, (id) => names.get(id) ?? id);
  expect(JSON.parse(normalized)).toMatchSnapshot();
});

it('keeps the number of overview reads constant as the library grows', () => {
  const owner = t.ctx.db.get<{ id: string }>('SELECT id FROM owners LIMIT 1')!.id;
  function countReads() {
    const all = vi.spyOn(t.ctx.db, 'all');
    const get = vi.spyOn(t.ctx.db, 'get');
    try {
      collectionOverview(t.ctx, owner);
      return all.mock.calls.length + get.mock.calls.length;
    } finally {
      all.mockRestore();
      get.mockRestore();
    }
  }
  const demoReads = countReads();
  seedCollectionShowcase(t.ctx, owner);
  expect(countReads()).toBe(demoReads);
});

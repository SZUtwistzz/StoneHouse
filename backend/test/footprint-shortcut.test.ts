import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';

describe('iPhone 到访上报', () => {
  let service: TestApp;
  let authorization: string;

  beforeEach(async () => {
    service = await makeApp();
    const issued = await service.send('POST', '/v1/ingest-tokens', { name: '合成足迹', scopes: ['footprints'] });
    expect(issued.status).toBe(201);
    authorization = 'Bearer ' + issued.body.token;
  });
  afterEach(async () => { await service.close(); });

  function upload(visits: Array<{ date: string; place: string; externalRef: string }>) {
    return service.app.inject({ method: 'POST', url: '/v1/ingest/footprints', headers: { authorization }, payload: { visits } });
  }

  it('同时重试已保存的 UUID 只新增一条，再次到访用新的 UUID', async () => {
    const first = { date: '2028-02-29', place: '合成展厅', externalRef: randomUUID() };
    const concurrent = await Promise.all([upload([first]), upload([first])]);
    expect(concurrent.map(r => r.statusCode)).toEqual([200, 200]);
    expect(concurrent.map(r => r.json().accepted).sort()).toEqual([0, 1]);
    expect((await upload([{ ...first, externalRef: randomUUID() }])).json()).toEqual({ ok: true, accepted: 1 });
    const list = await service.get('/v1/life/footprints');
    const day = list.body.days.find((group: { date: string }) => group.date === first.date);
    expect(day.items.map((item: { place: string; source: string }) => [item.place, item.source]))
      .toEqual([[first.place, 'shortcut'], [first.place, 'shortcut']]);
  });

  it('拒绝不存在的到访日期，整批修正后沿用原标识仍可写入', async () => {
    const first = { date: '2026-02-28', place: '合成展厅', externalRef: randomUUID() };
    const second = { ...first, date: '2026-02-29', externalRef: randomUUID() };
    const invalid = await upload([first, second]);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('VALIDATION_FAILED');
    expect((await upload([first, { ...second, date: '2026-03-01' }])).json()).toEqual({ ok: true, accepted: 2 });
  });
});

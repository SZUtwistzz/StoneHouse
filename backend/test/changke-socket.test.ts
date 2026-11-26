import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SocketCampusBrowser, cloudChangke } from '../src/connectors/changke/browser.js';

it('only opts in from the private cloud with an approved interval and a time-zoned rollout watermark', () => {
  expect(cloudChangke({})).toBeUndefined();
  const env = { STONE_SZU_ENABLED: '1', STONE_HOUSE_CLOUD: '1', STONE_SZU_INTERVAL_MINUTES: '180', STONE_SZU_NOT_BEFORE: '2026-11-20T21:15:00+08:00' };
  expect(cloudChangke(env)).toMatchObject({ intervalMinutes: 180, notBefore: Date.parse('2026-11-20T13:15:00Z') });
  expect(() => cloudChangke({ ...env, STONE_HOUSE_PUBLIC: '1' })).toThrow();
  expect(() => cloudChangke({ ...env, STONE_SZU_INTERVAL_MINUTES: '179' })).toThrow();
  expect(() => cloudChangke({ ...env, STONE_SZU_NOT_BEFORE: '2026-11-20 21:15' })).toThrow();
});

it('communicates over a Unix socket, bounds unsafe source data and keeps refusal details out of errors', async () => {
  const dir = await mkdtemp('/tmp/stone-szu-');
  const socket = join(dir, 'control.sock');
  const credentials = { account: 'synthetic-account', password: 'synthetic-password' };
  const incoming: { url: string | undefined, body: unknown }[] = [];
  let next: object = { status: 'ok', courses: [{ externalCourseId: '1', name: '零作业课程', sourceUrl: 'https://lms.szu.edu.cn/course/1/index', assignments: [] }] };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const bytes = Buffer.concat(chunks);
    expect(bytes.length).toBe(Number(req.headers['content-length']));
    incoming.push({ url: req.url, body: JSON.parse(bytes.toString()) });
    res.end(JSON.stringify(next));
  });
  await new Promise<void>(resolve => server.listen(socket, resolve));
  const browser = new SocketCampusBrowser(socket);
  try {
    expect(await browser.sync(credentials, false)).toEqual(next);
    expect(incoming[0]).toEqual({ url: '/sync', body: { ...credentials, allowLogin: false } });
    next = { status: 'ok', courses: [{ externalCourseId: '1', name: '样例', sourceUrl: 'https://lms.szu.edu.cn.example.org/course/1', assignments: [] }] };
    expect(await browser.sync(credentials, true)).toEqual({ status: 'unavailable', reason: 'invalid_snapshot' });
    next = { status: 'unavailable', reason: 'filter_failed' };
    expect(await browser.sync(credentials, true)).toEqual({ status: 'unavailable', reason: 'filter_failed' });
    next = { status: 'ok', courses: [{ externalCourseId: '1', name: '零作业课程', sourceUrl: 'https://lms.szu.edu.cn/course/1/index', assignments: [] }], warnings: ['home_todos_partial'] };
    expect(await browser.sync(credentials, true)).toEqual(next);
    next = { status: 'ok' };
    expect(await browser.status()).toBe('ok');
    expect(incoming.at(-1)).toEqual({url:'/status',body:{}});
    next = { password: 'fakeViewer' }; expect(await browser.viewer()).toBe('fakeViewer');
    next = { status: 'ok' }; await browser.reset();
    expect(incoming.slice(-2)).toEqual([{ url: '/viewer', body: {} }, { url: '/reset', body: {} }]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

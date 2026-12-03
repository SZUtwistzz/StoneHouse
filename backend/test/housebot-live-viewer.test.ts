import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openViewer, replayReport } from '../scripts/housebot-benchmark/live-viewer.js';

it('只在数值环回 Host 服务，首个同源 SSE 订阅解锁并先取得状态，关闭后流可读完', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-view-'));
  const live = await openViewer({ port: 0, eventsFile: join(dir, 'events.ndjson') });
  const ready = live.waitForClient();
  let connected = false;
  void ready.then(() => {
    connected = true;
  });
  try {
    const html = await fetch(live.url);
    expect(html.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(html.headers.get('content-security-policy')).toContain("connect-src 'self'");
    expect(await html.text()).not.toContain('innerHTML');
    for (const route of ['/', '/api/state', '/api/events']) {
      const status = await new Promise<number | undefined>((ok, fail) => {
        get(live.url + route, { headers: { host: 'foreign.example' } }, (response) => {
          response.resume();
          ok(response.statusCode);
        }).on('error', fail);
      });
      expect(status).toBe(403);
    }
    expect((await fetch(live.url + '/api/events', { headers: { origin: 'https://foreign.example' } })).status).toBe(
      403,
    );
    expect((await fetch(live.url + '/api/state?path=anything')).status).toBe(404);
    expect((await fetch(live.url + '/api/state', { method: 'POST' })).status).toBe(405);
    expect(connected).toBe(false);
    const rejectedHeaders: Record<string, string>[] = [
      { accept: 'text/html' },
      { accept: 'text/event-stream', 'sec-fetch-dest': 'document' },
      { accept: 'text/event-stream', 'sec-fetch-site': 'same-site' },
    ];
    for (const headers of rejectedHeaders) {
      expect((await fetch(live.url + '/api/events', { headers })).ok).toBe(false);
    }
    expect(connected).toBe(false);
    const socket = await fetch(live.url + '/api/events', { headers: { accept: 'text/event-stream' } });
    expect(await ready).toBe(true);
    const reader = socket.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: state');
    live.publish({ type: 'status', id: 1, status: 'running' });
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"running"');
    await reader.cancel();
  } finally {
    await live.close();
  }
  expect(await readFile(join(dir, 'events.ndjson'), 'utf8')).toContain('"running"');
  await rm(dir, { recursive: true, force: true });
});
it('历史报告只读取启动时指定的文件，保留旧版缺失项', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-replay-'));
  const path = join(dir, 'history.json');
  await writeFile(
    path,
    JSON.stringify({
      schemaVersion: 1,
      mode: 'scripted',
      scenarios: [{ id: 1, name: '旧场景', passed: true, checks: [{ label: '旧证据', pass: true }], metrics: {} }],
    }),
  );
  const viewer = await replayReport(path, 0);
  try {
    await writeFile(path, '{}');
    const state = await (await fetch(viewer.url + '/api/state')).json();
    expect(state.schemaVersion).toBe(1);
    expect(state.scenarios[0]).toMatchObject({ id: 1, checks: [{ label: '旧证据', pass: true }] });
    expect((await fetch(viewer.url + '/?report=elsewhere')).status).toBe(404);
  } finally {
    await viewer.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('在 SSE 初始状态、更新、NDJSON 保存前遮盖误写为型号的凭据', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-meta-'));
  const marker = 'local-synthetic-header-value';
  vi.stubEnv('OPENROUTER_API_KEY', marker);
  const v = await openViewer({ port: 0, eventsFile: join(dir, 'events.ndjson') });
  try {
    v.publish({
      type: 'suite',
      meta: {
        suite: 'full',
        mode: 'scripted',
        model: 'scripted',
        judge: marker,
        budgetCents: 0,
        judgeBudgetCents: 100,
      },
      scenarios: [],
    });
    expect(await (await fetch(v.url + '/api/state')).text()).not.toContain(marker);
    const stream = await fetch(v.url + '/api/events', { headers: { accept: 'text/event-stream' } });
    const reader = stream.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).not.toContain(marker);
    await reader.cancel();
    expect(await readFile(join(dir, 'events.ndjson'), 'utf8')).not.toContain(marker);
  } finally {
    await v.close();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});

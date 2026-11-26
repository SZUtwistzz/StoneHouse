import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addSamples, sweepHomelab } from '../src/modules/homelab/service.js';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
let auth: Record<string, string>;
beforeEach(async () => {
  t = await makeApp();
  const tok = await t.send('POST', '/v1/ingest-tokens', { name: 'homelab agent', scopes: ['homelab'] });
  auth = { authorization: `Bearer ${tok.body.token}` };
});
afterEach(async () => {
  await t.close();
});
const push = (url: string, payload: unknown) => t.app.inject({ method: 'POST', url, headers: auth, payload: payload as object });

describe('事件（41/42/43，P0-6）', () => {
  it('pending events have no recovery node or chart; api-gateway shows its own trend and 14:20 recovery', async () => {
    const list = await t.get('/v1/homelab/events');
    expect(list.body.counts).toMatchObject({ pending: 2, recovered: 2 });
    expect(list.body.items.map((e: any) => `${e.title} ${e.statusLabel}`)).toEqual(['同步延迟 待处理', '存储空间不足 待处理', 'api-gateway 延迟 已恢复', '数据库主库连接已恢复 已恢复']);

    const storage = await t.get('/v1/homelab/events/evt_storage_low');
    expect(storage.body).toMatchObject({ status: 'pending', recoveredAt: null, trend: null, durationLabel: null });
    expect(storage.body.timeline.map((x: any) => x.label)).toEqual(['10:03 首次触发', '11:12 状态更新', '12:28 状态更新']);
    expect(storage.body.timeline.some((x: any) => x.kind === 'resolved')).toBe(false);

    const gw = await t.get('/v1/homelab/events/evt_api_gateway');
    expect(gw.body).toMatchObject({ status: 'recovered', timeLabel: '14:20', durationLabel: '持续 12 分钟', peakLabel: '1.82 s' });
    expect(gw.body.timeline.map((x: any) => x.label)).toEqual(['14:08 首次触发', '14:16 状态更新', '14:20 已恢复']);
    expect(gw.body.trend.points.filter((p: any) => p.note).map((p: any) => p.note)).toEqual(['14:08 触发', '峰值 1.82 s', '14:20 已恢复']);
    const db = await t.get('/v1/homelab/events/evt_db_pool');
    expect(db.body.trend.points.map((p: any) => p.value)).toEqual([28, 94, 66, 32]); // its own series, not the gateway's

    const pending = await t.get('/v1/homelab/events?status=pending');
    expect(pending.body.items.every((e: any) => e.recoveredAt === null)).toBe(true);
  });

  it('the Infra 值班 message links to the same event as 41/42/43', async () => {
    const msgs = (await t.get('/v1/conversations/conv_infra')).body.messages;
    expect(msgs.map((m: any) => m.linkedEventId)).toEqual(['evt_api_gateway', 'evt_api_gateway']);
    expect((await t.get(`/v1/homelab/events/${msgs[1].linkedEventId}`)).body.recoveredAt).toBe('2026-11-19T14:20:00+08:00');
  });

  it('manual resolve is recorded as its own node, not disguised as auto-recovery', async () => {
    const r = await t.send('POST', '/v1/homelab/events/evt_sync_lag/resolve', { note: '已手动清理队列' });
    expect(r.body.statusLabel).toBe('手动已处理');
    expect(r.body.timeline.at(-1)).toMatchObject({ kind: 'resolved_manually', detail: '已手动清理队列' });
    expect((await t.get('/v1/homelab/events')).body.counts.pending).toBe(1);
  });

  it('repeated signals aggregate into one event; a new firing after recovery opens a new event', async () => {
    const fire = (at: string, summary: string) => push('/v1/ingest/homelab/events', { events: [{ fingerprint: 'disk-root', status: 'firing', title: '根分区空间不足', summary, at }] });
    await fire('2026-11-19T13:00:00+08:00', '剩余 9%');
    await fire('2026-11-19T13:05:00+08:00', '剩余 9%'); // same state → no new timeline node
    await fire('2026-11-19T13:10:00+08:00', '剩余 6%');
    await push('/v1/ingest/homelab/events', { events: [{ fingerprint: 'disk-root', status: 'resolved', title: '根分区空间不足', summary: '已清理', at: '2026-11-19T13:20:00+08:00' }] });
    const mine = (await t.get('/v1/homelab/events')).body.items.filter((e: any) => e.title === '根分区空间不足');
    expect(mine).toHaveLength(1);
    const d = await t.get(`/v1/homelab/events/${mine[0].id}`);
    expect(d.body.timeline.map((x: any) => x.label)).toEqual(['13:00 首次触发', '13:10 状态更新', '13:20 已恢复']);
    await fire('2026-11-19T13:30:00+08:00', '剩余 5%');
    expect((await t.get('/v1/homelab/events')).body.items.filter((e: any) => e.title === '根分区空间不足')).toHaveLength(2);
  });

  it('accepts Alertmanager and Uptime Kuma webhooks', async () => {
    const am = await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      alerts: [{ status: 'firing', labels: { alertname: 'HighCPU', instance: 'nas:9100', job: 'node' }, annotations: { summary: 'NAS CPU 过高' }, startsAt: '2026-11-19T05:30:00Z', fingerprint: 'abc' }],
    });
    expect(am.json().accepted).toBe(1);
    await push('/v1/ingest/homelab/alertmanager', { alerts: [{ status: 'resolved', labels: { alertname: 'HighCPU' }, annotations: {}, startsAt: '2026-11-19T05:30:00Z', endsAt: '2026-11-19T05:40:00Z', fingerprint: 'abc' }] });
    const cpu = (await t.get('/v1/homelab/events')).body.items.find((e: any) => e.title === 'NAS CPU 过高');
    expect(cpu).toMatchObject({ status: 'recovered', durationLabel: '持续 10 分钟', source: 'alertmanager' });

    await push('/v1/ingest/homelab/uptime-kuma', { heartbeat: { status: 0, msg: 'timeout', time: '2026-11-19 13:00:00' }, monitor: { id: 7, name: '笔记服务' } });
    expect((await t.get('/v1/homelab/events?status=pending')).body.items.map((e: any) => e.title)).toContain('笔记服务 不可用');
    const test = await push('/v1/ingest/homelab/uptime-kuma', { msg: 'test' });
    expect(test.json().accepted).toBe(0);
  });
});

describe('设备与应用（36–38）', () => {
  it('demo devices with cpu series and memory/disk labels', async () => {
    const list = await t.get('/v1/homelab/devices');
    expect(list.body.items.map((d: any) => `${d.name} ${d.statusLabel}`)).toEqual(['Windows 主机 在线', 'MacBook Air 在线', 'iPhone 在线', '存储服务器 在线']);
    const win = await t.get('/v1/homelab/devices/dev_win');
    expect(win.body).toMatchObject({ cpuPercent: 18, memory: { label: '8.2 / 32 GB' }, lastUpdatedLabel: '最近更新 14:30', demo: true });
    expect(win.body.cpuSeries.map((p: any) => p.value)).toEqual([14, 19, 22, 17, 25, 21, 18, 16, 18]);
    expect(win.body.apps.map((a: any) => a.name)).toEqual(['api-gateway', '媒体库']);
    const nas = await t.get('/v1/homelab/devices/dev_nas');
    expect(nas.body).toMatchObject({ pendingEvents: 2, disk: { freeLabel: '剩余 4.8 GB' } });
    const files = (await t.get('/v1/homelab/apps')).body.items.find((a: any) => a.name === '文件服务');
    expect(files).toMatchObject({ statusLabel: '延迟偏高', portLabel: '内网 SMB / WebDAV', uptimeLabel: '32 天 2 小时', openEventId: 'evt_storage_low' });
  });

  it('agent heartbeat registers a device, app going down opens an event, coming back closes it; silence → offline event', async () => {
    t.ctx.clock.pin(Date.parse('2026-11-19T15:00:00+08:00'));
    const hb = (at: string, status: 'up' | 'down') =>
      push('/v1/ingest/homelab/heartbeat', { device: { key: 'pi', name: '树莓派', kind: 'server' }, at, cpuPercent: 30, memUsedGb: 1.2, memTotalGb: 4, apps: [{ key: 'pihole', name: 'DNS 过滤', status, latencyMs: 8 }] });
    expect((await hb('2026-11-19T15:00:00+08:00', 'up')).statusCode).toBe(200);
    await hb('2026-11-19T15:01:00+08:00', 'down');
    const dns = () => t.get('/v1/homelab/events').then((r) => r.body.items.filter((e: any) => e.title === 'DNS 过滤 已停止'));
    expect((await dns())[0]).toMatchObject({ status: 'pending' });
    await hb('2026-11-19T15:02:00+08:00', 'up');
    expect((await dns())[0]).toMatchObject({ status: 'recovered' });

    const dev = (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.name === '树莓派');
    expect(dev).toMatchObject({ statusLabel: '在线', cpuPercent: 30, sourceNote: '本机 Agent 上报' });
    t.ctx.clock.pin(Date.parse('2026-11-19T15:20:00+08:00'));
    sweepHomelab(t.ctx);
    expect((await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.name === '树莓派').statusLabel).toBe('离线');
    expect((await t.get('/v1/homelab/events?status=pending')).body.items.map((e: any) => e.title)).toContain('树莓派 离线');
    sweepHomelab(t.ctx); // idempotent
    expect((await t.get('/v1/homelab/events?status=pending')).body.items.filter((e: any) => e.title === '树莓派 离线')).toHaveLength(1);
    await hb('2026-11-19T15:21:00+08:00', 'up');
    sweepHomelab(t.ctx);
    expect((await t.get('/v1/homelab/events?status=pending')).body.items.map((e: any) => e.title)).not.toContain('树莓派 离线');
    // Demo devices never trigger offline events.
    expect((await t.get('/v1/homelab/events')).body.items.some((e: any) => e.title === 'Windows 主机 离线')).toBe(false);
  });

  it('ingest requires a homelab-scoped token, rejects wrong scopes and revoked tokens, and cannot read', async () => {
    const missing = await t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/heartbeat', payload: { device: { key: 'x' } } });
    expect(missing.statusCode).toBe(401);

    const healthTok = await t.send('POST', '/v1/ingest-tokens', { name: 'health only', scopes: ['health'] });
    const wrongScope = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/homelab/heartbeat',
      headers: { authorization: `Bearer ${healthTok.body.token}` },
      payload: { device: { key: 'x' } },
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    const homelabTok = await t.send('POST', '/v1/ingest-tokens', { name: 'homelab only', scopes: ['homelab'] });
    const hlHeaders = { authorization: `Bearer ${homelabTok.body.token}` };
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/heartbeat', headers: hlHeaders,
      payload: { device: { key: 'scope-host', name: '范围主机', kind: 'server' }, cpuPercent: 22 },
    })).statusCode).toBe(200);
    // Optional metrics omitted according to host capability stay null rather than fabricated zeros.
    const scopeDev = (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.name === '范围主机');
    expect(scopeDev).toMatchObject({ cpuPercent: 22, memory: null, disk: null });

    // Homelab-only token cannot push health data or read owner endpoints.
    const crossScope = await t.app.inject({
      method: 'POST', url: '/v1/ingest/health', headers: hlHeaders,
      payload: { days: [{ date: '2026-11-19', steps: 1000 }] },
    });
    expect(crossScope.statusCode).toBe(403);
    expect(crossScope.json().error.code).toBe('TOKEN_SCOPE');
    expect((await t.app.inject({ method: 'GET', url: '/v1/homelab/devices', headers: hlHeaders })).statusCode).toBe(401);

    // Revoking immediately rejects further heartbeats.
    expect((await t.send('DELETE', `/v1/ingest-tokens/${homelabTok.body.id}`)).status).toBe(200);
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/heartbeat', headers: hlHeaders,
      payload: { device: { key: 'scope-host' } },
    })).statusCode).toBe(401);
  });

  it('deduplicates duplicate heartbeats and prevents late heartbeats from rewinding device or app state', async () => {
    t.ctx.clock.pin(Date.parse('2026-11-19T15:05:00+08:00'));
    const send = (payload: object) => push('/v1/ingest/homelab/heartbeat', payload);

    // Latest heartbeat at 15:05 with app up.
    await send({
      device: { key: 'mac-mini', name: 'Mac Mini', kind: 'desktop' },
      at: '2026-11-19T15:05:00+08:00',
      cpuPercent: 35,
      memUsedGb: 6.4,
      memTotalGb: 16,
      diskUsedGb: 80,
      diskTotalGb: 256,
      apps: [{ key: 'caddy', name: 'Caddy', status: 'up', latencyMs: 12, portLabel: '本机反代' }],
    });
    // Exact duplicate at 15:05: idempotent device, app, and sample series.
    await send({
      device: { key: 'mac-mini', name: 'Mac Mini', kind: 'desktop' },
      at: '2026-11-19T15:05:00+08:00',
      cpuPercent: 35,
      memUsedGb: 6.4,
      memTotalGb: 16,
      diskUsedGb: 80,
      diskTotalGb: 256,
      apps: [{ key: 'caddy', name: 'Caddy', status: 'up', latencyMs: 12, portLabel: '本机反代' }],
    });

    // Late heartbeat from 15:01 with higher CPU and app=down must not rewind snapshot or open a phantom event.
    await send({
      device: { key: 'mac-mini', name: '旧名称', kind: 'other' },
      at: '2026-11-19T15:01:00+08:00',
      cpuPercent: 92,
      memUsedGb: 14.0,
      memTotalGb: 16,
      diskUsedGb: 200,
      diskTotalGb: 256,
      apps: [{ key: 'caddy', name: 'Caddy', status: 'down', latencyMs: 999 }],
    });

    const devSummary = (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.name === 'Mac Mini');
    expect(devSummary).toMatchObject({
      name: 'Mac Mini',
      kind: 'desktop',
      status: 'online',
      lastSeenAt: '2026-11-19T15:05:00+08:00',
      cpuPercent: 35,
      memory: { usedGb: 6.4, totalGb: 16 },
      disk: { usedGb: 80, totalGb: 256 },
    });
    const detail = (await t.get(`/v1/homelab/devices/${devSummary.id}`)).body;
    // Samples include 15:01 and a single deduplicated 15:05 point in chronological order.
    expect(detail.cpuSeries.map((p: any) => [p.time, p.value])).toEqual([['15:01', 92], ['15:05', 35]]);
    expect(detail.memorySeries.map((p: any) => [p.time, p.value])).toEqual([['15:01', 14], ['15:05', 6.4]]);
    expect(detail.apps).toHaveLength(1);
    expect(detail.apps[0]).toMatchObject({ name: 'Caddy', status: 'up', latencyMs: 12, lastCheckAt: '2026-11-19T15:05:00+08:00' });
    expect((await t.get('/v1/homelab/events')).body.items.some((e: any) => e.title === 'Caddy 已停止')).toBe(false);

    // App goes down at 15:06; a late 15:04 "up" heartbeat must not rewind status or falsely resolve the open event.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:06:00+08:00'));
    await send({
      device: { key: 'mac-mini' },
      at: '2026-11-19T15:06:00+08:00',
      apps: [{ key: 'caddy', status: 'down' }],
    });
    await send({
      device: { key: 'mac-mini' },
      at: '2026-11-19T15:04:00+08:00',
      apps: [{ key: 'caddy', status: 'up', latencyMs: 15 }],
    });
    const caddy = (await t.get(`/v1/homelab/apps/${detail.apps[0].id}`)).body;
    expect(caddy).toMatchObject({ status: 'down', lastCheckAt: '2026-11-19T15:06:00+08:00' });
    expect(caddy.latencySeries.map((p: any) => [p.time, p.value])).toEqual([['15:01', 999], ['15:04', 15], ['15:05', 12]]);
    expect(caddy.events).toHaveLength(1);
    expect(caddy.events[0]).toMatchObject({ status: 'pending', title: 'Caddy 已停止' });
  });

  it('tracks multiple apps on one host and links down -> up recovery to the same event', async () => {
    t.ctx.clock.pin(Date.parse('2026-11-19T15:00:00+08:00'));
    const beat = (at: string, statusB: 'up' | 'degraded' | 'down', latencyB?: number) =>
      push('/v1/ingest/homelab/heartbeat', {
        device: { key: 'home-srv', name: '家用服务器', kind: 'server' },
        at,
        cpuPercent: 18,
        memUsedGb: 4.1,
        memTotalGb: 16,
        apps: [
          { key: 'svc-web', name: '测试 Web', status: 'up', latencyMs: 9, portLabel: '本机 HTTP' },
          { key: 'svc-worker', name: '测试队列', status: statusB, ...(latencyB != null ? { latencyMs: latencyB } : {}), portLabel: '本机端口' },
        ],
      });

    await beat('2026-11-19T15:00:00+08:00', 'up', 14);
    t.ctx.clock.pin(Date.parse('2026-11-19T15:01:00+08:00'));
    await beat('2026-11-19T15:01:00+08:00', 'down');
    // Repeated down signal while still firing keeps the same single event without duplicating timeline entries.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:02:00+08:00'));
    await beat('2026-11-19T15:02:00+08:00', 'down');

    const host = (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.name === '家用服务器');
    const hostApps = (await t.get(`/v1/homelab/apps?device=${host.id}`)).body.items;
    expect(hostApps.map((a: any) => `${a.name}:${a.status}`)).toEqual(['测试 Web:up', '测试队列:down']);
    const webApp = hostApps.find((a: any) => a.name === '测试 Web');
    const workerApp = hostApps.find((a: any) => a.name === '测试队列');
    expect(webApp.openEventId).toBeNull();
    expect(workerApp.openEventId).toBeTruthy();
    const firstEventId = workerApp.openEventId;

    // Recover at 15:05: resolves the exact same event.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:05:00+08:00'));
    await beat('2026-11-19T15:05:00+08:00', 'up', 18);
    const recovered = (await t.get(`/v1/homelab/events/${firstEventId}`)).body;
    expect(recovered).toMatchObject({
      id: firstEventId,
      status: 'recovered',
      statusLabel: '已恢复',
      durationLabel: '持续 4 分钟',
      device: { id: host.id, name: '家用服务器' },
      app: { id: workerApp.id, name: '测试队列' },
    });
    expect(recovered.timeline.map((x: any) => x.label)).toEqual(['15:01 首次触发', '15:05 已恢复']);

    // A later outage at 15:10 opens a second distinct event, leaving the first recovered event intact.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:10:00+08:00'));
    await beat('2026-11-19T15:10:00+08:00', 'down');
    const workerDetail = (await t.get(`/v1/homelab/apps/${workerApp.id}`)).body;
    expect(workerDetail.events).toHaveLength(2);
    expect(workerDetail.openEventId).not.toBe(firstEventId);
    expect(workerDetail.events.map((e: any) => e.status)).toEqual(['pending', 'recovered']);
  });

  it('distinguishes live, host_offline, and stale app freshness, counts pendingEvents accurately, and buckets latency by range', async () => {
    // Demo apps expose accurate pendingEvents (resolved event on api-gateway does not count as pending) and 1h sparkline.
    const demoApps = (await t.get('/v1/homelab/apps')).body.items;
    const files = demoApps.find((a: any) => a.id === 'app_files');
    const gw = demoApps.find((a: any) => a.id === 'app_gateway');
    expect(files).toMatchObject({ freshness: 'live', status: 'degraded', lastStatus: 'degraded', pendingEvents: 1 });
    expect(files.latencySpark.length).toBeGreaterThanOrEqual(3);
    expect(gw).toMatchObject({ freshness: 'live', status: 'up', lastStatus: 'up', pendingEvents: 0, openEventId: 'evt_api_gateway' });

    const base = Date.parse('2026-11-19T15:00:00+08:00');
    t.ctx.clock.pin(base);
    await push('/v1/ingest/homelab/heartbeat', {
      device: { key: 'probe-srv', name: '探针主机', kind: 'server' },
      at: new Date(base).toISOString(),
      cpuPercent: 20,
      apps: [
        { key: 'svc-keep', name: '常驻服务', status: 'up', latencyMs: 25, portLabel: '本机 HTTP' },
        { key: 'svc-drop', name: '停报服务', status: 'up', latencyMs: 30, portLabel: '本机端口' },
      ],
    });
    const host = (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.name === '探针主机');
    const list1 = (await t.get(`/v1/homelab/apps?device=${host.id}`)).body.items;
    const keep = list1.find((a: any) => a.name === '常驻服务');
    const drop = list1.find((a: any) => a.name === '停报服务');
    expect(keep).toMatchObject({ freshness: 'live', status: 'up', statusLabel: '运行中', lastStatus: 'up', pendingEvents: 0 });
    expect(drop).toMatchObject({ freshness: 'live', status: 'up', statusLabel: '运行中', lastStatus: 'up' });

    // 6 minutes later: host keeps heartbeating with only svc-keep → svc-drop becomes stale (未再上报), uptimeLabel cleared.
    const t6 = base + 6 * 60_000;
    t.ctx.clock.pin(t6);
    await push('/v1/ingest/homelab/heartbeat', {
      device: { key: 'probe-srv' },
      at: new Date(t6).toISOString(),
      cpuPercent: 22,
      apps: [{ key: 'svc-keep', status: 'up', latencyMs: 28 }],
    });
    const list2 = (await t.get(`/v1/homelab/apps?device=${host.id}`)).body.items;
    expect(list2.find((a: any) => a.id === keep.id)).toMatchObject({ freshness: 'live', status: 'up', statusLabel: '运行中' });
    expect(list2.find((a: any) => a.id === drop.id)).toMatchObject({
      freshness: 'stale',
      status: 'unknown',
      statusLabel: '未再上报',
      lastStatus: 'up',
      uptimeLabel: null,
    });

    // 12 minutes after base (6 minutes after last host heartbeat): host goes offline → svc-keep becomes host_offline (宿主离线).
    const t12 = base + 12 * 60_000;
    t.ctx.clock.pin(t12);
    const list3 = (await t.get(`/v1/homelab/apps?device=${host.id}`)).body.items;
    expect(list3.find((a: any) => a.id === keep.id)).toMatchObject({
      freshness: 'host_offline',
      status: 'unknown',
      statusLabel: '宿主离线',
      lastStatus: 'up',
      uptimeLabel: null,
    });

    // Detail endpoint supports range=1h / 24h / 7d with bucketed samples.
    const ownerId = t.ctx.db.get<{ owner_id: string }>('SELECT owner_id FROM hl_apps WHERE id = ?', [keep.id])!.owner_id;
    addSamples(t.ctx, ownerId, `app:${keep.id}:latency_ms`, [
      { at: t6 - 2 * 24 * 60 * 60_000, value: 80 },
      { at: t6 - 5 * 60 * 60_000, value: 40 },
      { at: t6 - 4 * 60 * 60_000, value: 50 },
    ]);
    const r1h = (await t.get(`/v1/homelab/apps/${keep.id}`)).body;
    const r24h = (await t.get(`/v1/homelab/apps/${keep.id}?range=24h`)).body;
    const r7d = (await t.get(`/v1/homelab/apps/${keep.id}?range=7d`)).body;
    expect(r1h.range).toBe('1h');
    expect(r24h.range).toBe('24h');
    expect(r7d.range).toBe('7d');
    expect(r24h.latencySeries.length).toBeGreaterThan(r1h.latencySeries.length);
    expect(r7d.latencySeries.length).toBeGreaterThan(r24h.latencySeries.length);
  });

  it('transitions device status from online to offline over time when heartbeats stop and recovers cleanly', async () => {
    t.ctx.clock.pin(Date.parse('2026-11-19T15:00:00+08:00'));
    await push('/v1/ingest/homelab/heartbeat', {
      device: { key: 'edge-box', name: '边缘主机', kind: 'server' },
      at: '2026-11-19T15:00:00+08:00',
      cpuPercent: 12,
    });
    const getDev = async () => (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.name === '边缘主机');

    // 4m59s later: still online, sweeper does not fire offline event.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:04:59+08:00'));
    sweepHomelab(t.ctx);
    expect(await getDev()).toMatchObject({ status: 'online', statusLabel: '在线', pendingEvents: 0 });

    // 5m01s later: flips to offline and opens one offline event.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:05:01+08:00'));
    sweepHomelab(t.ctx);
    const offlineDev = await getDev();
    expect(offlineDev).toMatchObject({ status: 'offline', statusLabel: '离线', pendingEvents: 1 });
    const offlineEvents = (await t.get(`/v1/homelab/events?device=${offlineDev.id}`)).body.items;
    expect(offlineEvents).toHaveLength(1);
    const offlineEventId = offlineEvents[0].id;
    expect(offlineEvents[0]).toMatchObject({ title: '边缘主机 离线', status: 'pending' });

    // A late heartbeat from 15:00:30 while clock is 15:10 must NOT falsely resolve offline.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:10:00+08:00'));
    await push('/v1/ingest/homelab/heartbeat', {
      device: { key: 'edge-box' },
      at: '2026-11-19T15:00:30+08:00',
      cpuPercent: 15,
    });
    expect(await getDev()).toMatchObject({ status: 'offline', pendingEvents: 1 });

    // Fresh heartbeat at 15:11 immediately brings device online and resolves the same offline event.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:11:00+08:00'));
    await push('/v1/ingest/homelab/heartbeat', {
      device: { key: 'edge-box' },
      at: '2026-11-19T15:11:00+08:00',
      cpuPercent: 10,
    });
    expect(await getDev()).toMatchObject({ status: 'online', statusLabel: '在线', pendingEvents: 0 });
    const recoveredOffline = (await t.get(`/v1/homelab/events/${offlineEventId}`)).body;
    expect(recoveredOffline).toMatchObject({ id: offlineEventId, status: 'recovered', statusLabel: '已恢复' });
    expect(recoveredOffline.timeline.map((x: any) => x.kind)).toEqual(['triggered', 'resolved']);
  });
});

describe('网络（39/40）', () => {
  it('read-only route status with exit path and Tailscale nodes', async () => {
    const n = await t.get('/v1/homelab/network');
    expect(n.body.exit).toMatchObject({ pathName: '代理服务', latencyLabel: '38 ms', statusLabel: '正常' });
    expect(n.body.paths.map((p: any) => p.name)).toEqual(['主路由', '代理服务', '校园网回程']);
    expect(n.body.paths[1].trend).toHaveLength(12);
    expect(JSON.stringify(n.body)).not.toMatch(/\d+\.\d+\.\d+\.\d+/); // never an IP
    const ts = await t.get('/v1/homelab/tailnet');
    expect(ts.body.counts).toEqual({ direct: 3, relay: 1, offline: 0 });
    expect(ts.body.nodes.map((x: any) => `${x.name} ${x.connectionLabel} ${x.pathLabel} ${x.lastHandshakeLabel}`)).toEqual([
      'MacBook Air 直连 直连点对点 18 秒前',
      'Windows 主机 直连 直连点对点 24 秒前',
      'iPhone 中继 DERP 华南节点 1 分钟前',
      '存储服务器 直连 局域网直连 12 秒前',
    ]);
  });

  it('network ingest replaces demo rows', async () => {
    await push('/v1/ingest/homelab/network', { paths: [{ key: 'proxy', name: '代理服务', role: '分流', isExit: true, status: 'degraded', latencyMs: 120 }] });
    const n = await t.get('/v1/homelab/network');
    expect(n.body.exit).toMatchObject({ statusLabel: '波动', latencyLabel: '120 ms' });
    expect(n.body.demo).toBe(false);
    expect(n.body.paths).toHaveLength(1);
  });

  it('tracks normal/slow/down/recovery, leaves unknown latency null, blocks late replays from rewinding latest path/exit state while preserving historical trend, tracks stale updatedLabel, and preserves existing tailnet rows', async () => {
    // Reject naive timestamps without timezone offset, blank path name, invalid key, and negative latency.
    expect((await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00',
      paths: [{ key: 'main', name: '主路由', status: 'ok', latencyMs: 12 }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      paths: [{ key: 'main', name: '   ', status: 'ok', latencyMs: 12 }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      paths: [{ key: 'bad key!', name: '主路由', status: 'ok' }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      paths: [{ key: 'main', name: '主路由', status: 'ok', latencyMs: -1 }],
    })).statusCode).toBe(400);

    // Record a real tailnet node first; paths-only writes MUST preserve all tailnet rows.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:00:00+08:00'));
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      tailnet: [{
        key: 'ts-home-gw',
        name: '家庭网关节点',
        connection: 'direct',
        pathLabel: '直连点对点',
        lastHandshakeAt: '2026-11-19T14:59:45+08:00',
        latencyMs: 7,
      }],
    });
    const tailnetBefore = (await t.get('/v1/homelab/tailnet')).body;
    expect(tailnetBefore.nodes.some((n: any) => n.key === 'ts-home-gw')).toBe(true);
    const tailnetKeysBefore = tailnetBefore.nodes.map((n: any) => `${n.key}:${n.connection}`);

    // 1. Baseline normal state at 15:00+08:00: main (ok, 11ms), proxy (exit, ok, 36ms), campus (ok, unknown latency -> null).
    const base = await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      paths: [
        { key: 'main', name: '主路由', role: '家庭出口网关', isExit: false, status: 'ok', latencyMs: 11 },
        { key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'ok', latencyMs: 36 },
        { key: 'campus', name: '校园网回程', role: '学术资源通道', isExit: false, status: 'ok' },
      ],
    });
    expect(base.statusCode).toBe(200);
    expect(base.json()).toEqual({ ok: true, accepted: 3 });

    const at1500 = (await t.get('/v1/homelab/network')).body;
    expect(at1500.demo).toBe(false);
    expect(at1500.exit).toMatchObject({ status: 'ok', statusLabel: '正常', latencyMs: 36, latencyLabel: '36 ms', pathName: '代理服务' });
    const campus1500 = at1500.paths.find((p: any) => p.key === 'campus');
    expect(campus1500).toMatchObject({ status: 'ok', statusLabel: '正常', latencyMs: null, latencyLabel: null, trend: [] });

    // 2. Slow/degraded at 15:05 (sent in UTC Z: 07:05:00Z => 15:05+08:00).
    t.ctx.clock.pin(Date.parse('2026-11-19T15:05:00+08:00'));
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T07:05:00Z',
      paths: [{ key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'degraded', latencyMs: 185 }],
    });
    const at1505 = (await t.get('/v1/homelab/network')).body;
    expect(at1505.exit).toMatchObject({ status: 'degraded', statusLabel: '波动', latencyMs: 185, latencyLabel: '185 ms', pathName: '代理服务' });

    // 3. Down/unavailable at 15:10 without latencyMs -> latencyMs stays null (never 0) and no 0ms point enters trend.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:10:00+08:00'));
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:10:00+08:00',
      paths: [{ key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'down' }],
    });
    const at1510 = (await t.get('/v1/homelab/network')).body;
    expect(at1510.exit).toMatchObject({ status: 'down', statusLabel: '中断', latencyMs: null, latencyLabel: null, pathName: '代理服务' });
    expect(at1510.paths.find((p: any) => p.key === 'proxy').trend.map((p: any) => [p.time, p.value])).toEqual([
      ['15:00', 36],
      ['15:05', 185],
    ]);

    // 4. Recovery at 15:15 (sent in -05:00: 02:15:00-05:00 => 15:15+08:00).
    t.ctx.clock.pin(Date.parse('2026-11-19T15:15:00+08:00'));
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T02:15:00-05:00',
      paths: [{ key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'ok', latencyMs: 39 }],
    });

    // 5. Replay old/out-of-order samples (15:02 down + exit hijack attempt on main; 15:08 degraded with 240ms; duplicate 15:15 in UTC Z).
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:02:00+08:00',
      paths: [
        { key: 'proxy', name: '旧代理名', role: '旧角色', isExit: false, status: 'down' },
        { key: 'main', name: '主路由', role: '家庭出口网关', isExit: true, status: 'ok', latencyMs: 95 },
      ],
    });
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:08:00+08:00',
      paths: [{ key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'degraded', latencyMs: 240 }],
    });
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T07:15:00Z',
      paths: [{ key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'ok', latencyMs: 39 }],
    });

    const afterReplay = (await t.get('/v1/homelab/network')).body;
    // Latest snapshot and exit stay at 15:15 ok/39ms (not rewound to down/degraded and exit not hijacked by 15:02 main).
    expect(afterReplay.exit).toMatchObject({ status: 'ok', statusLabel: '正常', latencyMs: 39, latencyLabel: '39 ms', pathName: '代理服务' });
    const proxyAfter = afterReplay.paths.find((p: any) => p.key === 'proxy');
    expect(proxyAfter).toMatchObject({
      name: '代理服务',
      role: '分流策略通道（只读）',
      status: 'ok',
      statusLabel: '正常',
      latencyMs: 39,
      latencyLabel: '39 ms',
      updatedLabel: '0 秒前',
    });
    // Historical 15:08 latency point is recorded chronologically, and duplicate 15:15 is deduplicated.
    expect(proxyAfter.trend.map((p: any) => [p.time, p.value])).toEqual([
      ['15:00', 36],
      ['15:05', 185],
      ['15:08', 240],
      ['15:15', 39],
    ]);

    // 6. Stale data progression when reporting stops: updatedLabel advances cleanly (30s -> 10m -> clock time).
    t.ctx.clock.pin(Date.parse('2026-11-19T15:15:30+08:00'));
    expect((await t.get('/v1/homelab/network')).body.paths.find((p: any) => p.key === 'proxy').updatedLabel).toBe('30 秒前');
    t.ctx.clock.pin(Date.parse('2026-11-19T15:25:00+08:00'));
    expect((await t.get('/v1/homelab/network')).body.paths.find((p: any) => p.key === 'proxy').updatedLabel).toBe('10 分钟前');
    t.ctx.clock.pin(Date.parse('2026-11-19T17:00:00+08:00'));
    expect((await t.get('/v1/homelab/network')).body.paths.find((p: any) => p.key === 'proxy').updatedLabel).toBe('15:15');

    // 7. Existing tailnet entries remain completely intact after paths-only writes.
    const tailnetAfter = (await t.get('/v1/homelab/tailnet')).body;
    expect(tailnetAfter.nodes.map((n: any) => `${n.key}:${n.connection}`)).toEqual(tailnetKeysBefore);
    expect(tailnetAfter.counts).toEqual(tailnetBefore.counts);
  });

  it('enforces homelab-only token scope and revocation on /v1/ingest/homelab/network', async () => {
    const netBody = {
      at: '2026-11-19T15:00:00+08:00',
      paths: [{ key: 'main', name: '主路由', role: '家庭出口网关', isExit: true, status: 'ok', latencyMs: 12 }],
    };
    expect((await t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/network', payload: netBody })).statusCode).toBe(401);

    const fpTok = await t.send('POST', '/v1/ingest-tokens', { name: 'network footprints only', scopes: ['footprints'] });
    const wrongScope = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/homelab/network',
      headers: { authorization: `Bearer ${fpTok.body.token}` },
      payload: netBody,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    const hlTok = await t.send('POST', '/v1/ingest-tokens', { name: 'network homelab only', scopes: ['homelab'] });
    const hlHeaders = { authorization: `Bearer ${hlTok.body.token}` };
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network', headers: hlHeaders, payload: netBody,
    })).statusCode).toBe(200);
    // Homelab ingest token cannot read owner network view.
    expect((await t.app.inject({ method: 'GET', url: '/v1/homelab/network', headers: hlHeaders })).statusCode).toBe(401);

    // Revoking immediately rejects subsequent network uploads.
    expect((await t.send('DELETE', `/v1/ingest-tokens/${hlTok.body.id}`)).status).toBe(200);
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network', headers: hlHeaders, payload: netBody,
    })).statusCode).toBe(401);
  });

  it('tailnet-only ingest replaces demo tailnet rows without touching paths, strips sensitive fields, tracks direct/relay/offline and stale state, and blocks old replays', async () => {
    // Rejects blank node name, invalid key, negative latencyMs, and naive lastHandshakeAt without deleting demo rows.
    expect((await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      tailnet: [{ key: 'ts-real-mac', name: '   ', connection: 'direct' }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      tailnet: [{ key: 'bad key!', name: 'Mac', connection: 'direct' }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      tailnet: [{ key: 'ts-real-mac', name: 'Mac', connection: 'direct', latencyMs: -5 }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      tailnet: [{ key: 'ts-real-mac', name: 'Mac', connection: 'direct', lastHandshakeAt: '2026-11-19T14:59:00' }],
    })).statusCode).toBe(400);
    // Demo tailnet rows remain intact after rejected requests.
    expect((await t.get('/v1/homelab/tailnet')).body.demo).toBe(true);

    // Seed real paths and a real device first so we can verify paths preservation & device linking.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:00:00+08:00'));
    await push('/v1/ingest/homelab/heartbeat', {
      device: { key: 'mac-air-real', name: 'MacBook Air 实机', kind: 'laptop' },
      at: '2026-11-19T15:00:00+08:00',
      cpuPercent: 18,
    });
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      paths: [
        { key: 'main', name: '主路由', role: '家庭出口网关', isExit: false, status: 'ok', latencyMs: 10 },
        { key: 'proxy', name: '代理服务', role: '分流通道', isExit: true, status: 'ok', latencyMs: 35 },
      ],
    });
    const pathsBefore = (await t.get('/v1/homelab/network')).body;
    expect(pathsBefore.demo).toBe(false);
    expect(pathsBefore.paths.map((p: any) => p.key)).toEqual(['main', 'proxy']);

    // 1. First real tailnet-only ingest with direct, relay, offline + extra sensitive fields (which Zod strips).
    const first = await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:00:00+08:00',
      tailnet: [
        {
          key: 'ts-real-mac',
          name: '  MacBook Air 实机  ',
          deviceKey: 'mac-air-real',
          connection: 'direct',
          relayRegion: '新加坡', // ignored for direct
          pathLabel: '直连点对点',
          lastHandshakeAt: '2026-11-19T06:59:42Z', // 18s before 15:00+08:00
          TailscaleIPs: ['100.64.0.10'],
          CurAddr: '198.51.100.10:41641',
          DNSName: 'macbook-air.tail99999.ts.net.',
          PublicKey: 'nodekey:deadbeef',
          User: { LoginName: 'owner@example.com' },
        },
        {
          key: 'ts-real-iphone',
          name: 'iPhone 实机',
          connection: 'relay',
          relayRegion: '香港',
          lastHandshakeAt: '2026-11-19T14:59:00+08:00',
          latencyMs: 42,
        },
        {
          key: 'ts-real-nas',
          name: '存储节点',
          connection: 'offline',
          relayRegion: '东京', // ignored for offline
        },
      ],
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true, accepted: 3 });

    const ts1500 = (await t.get('/v1/homelab/tailnet')).body;
    expect(ts1500.demo).toBe(false);
    expect(ts1500.counts).toEqual({ direct: 1, relay: 1, offline: 1 });
    expect(ts1500.updatedLabel).toBe('0 秒前');
    expect(ts1500.nodes).toHaveLength(3);

    const macNode = ts1500.nodes.find((n: any) => n.key === 'ts-real-mac');
    expect(macNode).toMatchObject({
      key: 'ts-real-mac',
      name: 'MacBook Air 实机',
      device: { name: 'MacBook Air 实机' },
      connection: 'direct',
      connectionLabel: '直连',
      pathLabel: '直连点对点',
      lastHandshakeLabel: '18 秒前',
      latencyLabel: null,
    });
    const iphoneNode = ts1500.nodes.find((n: any) => n.key === 'ts-real-iphone');
    expect(iphoneNode).toMatchObject({
      key: 'ts-real-iphone',
      name: 'iPhone 实机',
      device: null,
      connection: 'relay',
      connectionLabel: '中继',
      pathLabel: 'DERP 香港',
      lastHandshakeLabel: '1 分钟前',
      latencyLabel: '42 ms',
    });
    const nasNode = ts1500.nodes.find((n: any) => n.key === 'ts-real-nas');
    expect(nasNode).toMatchObject({
      key: 'ts-real-nas',
      name: '存储节点',
      connection: 'offline',
      connectionLabel: '离线',
      pathLabel: '离线',
      lastHandshakeLabel: null,
      latencyLabel: null,
    });

    // Ensure no sensitive data was stored or returned.
    const rawResp = JSON.stringify(ts1500);
    for (const secret of ['100.64.0.10', '198.51.100.10', 'ts.net', 'nodekey:', 'owner@example.com']) {
      expect(rawResp).not.toContain(secret);
    }

    // Paths must remain completely untouched after tailnet-only ingest.
    const pathsAfter = (await t.get('/v1/homelab/network')).body;
    expect(pathsAfter.demo).toBe(false);
    expect(pathsAfter.exit).toMatchObject({ pathName: '代理服务', status: 'ok', latencyMs: 35 });
    expect(pathsAfter.paths.map((p: any) => `${p.key}:${p.status}:${p.latencyMs}`)).toEqual(['main:ok:10', 'proxy:ok:35']);

    // 2. Update at 15:05: iPhone recovers to direct, NAS comes online via DERP 新加坡.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:05:00+08:00'));
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:05:00+08:00',
      tailnet: [
        { key: 'ts-real-iphone', name: 'iPhone 实机', connection: 'direct', pathLabel: '直连点对点', lastHandshakeAt: '2026-11-19T15:04:50+08:00', latencyMs: 14 },
        { key: 'ts-real-nas', name: '存储节点', connection: 'relay', relayRegion: '新加坡', pathLabel: 'DERP 新加坡（归属中继）' },
      ],
    });

    // 3. Old replay from 15:02 must NOT rewind 15:05 state.
    await push('/v1/ingest/homelab/network', {
      at: '2026-11-19T15:02:00+08:00',
      tailnet: [
        { key: 'ts-real-iphone', name: '旧名称', connection: 'offline', pathLabel: '离线' },
      ],
    });

    const ts1505 = (await t.get('/v1/homelab/tailnet')).body;
    expect(ts1505.counts).toEqual({ direct: 2, relay: 1, offline: 0 });
    expect(ts1505.nodes.find((n: any) => n.key === 'ts-real-iphone')).toMatchObject({
      name: 'iPhone 实机',
      connection: 'direct',
      pathLabel: '直连点对点',
      lastHandshakeLabel: '10 秒前',
      latencyLabel: '14 ms',
    });
    expect(ts1505.nodes.find((n: any) => n.key === 'ts-real-nas')).toMatchObject({
      connection: 'relay',
      pathLabel: 'DERP 新加坡（归属中继）',
      lastHandshakeLabel: null,
      latencyLabel: null,
    });

    // 4. Stale state when collector stops reporting: updatedLabel advances cleanly.
    t.ctx.clock.pin(Date.parse('2026-11-19T15:05:30+08:00'));
    expect((await t.get('/v1/homelab/tailnet')).body.updatedLabel).toBe('30 秒前');
    t.ctx.clock.pin(Date.parse('2026-11-19T15:15:00+08:00'));
    expect((await t.get('/v1/homelab/tailnet')).body.updatedLabel).toBe('10 分钟前');
    t.ctx.clock.pin(Date.parse('2026-11-19T17:00:00+08:00'));
    expect((await t.get('/v1/homelab/tailnet')).body.updatedLabel).toBe('15:05');
  });

  it('enforces homelab-only token scope, read isolation, and revocation on tailnet-only /v1/ingest/homelab/network', async () => {
    const tsBody = {
      at: '2026-11-19T15:00:00+08:00',
      tailnet: [{ key: 'ts-scope-node', name: '范围节点', connection: 'direct', pathLabel: '直连点对点' }],
    };
    expect((await t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/network', payload: tsBody })).statusCode).toBe(401);

    const healthTok = await t.send('POST', '/v1/ingest-tokens', { name: 'tailnet health only', scopes: ['health'] });
    const wrongScope = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/homelab/network',
      headers: { authorization: `Bearer ${healthTok.body.token}` },
      payload: tsBody,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    const hlTok = await t.send('POST', '/v1/ingest-tokens', { name: 'tailnet homelab only', scopes: ['homelab'] });
    const hlHeaders = { authorization: `Bearer ${hlTok.body.token}` };
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network', headers: hlHeaders, payload: tsBody,
    })).statusCode).toBe(200);
    // Homelab ingest token cannot read owner tailnet view.
    expect((await t.app.inject({ method: 'GET', url: '/v1/homelab/tailnet', headers: hlHeaders })).statusCode).toBe(401);

    // Revoking immediately rejects subsequent tailnet uploads.
    expect((await t.send('DELETE', `/v1/ingest-tokens/${hlTok.body.id}`)).status).toBe(200);
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network', headers: hlHeaders, payload: tsBody,
    })).statusCode).toBe(401);
  });
});

it('keeps a second incident open when the first recovery or firing is replayed', async () => {
  const signal = (status: string, time: string) => push('/v1/ingest/homelab/events', { events: [{
    fingerprint: 'restart-cycle', title: '服务中断', status, at: `2026-11-19T${time}:00+08:00`,
  }] });
  await signal('firing', '12:00');
  await signal('resolved', '12:05');
  await signal('firing', '12:00');
  await signal('firing', '13:00');
  await signal('resolved', '12:05');
  const list = (await t.get('/v1/homelab/events')).body;
  expect(list.counts.pending).toBe(3);
  const mine = list.items.filter((x: any) => x.title === '服务中断');
  expect(mine).toHaveLength(2);
  const current = mine.find((x: any) => x.status === 'pending');
  const detail = (await t.get(`/v1/homelab/events/${current.id}`)).body;
  expect(detail.timeline.map((e: any) => e.label)).toEqual(['13:00 首次触发']);
  expect(detail.recoveredAt).toBeNull();
});

it('shows an ingest credential once across retries, including after the replay cache expires', async () => {
  const headers = { 'idempotency-key': 'agent-installation-003' };
  const issue = () => t.send('POST', '/v1/ingest-tokens', { name: '一次性', scopes: ['homelab'] }, headers);
  const first = await issue();
  expect(first.status).toBe(201);
  expect(first.body.token).toMatch(/^shi_/);
  const replay = await issue();
  expect(replay.status).toBe(200);
  expect(replay.body).toEqual({ id: first.body.id, scopes: ['homelab'] });
  const tokens = t.ctx.db.all('SELECT * FROM ingest_tokens WHERE name = ?', ['一次性']);
  const cache = t.ctx.db.all('SELECT * FROM idempotency_keys WHERE key = ?', [headers['idempotency-key']]);
  expect(JSON.stringify([tokens, cache])).not.toContain(first.body.token);
  t.ctx.db.run('DELETE FROM idempotency_keys WHERE key = ?', [headers['idempotency-key']]);
  expect((await issue()).body).toEqual(replay.body);
  expect(t.ctx.db.all('SELECT * FROM ingest_tokens WHERE name = ?', ['一次性'])).toEqual(tokens);
  const accepted = await t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/events',
    headers: { authorization: `Bearer ${first.body.token}` }, payload: { events: [{ fingerprint: 'token-check', title: '测试', status: 'resolved' }] } });
  expect(accepted.statusCode).toBe(200);
});

describe('自定义指标采样与事件趋势（POST /v1/ingest/homelab/samples）', () => {
  it('validates custom: prefix and timezone offset, normalizes timezones, deduplicates replays, inserts late points, isolates services, and respects the event window', async () => {
    // Rejects non-custom: series key and naive timestamps without timezone offset.
    expect((await push('/v1/ingest/homelab/samples', {
      series: [{ key: 'device:dev_win:cpu', points: [{ at: '2026-11-19T14:08:00+08:00', value: 50 }] }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/samples', {
      series: [{ key: 'custom:gw.p99_s', points: [{ at: '2026-11-19T14:08:00', value: 1.45 }] }],
    })).statusCode).toBe(400);

    // Open and resolve Event A explicitly linked to custom:gw-real.p99_s (14:08 -> 14:20 Beijing).
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'gw-real-p99',
        status: 'firing',
        title: '边缘网关 p99 延迟升高',
        service: 'edge-gateway',
        metric: 'p99 延迟',
        unit: 's',
        series: 'custom:gw-real.p99_s',
        summary: 'p99 延迟超过 1 s',
        at: '2026-11-19T14:08:00+08:00',
      }],
    });
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'gw-real-p99',
        status: 'resolved',
        title: '边缘网关 p99 延迟升高',
        summary: 'p99 延迟回落正常',
        at: '2026-11-19T14:20:00+08:00',
      }],
    });
    // Event B on another service at the exact same time, linked to its own series.
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'billing-p99',
        status: 'firing',
        title: '账单服务延迟升高',
        service: 'billing',
        metric: 'p99 延迟',
        unit: 's',
        series: 'custom:billing.p99_s',
        at: '2026-11-19T14:08:00+08:00',
      }, {
        fingerprint: 'billing-p99',
        status: 'resolved',
        title: '账单服务延迟升高',
        at: '2026-11-19T14:20:00+08:00',
      }],
    });

    // Window for Event A is [13:53:00+08:00, 14:30:00+08:00] inclusive.
    const batch1 = await push('/v1/ingest/homelab/samples', {
      series: [
        {
          key: 'custom:gw-real.p99_s',
          points: [
            { at: '2026-11-19T13:52:59+08:00', value: 9.99 }, // 1s before window -> excluded
            { at: '2026-11-19T13:53:00+08:00', value: 0.145 }, // exact start boundary -> included
            { at: '2026-11-19T14:08:00+08:00', value: 1.40 }, // +08:00
            { at: '2026-11-19T01:20:00-05:00', value: 0.155 }, // -05:00 => 14:20:00+08:00
            { at: '2026-11-19T06:30:00Z', value: 0.14 }, // UTC Z => exact end boundary 14:30:00+08:00
            { at: '2026-11-19T14:30:01+08:00', value: 8.88 }, // 1s after window -> excluded
          ],
        },
        {
          key: 'custom:billing.p99_s',
          points: [
            { at: '2026-11-19T14:08:00+08:00', value: 99.5 },
            { at: '2026-11-19T14:20:00+08:00', value: 88.25 },
          ],
        },
      ],
    });
    expect(batch1.statusCode).toBe(200);
    expect(batch1.json()).toEqual({ ok: true, accepted: 8 });

    // Duplicate replay at same instant (both +08:00 and equivalent UTC Z) + late-arriving peak point at 14:11.
    const batch2 = await push('/v1/ingest/homelab/samples', {
      series: [{
        key: 'custom:gw-real.p99_s',
        points: [
          { at: '2026-11-19T14:08:00+08:00', value: 1.45 }, // duplicate same tz
          { at: '2026-11-19T06:08:00Z', value: 1.452 }, // duplicate different tz (same epoch ms) -> idempotent overwrite
          { at: '2026-11-19T06:11:00Z', value: 1.825 }, // late-arriving peak after recovery
        ],
      }],
    });
    expect(batch2.statusCode).toBe(200);

    const allEvents = (await t.get('/v1/homelab/events')).body.items;
    const gwEvent = allEvents.find((e: any) => e.title === '边缘网关 p99 延迟升高');
    const billingEvent = allEvents.find((e: any) => e.title === '账单服务延迟升高');

    const gwDetail = (await t.get(`/v1/homelab/events/${gwEvent.id}`)).body;
    expect(gwDetail.trend).not.toBeNull();
    expect(gwDetail.trend.title).toBe('p99 延迟');
    expect(gwDetail.trend.unit).toBe('s');
    expect(gwDetail.trend.yMax).toBe(2.5);
    // Exactly 5 deduplicated chronological points within [13:53, 14:30]; no billing cross-contamination.
    expect(gwDetail.trend.points).toEqual([
      { at: '2026-11-19T13:53:00+08:00', time: '13:53', value: 0.145, note: null },
      { at: '2026-11-19T14:08:00+08:00', time: '14:08', value: 1.452, note: '14:08 触发' },
      { at: '2026-11-19T14:11:00+08:00', time: '14:11', value: 1.825, note: '峰值 1.83 s' },
      { at: '2026-11-19T14:20:00+08:00', time: '14:20', value: 0.155, note: '14:20 已恢复' },
      { at: '2026-11-19T14:30:00+08:00', time: '14:30', value: 0.14, note: null },
    ]);

    const billingDetail = (await t.get(`/v1/homelab/events/${billingEvent.id}`)).body;
    expect(billingDetail.trend.points.map((p: any) => [p.time, p.value])).toEqual([
      ['14:08', 99.5],
      ['14:20', 88.25],
    ]);
  });

  it('keeps empty state when unlinked or fewer than 2 points exist, preserves small-value precision, and supports explicit linking on update/Alertmanager', async () => {
    t.ctx.clock.pin(Date.parse('2026-11-19T15:10:00+08:00'));
    await push('/v1/ingest/homelab/samples', {
      series: [{
        key: 'custom:sparse.err_ratio',
        points: [{ at: '2026-11-19T15:00:00+08:00', value: 0.0012 }],
      }],
    });

    // Event without explicit series keeps trend: null even though custom samples exist at the same time.
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'unlinked-evt',
        status: 'firing',
        title: '未关联序列事件',
        service: 'worker',
        at: '2026-11-19T15:00:00+08:00',
      }],
    });
    // Event linked to sparse series with only 1 point keeps trend: null (never fabricates a second point).
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'sparse-evt',
        status: 'firing',
        title: '错误率波动',
        service: 'worker',
        metric: '错误率',
        unit: '',
        series: 'custom:sparse.err_ratio',
        at: '2026-11-19T15:00:00+08:00',
      }],
    });

    const list = (await t.get('/v1/homelab/events')).body.items;
    const unlinked = list.find((e: any) => e.title === '未关联序列事件');
    const sparse = list.find((e: any) => e.title === '错误率波动');
    expect((await t.get(`/v1/homelab/events/${unlinked.id}`)).body.trend).toBeNull();
    expect((await t.get(`/v1/homelab/events/${sparse.id}`)).body.trend).toBeNull();

    // Arriving 2nd point activates trend and preserves small-value precision (< 0.01).
    await push('/v1/ingest/homelab/samples', {
      series: [{
        key: 'custom:sparse.err_ratio',
        points: [{ at: '2026-11-19T15:00:00.875+08:00', value: 0.0045 }],
      }],
    });
    const sparseDetail = (await t.get(`/v1/homelab/events/${sparse.id}`)).body;
    expect(sparseDetail.trend).toMatchObject({ title: '错误率', unit: '', yMax: 0.005 });
    expect(sparseDetail.trend.points).toEqual([
      { at: '2026-11-19T15:00:00+08:00', time: '15:00', value: 0.0012, note: '15:00 触发' },
      { at: '2026-11-19T15:00:00.875+08:00', time: '15:00', value: 0.0045, note: '峰值 0.0045' },
    ]);
    // Unlinked event still stays null.
    expect((await t.get(`/v1/homelab/events/${unlinked.id}`)).body.trend).toBeNull();

    // Alertmanager webhook with stonehouse_series explicitly links custom series; without it stays null.
    await push('/v1/ingest/homelab/samples', {
      series: [{
        key: 'custom:am.queue_depth',
        points: [
          { at: '2026-11-19T15:00:00+08:00', value: 12 },
          { at: '2026-11-19T15:04:00+08:00', value: 64 },
        ],
      }],
    });
    await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      alerts: [
        {
          status: 'firing',
          labels: { alertname: 'QueueBacklog', job: 'worker', stonehouse_series: 'custom:am.queue_depth', stonehouse_unit: '条' },
          annotations: { summary: '队列积压（关联曲线）' },
          startsAt: '2026-11-19T07:00:00Z',
          fingerprint: 'am-linked',
        },
        {
          status: 'firing',
          labels: { alertname: 'QueueBacklogNoSeries', job: 'worker' },
          annotations: { summary: '队列积压（未关联曲线）' },
          startsAt: '2026-11-19T07:00:00Z',
          fingerprint: 'am-unlinked',
        },
      ],
    });
    const afterAm = (await t.get('/v1/homelab/events')).body.items;
    const amLinked = afterAm.find((e: any) => e.title === '队列积压（关联曲线）');
    const amUnlinked = afterAm.find((e: any) => e.title === '队列积压（未关联曲线）');
    expect((await t.get(`/v1/homelab/events/${amLinked.id}`)).body.trend.points.map((p: any) => p.value)).toEqual([12, 64]);
    expect((await t.get(`/v1/homelab/events/${amUnlinked.id}`)).body.trend).toBeNull();
  });

  it('enforces homelab-only token scope and revocation on /v1/ingest/homelab/samples', async () => {
    const sampleBody = { series: [{ key: 'custom:auth.check', points: [{ at: '2026-11-19T14:00:00+08:00', value: 1.5 }] }] };
    expect((await t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/samples', payload: sampleBody })).statusCode).toBe(401);

    const fpTok = await t.send('POST', '/v1/ingest-tokens', { name: 'footprints only', scopes: ['footprints'] });
    const wrong = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/homelab/samples',
      headers: { authorization: `Bearer ${fpTok.body.token}` },
      payload: sampleBody,
    });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().error.code).toBe('TOKEN_SCOPE');

    const hlTok = await t.send('POST', '/v1/ingest-tokens', { name: 'samples homelab only', scopes: ['homelab'] });
    const hlHeaders = { authorization: `Bearer ${hlTok.body.token}` };
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/samples', headers: hlHeaders, payload: sampleBody,
    })).statusCode).toBe(200);
    // Cannot read owner events or write footprints with homelab-only token.
    expect((await t.app.inject({ method: 'GET', url: '/v1/homelab/events', headers: hlHeaders })).statusCode).toBe(401);
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/footprints', headers: hlHeaders, payload: { visits: [{ place: '测试地点' }] },
    })).statusCode).toBe(403);

    // Revoking immediately rejects subsequent sample uploads.
    expect((await t.send('DELETE', `/v1/ingest-tokens/${hlTok.body.id}`)).status).toBe(200);
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/samples', headers: hlHeaders, payload: sampleBody,
    })).statusCode).toBe(401);
  });
});

describe('通用事件上报（POST /v1/ingest/homelab/events）', () => {
  it('validates timezone offset and non-blank fields, deduplicates repeated firing without polluting timeline, preserves summary/detail/labels, and resolves with source timestamps', async () => {
    // Rejects naive timestamp without timezone offset, blank fingerprint/title, and invalid series prefix.
    expect((await push('/v1/ingest/homelab/events', {
      events: [{ fingerprint: 'tz-check', status: 'firing', title: '无时区时间', at: '2026-11-19T14:08:00' }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/events', {
      events: [{ fingerprint: '   ', status: 'firing', title: '空白指纹', at: '2026-11-19T14:08:00+08:00' }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/events', {
      events: [{ fingerprint: 'blank-title', status: 'firing', title: '   ', at: '2026-11-19T14:08:00+08:00' }],
    })).statusCode).toBe(400);
    expect((await push('/v1/ingest/homelab/events', {
      events: [{ fingerprint: 'bad-series', status: 'firing', title: '非法序列', series: 'invalid:foo', at: '2026-11-19T14:08:00+08:00' }],
    })).statusCode).toBe(400);

    const before = (await t.get('/v1/homelab/events')).body.counts;

    // 1. First firing in UTC Z (06:08:00Z => 14:08:00+08:00).
    const first = await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'edge-gw-latency',
        status: 'firing',
        title: '边缘网关接口延迟',
        service: 'edge-gateway',
        metric: 'p99 延迟',
        unit: 's',
        summary: 'API 网关 p99 延迟升高',
        detail: '首次检测到延迟 1.45 s',
        currentLabel: '1.45 s',
        at: '2026-11-19T06:08:00Z',
      }],
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true, accepted: 1 });

    // 2. Exact duplicate replay at same instant in +08:00 => idempotent no-op (accepted: 0, no extra timeline node).
    const exactDup = await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: ' edge-gw-latency ',
        status: 'firing',
        title: '边缘网关接口延迟',
        service: 'edge-gateway',
        summary: 'API 网关 p99 延迟升高',
        detail: '首次检测到延迟 1.45 s',
        currentLabel: '1.45 s',
        at: '2026-11-19T14:08:00+08:00',
      }],
    });
    expect(exactDup.statusCode).toBe(200);
    expect(exactDup.json()).toEqual({ ok: true, accepted: 0 });

    // 3. Repeat keepalive firing at 14:10 with empty summary => preserves existing summary, does NOT duplicate timeline.
    const repeat = await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'edge-gw-latency',
        status: 'firing',
        title: '边缘网关接口延迟',
        summary: '',
        at: '2026-11-19T14:10:00+08:00',
      }],
    });
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json()).toEqual({ ok: true, accepted: 1 });

    const during = (await t.get('/v1/homelab/events')).body;
    expect(during.counts).toEqual({
      pending: before.pending + 1,
      recovered: before.recovered,
      total: before.total + 1,
    });
    const active = during.items.find((e: any) => e.title === '边缘网关接口延迟');
    expect(active).toMatchObject({
      status: 'pending',
      statusLabel: '待处理',
      service: 'edge-gateway',
      source: 'generic',
      summary: 'API 网关 p99 延迟升高',
      startedAt: '2026-11-19T14:08:00+08:00',
      recoveredAt: null,
    });
    const activeDetail = (await t.get(`/v1/homelab/events/${active.id}`)).body;
    expect(activeDetail.timeline).toHaveLength(1);
    expect(activeDetail.timeline[0]).toMatchObject({
      at: '2026-11-19T14:08:00+08:00',
      label: '14:08 首次触发',
      detail: '首次检测到延迟 1.45 s',
    });
    expect(activeDetail.trend).toBeNull();

    // 4. State update with changed detail only (summary unchanged) => records a single 'updated' node.
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'edge-gw-latency',
        status: 'firing',
        title: '边缘网关接口延迟',
        summary: 'API 网关 p99 延迟升高',
        detail: '上游连接池自动回收，延迟回落至 420 ms',
        peakLabel: '1.82 s',
        at: '2026-11-19T14:16:00+08:00',
      }],
    });
    // Exact replay of that update must NOT add a duplicate node.
    const dupUpdate = await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'edge-gw-latency',
        status: 'firing',
        title: '边缘网关接口延迟',
        summary: 'API 网关 p99 延迟升高',
        detail: '上游连接池自动回收，延迟回落至 420 ms',
        peakLabel: '1.82 s',
        at: '2026-11-19T14:16:00+08:00',
      }],
    });
    expect(dupUpdate.json()).toEqual({ ok: true, accepted: 0 });

    // 5. Resolve using -05:00 source time (01:20:00-05:00 => 14:20:00+08:00) with empty summary (must not wipe summary).
    const resolved = await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'edge-gw-latency',
        status: 'resolved',
        title: '边缘网关接口延迟',
        summary: '',
        detail: '延迟恢复至 146 ms，持续 12 分钟恢复正常',
        currentLabel: '146 ms',
        at: '2026-11-19T01:20:00-05:00',
      }],
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json()).toEqual({ ok: true, accepted: 1 });

    // 6. Duplicate resolved is ignored.
    const dupResolved = await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'edge-gw-latency',
        status: 'resolved',
        title: '边缘网关接口延迟',
        at: '2026-11-19T14:20:00+08:00',
      }],
    });
    expect(dupResolved.json()).toEqual({ ok: true, accepted: 0 });

    const after = (await t.get('/v1/homelab/events')).body;
    expect(after.counts).toEqual({
      pending: before.pending,
      recovered: before.recovered + 1,
      total: before.total + 1,
    });
    const detail = (await t.get(`/v1/homelab/events/${active.id}`)).body;
    expect(detail).toMatchObject({
      id: active.id,
      status: 'recovered',
      statusLabel: '已恢复',
      summary: 'API 网关 p99 延迟升高',
      peakLabel: '1.82 s',
      currentLabel: '146 ms',
      startedAt: '2026-11-19T14:08:00+08:00',
      recoveredAt: '2026-11-19T14:20:00+08:00',
      durationLabel: '持续 12 分钟',
      trend: null,
    });
    expect(detail.timeline.map((x: any) => [x.label, x.detail])).toEqual([
      ['14:08 首次触发', '首次检测到延迟 1.45 s'],
      ['14:16 状态更新', '上游连接池自动回收，延迟回落至 420 ms'],
      ['14:20 已恢复', '延迟恢复至 146 ms，持续 12 分钟恢复正常'],
    ]);
  });

  it('isolates two concurrent events, opens a new incident cycle after recovery, blocks late resolved/firing from closing new or sibling incidents, and preserves empty curve when unlinked', async () => {
    const before = (await t.get('/v1/homelab/events')).body.counts;

    // Upload real samples ONLY for Event A (cycle 1 & cycle 2 windows); Event B has no series/samples.
    await push('/v1/ingest/homelab/samples', {
      series: [{
        key: 'custom:evt-cycle.p99_s',
        points: [
          { at: '2026-11-19T12:00:00+08:00', value: 1.5 },
          { at: '2026-11-19T12:05:00+08:00', value: 0.2 },
          { at: '2026-11-19T13:00:00+08:00', value: 2.1 },
          { at: '2026-11-19T13:12:00+08:00', value: 0.18 },
        ],
      }],
    });

    // Cycle 1 of Event A (12:00 -> 12:05) + concurrent Event B (12:02, no series).
    await push('/v1/ingest/homelab/events', {
      events: [
        {
          fingerprint: 'svc-a-latency',
          status: 'firing',
          title: '服务 A 延迟过高',
          service: 'svc-a',
          metric: 'p99 延迟',
          unit: 's',
          series: 'custom:evt-cycle.p99_s',
          summary: '第一次延迟告警',
          at: '2026-11-19T12:00:00+08:00',
        },
        {
          fingerprint: 'svc-b-disk',
          status: 'firing',
          title: '服务 B 队列积压',
          service: 'svc-b',
          metric: '积压任务',
          summary: '队列超过阈值',
          at: '2026-11-19T12:02:00+08:00',
        },
      ],
    });
    expect((await t.get('/v1/homelab/events')).body.counts.pending).toBe(before.pending + 2);

    // Resolve Event A cycle 1 at 12:05; Event B MUST remain pending.
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'svc-a-latency',
        status: 'resolved',
        title: '服务 A 延迟过高',
        summary: '第一次延迟恢复',
        at: '2026-11-19T12:05:00+08:00',
      }],
    });
    const afterCycle1 = (await t.get('/v1/homelab/events')).body;
    expect(afterCycle1.counts).toEqual({
      pending: before.pending + 1,
      recovered: before.recovered + 1,
      total: before.total + 2,
    });
    const evtA1 = afterCycle1.items.find((e: any) => e.title === '服务 A 延迟过高')!;
    const evtB = afterCycle1.items.find((e: any) => e.title === '服务 B 队列积压')!;
    expect(evtA1.status).toBe('recovered');
    expect(evtB.status).toBe('pending');

    // Late firing from Cycle 1 (12:03 <= 12:05) must NOT reopen Cycle 1 or create a phantom cycle.
    const lateFireClosed = await push('/v1/ingest/homelab/events', {
      events: [{ fingerprint: 'svc-a-latency', status: 'firing', title: '服务 A 延迟过高', at: '2026-11-19T12:03:00+08:00' }],
    });
    expect(lateFireClosed.json()).toEqual({ ok: true, accepted: 0 });

    // Re-trigger same fingerprint at 13:00 => MUST open a brand-new incident cycle (evtA2), leaving evtA1 intact.
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'svc-a-latency',
        status: 'firing',
        title: '服务 A 延迟过高',
        service: 'svc-a',
        metric: 'p99 延迟',
        unit: 's',
        series: 'custom:evt-cycle.p99_s',
        summary: '第二次延迟告警',
        at: '2026-11-19T13:00:00+08:00',
      }],
    });
    const afterCycle2Open = (await t.get('/v1/homelab/events')).body;
    expect(afterCycle2Open.counts.pending).toBe(before.pending + 2);
    const allA = afterCycle2Open.items.filter((e: any) => e.title === '服务 A 延迟过高');
    expect(allA).toHaveLength(2);
    const evtA2 = allA.find((e: any) => e.id !== evtA1.id)!;
    expect(evtA2.status).toBe('pending');

    // Late resolved from Cycle 1 (12:05 and 12:59) + late firing (12:04) MUST be ignored and NEVER close evtA2 or evtB!
    const lateSignals = await push('/v1/ingest/homelab/events', {
      events: [
        { fingerprint: 'svc-a-latency', status: 'resolved', title: '服务 A 延迟过高', at: '2026-11-19T12:05:00+08:00' },
        { fingerprint: 'svc-a-latency', status: 'resolved', title: '服务 A 延迟过高', at: '2026-11-19T12:59:59+08:00' },
        { fingerprint: 'svc-a-latency', status: 'firing', title: '服务 A 延迟过高', summary: '迟到重试', at: '2026-11-19T12:04:00+08:00' },
      ],
    });
    expect(lateSignals.json()).toEqual({ ok: true, accepted: 0 });

    expect((await t.get(`/v1/homelab/events/${evtA2.id}`)).body).toMatchObject({
      status: 'pending',
      recoveredAt: null,
      summary: '第二次延迟告警',
    });
    expect((await t.get(`/v1/homelab/events/${evtB.id}`)).body).toMatchObject({
      status: 'pending',
      recoveredAt: null,
      trend: null,
    });

    // Resolve Cycle 2 at 13:12; verify evtA1 (12:00..12:05) and evtA2 (13:00..13:12) keep separate histories & trends, while evtB stays pending.
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'svc-a-latency',
        status: 'resolved',
        title: '服务 A 延迟过高',
        summary: '第二次延迟恢复',
        at: '2026-11-19T13:12:00+08:00',
      }],
    });
    const d1 = (await t.get(`/v1/homelab/events/${evtA1.id}`)).body;
    const d2 = (await t.get(`/v1/homelab/events/${evtA2.id}`)).body;
    expect(d1).toMatchObject({
      startedAt: '2026-11-19T12:00:00+08:00',
      recoveredAt: '2026-11-19T12:05:00+08:00',
      durationLabel: '持续 5 分钟',
      summary: '第一次延迟恢复',
    });
    expect(d1.trend.points.map((p: any) => [p.time, p.value])).toEqual([['12:00', 1.5], ['12:05', 0.2]]);
    expect(d2).toMatchObject({
      startedAt: '2026-11-19T13:00:00+08:00',
      recoveredAt: '2026-11-19T13:12:00+08:00',
      durationLabel: '持续 12 分钟',
      summary: '第二次延迟恢复',
    });
    expect(d2.trend.points.map((p: any) => [p.time, p.value])).toEqual([['13:00', 2.1], ['13:12', 0.18]]);

    // Event B resolves cleanly at 13:20 with empty curve (no samples).
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'svc-b-disk',
        status: 'resolved',
        title: '服务 B 队列积压',
        summary: '队列清空',
        at: '2026-11-19T13:20:00+08:00',
      }],
    });
    const dB = (await t.get(`/v1/homelab/events/${evtB.id}`)).body;
    expect(dB).toMatchObject({
      status: 'recovered',
      startedAt: '2026-11-19T12:02:00+08:00',
      recoveredAt: '2026-11-19T13:20:00+08:00',
      trend: null,
    });
  });

  it('keeps manual resolve chronological when source time is ahead of server clock and enforces homelab-only token scope/revocation on /v1/ingest/homelab/events', async () => {
    // Source time 14:50 while pinned server clock is 13:40 => manual resolve clamps to >= updated_at.
    t.ctx.clock.pin(Date.parse('2026-11-19T13:40:00+08:00'));
    await push('/v1/ingest/homelab/events', {
      events: [{
        fingerprint: 'clock-skew-evt',
        status: 'firing',
        title: '源时钟超前事件',
        service: 'monitor',
        at: '2026-11-19T14:50:00+08:00',
      }],
    });
    const skewed = (await t.get('/v1/homelab/events')).body.items.find((e: any) => e.title === '源时钟超前事件')!;
    const manualRes = await t.send('POST', `/v1/homelab/events/${skewed.id}/resolve`, { note: '值班确认已处理' });
    expect(manualRes.body.statusLabel).toBe('手动已处理');
    expect(Date.parse(manualRes.body.recoveredAt)).toBeGreaterThanOrEqual(Date.parse(manualRes.body.startedAt));
    expect(manualRes.body.timeline.map((x: any) => x.kind)).toEqual(['triggered', 'resolved_manually']);

    // Token scope & revocation enforcement on /v1/ingest/homelab/events.
    const eventBody = { events: [{ fingerprint: 'scope-evt', status: 'firing', title: '权限校验事件', at: '2026-11-19T14:00:00+08:00' }] };
    expect((await t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/events', payload: eventBody })).statusCode).toBe(401);

    const healthTok = await t.send('POST', '/v1/ingest-tokens', { name: 'events health only', scopes: ['health'] });
    const wrongScope = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/homelab/events',
      headers: { authorization: `Bearer ${healthTok.body.token}` },
      payload: eventBody,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    const hlTok = await t.send('POST', '/v1/ingest-tokens', { name: 'events homelab only', scopes: ['homelab'] });
    const hlHeaders = { authorization: `Bearer ${hlTok.body.token}` };
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/events', headers: hlHeaders, payload: eventBody,
    })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/v1/homelab/events', headers: hlHeaders })).statusCode).toBe(401);

    expect((await t.send('DELETE', `/v1/ingest-tokens/${hlTok.body.id}`)).status).toBe(200);
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/events', headers: hlHeaders, payload: eventBody,
    })).statusCode).toBe(401);
  });
});

describe('Prometheus Alertmanager Webhook（POST /v1/ingest/homelab/alertmanager）', () => {
  it('handles firing -> repeat -> recovery idempotently, ignores 0001-01-01 endsAt sentinels, and strips unrelated/sensitive labels', async () => {
    t.ctx.clock.pin(Date.parse('2026-11-19T14:25:00+08:00'));
    const before = (await t.get('/v1/homelab/events')).body.counts;

    // 1. First firing with Alertmanager zero-time endsAt sentinel & extra sensitive labels/URLs.
    const fire1 = await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      groupKey: '{}:{alertname="DiskHigh"}',
      status: 'firing',
      receiver: 'stonehouse-homelab',
      groupLabels: { alertname: 'DiskHigh', secret_env: 'prod-secret' },
      commonLabels: { alertname: 'DiskHigh', instance: '10.20.30.40:9100', api_token: 'tok-leak' },
      externalURL: 'http://alertmanager.internal:9093',
      alerts: [{
        status: 'firing',
        labels: {
          alertname: 'DiskHigh',
          service: 'nas-storage',
          instance: '10.20.30.40:9100',
          secret_token: 'super-secret-value',
          internal_ip: '192.168.88.9',
        },
        annotations: {
          summary: 'NAS 磁盘使用率过高',
          description: '根分区使用率 91%',
          runbook_secret: 'do-not-store',
        },
        startsAt: '2026-11-19T06:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        generatorURL: 'http://prometheus.internal:9090/graph?g0.expr=secret',
        fingerprint: 'am-disk-high-01',
      }],
    });
    expect(fire1.statusCode).toBe(200);
    expect(fire1.json()).toEqual({ ok: true, accepted: 1 });

    // 2. Exact repeat notification (same startsAt & unchanged annotations) => idempotent no-op, pending count unchanged.
    const repeatSame = await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'firing',
      alerts: [{
        status: 'firing',
        labels: { alertname: 'DiskHigh', service: 'nas-storage' },
        annotations: { summary: 'NAS 磁盘使用率过高', description: '根分区使用率 91%' },
        startsAt: '2026-11-19T06:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-disk-high-01',
      }],
    });
    expect(repeatSame.statusCode).toBe(200);
    expect(repeatSame.json()).toEqual({ ok: true, accepted: 0 });

    // 3. Repeat notification with updated description => still 1 event, records a single state update.
    const repeatUpdated = await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'firing',
      alerts: [{
        status: 'firing',
        labels: { alertname: 'DiskHigh', service: 'nas-storage' },
        annotations: { summary: 'NAS 磁盘使用率过高', description: '根分区使用率 94%' },
        startsAt: '2026-11-19T06:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-disk-high-01',
      }],
    });
    expect(repeatUpdated.statusCode).toBe(200);
    expect(repeatUpdated.json()).toEqual({ ok: true, accepted: 1 });

    const during = (await t.get('/v1/homelab/events')).body;
    expect(during.counts).toEqual({
      pending: before.pending + 1,
      recovered: before.recovered,
      total: before.total + 1,
    });
    const active = during.items.find((e: any) => e.title === 'NAS 磁盘使用率过高')!;
    expect(active).toMatchObject({
      status: 'pending',
      statusLabel: '待处理',
      service: 'nas-storage',
      source: 'alertmanager',
      startedAt: '2026-11-19T14:00:00+08:00',
      recoveredAt: null,
      summary: '根分区使用率 94%',
    });

    // Ensure no unrelated/sensitive labels or internal URLs leaked into API response or DB row.
    const activeDetail = (await t.get(`/v1/homelab/events/${active.id}`)).body;
    const rawRow = t.ctx.db.get('SELECT * FROM hl_events WHERE id = ?', [active.id]);
    const serialized = JSON.stringify({ activeDetail, rawRow });
    for (const leaked of ['10.20.30.40', '192.168.88.9', 'super-secret-value', 'tok-leak', 'prod-secret', 'do-not-store', 'alertmanager.internal', 'prometheus.internal', '0001-01-01']) {
      expect(serialized).not.toContain(leaked);
    }
    expect(activeDetail.timeline.map((x: any) => [x.label, x.detail])).toEqual([
      ['14:00 首次触发', '根分区使用率 91%'],
      ['14:00 状态更新', '根分区使用率 94%'],
    ]);

    // 4. Recovery with real endsAt drops pending count back down.
    const res1 = await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'resolved',
      alerts: [{
        status: 'resolved',
        labels: { alertname: 'DiskHigh', service: 'nas-storage' },
        annotations: { summary: '   ', description: '   ' }, // blank annotations must not wipe summary or fail validation
        startsAt: '2026-11-19T06:00:00Z',
        endsAt: '2026-11-19T06:15:00Z',
        fingerprint: 'am-disk-high-01',
      }],
    });
    expect(res1.statusCode).toBe(200);
    expect(res1.json()).toEqual({ ok: true, accepted: 1 });

    // Duplicate resolved is ignored.
    expect((await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'resolved',
      alerts: [{
        status: 'resolved',
        labels: { alertname: 'DiskHigh', service: 'nas-storage' },
        annotations: {},
        startsAt: '2026-11-19T06:00:00Z',
        endsAt: '2026-11-19T06:15:00Z',
        fingerprint: 'am-disk-high-01',
      }],
    })).json()).toEqual({ ok: true, accepted: 0 });

    const after = (await t.get('/v1/homelab/events')).body;
    expect(after.counts).toEqual({
      pending: before.pending,
      recovered: before.recovered + 1,
      total: before.total + 1,
    });
    const resolvedDetail = (await t.get(`/v1/homelab/events/${active.id}`)).body;
    expect(resolvedDetail).toMatchObject({
      status: 'recovered',
      statusLabel: '已恢复',
      startedAt: '2026-11-19T14:00:00+08:00',
      recoveredAt: '2026-11-19T14:15:00+08:00',
      durationLabel: '持续 15 分钟',
      summary: '根分区使用率 94%',
    });
    expect(resolvedDetail.timeline.map((x: any) => x.label)).toEqual([
      '14:00 首次触发',
      '14:00 状态更新',
      '14:15 已恢复',
    ]);

    // 5. Resolved alert with sentinel endsAt ("0001-01-01T00:00:00Z") falls back to server clock (14:25), never 0001-01-01 or startsAt.
    await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'firing',
      alerts: [{
        status: 'firing',
        labels: { alertname: 'SentinelEndsAt', service: 'probe' },
        annotations: { summary: '零值结束时间测试' },
        startsAt: '2026-11-19T06:20:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-sentinel-ends',
      }],
    });
    await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'resolved',
      alerts: [{
        status: 'resolved',
        labels: { alertname: 'SentinelEndsAt', service: 'probe' },
        annotations: {},
        startsAt: '2026-11-19T06:20:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-sentinel-ends',
      }],
    });
    const sentinelEvt = (await t.get('/v1/homelab/events')).body.items.find((e: any) => e.title === '零值结束时间测试')!;
    expect(sentinelEvt).toMatchObject({
      status: 'recovered',
      startedAt: '2026-11-19T14:20:00+08:00',
      recoveredAt: '2026-11-19T14:25:00+08:00',
      durationLabel: '持续 5 分钟',
    });
  });

  it('resolves only the resolved alert within a firing group without letting group status override sibling alerts, and isolates missing-fingerprint alerts by labels', async () => {
    const before = (await t.get('/v1/homelab/events')).body.counts;

    // Both alerts in the same Alertmanager group start firing at 12:00 (no fingerprint field -> deterministic label hash).
    const batchFire = await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      groupKey: '{}:{alertname="ServiceLatencyHigh"}',
      status: 'firing',
      groupLabels: { alertname: 'ServiceLatencyHigh' },
      alerts: [
        {
          status: 'firing',
          labels: { alertname: 'ServiceLatencyHigh', job: 'homelab', service: 'api-alpha', instance: '10.0.1.11:8080' },
          annotations: { summary: 'Alpha 接口延迟升高', description: 'p99 1.6 s' },
          startsAt: '2026-11-19T04:00:00Z',
          endsAt: '0001-01-01T00:00:00Z',
        },
        {
          status: 'firing',
          labels: { alertname: 'ServiceLatencyHigh', job: 'homelab', service: 'api-beta', instance: '10.0.1.12:8080' },
          annotations: { summary: 'Beta 接口延迟升高', description: 'p99 2.1 s' },
          startsAt: '2026-11-19T04:00:00Z',
          endsAt: '0001-01-01T00:00:00Z',
        },
      ],
    });
    expect(batchFire.statusCode).toBe(200);
    expect(batchFire.json()).toEqual({ ok: true, accepted: 2 });
    expect((await t.get('/v1/homelab/events')).body.counts.pending).toBe(before.pending + 2);

    // Partial recovery in same group: group-level status is STILL "firing", alerts[0] is "resolved", alerts[1] is "firing".
    const partialResolve = await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      groupKey: '{}:{alertname="ServiceLatencyHigh"}',
      status: 'firing',
      alerts: [
        {
          status: 'resolved',
          // Same labels in different key order must match the exact same fallback fingerprint.
          labels: { instance: '10.0.1.11:8080', service: 'api-alpha', job: 'homelab', alertname: 'ServiceLatencyHigh' },
          annotations: { summary: 'Alpha 接口延迟升高', description: 'p99 已回落至 120 ms' },
          startsAt: '2026-11-19T04:00:00Z',
          endsAt: '2026-11-19T04:08:00Z',
        },
        {
          status: 'firing',
          labels: { alertname: 'ServiceLatencyHigh', job: 'homelab', service: 'api-beta', instance: '10.0.1.12:8080' },
          annotations: { summary: 'Beta 接口延迟升高', description: 'p99 2.1 s' },
          startsAt: '2026-11-19T04:00:00Z',
          endsAt: '0001-01-01T00:00:00Z',
        },
      ],
    });
    expect(partialResolve.statusCode).toBe(200);
    expect(partialResolve.json()).toEqual({ ok: true, accepted: 1 }); // alpha resolved; beta unchanged duplicate

    const afterPartial = (await t.get('/v1/homelab/events')).body;
    expect(afterPartial.counts).toEqual({
      pending: before.pending + 1,
      recovered: before.recovered + 1,
      total: before.total + 2,
    });
    const alpha = afterPartial.items.find((e: any) => e.title === 'Alpha 接口延迟升高')!;
    const beta = afterPartial.items.find((e: any) => e.title === 'Beta 接口延迟升高')!;
    expect(alpha).toMatchObject({
      status: 'recovered',
      statusLabel: '已恢复',
      startedAt: '2026-11-19T12:00:00+08:00',
      recoveredAt: '2026-11-19T12:08:00+08:00',
      durationLabel: '持续 8 分钟',
    });
    expect(beta).toMatchObject({
      status: 'pending',
      statusLabel: '待处理',
      startedAt: '2026-11-19T12:00:00+08:00',
      recoveredAt: null,
    });

    // Fallback fingerprint must NOT store raw instance IP in hl_events.fingerprint.
    const betaRow = t.ctx.db.get<{ fingerprint: string }>('SELECT fingerprint FROM hl_events WHERE id = ?', [beta.id])!;
    expect(betaRow.fingerprint).toMatch(/^alertmanager:labels:[A-Za-z0-9_-]{16}$/);
    expect(betaRow.fingerprint).not.toContain('10.0.1.12');

    // Even if group-level status says "resolved", a sibling alert marked "firing" stays pending.
    await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'resolved',
      alerts: [
        {
          status: 'firing',
          labels: { alertname: 'ServiceLatencyHigh', job: 'homelab', service: 'api-beta', instance: '10.0.1.12:8080' },
          annotations: { summary: 'Beta 接口延迟升高', description: 'p99 仍为 2.3 s' },
          startsAt: '2026-11-19T04:00:00Z',
          endsAt: '0001-01-01T00:00:00Z',
        },
      ],
    });
    const betaStillOpen = (await t.get(`/v1/homelab/events/${beta.id}`)).body;
    expect(betaStillOpen).toMatchObject({ status: 'pending', recoveredAt: null, summary: 'p99 仍为 2.3 s' });
    expect(betaStillOpen.timeline.some((x: any) => x.kind === 'resolved')).toBe(false);
  });

  it('opens a new incident cycle with its own timeline after recovery and blocks late resolved from closing the new cycle', async () => {
    const before = (await t.get('/v1/homelab/events')).body.counts;

    // Cycle 1: 12:00 -> 12:10
    await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'firing',
      alerts: [{
        status: 'firing',
        labels: { alertname: 'BackupFailed', service: 'backup' },
        annotations: { summary: '备份任务失败', description: '第 1 次失败' },
        startsAt: '2026-11-19T04:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-cycle-fp',
      }],
    });
    await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'resolved',
      alerts: [{
        status: 'resolved',
        labels: { alertname: 'BackupFailed', service: 'backup' },
        annotations: { summary: '备份任务失败', description: '第 1 次恢复' },
        startsAt: '2026-11-19T04:00:00Z',
        endsAt: '2026-11-19T04:10:00Z',
        fingerprint: 'am-cycle-fp',
      }],
    });

    const cycle1 = (await t.get('/v1/homelab/events')).body.items.find((e: any) => e.title === '备份任务失败')!;
    expect(cycle1.status).toBe('recovered');

    // Late firing from Cycle 1 must NOT reopen or create a new cycle.
    expect((await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'firing',
      alerts: [{
        status: 'firing',
        labels: { alertname: 'BackupFailed', service: 'backup' },
        annotations: { summary: '备份任务失败', description: '第 1 次迟到触发' },
        startsAt: '2026-11-19T04:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-cycle-fp',
      }],
    })).json()).toEqual({ ok: true, accepted: 0 });

    // Cycle 2: same fingerprint, new startsAt 13:00 => opens a distinct event with its own timeline.
    const cycle2Fire = await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'firing',
      alerts: [{
        status: 'firing',
        labels: { alertname: 'BackupFailed', service: 'backup' },
        annotations: { summary: '备份任务失败', description: '第 2 次失败' },
        startsAt: '2026-11-19T05:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-cycle-fp',
      }],
    });
    expect(cycle2Fire.json()).toEqual({ ok: true, accepted: 1 });

    // Late resolved from Cycle 1 (endsAt 12:10) arrives after Cycle 2 opened => MUST be ignored!
    const lateResolved = await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'resolved',
      alerts: [{
        status: 'resolved',
        labels: { alertname: 'BackupFailed', service: 'backup' },
        annotations: { summary: '备份任务失败', description: '第 1 次迟到恢复' },
        startsAt: '2026-11-19T04:00:00Z',
        endsAt: '2026-11-19T04:10:00Z',
        fingerprint: 'am-cycle-fp',
      }],
    });
    expect(lateResolved.json()).toEqual({ ok: true, accepted: 0 });

    const list = (await t.get('/v1/homelab/events')).body;
    expect(list.counts.pending).toBe(before.pending + 1);
    const allCycles = list.items.filter((e: any) => e.title === '备份任务失败');
    expect(allCycles).toHaveLength(2);
    const cycle2 = allCycles.find((e: any) => e.id !== cycle1.id)!;
    expect(cycle2).toMatchObject({ status: 'pending', startedAt: '2026-11-19T13:00:00+08:00', recoveredAt: null });

    // Resolve Cycle 2 at 13:18 and verify both cycles keep completely separate timelines.
    await push('/v1/ingest/homelab/alertmanager', {
      version: '4',
      status: 'resolved',
      alerts: [{
        status: 'resolved',
        labels: { alertname: 'BackupFailed', service: 'backup' },
        annotations: { summary: '备份任务失败', description: '第 2 次恢复' },
        startsAt: '2026-11-19T05:00:00Z',
        endsAt: '2026-11-19T05:18:00Z',
        fingerprint: 'am-cycle-fp',
      }],
    });
    const d1 = (await t.get(`/v1/homelab/events/${cycle1.id}`)).body;
    const d2 = (await t.get(`/v1/homelab/events/${cycle2.id}`)).body;
    expect(d1).toMatchObject({ startedAt: '2026-11-19T12:00:00+08:00', recoveredAt: '2026-11-19T12:10:00+08:00', durationLabel: '持续 10 分钟' });
    expect(d1.timeline.map((x: any) => [x.label, x.detail])).toEqual([
      ['12:00 首次触发', '第 1 次失败'],
      ['12:10 已恢复', '第 1 次恢复'],
    ]);
    expect(d2).toMatchObject({ startedAt: '2026-11-19T13:00:00+08:00', recoveredAt: '2026-11-19T13:18:00+08:00', durationLabel: '持续 18 分钟' });
    expect(d2.timeline.map((x: any) => [x.label, x.detail])).toEqual([
      ['13:00 首次触发', '第 2 次失败'],
      ['13:18 已恢复', '第 2 次恢复'],
    ]);
  });

  it('enforces homelab-only token scope, read isolation, and revocation on /v1/ingest/homelab/alertmanager', async () => {
    const amBody = {
      version: '4',
      status: 'firing',
      alerts: [{
        status: 'firing',
        labels: { alertname: 'AuthCheck', service: 'probe' },
        annotations: { summary: '权限校验告警' },
        startsAt: '2026-11-19T06:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-auth-check',
      }],
    };
    expect((await t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/alertmanager', payload: amBody })).statusCode).toBe(401);

    const healthTok = await t.send('POST', '/v1/ingest-tokens', { name: 'am health only', scopes: ['health'] });
    const wrongScope = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/homelab/alertmanager',
      headers: { authorization: `Bearer ${healthTok.body.token}` },
      payload: amBody,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    const hlTok = await t.send('POST', '/v1/ingest-tokens', { name: 'am homelab only', scopes: ['homelab'] });
    const hlHeaders = { authorization: `Bearer ${hlTok.body.token}` };
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/alertmanager', headers: hlHeaders, payload: amBody,
    })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/v1/homelab/events', headers: hlHeaders })).statusCode).toBe(401);

    expect((await t.send('DELETE', `/v1/ingest-tokens/${hlTok.body.id}`)).status).toBe(200);
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/alertmanager', headers: hlHeaders, payload: amBody,
    })).statusCode).toBe(401);
  });
});

describe('Uptime Kuma Webhook（监测项掉线与恢复）', () => {
  it('returns accepted: 0 with zero events for test notifications and safely ignores PENDING (2), MAINTENANCE (3), and unknown statuses', async () => {
    const before = (await t.get('/v1/homelab/events')).body.counts;

    // 1. Test notifications (missing or null heartbeat / monitor) create zero events.
    for (const payload of [
      { msg: 'Uptime Kuma Testing' },
      { heartbeat: null, monitor: null, msg: 'Uptime Kuma Testing' },
      { heartbeat: null, monitor: { id: 10, name: '隔离测试项' }, msg: 'Testing' },
      { heartbeat: { status: 0, msg: 'down' }, monitor: null },
    ]) {
      const res = await push('/v1/ingest/homelab/uptime-kuma', payload);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, accepted: 0 });
    }

    // 2. PENDING (2), MAINTENANCE (3), and unknown statuses never fire false outages.
    for (const status of [2, 3, 99, -1]) {
      const res = await push('/v1/ingest/homelab/uptime-kuma', {
        heartbeat: {
          monitorID: 42,
          status,
          time: '2026-11-19 06:00:00.000',
          localDateTime: '2026-11-19 14:00:00',
          timezone: 'Asia/Shanghai',
          timezoneOffset: '+08:00',
          msg: status === 2 ? 'Pending retry' : status === 3 ? 'Scheduled maintenance' : 'Unknown',
          ping: 35,
        },
        monitor: { id: 42, name: '维护中监测项' },
        msg: '[维护中监测项] status notice',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, accepted: 0 });
    }

    // 3. Orphan UP (1) with no open incident also returns accepted: 0 and creates zero events.
    const orphanUp = await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: {
        monitorID: 42,
        status: 1,
        localDateTime: '2026-11-19 14:05:00',
        timezoneOffset: '+08:00',
        msg: '200 - OK',
        ping: 28,
      },
      monitor: { id: 42, name: '维护中监测项' },
    });
    expect(orphanUp.statusCode).toBe(200);
    expect(orphanUp.json()).toEqual({ ok: true, accepted: 0 });

    const after = (await t.get('/v1/homelab/events')).body;
    expect(after.counts).toEqual(before);
    expect(after.items.some((e: any) => e.source === 'uptime_kuma')).toBe(false);

    // 4. Reject blank monitor.name when monitor.id is absent.
    const blankName = await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 0, time: '2026-11-19T14:00:00+08:00' },
      monitor: { name: '   ' },
    });
    expect(blankName.statusCode).toBe(400);
  });

  it('tracks down -> duplicate -> update -> up with timezone normalization, non-fabricated ping, latency samples, and sensitive-field stripping', async () => {
    t.ctx.clock.pin(Date.parse('2026-11-19T14:25:00+08:00'));
    const before = (await t.get('/v1/homelab/events')).body.counts;

    // 1. DOWN (0) with UTC `time` + `localDateTime` (+08:00), ping: null (never fabricated as 0 ms), and sensitive upstream fields.
    const down1 = await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: {
        monitorID: 77,
        status: 0,
        time: '2026-11-19 06:00:00.123',
        localDateTime: '2026-11-19 14:00:00',
        timezone: 'Asia/Shanghai',
        timezoneOffset: '+08:00',
        msg: 'Request failed with status code 503',
        ping: null,
      },
      monitor: {
        id: 77,
        name: '  隔离探测目标  ',
        url: 'http://10.0.8.15:8080/internal-health',
        hostname: '10.0.8.15',
        basic_auth_pass: 'super-secret-pass',
        headers: '{"X-Api-Key":"secret-header"}',
      },
      msg: '[隔离探测目标] [🔴 Down] Request failed with status code 503',
    });
    expect(down1.statusCode).toBe(200);
    expect(down1.json()).toEqual({ ok: true, accepted: 1 });

    // 2. Exact duplicate DOWN is idempotent (accepted: 0, no duplicate event or timeline node).
    const dupDown = await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: {
        monitorID: 77,
        status: 0,
        time: '2026-11-19 06:00:00.123',
        localDateTime: '2026-11-19 14:00:00',
        timezone: 'Asia/Shanghai',
        timezoneOffset: '+08:00',
        msg: 'Request failed with status code 503',
        ping: null,
      },
      monitor: { id: 77, name: '隔离探测目标' },
    });
    expect(dupDown.json()).toEqual({ ok: true, accepted: 0 });

    const listPending = (await t.get('/v1/homelab/events')).body;
    expect(listPending.counts.pending).toBe(before.pending + 1);
    const active = listPending.items.find((e: any) => e.title === '隔离探测目标 不可用')!;
    expect(active).toMatchObject({
      source: 'uptime_kuma',
      status: 'pending',
      statusLabel: '待处理',
      service: '隔离探测目标',
      metric: '可用性',
      startedAt: '2026-11-19T14:00:00+08:00',
      recoveredAt: null,
      summary: 'Request failed with status code 503',
      currentLabel: null,
      peakLabel: null,
    });
    const pendingDetail = (await t.get(`/v1/homelab/events/${active.id}`)).body;
    expect(pendingDetail.trend).toBeNull();
    expect(pendingDetail.timeline.map((x: any) => x.label)).toEqual(['14:00 首次触发']);

    // Sensitive monitor fields must never be stored or returned.
    const rawDetail = JSON.stringify(pendingDetail);
    for (const secret of ['10.0.8.15', 'internal-health', 'super-secret-pass', 'secret-header']) {
      expect(rawDetail).not.toContain(secret);
    }

    // 3. PENDING (2) or MAINTENANCE (3) while open must NOT close or mutate the firing incident.
    expect((await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 2, localDateTime: '2026-11-19 14:03:00', timezoneOffset: '+08:00', msg: 'Retrying' },
      monitor: { id: 77, name: '隔离探测目标' },
    })).json()).toEqual({ ok: true, accepted: 0 });
    expect((await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 3, localDateTime: '2026-11-19 14:04:00', timezoneOffset: '+08:00', msg: 'Maintenance' },
      monitor: { id: 77, name: '隔离探测目标' },
    })).json()).toEqual({ ok: true, accepted: 0 });

    // 4. Slow DOWN update at 14:05 (sent in -05:00 = 01:05:00-05:00) with real ping 840 ms.
    const down2 = await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: {
        monitorID: 77,
        status: 0,
        time: '2026-11-19T01:05:00-05:00',
        msg: 'Gateway timeout 504',
        ping: 840,
      },
      monitor: { id: 77, name: '隔离探测目标' },
    });
    expect(down2.json()).toEqual({ ok: true, accepted: 1 });

    // 5. UP (1) recovery at 14:12 (sent via US Eastern localDateTime + timezoneOffset -05:00) with ping 42 ms.
    const up = await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: {
        monitorID: 77,
        status: 1,
        time: '2026-11-19 06:12:00.000',
        localDateTime: '2026-11-19 01:12:00',
        timezone: 'America/New_York',
        timezoneOffset: '-05:00',
        msg: '200 - OK',
        ping: 42,
      },
      monitor: { id: 77, name: '隔离探测目标' },
    });
    expect(up.json()).toEqual({ ok: true, accepted: 1 });

    // Duplicate UP is ignored.
    expect((await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: {
        monitorID: 77,
        status: 1,
        localDateTime: '2026-11-19 14:12:00',
        timezoneOffset: '+08:00',
        msg: '200 - OK',
        ping: 42,
      },
      monitor: { id: 77, name: '隔离探测目标' },
    })).json()).toEqual({ ok: true, accepted: 0 });

    const after = (await t.get('/v1/homelab/events')).body;
    expect(after.counts).toEqual({
      pending: before.pending,
      recovered: before.recovered + 1,
      total: before.total + 1,
    });
    const resolvedDetail = (await t.get(`/v1/homelab/events/${active.id}`)).body;
    expect(resolvedDetail).toMatchObject({
      status: 'recovered',
      statusLabel: '已恢复',
      startedAt: '2026-11-19T14:00:00+08:00',
      recoveredAt: '2026-11-19T14:12:00+08:00',
      durationLabel: '持续 12 分钟',
      currentLabel: '42 ms',
      summary: '200 - OK',
    });
    expect(resolvedDetail.timeline.map((x: any) => x.label)).toEqual([
      '14:00 首次触发',
      '14:05 状态更新',
      '14:12 已恢复',
    ]);
    // 2 real ping samples (840 ms at 14:05, 42 ms at 14:12) produce a real ms trend without any fabricated 0 ms point at 14:00.
    expect(resolvedDetail.trend).toMatchObject({ unit: 'ms' });
    expect(resolvedDetail.trend.points.map((p: any) => [p.time, p.value])).toEqual([
      ['14:05', 840],
      ['14:12', 42],
    ]);
  });

  it('isolates same-name monitors by stable monitor.id, supports heartbeat.monitorID fallback, and resolves across monitor renames', async () => {
    const before = (await t.get('/v1/homelab/events')).body.counts;

    // Two distinct monitors sharing the EXACT same name ("内网探针") with different IDs (101 vs 202).
    const m101Down = await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 0, localDateTime: '2026-11-19 12:00:00', timezoneOffset: '+08:00', msg: '节点 A 超时', ping: null },
      monitor: { id: 101, name: '内网探针' },
    });
    const m202Down = await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { monitorID: 202, status: 0, localDateTime: '2026-11-19 12:02:00', timezoneOffset: '+08:00', msg: '节点 B 拒绝连接', ping: null },
      monitor: { name: '内网探针' }, // monitor.id omitted -> falls back to heartbeat.monitorID (202)
    });
    expect(m101Down.json()).toEqual({ ok: true, accepted: 1 });
    expect(m202Down.json()).toEqual({ ok: true, accepted: 1 });

    const bothOpen = (await t.get('/v1/homelab/events')).body;
    expect(bothOpen.counts.pending).toBe(before.pending + 2);
    const sameNameEvents = bothOpen.items.filter((e: any) => e.title === '内网探针 不可用');
    expect(sameNameEvents).toHaveLength(2);
    const evt101 = sameNameEvents.find((e: any) => e.summary === '节点 A 超时')!;
    const evt202 = sameNameEvents.find((e: any) => e.summary === '节点 B 拒绝连接')!;
    expect(evt101.id).not.toBe(evt202.id);

    // Check DB fingerprints are namespaced by monitor ID so monitor.id=101 never collides with a nameless monitor named "101".
    const fp101 = t.ctx.db.get<{ fingerprint: string }>('SELECT fingerprint FROM hl_events WHERE id = ?', [evt101.id])!.fingerprint;
    const fp202 = t.ctx.db.get<{ fingerprint: string }>('SELECT fingerprint FROM hl_events WHERE id = ?', [evt202.id])!.fingerprint;
    expect(fp101).toBe('uptime_kuma:monitor:101');
    expect(fp202).toBe('uptime_kuma:monitor:202');

    // Recover ONLY monitor 101 (even if renamed to "内网探针-A"): evt101 recovers while evt202 stays pending.
    const m101Up = await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 1, localDateTime: '2026-11-19 12:08:00', timezoneOffset: '+08:00', msg: '200 - OK', ping: 19 },
      monitor: { id: 101, name: '内网探针-A' },
    });
    expect(m101Up.json()).toEqual({ ok: true, accepted: 1 });

    const afterOne = (await t.get('/v1/homelab/events')).body;
    expect(afterOne.counts).toEqual({
      pending: before.pending + 1,
      recovered: before.recovered + 1,
      total: before.total + 2,
    });
    const d101 = (await t.get(`/v1/homelab/events/${evt101.id}`)).body;
    const d202 = (await t.get(`/v1/homelab/events/${evt202.id}`)).body;
    expect(d101).toMatchObject({ status: 'recovered', durationLabel: '持续 8 分钟', currentLabel: '19 ms', trend: null }); // only 1 ping -> no fake trend
    expect(d202).toMatchObject({ status: 'pending', recoveredAt: null, currentLabel: null, trend: null });
  });

  it('opens a new incident cycle after recovery and blocks late replays from closing the new cycle', async () => {
    const before = (await t.get('/v1/homelab/events')).body.counts;

    // Cycle 1: 12:00 -> 12:10
    await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 0, time: '2026-11-19T04:00:00Z', msg: '第 1 次掉线', ping: null },
      monitor: { id: 303, name: '周期测试项' },
    });
    await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 1, time: '2026-11-19T04:10:00Z', msg: '第 1 次恢复', ping: 31 },
      monitor: { id: 303, name: '周期测试项' },
    });

    const cycle1 = (await t.get('/v1/homelab/events')).body.items.find((e: any) => e.title === '周期测试项 不可用')!;
    expect(cycle1.status).toBe('recovered');

    // Late DOWN from Cycle 1 must NOT reopen or create a phantom cycle.
    expect((await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 0, time: '2026-11-19T04:00:00Z', msg: '第 1 次迟到掉线' },
      monitor: { id: 303, name: '周期测试项' },
    })).json()).toEqual({ ok: true, accepted: 0 });

    // Cycle 2: 13:00 opens a brand new event.
    expect((await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 0, time: '2026-11-19T05:00:00Z', msg: '第 2 次掉线', ping: null },
      monitor: { id: 303, name: '周期测试项' },
    })).json()).toEqual({ ok: true, accepted: 1 });

    // Late UP from Cycle 1 (12:10) arriving after Cycle 2 opened MUST be ignored.
    expect((await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 1, time: '2026-11-19T04:10:00Z', msg: '第 1 次迟到恢复', ping: 25 },
      monitor: { id: 303, name: '周期测试项' },
    })).json()).toEqual({ ok: true, accepted: 0 });

    const mid = (await t.get('/v1/homelab/events')).body;
    expect(mid.counts.pending).toBe(before.pending + 1);
    const cycles = mid.items.filter((e: any) => e.title === '周期测试项 不可用');
    expect(cycles).toHaveLength(2);
    const cycle2 = cycles.find((e: any) => e.id !== cycle1.id)!;
    expect(cycle2).toMatchObject({ status: 'pending', startedAt: '2026-11-19T13:00:00+08:00', recoveredAt: null });

    // Resolve Cycle 2 at 13:18.
    expect((await push('/v1/ingest/homelab/uptime-kuma', {
      heartbeat: { status: 1, time: '2026-11-19T05:18:00Z', msg: '第 2 次恢复', ping: 29 },
      monitor: { id: 303, name: '周期测试项' },
    })).json()).toEqual({ ok: true, accepted: 1 });

    const d1 = (await t.get(`/v1/homelab/events/${cycle1.id}`)).body;
    const d2 = (await t.get(`/v1/homelab/events/${cycle2.id}`)).body;
    expect(d1).toMatchObject({ startedAt: '2026-11-19T12:00:00+08:00', recoveredAt: '2026-11-19T12:10:00+08:00', durationLabel: '持续 10 分钟' });
    expect(d1.timeline.map((x: any) => [x.label, x.detail])).toEqual([
      ['12:00 首次触发', '第 1 次掉线'],
      ['12:10 已恢复', '第 1 次恢复'],
    ]);
    expect(d2).toMatchObject({ startedAt: '2026-11-19T13:00:00+08:00', recoveredAt: '2026-11-19T13:18:00+08:00', durationLabel: '持续 18 分钟' });
    expect(d2.timeline.map((x: any) => [x.label, x.detail])).toEqual([
      ['13:00 首次触发', '第 2 次掉线'],
      ['13:18 已恢复', '第 2 次恢复'],
    ]);
  });

  it('enforces homelab-only token scope, read isolation, and revocation on /v1/ingest/homelab/uptime-kuma', async () => {
    const ukBody = {
      heartbeat: { status: 0, localDateTime: '2026-11-19 14:00:00', timezoneOffset: '+08:00', msg: 'timeout' },
      monitor: { id: 404, name: '权限校验监测项' },
    };
    expect((await t.app.inject({ method: 'POST', url: '/v1/ingest/homelab/uptime-kuma', payload: ukBody })).statusCode).toBe(401);

    const fpTok = await t.send('POST', '/v1/ingest-tokens', { name: 'uk footprints only', scopes: ['footprints'] });
    const wrongScope = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/homelab/uptime-kuma',
      headers: { authorization: `Bearer ${fpTok.body.token}` },
      payload: ukBody,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    const hlTok = await t.send('POST', '/v1/ingest-tokens', { name: 'uk homelab only', scopes: ['homelab'] });
    const hlHeaders = { authorization: `Bearer ${hlTok.body.token}` };
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/uptime-kuma', headers: hlHeaders, payload: ukBody,
    })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/v1/homelab/events', headers: hlHeaders })).statusCode).toBe(401);

    expect((await t.send('DELETE', `/v1/ingest-tokens/${hlTok.body.id}`)).status).toBe(200);
    expect((await t.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/uptime-kuma', headers: hlHeaders, payload: ukBody,
    })).statusCode).toBe(401);
  });
});

it('inventory registration never creates a heartbeat, and delayed samples preserve hardware identity', async () => {
  const device = { key: 'lab-laptop', name: '测试笔记本', kind: 'laptop' };
  const url = '/v1/ingest/homelab/inventory';
  expect((await push(url, { devices: [device] })).statusCode).toBe(200);
  const listed = async () => (await t.get('/v1/homelab/devices')).body.items.filter((d: any) => d.name === device.name);
  expect(await listed()).toMatchObject([{ status: 'unknown', lastSeenAt: null, gpuModel: null }]);
  const beat = '/v1/ingest/homelab/heartbeat';
  await push(beat, { device, at: '2026-11-19T13:39:00+08:00', cpuModel: 'Chip A', gpuModel: 'Graphics B' });
  await push(beat, { device, at: '2026-11-19T13:38:00+08:00', gpuModel: 'Old' });
  await push(beat, { device, at: '2026-11-19T13:40:00+08:00', cpuPercent: 0 });
  await push(url, { devices: [device] });
  expect(await listed()).toMatchObject([{ status: 'online', cpuPercent: 0, cpuModel: 'Chip A', gpuModel: 'Graphics B' }]);
});

it('separates network-only availability from device measurements and expires the observer', async () => {
  const device = { key: 'phone-a', name: '测试手机', kind: 'phone' };
  await push('/v1/ingest/homelab/inventory', { devices: [device] });
  const node = { key: 'peer-a', name: '测试手机', deviceKey: device.key, connection: 'direct' };
  await push('/v1/ingest/homelab/network', { at: '2026-11-19T13:40:00+08:00', tailnet: [node] });
  const read = async () => (await t.get('/v1/homelab/devices')).body.items.find((row: any) => row.name === device.name);
  expect(await read()).toMatchObject({ status: 'online', statusLabel: '网络在线', lastSeenAt: null, cpuPercent: null });
  t.ctx.clock.pin(Date.parse('2026-11-19T13:46:00+08:00'));
  expect(await read()).toMatchObject({ status: 'unknown', statusLabel: '网络状态待更新' });
});

describe('设备概览迷你曲线、详情范围与在线来源', () => {
  const owner = () => t.ctx.db.get<{ owner_id: string }>('SELECT owner_id FROM hl_devices WHERE id = ?', ['dev_win'])!.owner_id;
  it('lists each device with a bucketed one-hour cpu sparkline', async () => {
    const win = (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.id === 'dev_win');
    expect(win.cpuSpark.map((p: any) => p.value)).toEqual([14, 19, 22, 17, 25, 21, 18, 16, 18]);
    expect(win.cpuSpark.at(-1)).toMatchObject({ at: '2026-11-19T14:30:00+08:00', time: '14:30' });
    addSamples(t.ctx, owner(), 'device:dev_win:cpu', Array.from({ length: 60 }, (_, i) => ({ at: Date.parse('2026-11-19T13:31:00+08:00') + i * 60_000, value: i })));
    const dense = (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.id === 'dev_win');
    expect(dense.cpuSpark.length).toBeLessThanOrEqual(30);
  });

  it('detail range buckets samples into averages and rejects unknown ranges', async () => {
    const hour = await t.get('/v1/homelab/devices/dev_win');
    expect(hour.body.range).toBe('1h');
    const day = await t.get('/v1/homelab/devices/dev_win?range=24h');
    expect(day.body.range).toBe('24h');
    expect(day.body.cpuSeries.map((p: any) => `${p.time} ${p.value}`)).toEqual(['13:55 16.5', '14:05 19.5', '14:15 23', '14:25 17', '14:30 18']);
    addSamples(t.ctx, owner(), 'device:dev_win:cpu', Array.from({ length: 300 }, (_, i) => ({ at: Date.parse('2026-11-19T14:30:00+08:00') - (i + 1) * 60 * 60_000, value: 50 })));
    const week = await t.get('/v1/homelab/devices/dev_win?range=7d');
    expect(week.body.cpuSeries.length).toBeLessThanOrEqual(168);
    expect(week.body.cpuSeries.length).toBeGreaterThan(160);
    expect((await t.app.inject({ method: 'GET', url: '/v1/homelab/devices/dev_win?range=30d' })).statusCode).toBe(400);
  });

  it('says whether presence comes from the device itself, the private network, or nothing yet', async () => {
    const read = async (name: string) => (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.name === name);
    await push('/v1/ingest/homelab/inventory', { devices: [{ key: 'ghost', name: '未接入手机', kind: 'phone' }, { key: 'net', name: '网络手机', kind: 'phone' }] });
    expect(await read('未接入手机')).toMatchObject({ status: 'unknown', presenceSource: null });
    await push('/v1/ingest/homelab/network', { at: '2026-11-19T13:40:00+08:00', tailnet: [{ key: 'peer-net', name: '网络手机', deviceKey: 'net', connection: 'relay' }] });
    expect(await read('网络手机')).toMatchObject({ statusLabel: '网络在线', presenceSource: 'network' });
    expect((await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.id === 'dev_win').presenceSource).toBe('agent');
  });

  it('stores multi-disk volumes, aggregates TB/GB summary, preserves disks on lightweight pings, and respects out-of-order replays', async () => {
    const device = { key: 'win-multi', name: 'Windows 工作站', kind: 'desktop' as const };
    expect((await push('/v1/ingest/homelab/heartbeat', {
      device,
      at: '2026-11-19T13:40:00+08:00',
      disks: [{ id: 'c', name: 'C: 系统', usedGb: 250, totalGb: 200 }],
    })).statusCode).toBe(400);

    expect((await push('/v1/ingest/homelab/heartbeat', {
      device,
      at: '2026-11-19T13:40:00+08:00',
      cpuPercent: 21,
      disks: [
        { id: 'c', name: 'C: 系统', usedGb: 230.3, totalGb: 238 },
        { id: 'd', name: 'D: 数据', usedGb: 512, totalGb: 1024 },
        { id: 'e', name: 'E: 素材', usedGb: 200, totalGb: 1024 },
        { id: 'c', name: 'C: 重复忽略', usedGb: 1, totalGb: 10 },
      ],
    })).statusCode).toBe(200);

    // Delayed older heartbeat must not overwrite newer multi-disk state.
    expect((await push('/v1/ingest/homelab/heartbeat', {
      device,
      at: '2026-11-19T13:35:00+08:00',
      diskUsedGb: 10,
      diskTotalGb: 100,
    })).statusCode).toBe(200);

    // Lightweight heartbeat (no disk fields) must preserve existing multi-disk snapshot.
    expect((await push('/v1/ingest/homelab/heartbeat', {
      device,
      at: '2026-11-19T13:41:00+08:00',
    })).statusCode).toBe(200);

    const listed = (await t.get('/v1/homelab/devices')).body.items.find((d: any) => d.name === device.name);
    expect(listed.disk).toMatchObject({
      usedGb: 942.3,
      totalGb: 2286,
      label: '942.3 GB / 2.2 TB',
      freeLabel: '总剩余 1.3 TB',
    });
    expect(listed.disks).toEqual([
      { id: 'c', name: 'C: 系统', usedGb: 230.3, totalGb: 238, freeGb: 7.7, usedPercent: 96.8, label: '230.3 / 238 GB', freeLabel: '剩余 7.7 GB' },
      { id: 'd', name: 'D: 数据', usedGb: 512, totalGb: 1024, freeGb: 512, usedPercent: 50, label: '512 GB / 1 TB', freeLabel: '剩余 512 GB' },
      { id: 'e', name: 'E: 素材', usedGb: 200, totalGb: 1024, freeGb: 824, usedPercent: 19.5, label: '200 GB / 1 TB', freeLabel: '剩余 824 GB' },
    ]);

    const detail = (await t.get(`/v1/homelab/devices/${listed.id}`)).body;
    expect(detail.disks).toHaveLength(3);

    // Switching back to a single-disk legacy heartbeat clears stale multi-disk JSON.
    expect((await push('/v1/ingest/homelab/heartbeat', {
      device,
      at: '2026-11-19T13:42:00+08:00',
      diskUsedGb: 50,
      diskTotalGb: 100,
    })).statusCode).toBe(200);
    const downgraded = (await t.get(`/v1/homelab/devices/${listed.id}`)).body;
    expect(downgraded.disks).toEqual([]);
    expect(downgraded.disk).toMatchObject({ usedGb: 50, totalGb: 100, freeLabel: '剩余 50 GB' });
  });
});

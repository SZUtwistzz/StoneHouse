import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { multiPeerReceiver, receiver } from './windows-receiver.mjs';

const locationPath = '/v1/ingest/locations';
const healthPath = '/v1/ingest/health';
const phonePeer = { profile: 'iphone', peerIp: '127.0.0.1', isPaired: async () => true };

async function startIngestReceiver(t, peer, path, workbenchPort) {
  const hub = multiPeerReceiver([peer], assert.fail, { workbenchPort }).listen(0, '127.0.0.1');
  await once(hub, 'listening');
  t.after(() => hub.close());
  return 'http://127.0.0.1:' + hub.address().port + path;
}

function postJson(url, payload, authorization = 'Bearer shi_test_locations') {
  return fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', authorization }, body: JSON.stringify(payload),
  });
}

function postStatus(url, headers, chunks = []) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('only an opted-in iPhone with its paired address, identity and own bearer can upload locations', async t => {
  for (const [overrides, status] of [
    [{}, 404],
    [{ profile: 'windows', locations: true }, 404],
    [{ locations: true, peerIp: '127.0.0.2' }, 403],
    [{ locations: true, isPaired: async () => false }, 403],
  ]) {
    const url = await startIngestReceiver(t, { ...phonePeer, ...overrides }, locationPath);
    assert.equal((await postJson(url, { locations: [] })).status, status);
  }
  const url = await startIngestReceiver(t, { ...phonePeer, locations: true }, locationPath);
  assert.equal((await postJson(url, { locations: [] }, '')).status, 401);
  assert.equal(await postStatus(url, { host: 'stonehousedesk.cn' }), 404);
});

test('Overland receives a confirmed batch receipt for new and replayed points, never for upstream errors', async t => {
  let status = 200;
  let receipt = { result: 'ok', accepted: 1 };
  const received = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, auth: req.headers.authorization, host: req.headers.host, batch: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(receipt));
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const url = await startIngestReceiver(t, { ...phonePeer, locations: true }, locationPath, upstream.address().port);
  const point = { type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] }, properties: { timestamp: '2026-11-28T11:05:00Z' } };
  // A normal offline batch exceeds the hardware snapshot limit.
  const batch = { locations: Array(200).fill(point) };
  for (const accepted of [1, 0]) {
    receipt = { result: 'ok', accepted };
    const res = await postJson(url, batch);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { result: 'ok', accepted });
    assert.deepEqual(received.at(-1), { path: locationPath, auth: 'Bearer shi_test_locations', host: 'localhost:5175', batch });
  }
  for (const invalid of [{ ok: true, accepted: 1 }, { result: 'ok' }, { result: 'ok', accepted: 201 }]) {
    receipt = invalid;
    assert.equal((await postJson(url, batch)).status, 502);
  }
  for (const rejectedStatus of [400, 401, 403, 429, 503]) {
    status = rejectedStatus;
    assert.equal((await postJson(url, batch)).status, rejectedStatus === 503 ? 502 : rejectedStatus);
  }
  const count = received.length;
  assert.equal((await postJson(url, { _type: 'location' })).status, 400);
  assert.equal((await postJson(url, { locations: [], extra: 'x'.repeat(2 * 1024 * 1024) })).status, 413);
  assert.equal(received.length, count);
});

const healthBearer = 'Bearer shi_test_health';
const dailySteps = { days: [{ date: '2026-12-01', steps: 4321 }] };

test('daily steps require a separate opt-in for the paired iPhone and its own bearer', async t => {
  for (const [overrides, status] of [
    [{ locations: true }, 404],
    [{ profile: 'windows', health: true }, 404],
    [{ health: true, peerIp: '127.0.0.2' }, 403],
    [{ health: true, isPaired: async () => false }, 403],
  ]) {
    const url = await startIngestReceiver(t, { ...phonePeer, ...overrides }, healthPath);
    assert.equal((await postJson(url, dailySteps, healthBearer)).status, status);
  }
  const url = await startIngestReceiver(t, { ...phonePeer, health: true }, healthPath);
  assert.equal((await postJson(url, dailySteps, '')).status, 401);
  assert.equal((await postJson(url + '?next=1', dailySteps, healthBearer)).status, 404);
  assert.equal(await postStatus(url, { host: 'stonehousedesk.cn' }), 404);
});

test('the iPhone receiver only forwards one date and step total and requires a workbench receipt', async t => {
  let status = 200;
  let receipt = { ok: true, accepted: 1 };
  const received = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, auth: req.headers.authorization, host: req.headers.host, batch: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(receipt));
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const url = await startIngestReceiver(t, { ...phonePeer, health: true }, healthPath, upstream.address().port);
  const accept = await postJson(url, dailySteps, healthBearer);
  assert.equal(accept.status, 200);
  assert.deepEqual(await accept.json(), { ok: true, accepted: 1 });
  assert.deepEqual(received.at(-1), { path: healthPath, auth: healthBearer, host: 'localhost:5175', batch: dailySteps });
  assert.equal(await postStatus(url, { 'Content-Type': 'application/json', authorization: healthBearer }, ['{"days":[', '{"date":"2026-12-01","steps":0}]}']), 200);
  assert.deepEqual(received.at(-1).batch, { days: [{ date: '2026-12-01', steps: 0 }] });

  const count = received.length;
  for (const batch of [
    { days: [] },
    { days: [...dailySteps.days, { date: '2026-12-02', steps: 1 }] },
    { days: [{ date: '2026-12-01' }] },
    { days: [{ date: '2026-12-01', steps: 2, activeMinutes: 5 }] },
    { days: [{ date: '2026-12-01', steps: '4321' }] },
    { days: [{ date: '2026-12-01', steps: -1 }] },
    { ...dailySteps, samples: [] },
  ]) {
    assert.equal((await postJson(url, batch, healthBearer)).status, 400);
  }
  assert.equal((await postJson(url, { ...dailySteps, extra: 'x'.repeat(16384) }, healthBearer)).status, 413);
  assert.equal(received.length, count);

  for (const invalid of [{ ok: true, accepted: 0 }, { ok: true, accepted: 2 }, { result: 'ok', accepted: 1 }]) {
    receipt = invalid;
    assert.equal((await postJson(url, dailySteps, healthBearer)).status, 502);
  }
  for (const rejectedStatus of [400, 401, 403, 429, 503]) {
    status = rejectedStatus;
    assert.equal((await postJson(url, dailySteps, healthBearer)).status, rejectedStatus === 503 ? 502 : rejectedStatus);
  }
});

test('only paired hardware snapshots with a confirmed upstream receipt succeed', async t => {
  let paired = false;
  let forwarded;
  let accepted = 1;
  const server = receiver('127.0.0.1', async () => paired, async payload => {
    forwarded = payload; return { status: 200, accepted };
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const post = async body => (await fetch('http://127.0.0.1:' + server.address().port + '/windows/metrics', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).status;
  assert.equal(await post({ cpuPercent: 10 }), 403);
  paired = true;
  for (const bad of [{}, { device: 'other' }, { at: 'yesterday' }, { memUsedGb: 4 }, { cpuPercent: 101 }]) {
    assert.equal(await post(bad), 400);
  }
  assert.equal(forwarded, undefined);
  assert.equal(await post({ cpuPercent: 0, memTotalGb: 32, memUsedGb: 8 }), 204);
  assert.equal(forwarded.device.key, 'windows-desktop');
  assert.equal(forwarded.cpuPercent, 0);
  accepted = 0;
  assert.equal(await post({ cpuPercent: 1 }), 502);
});

test('iPhone download and submission require the paired node and keep the phone identity', async t => {
  let paired = false;
  let lastSample;
  const server = receiver('127.0.0.1', async () => paired, async payload => {
    lastSample = payload;
    return { status: 200, accepted: 1 };
  }, '# iPhone sampler').listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = path => fetch(root + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"cpuPercent":20}',
  });
  assert.equal((await fetch(root + '/iphone.py')).status, 403);
  assert.equal((await post('/iphone/metrics')).status, 403);
  paired = true;
  assert.equal(await (await fetch(root + '/iphone.py')).text(), '# iPhone sampler');
  assert.equal((await post('/windows/metrics')).status, 404);
  assert.equal((await post('/iphone/metrics')).status, 204);
  assert.deepEqual(lastSample.device, { key: 'iphone-18-pro', name: 'iPhone 18 Pro', kind: 'phone' });
});

test('multi-disk snapshots, multi-peer hub routing, and silent iPhone ping heartbeat', async t => {
  const forwarded = [];
  const server = multiPeerReceiver([
    { profile: 'windows', peerIp: '127.0.0.1', isPaired: async () => true },
    { profile: 'iphone', peerIp: '127.0.0.1', isPaired: async () => true, iphoneScript: '# hub iphone' },
  ], async payload => {
    forwarded.push(payload);
    return { status: 200, accepted: 1 };
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port;

  // Rejects invalid disks (usedGb > totalGb or unexpected fields)
  for (const bad of [
    { disks: [] },
    { disks: [{ id: 'c', name: 'C:', usedGb: 250, totalGb: 200 }] },
    { disks: [{ id: 'c', name: 'C:', usedGb: 10, totalGb: 100, extra: 1 }] },
  ]) {
    const res = await fetch(root + '/windows/metrics', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bad),
    });
    assert.equal(res.status, 400);
  }

  // Accepts valid multi-disk Windows payload
  const winRes = await fetch(root + '/windows/metrics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cpuPercent: 18,
      gpuModel: 'NVIDIA GeForce RTX 4060 Ti',
      diskUsedGb: 942.3,
      diskTotalGb: 2286,
      disks: [
        { id: 'c', name: 'C: 系统', usedGb: 230.3, totalGb: 238 },
        { id: 'd', name: 'D: 数据', usedGb: 512, totalGb: 1024 },
      ],
    }),
  });
  assert.equal(winRes.status, 204);
  assert.equal(forwarded[0].device.key, 'windows-desktop');
  assert.equal(forwarded[0].disks.length, 2);
  assert.equal(forwarded[0].disks[0].id, 'c');

  // Silent iPhone ping accepts empty body or {} without touching existing hardware metrics
  const pingEmpty = await fetch(root + '/iphone/ping', { method: 'POST' });
  assert.equal(pingEmpty.status, 204);
  const pingJson = await fetch(root + '/iphone/ping', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(pingJson.status, 204);
  assert.equal(forwarded[1].device.key, 'iphone-18-pro');
  assert.equal('disks' in forwarded[1], false);
  assert.equal(await (await fetch(root + '/iphone.py')).text(), '# hub iphone');
});

test('forwards optional sanitized apps[] and rejects sensitive app fields', async t => {
  let forwarded;
  let accepted = 3;
  const server = receiver('127.0.0.1', async () => true, async payload => {
    forwarded = payload;
    return { status: 200, accepted };
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const post = async body => (await fetch('http://127.0.0.1:' + server.address().port + '/windows/metrics', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).status;

  // Reject raw URL or host fields on app items.
  assert.equal(await post({ cpuPercent: 12, apps: [{ key: 'ollama', status: 'up', url: 'http://127.0.0.1:11434' }] }), 400);
  assert.equal(await post({ cpuPercent: 12, apps: [{ key: 'bad key!', status: 'up' }] }), 400);
  assert.equal(await post({ cpuPercent: 12, apps: [{ key: 'ollama', status: 'unknown' }] }), 400);
  assert.equal(forwarded, undefined);

  // Valid payload with 2 apps expects accepted === 3 (1 device + 2 apps).
  const ok = await post({
    cpuPercent: 15,
    apps: [
      { key: 'ollama', name: 'Ollama', status: 'up', latencyMs: 14.4, portLabel: '本机推理服务', description: '本地大模型推理。' },
      { key: 'docker-web', name: '本地容器', status: 'degraded', latencyMs: 920 },
    ],
  });
  assert.equal(ok, 204);
  assert.equal(forwarded.apps.length, 2);
  assert.deepEqual(forwarded.apps[0], {
    key: 'ollama',
    status: 'up',
    name: 'Ollama',
    portLabel: '本机推理服务',
    description: '本地大模型推理。',
    latencyMs: 14,
  });

  // Upstream reporting fewer accepted items than expected must fail with 502.
  accepted = 1;
  assert.equal(await post({ cpuPercent: 15, apps: [{ key: 'ollama', status: 'up' }] }), 502);
});

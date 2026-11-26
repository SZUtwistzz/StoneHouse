import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { multiPeerReceiver, receiver } from './windows-receiver.mjs';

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

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  buildHeartbeatPayload,
  buildNetworkPathsPayload,
  buildSamplesPayload,
  collectCustomMetric,
  collectDiskStats,
  collectDiskVolumes,
  collectHostMetrics,
  collectTailscaleStatus,
  computeCpuPercent,
  convertTailscaleStatus,
  formatBeijingIso,
  normalizeEventItem,
  normalizeEventsPayload,
  normalizeNetworkPathItem,
  normalizeNetworkPathsPayload,
  normalizeSamplesPayload,
  normalizeTailnetNodeItem,
  normalizeTailnetPayload,
  parseLinuxMeminfo,
  parseMacVmStat,
  parsePingLatencyMs,
  parsePrometheusQueryResult,
  parsePrometheusTextValue,
  parseTailscaleHandshakeAt,
  parseTailscalePingResult,
  parseTimestampToIso,
  probeApp,
  probeNetworkPath,
  readJsonPath,
  resolveDerpRegionLabel,
  selectPreferredGpuModels,
  sendEvents,
  sendHeartbeat,
  sendNetworkPaths,
  sendSamples,
  sendTailnetStatus,
  validateConfig,
  validateEventsConfig,
  validateNetworkPathsConfig,
  validateSamplesConfig,
  validateTailscaleDerpConfig,
} from './collector.mjs';

const execFileAsync = promisify(execFile);
const AGENT_PATH = fileURLToPath(new URL('./agent.mjs', import.meta.url));
const SAMPLES_PATH = fileURLToPath(new URL('./samples.mjs', import.meta.url));
const EVENTS_PATH = fileURLToPath(new URL('./events.mjs', import.meta.url));
const NETWORK_PATHS_CLI = fileURLToPath(new URL('./network-paths.mjs', import.meta.url));
const TAILSCALE_DERP_CLI = fileURLToPath(new URL('./tailscale-derp.mjs', import.meta.url));

test('formatBeijingIso formats timestamps in +08:00 ISO', () => {
  const ms = Date.parse('2026-11-21T15:19:00Z');
  assert.equal(formatBeijingIso(ms), '2026-11-21T23:19:00+08:00');
});

test('computeCpuPercent computes delta percentage and omits invalid/zero deltas', () => {
  const start = [{ times: { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 } }];
  const end = [{ times: { user: 130, nice: 0, sys: 70, idle: 1000, irq: 0 } }];
  // busy delta = 50, total delta = 200 => 25.0%
  assert.equal(computeCpuPercent(start, end), 25);
  assert.equal(computeCpuPercent(start, start), null);
  assert.equal(computeCpuPercent([], []), null);
});

test('parseLinuxMeminfo uses MemAvailable and falls back to MemFree+Buffers+Cached', () => {
  const withAvail = [
    'MemTotal:       16777216 kB',
    'MemFree:         2097152 kB',
    'MemAvailable:   10485760 kB',
  ].join('\n');
  assert.deepEqual(parseLinuxMeminfo(withAvail), { memUsedGb: 6, memTotalGb: 16 });

  const withoutAvail = [
    'MemTotal:        8388608 kB',
    'MemFree:         1048576 kB',
    'Buffers:          524288 kB',
    'Cached:          2621440 kB',
  ].join('\n');
  assert.deepEqual(parseLinuxMeminfo(withoutAvail), { memUsedGb: 4, memTotalGb: 8 });
  assert.equal(parseLinuxMeminfo('invalid'), null);
});

test('parseMacVmStat computes active+wired+compressed GiB', () => {
  const sample = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                               12000.',
    'Pages active:                            262144.',
    'Pages inactive:                          100000.',
    'Pages wired down:                        131072.',
    'Pages occupied by compressor:            131072.',
  ].join('\n');
  // (262144 + 131072 + 131072) * 16384 = 524288 * 16384 = 8 GiB
  assert.deepEqual(parseMacVmStat(sample, 16 * 1024 ** 3), { memUsedGb: 8, memTotalGb: 16 });
  assert.equal(parseMacVmStat('garbage', 16 * 1024 ** 3), null);
});

test('collectDiskStats returns GiB or null when omitted/unreadable', () => {
  assert.equal(collectDiskStats(null), null);
  const stats = collectDiskStats('/', () => ({ blocks: 100 * 262144, bfree: 20 * 262144, bsize: 4096 }));
  assert.deepEqual(stats, { diskUsedGb: 80, diskTotalGb: 100 });
  assert.equal(collectDiskStats('/nonexistent', () => { throw new Error('ENOENT'); }), null);
});

test('collectHostMetrics omits disabled or unavailable metrics instead of fabricating zeros', async () => {
  const m = await collectHostMetrics(
    { cpu: false, memory: true, diskPath: null },
    {
      platform: 'linux',
      readFileSync: () => { throw new Error('EACCES'); },
    },
  );
  assert.deepEqual(m, {});
});

test('HTTP probes stay healthy at the configured latency threshold', async () => {
  const check = { type: 'http', degradedMs: 30 };
  const deps = { httpProbe: async () => ({ ok: true, latencyMs: 30 }) };
  const app = await probeApp({ key: 'app', check }, deps);
  const path = await probeNetworkPath({ key: 'route', name: '测试通路', check }, deps);
  assert.equal(app.status, 'up');
  assert.equal(path.status, 'ok');
});

test('probeApp supports local HTTP (up/degraded/down), TCP (up/down), systemd, and docker checks', async () => {
  let mode = 'up';
  const server = http.createServer((req, res) => {
    if (mode === 'down') {
      res.writeHead(503);
      res.end('down');
      return;
    }
    if (mode === 'slow') {
      setTimeout(() => { res.writeHead(200); res.end('ok'); }, 60);
      return;
    }
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const tcpServer = net.createServer((s) => s.end());
  await new Promise((r) => tcpServer.listen(0, '127.0.0.1', r));
  const tcpPort = tcpServer.address().port;

  try {
    const up = await probeApp({
      key: 'demo-http', name: '测试应用', portLabel: '本机测试端口',
      check: { type: 'http', url: `http://127.0.0.1:${port}/health` },
    });
    assert.equal(up.status, 'up');
    assert.equal(up.name, '测试应用');
    assert.equal(typeof up.latencyMs, 'number');
    assert.equal('url' in up, false);

    mode = 'slow';
    const degraded = await probeApp({
      key: 'demo-http',
      check: { type: 'http', url: `http://127.0.0.1:${port}/health`, degradedMs: 25 },
    });
    assert.equal(degraded.status, 'degraded');

    mode = 'down';
    const down = await probeApp({
      key: 'demo-http',
      check: { type: 'http', url: `http://127.0.0.1:${port}/health` },
    });
    assert.equal(down.status, 'down');
    assert.equal('latencyMs' in down, false);

    const tcpUp = await probeApp({
      key: 'demo-tcp',
      check: { type: 'tcp', host: '127.0.0.1', port: tcpPort },
    });
    assert.equal(tcpUp.status, 'up');

    const sysUp = await probeApp(
      { key: 'caddy', check: { type: 'systemd', unit: 'caddy.service' } },
      { execFile: async () => ({ stdout: '', stderr: '' }) },
    );
    assert.equal(sysUp.status, 'up');

    const dockerUnhealthy = await probeApp(
      { key: 'wb', check: { type: 'docker', container: 'stone-house-workbench' } },
      { execFile: async () => ({ stdout: 'true:unhealthy\n', stderr: '' }) },
    );
    assert.equal(dockerUnhealthy.status, 'down');

    await assert.rejects(
      () => probeApp({ key: 'bad', check: { type: 'systemd', unit: 'caddy; rm -rf /' } }),
      /Invalid systemd unit name/,
    );
  } finally {
    server.close();
    tcpServer.close();
  }
});

test('validateConfig and sendHeartbeat refuse public domain and send Host + Bearer to private endpoint', async () => {
  assert.throws(
    () => validateConfig({ device: { key: 'mac' }, endpoint: 'https://stonehousedesk.cn/v1/ingest/homelab/heartbeat' }),
    /public domain/i,
  );
  assert.throws(
    () => validateConfig({ device: { key: 'mac' }, endpoint: 'http://127.0.0.1:5175/v1/ingest/homelab/heartbeat', hostHeader: 'stonehousedesk.cn' }),
    /public Host/i,
  );

  let received = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received = {
        method: req.method,
        url: req.url,
        host: req.headers.host,
        authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      };
      res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'req-test-1' });
      res.end(JSON.stringify({ ok: true, accepted: 2 }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-homelab-test-'));
  const tokenFile = path.join(tmpDir, 'token');
  const configFile = path.join(tmpDir, 'config.json');
  const secretToken = 'shi_isolated_test_token_only';
  fs.writeFileSync(tokenFile, `${secretToken}\n`, { mode: 0o600 });

  const cfg = validateConfig({
    endpoint: `http://127.0.0.1:${port}/v1/ingest/homelab/heartbeat`,
    hostHeader: 'localhost:5175',
    tokenFile,
    device: { key: 'test-mac', name: '隔离测试机', kind: 'laptop' },
    metrics: { cpu: true, cpuSampleMs: 50, memory: true, diskPath: '/' },
    apps: [
      { key: 'probe-a', name: '本地测试应用', portLabel: '本机测试端口', check: { type: 'tcp', host: '127.0.0.1', port } },
    ],
  });
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2));

  try {
    // 1. Direct sendHeartbeat check
    const payload = await buildHeartbeatPayload(cfg, {
      now: () => Date.parse('2026-11-21T15:30:00Z'),
      cpus: (() => {
        let n = 0;
        return () => (n++ === 0
          ? [{ times: { user: 10, nice: 0, sys: 10, idle: 80, irq: 0 } }]
          : [{ times: { user: 20, nice: 0, sys: 20, idle: 160, irq: 0 } }]);
      })(),
      sleep: async () => {},
      platform: 'linux',
      readFileSync: () => 'MemTotal: 16777216 kB\nMemAvailable: 8388608 kB\n',
      statfsSync: () => ({ blocks: 50 * 262144, bfree: 10 * 262144, bsize: 4096 }),
    });
    const receipt = await sendHeartbeat({
      endpoint: cfg.endpoint,
      hostHeader: cfg.hostHeader,
      token: secretToken,
      payload,
    });
    assert.deepEqual(receipt, { status: 200, ok: true, accepted: 2, requestId: 'req-test-1' });
    assert.equal(received.host, 'localhost:5175');
    assert.equal(received.authorization, `Bearer ${secretToken}`);
    assert.equal(received.body.at, '2026-11-21T23:30:00+08:00');
    assert.equal(received.body.cpuPercent, 20);
    assert.equal(received.body.memUsedGb, 8);
    assert.equal(received.body.diskUsedGb, 40);
    assert.equal(received.body.apps[0].status, 'up');

    // 2. CLI --once smoke test (stdout receipt must never contain the token)
    const { stdout } = await execFileAsync(process.execPath, [AGENT_PATH, '--config', configFile, '--once']);
    assert.equal(stdout.includes(secretToken), false);
    const cliReceipt = JSON.parse(stdout.trim());
    assert.equal(cliReceipt.status, 200);
    assert.equal(cliReceipt.accepted, 2);
    assert.equal(cliReceipt.deviceKey, 'test-mac');
    assert.equal(cliReceipt.appStatuses['probe-a'], 'up');

    // 3. CLI --dry-run smoke test on current host
    const dry = await execFileAsync(process.execPath, [AGENT_PATH, '--config', configFile, '--dry-run']);
    const dryPayload = JSON.parse(dry.stdout);
    assert.equal(dryPayload.device.key, 'test-mac');
    assert.match(dryPayload.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/);
    assert.equal(dryPayload.apps.length, 1);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('custom metric inputs preserve measured zeros and reject missing or nonnumeric samples', async () => {
  const key = 'custom:queue.depth';
  const source = { type: 'http_json', valuePath: 'depth' };
  const at = '2026-11-24T11:00:00Z';
  for (const value of [0, '0', null, '', '   ', false, [], {}]) {
    const measured = value === 0 || value === '0';
    const http = await collectCustomMetric({ key, source }, { httpGetText: async () => JSON.stringify({ depth: value }) });
    const prom = parsePrometheusQueryResult({ status: 'success', data: { result: [{ value: [1795518000, value] }] } });
    const replay = () => normalizeSamplesPayload({ series: [{ key, points: [{ at, value }] }] });
    if (measured) {
      assert.equal(http.point.value, 0);
      assert.equal(prom.value, 0);
      assert.equal(replay().series[0].points[0].value, 0);
    } else {
      assert.equal(http, null);
      assert.equal(prom, null);
      assert.throws(replay, /point value/);
    }
  }
});

test('samples with a required source timestamp do not substitute the collection time', async () => {
  const key = 'custom:queue.depth';
  const source = { type: 'http_json', valuePath: 'depth', timePath: 'at' };
  for (const at of [null, undefined, '', 'unavailable']) {
    const payload = { depth: 12, at };
    assert.equal(await collectCustomMetric({ key, source }, { httpGetText: async () => JSON.stringify(payload) }), null);
    assert.throws(() => normalizeSamplesPayload({ series: [{ key, points: [{ at, value: 12 }] }] }));
    assert.equal(parsePrometheusQueryResult({ status: 'success', data: { result: [{ value: [at, '12'] }] } }), null);
  }
});

test('custom metric parsers preserve source timestamps, labels, and omit missing or NaN values', () => {
  assert.equal(parseTimestampToIso(1795068480), '2026-11-19T14:08:00+08:00');
  assert.equal(parseTimestampToIso(1795068480000), '2026-11-19T14:08:00+08:00');
  assert.equal(Date.parse(parseTimestampToIso(1795068480.125)), 1795068480125);
  assert.equal(Date.parse(parseTimestampToIso(1795068480875)), 1795068480875);
  assert.equal(parseTimestampToIso('2026-11-19T06:08:00Z'), '2026-11-19T06:08:00Z');
  assert.throws(() => parseTimestampToIso('2026-11-19T14:08:00'), /timezone offset/i);

  assert.equal(readJsonPath({ queue: { depth: 42 } }, 'queue.depth'), 42);
  assert.equal(readJsonPath({ queue: null }, 'queue.depth'), undefined);

  assert.deepEqual(
    parsePrometheusQueryResult({ status: 'success', data: { result: [{ value: [1795068480, '1.825'] }] } }),
    { value: 1.825, tsMs: 1795068480000 },
  );
  assert.equal(
    parsePrometheusQueryResult({ status: 'success', data: { result: [{ value: [1795068480, 'NaN'] }] } }),
    null,
  );
  assert.equal(parsePrometheusQueryResult({ status: 'success', data: { result: [] } }), null);

  const promText = [
    '# HELP http_latency_seconds Request latency',
    '# TYPE http_latency_seconds gauge',
    'http_latency_seconds{service="api-gateway",quantile="0.99"} 1.452 1795068480000',
    'http_latency_seconds{service="billing",quantile="0.99"} 0.120 1795068480000',
    'broken_metric NaN',
  ].join('\n');
  assert.deepEqual(
    parsePrometheusTextValue(promText, 'http_latency_seconds', { service: 'api-gateway', quantile: '0.99' }),
    { value: 1.452, tsMs: 1795068480000 },
  );
  assert.equal(parsePrometheusTextValue(promText, 'broken_metric'), null);
  assert.equal(parsePrometheusTextValue(promText, 'http_latency_seconds', { service: 'missing' }), null);
});

test('collectCustomMetric and buildSamplesPayload collect local sources and omit unreachable sources without fabricating zero', async () => {
  const fixedNow = Date.parse('2026-11-19T14:11:00+08:00');
  const prom = await collectCustomMetric(
    {
      key: 'custom:gw.p99_s',
      precision: 3,
      source: { type: 'prometheus_query', url: 'http://127.0.0.1:9090', query: 'gw_p99' },
    },
    {
      now: () => fixedNow,
      httpGetText: async ({ url }) => {
        assert.match(url, /\/api\/v1\/query\?query=gw_p99$/);
        return JSON.stringify({ status: 'success', data: { result: [{ value: [1795068660, '1.8254'] }] } });
      },
    },
  );
  assert.deepEqual(prom, {
    key: 'custom:gw.p99_s',
    point: { at: '2026-11-19T14:11:00+08:00', value: 1.825 },
  });

  const jsonMetric = await collectCustomMetric(
    {
      key: 'custom:worker.queue_depth',
      precision: 0,
      source: { type: 'http_json', url: 'http://127.0.0.1:8080/metrics.json', valuePath: 'queue.depth', timePath: 'measuredAt' },
    },
    {
      now: () => fixedNow,
      httpGetText: async () => JSON.stringify({ queue: { depth: 19 }, measuredAt: '2026-11-19T06:11:00Z' }),
    },
  );
  assert.deepEqual(jsonMetric, {
    key: 'custom:worker.queue_depth',
    point: { at: '2026-11-19T06:11:00Z', value: 19 },
  });

  const missing = await collectCustomMetric(
    {
      key: 'custom:down.latency_ms',
      source: { type: 'http_latency', url: 'http://127.0.0.1:1/down' },
    },
    { httpProbe: async () => ({ ok: false }) },
  );
  assert.equal(missing, null);

  const cfg = validateSamplesConfig({
    endpoint: 'http://127.0.0.1:5175/v1/ingest/homelab/samples',
    customMetrics: [
      { key: 'custom:gw.p99_s', precision: 2, source: { type: 'prometheus_text', url: 'http://127.0.0.1:9100/metrics', metric: 'gw_p99' } },
      { key: 'custom:missing.metric', source: { type: 'http_latency', url: 'http://127.0.0.1:1/down' } },
    ],
  });
  const payload = await buildSamplesPayload(cfg, {
    now: () => fixedNow,
    httpGetText: async () => 'gw_p99 0.426\n',
    httpProbe: async () => ({ ok: false }),
  });
  assert.deepEqual(payload, {
    series: [{ key: 'custom:gw.p99_s', points: [{ at: '2026-11-19T14:11:00+08:00', value: 0.43 }] }],
  });
});

test('validateSamplesConfig, sendSamples, and samples.mjs CLI block public domain and support --once/--dry-run/--input without leaking token', async () => {
  assert.throws(
    () => validateSamplesConfig({ endpoint: 'https://stonehousedesk.cn/v1/ingest/homelab/samples', customMetrics: [] }),
    /public domain/i,
  );
  assert.throws(
    () => validateSamplesConfig({ endpoint: 'http://127.0.0.1:5175/v1/ingest/homelab/samples', hostHeader: 'stonehousedesk.cn', customMetrics: [] }),
    /public Host/i,
  );
  assert.throws(
    () => validateSamplesConfig({ customMetrics: [{ key: 'device:dev_1:cpu', source: { type: 'http_latency', url: 'http://127.0.0.1:5175/v1/health' } }] }),
    /custom:/,
  );
  assert.throws(
    () => normalizeSamplesPayload({ series: [{ key: 'custom:gw.p99', points: [{ at: '2026-11-19T14:08:00', value: 1.2 }] }] }),
    /timezone offset/i,
  );

  const requests = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/mock-metrics') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ p99Seconds: 0.842, at: '2026-11-19T06:08:00Z' }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const accepted = body.series.reduce((sum, s) => sum + s.points.length, 0);
      requests.push({ method: req.method, url: req.url, host: req.headers.host, authorization: req.headers.authorization, body });
      res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': `req-samples-${requests.length}` });
      res.end(JSON.stringify({ ok: true, accepted }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-homelab-samples-test-'));
  const tokenFile = path.join(tmpDir, 'token');
  const configFile = path.join(tmpDir, 'samples.config.json');
  const inputFile = path.join(tmpDir, 'replay-points.json');
  const secretToken = 'shi_isolated_samples_token_only';
  fs.writeFileSync(tokenFile, `${secretToken}\n`, { mode: 0o600 });

  const cfg = validateSamplesConfig({
    endpoint: `http://127.0.0.1:${port}/v1/ingest/homelab/samples`,
    hostHeader: 'localhost:5175',
    tokenFile,
    customMetrics: [
      {
        key: 'custom:gw.p99_s',
        precision: 3,
        source: { type: 'http_json', url: `http://127.0.0.1:${port}/mock-metrics`, valuePath: 'p99Seconds', timePath: 'at' },
      },
    ],
  });
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2));
  fs.writeFileSync(inputFile, JSON.stringify({
    series: [
      {
        key: 'custom:gw.p99_s',
        points: [
          { at: '2026-11-19T14:08:00+08:00', value: 1.45 },
          { at: '2026-11-19T06:11:00Z', value: 1.825 },
        ],
      },
    ],
  }, null, 2));

  try {
    // 1. Direct sendSamples
    const direct = await sendSamples({
      endpoint: cfg.endpoint,
      hostHeader: cfg.hostHeader,
      token: secretToken,
      payload: { series: [{ key: 'custom:gw.p99_s', points: [{ at: '2026-11-19T14:00:00+08:00', value: 0.14 }] }] },
    });
    assert.deepEqual(direct, { status: 200, ok: true, accepted: 1, requestId: 'req-samples-1' });
    assert.equal(requests[0].host, 'localhost:5175');
    assert.equal(requests[0].authorization, `Bearer ${secretToken}`);

    // 2. CLI --dry-run
    const dry = await execFileAsync(process.execPath, [SAMPLES_PATH, '--config', configFile, '--dry-run']);
    assert.equal(dry.stdout.includes(secretToken), false);
    assert.deepEqual(JSON.parse(dry.stdout), {
      series: [{ key: 'custom:gw.p99_s', points: [{ at: '2026-11-19T06:08:00Z', value: 0.842 }] }],
    });

    // 3. CLI --once
    const once = await execFileAsync(process.execPath, [SAMPLES_PATH, '--config', configFile, '--once']);
    assert.equal(once.stdout.includes(secretToken), false);
    const onceReceipt = JSON.parse(once.stdout.trim());
    assert.equal(onceReceipt.status, 200);
    assert.equal(onceReceipt.accepted, 1);
    assert.deepEqual(onceReceipt.seriesKeys, ['custom:gw.p99_s']);

    // 4. CLI --input replay file
    const replay = await execFileAsync(process.execPath, [SAMPLES_PATH, '--config', configFile, '--input', inputFile]);
    assert.equal(replay.stdout.includes(secretToken), false);
    const replayReceipt = JSON.parse(replay.stdout.trim());
    assert.equal(replayReceipt.status, 200);
    assert.equal(replayReceipt.accepted, 2);
    assert.equal(requests[2].body.series[0].points.length, 2);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validateEventsConfig and normalizeEventsPayload enforce private ingress, timezone offset, and field contracts', () => {
  assert.throws(
    () => validateEventsConfig({ endpoint: 'https://stonehousedesk.cn/v1/ingest/homelab/events' }),
    /public domain/i,
  );
  assert.throws(
    () => validateEventsConfig({ endpoint: 'http://127.0.0.1:5175/v1/ingest/homelab/events', hostHeader: 'stonehousedesk.cn' }),
    /public Host/i,
  );
  assert.throws(
    () => normalizeEventItem({ fingerprint: '   ', status: 'firing', title: '测试' }),
    /fingerprint/i,
  );
  assert.throws(
    () => normalizeEventItem({ fingerprint: 'fp-1', status: 'unknown', title: '测试' }),
    /status/i,
  );
  assert.throws(
    () => normalizeEventItem({ fingerprint: 'fp-1', status: 'firing', title: '测试', at: '2026-11-19T14:08:00' }),
    /timezone offset/i,
  );
  assert.throws(
    () => normalizeEventItem({ fingerprint: 'fp-1', status: 'firing', title: '测试', series: 'bad:key' }),
    /series key/i,
  );

  const normalized = normalizeEventsPayload(
    {
      events: [
        {
          fingerprint: '  edge-gw-p99  ',
          status: 'firing',
          title: '边缘网关延迟升高',
          summary: 'p99 > 1 s',
          at: '2026-11-19T06:08:00Z',
        },
      ],
    },
    { service: 'edge-gateway', deviceKey: 'sg-workbench' },
  );
  assert.deepEqual(normalized, {
    events: [
      {
        fingerprint: 'edge-gw-p99',
        status: 'firing',
        title: '边缘网关延迟升高',
        at: '2026-11-19T06:08:00Z',
        service: 'edge-gateway',
        deviceKey: 'sg-workbench',
        summary: 'p99 > 1 s',
      },
    ],
  });
});

test('sendEvents and events.mjs CLI support single-event flags, --input file, --dry-run, and never leak token', async () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push({ method: req.method, url: req.url, host: req.headers.host, authorization: req.headers.authorization, body });
      res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': `req-events-${requests.length}` });
      res.end(JSON.stringify({ ok: true, accepted: body.events.length }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-homelab-events-test-'));
  const tokenFile = path.join(tmpDir, 'token');
  const configFile = path.join(tmpDir, 'events.config.json');
  const inputFile = path.join(tmpDir, 'events.batch.json');
  const secretToken = 'shi_isolated_events_token_only';
  fs.writeFileSync(tokenFile, `${secretToken}\n`, { mode: 0o600 });

  const cfg = validateEventsConfig({
    endpoint: `http://127.0.0.1:${port}/v1/ingest/homelab/events`,
    hostHeader: 'localhost:5175',
    tokenFile,
    defaults: { service: 'edge-gateway', deviceKey: 'sg-workbench' },
  });
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2));
  fs.writeFileSync(inputFile, JSON.stringify({
    events: [
      {
        fingerprint: 'edge-gw-p99',
        status: 'firing',
        title: '边缘网关延迟升高',
        metric: 'p99 延迟',
        unit: 's',
        series: 'custom:edge-gw.p99_s',
        summary: 'p99 超过 1 s',
        at: '2026-11-19T14:08:00+08:00',
      },
      {
        fingerprint: 'edge-gw-p99',
        status: 'resolved',
        title: '边缘网关延迟升高',
        summary: '延迟回落正常',
        at: '2026-11-19T14:20:00+08:00',
      },
    ],
  }, null, 2));

  try {
    // 1. Direct sendEvents
    const direct = await sendEvents({
      endpoint: cfg.endpoint,
      hostHeader: cfg.hostHeader,
      token: secretToken,
      defaults: cfg.defaults,
      payload: {
        events: [{
          fingerprint: 'direct-check',
          status: 'firing',
          title: '直发测试事件',
          at: '2026-11-19T14:00:00+08:00',
        }],
      },
    });
    assert.deepEqual(direct, { status: 200, ok: true, accepted: 1, requestId: 'req-events-1' });
    assert.equal(requests[0].host, 'localhost:5175');
    assert.equal(requests[0].authorization, `Bearer ${secretToken}`);
    assert.equal(requests[0].body.events[0].service, 'edge-gateway');

    // 2. CLI --dry-run with single-event flags
    const dry = await execFileAsync(process.execPath, [
      EVENTS_PATH, '--config', configFile, '--dry-run',
      '--fingerprint', 'cli-check',
      '--status', 'firing',
      '--title', 'CLI 干跑事件',
      '--series', 'custom:cli.latency_ms',
      '--at', '2026-11-19T06:08:00Z',
    ]);
    assert.equal(dry.stdout.includes(secretToken), false);
    assert.deepEqual(JSON.parse(dry.stdout), {
      events: [{
        fingerprint: 'cli-check',
        status: 'firing',
        title: 'CLI 干跑事件',
        at: '2026-11-19T06:08:00Z',
        service: 'edge-gateway',
        series: 'custom:cli.latency_ms',
        deviceKey: 'sg-workbench',
      }],
    });

    // 3. CLI send with single-event flags
    const single = await execFileAsync(process.execPath, [
      EVENTS_PATH, '--config', configFile,
      '--fingerprint', 'cli-check',
      '--status', 'resolved',
      '--title', 'CLI 干跑事件',
      '--summary', '已恢复',
      '--at', '2026-11-19T14:20:00+08:00',
    ]);
    assert.equal(single.stdout.includes(secretToken), false);
    const singleReceipt = JSON.parse(single.stdout.trim());
    assert.equal(singleReceipt.status, 200);
    assert.equal(singleReceipt.accepted, 1);
    assert.deepEqual(singleReceipt.fingerprints, ['cli-check']);
    assert.deepEqual(singleReceipt.statuses, ['resolved']);

    // 4. CLI --input batch file
    const batch = await execFileAsync(process.execPath, [EVENTS_PATH, '--config', configFile, '--input', inputFile]);
    assert.equal(batch.stdout.includes(secretToken), false);
    const batchReceipt = JSON.parse(batch.stdout.trim());
    assert.equal(batchReceipt.status, 200);
    assert.equal(batchReceipt.accepted, 2);
    assert.equal(batchReceipt.count, 2);
    assert.equal(requests[2].body.events.length, 2);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parsePingLatencyMs and probeNetworkPath measure ok/degraded/down, omit unknown latency instead of zero, and strip addresses/credentials', async () => {
  assert.equal(parsePingLatencyMs('64 bytes from 192.168.1.1: icmp_seq=0 ttl=64 time=11.84 ms\n'), 11.8);
  assert.equal(parsePingLatencyMs('round-trip min/avg/max/stddev = 10.1/12.4/15.0/1.2 ms\n'), 12.4);
  assert.equal(parsePingLatencyMs('1 packets transmitted, 1 packets received, 0.0% packet loss\n'), null);

  let httpMode = 'ok';
  const server = http.createServer((req, res) => {
    if (httpMode === 'down') {
      res.writeHead(502);
      res.end('bad gateway');
      return;
    }
    if (httpMode === 'slow') {
      setTimeout(() => { res.writeHead(200); res.end('ok'); }, 55);
      return;
    }
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    const okProxy = await probeNetworkPath({
      key: 'proxy',
      name: '代理服务',
      role: '分流策略通道（只读）',
      isExit: true,
      check: {
        type: 'http',
        url: `http://127.0.0.1:${port}/health`,
        headers: { authorization: 'Bearer proxy_secret_should_stay_local' },
      },
    });
    assert.equal(okProxy.key, 'proxy');
    assert.equal(okProxy.name, '代理服务');
    assert.equal(okProxy.role, '分流策略通道（只读）');
    assert.equal(okProxy.isExit, true);
    assert.equal(okProxy.status, 'ok');
    assert.equal(typeof okProxy.latencyMs, 'number');
    assert.equal('url' in okProxy, false);
    assert.equal('check' in okProxy, false);
    assert.equal(JSON.stringify(okProxy).includes('127.0.0.1'), false);
    assert.equal(JSON.stringify(okProxy).includes('proxy_secret_should_stay_local'), false);

    httpMode = 'slow';
    const slowProxy = await probeNetworkPath({
      key: 'proxy',
      name: '代理服务',
      role: '分流策略通道（只读）',
      isExit: true,
      check: { type: 'http', url: `http://127.0.0.1:${port}/health`, degradedMs: 20 },
    });
    assert.equal(slowProxy.status, 'degraded');
    assert.equal(typeof slowProxy.latencyMs, 'number');

    httpMode = 'down';
    const downProxy = await probeNetworkPath({
      key: 'proxy',
      name: '代理服务',
      role: '分流策略通道（只读）',
      isExit: true,
      check: { type: 'http', url: `http://127.0.0.1:${port}/health`, degradedMs: 20 },
    });
    assert.equal(downProxy.status, 'down');
    assert.equal('latencyMs' in downProxy, false);

    // Ping with parsed RTT
    const pingOk = await probeNetworkPath(
      {
        key: 'main',
        name: '主路由',
        role: '家庭出口网关',
        isExit: false,
        check: { type: 'ping', host: '192.168.1.1', degradedMs: 50 },
      },
      { execFile: async () => ({ stdout: '64 bytes from 192.168.1.1: icmp_seq=0 ttl=64 time=12.3 ms\n', stderr: '' }) },
    );
    assert.deepEqual(pingOk, {
      key: 'main',
      name: '主路由',
      role: '家庭出口网关',
      isExit: false,
      status: 'ok',
      latencyMs: 12.3,
    });

    // Ping succeeds but RTT is unknown -> status ok, latencyMs omitted (never fabricated as 0)
    const pingUnknownLatency = await probeNetworkPath(
      {
        key: 'campus',
        name: '校园网回程',
        role: '学术资源通道',
        isExit: false,
        check: { type: 'ping', host: '10.0.0.1' },
      },
      { execFile: async () => ({ stdout: '1 packets transmitted, 1 received\n', stderr: '' }) },
    );
    assert.deepEqual(pingUnknownLatency, {
      key: 'campus',
      name: '校园网回程',
      role: '学术资源通道',
      isExit: false,
      status: 'ok',
    });
    assert.equal('latencyMs' in pingUnknownLatency, false);

    // Unsafe ping host is rejected
    await assert.rejects(
      () => probeNetworkPath({ key: 'bad', name: 'Bad', check: { type: 'ping', host: '-oProxyCommand=evil' } }),
      /Invalid ping host/,
    );
  } finally {
    server.close();
  }
});

test('validateNetworkPathsConfig, sendNetworkPaths, and network-paths.mjs CLI block public domain, strip sensitive fields, omit null latency, and never leak token', async () => {
  assert.throws(
    () => validateNetworkPathsConfig({ endpoint: 'https://stonehousedesk.cn/v1/ingest/homelab/network', paths: [] }),
    /public domain/i,
  );
  assert.throws(
    () => validateNetworkPathsConfig({ endpoint: 'http://127.0.0.1:5175/v1/ingest/homelab/network', hostHeader: 'stonehousedesk.cn', paths: [] }),
    /public Host/i,
  );
  assert.throws(
    () => normalizeNetworkPathItem({ key: 'main', name: '   ', status: 'ok' }),
    /name/i,
  );
  assert.throws(
    () => normalizeNetworkPathsPayload({ at: '2026-11-19T14:30:00', paths: [{ key: 'main', name: '主路由', status: 'ok' }] }),
    /timezone offset/i,
  );

  // Normalizing input strips extra device/address/credential fields, omits null latency, and omits tailnet
  const normalized = normalizeNetworkPathsPayload({
    at: '2026-11-19T06:30:00Z',
    paths: [
      {
        key: 'main',
        name: '  主路由  ',
        role: '家庭出口网关',
        isExit: false,
        status: 'ok',
        latencyMs: 12.04,
        ip: '192.168.1.1',
        credentials: 'admin:secret',
      },
      {
        key: 'campus',
        name: '校园网回程',
        role: '学术资源通道',
        isExit: false,
        status: 'ok',
        latencyMs: null,
        url: 'http://10.10.0.1:8080',
      },
    ],
  });
  assert.deepEqual(normalized, {
    at: '2026-11-19T06:30:00Z',
    paths: [
      { key: 'main', name: '主路由', role: '家庭出口网关', isExit: false, status: 'ok', latencyMs: 12 },
      { key: 'campus', name: '校园网回程', role: '学术资源通道', isExit: false, status: 'ok' },
    ],
  });
  assert.equal('tailnet' in normalized, false);
  assert.equal('latencyMs' in normalized.paths[1], false);

  const requests = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/proxy-probe') {
      res.writeHead(200);
      res.end('ok');
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push({ method: req.method, url: req.url, host: req.headers.host, authorization: req.headers.authorization, body });
      res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': `req-net-${requests.length}` });
      res.end(JSON.stringify({ ok: true, accepted: body.paths.length }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-homelab-netpaths-test-'));
  const tokenFile = path.join(tmpDir, 'token');
  const configFile = path.join(tmpDir, 'network-paths.config.json');
  const inputFile = path.join(tmpDir, 'replay-paths.json');
  const secretToken = 'shi_isolated_network_paths_token_only';
  fs.writeFileSync(tokenFile, `${secretToken}\n`, { mode: 0o600 });

  const cfg = validateNetworkPathsConfig({
    endpoint: `http://127.0.0.1:${port}/v1/ingest/homelab/network`,
    hostHeader: 'localhost:5175',
    tokenFile,
    paths: [
      {
        key: 'proxy',
        name: '代理服务',
        role: '分流策略通道（只读）',
        isExit: true,
        check: { type: 'http', url: `http://127.0.0.1:${port}/proxy-probe`, degradedMs: 500 },
      },
    ],
  });
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2));
  fs.writeFileSync(inputFile, JSON.stringify({
    at: '2026-11-19T14:05:00+08:00',
    paths: [
      { key: 'main', name: '主路由', role: '家庭出口网关', isExit: false, status: 'ok', latencyMs: 11 },
      { key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'degraded', latencyMs: 185 },
      { key: 'campus', name: '校园网回程', role: '学术资源通道', isExit: false, status: 'down', latencyMs: null },
    ],
  }, null, 2));

  try {
    // 1. Direct sendNetworkPaths
    const direct = await sendNetworkPaths({
      endpoint: cfg.endpoint,
      hostHeader: cfg.hostHeader,
      token: secretToken,
      payload: {
        at: '2026-11-19T14:00:00+08:00',
        paths: [{ key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'ok', latencyMs: 38 }],
      },
    });
    assert.deepEqual(direct, { status: 200, ok: true, accepted: 1, requestId: 'req-net-1' });
    assert.equal(requests[0].host, 'localhost:5175');
    assert.equal(requests[0].authorization, `Bearer ${secretToken}`);
    assert.equal('tailnet' in requests[0].body, false);

    // 2. CLI --dry-run
    const dry = await execFileAsync(process.execPath, [NETWORK_PATHS_CLI, '--config', configFile, '--dry-run']);
    assert.equal(dry.stdout.includes(secretToken), false);
    const dryJson = JSON.parse(dry.stdout);
    assert.equal(dryJson.paths.length, 1);
    assert.equal(dryJson.paths[0].key, 'proxy');
    assert.equal(dryJson.paths[0].status, 'ok');
    assert.equal(JSON.stringify(dryJson).includes('127.0.0.1'), false);

    // 3. CLI --once
    const once = await execFileAsync(process.execPath, [NETWORK_PATHS_CLI, '--config', configFile, '--once']);
    assert.equal(once.stdout.includes(secretToken), false);
    const onceReceipt = JSON.parse(once.stdout.trim());
    assert.equal(onceReceipt.status, 200);
    assert.equal(onceReceipt.accepted, 1);
    assert.deepEqual(onceReceipt.pathStatuses, { proxy: 'ok' });

    // 4. CLI --input historical replay
    const replay = await execFileAsync(process.execPath, [NETWORK_PATHS_CLI, '--config', configFile, '--input', inputFile]);
    assert.equal(replay.stdout.includes(secretToken), false);
    const replayReceipt = JSON.parse(replay.stdout.trim());
    assert.equal(replayReceipt.status, 200);
    assert.equal(replayReceipt.accepted, 3);
    assert.deepEqual(replayReceipt.pathStatuses, { main: 'ok', proxy: 'degraded', campus: 'down' });
    assert.deepEqual(replayReceipt.pathLatencies, { main: 11, proxy: 185, campus: null });
    assert.equal('latencyMs' in requests[2].body.paths[2], false);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('convertTailscaleStatus distinguishes direct CurAddr, active DERP relay, idle home DERP, and offline, omits unknown latency and zero handshakes, and strips all sensitive fields', async () => {
  assert.equal(parseTailscaleHandshakeAt('0001-01-01T00:00:00Z'), null);
  assert.equal(parseTailscaleHandshakeAt('2026-11-21T14:59:42'), null);
  assert.equal(parseTailscaleHandshakeAt('2026-11-21T06:59:42Z'), '2026-11-21T06:59:42Z');
  assert.equal(resolveDerpRegionLabel('sin'), '新加坡');
  assert.equal(resolveDerpRegionLabel('901', { '901': '自建华南' }), '自建华南');
  assert.equal(resolveDerpRegionLabel(''), null);

  const rawStatus = {
    Version: '1.104.4-t938213198',
    BackendState: 'Running',
    CurrentTailnet: {
      Name: 'owner@example.com',
      MagicDNSSuffix: 'tail99999.ts.net',
      MagicDNSEnabled: true,
    },
    User: {
      '1001': {
        ID: 1001,
        LoginName: 'owner@example.com',
        DisplayName: 'Owner Private',
      },
    },
    Self: {
      ID: 'nSELF001',
      PublicKey: 'nodekey:00001111222233334444555566667777',
      HostName: 'sg-collector',
      DNSName: 'sg-collector.tail99999.ts.net.',
      TailscaleIPs: ['100.64.0.1', 'fd7a:115c:a1e0::1'],
      Relay: 'sin',
      CurAddr: '',
      Online: true,
      Active: false,
      LastHandshake: '0001-01-01T00:00:00Z',
    },
    Peer: {
      'nodekey:aaaa1111bbbb2222': {
        ID: 'nMAC001',
        PublicKey: 'nodekey:aaaa1111bbbb2222',
        HostName: 'macbook-air',
        DNSName: 'macbook-air.tail99999.ts.net.',
        TailscaleIPs: ['100.64.0.10', 'fd7a:115c:a1e0::10'],
        Addrs: ['198.51.100.10:41641'],
        CurAddr: '198.51.100.10:41641',
        Relay: 'sin', // home DERP must NOT be reported as active relay when CurAddr is present
        Online: true,
        Active: true,
        LastHandshake: '2026-11-21T06:59:42Z',
      },
      'nodekey:cccc3333dddd4444': {
        ID: 'nIPHONE002',
        PublicKey: 'nodekey:cccc3333dddd4444',
        HostName: 'iphone',
        DNSName: 'iphone.tail99999.ts.net.',
        TailscaleIPs: ['100.64.0.20'],
        CurAddr: '',
        Relay: 'hkg',
        Online: true,
        Active: true,
        LastHandshake: '2026-11-21T06:58:30Z',
      },
      'nodekey:eeee5555ffff6666': {
        ID: 'nIDLE003',
        PublicKey: 'nodekey:eeee5555ffff6666',
        HostName: 'ipad-idle',
        DNSName: 'ipad-idle.tail99999.ts.net.',
        TailscaleIPs: ['100.64.0.30'],
        CurAddr: '',
        Relay: 'sin',
        Online: true,
        Active: false,
        LastHandshake: '0001-01-01T00:00:00Z',
      },
      'nodekey:7777888899990000': {
        ID: 'nOFF004',
        PublicKey: 'nodekey:7777888899990000',
        HostName: '100.64.0.40', // IP-like hostname must be replaced with safe label
        DNSName: 'offline-node.tail99999.ts.net.',
        TailscaleIPs: ['100.64.0.40'],
        CurAddr: '',
        Relay: 'tok', // home DERP must NOT appear on offline node
        Online: false,
        Active: false,
        LastHandshake: '0001-01-01T00:00:00Z',
      },
    },
  };

  const cfg = validateTailscaleDerpConfig({
    endpoint: 'http://127.0.0.1:5175/v1/ingest/homelab/network',
    nodes: [
      { matchHostName: 'macbook-air', key: 'ts-mac', name: 'MacBook Air', deviceKey: 'mac-air' },
      { matchId: 'nIPHONE002', key: 'ts-iphone', name: 'iPhone' },
    ],
  });

  const nowMs = Date.parse('2026-11-21T15:00:00+08:00');
  const payload = await collectTailscaleStatus(cfg, {
    now: () => nowMs,
    execFile: async () => ({ stdout: JSON.stringify(rawStatus), stderr: '' }),
  });

  assert.equal(payload.at, '2026-11-21T15:00:00+08:00');
  assert.equal('paths' in payload, false);
  assert.equal(payload.tailnet.length, 4);

  const mac = payload.tailnet.find((n) => n.key === 'ts-mac');
  assert.deepEqual(mac, {
    key: 'ts-mac',
    name: 'MacBook Air',
    deviceKey: 'mac-air',
    connection: 'direct',
    pathLabel: '直连点对点',
    lastHandshakeAt: '2026-11-21T06:59:42Z',
  });
  assert.equal('relayRegion' in mac, false);
  assert.equal('latencyMs' in mac, false);

  const iphone = payload.tailnet.find((n) => n.key === 'ts-iphone');
  assert.deepEqual(iphone, {
    key: 'ts-iphone',
    name: 'iPhone',
    connection: 'relay',
    relayRegion: '香港',
    pathLabel: 'DERP 香港',
    lastHandshakeAt: '2026-11-21T06:58:30Z',
  });
  assert.equal('latencyMs' in iphone, false);

  const idle = payload.tailnet.find((n) => n.name === 'ipad-idle');
  assert.ok(idle);
  assert.match(idle.key, /^ts-[0-9a-f]{12}$/);
  assert.equal(idle.connection, 'relay');
  assert.equal(idle.relayRegion, '新加坡');
  assert.equal(idle.pathLabel, 'DERP 新加坡（归属中继）');
  assert.equal('lastHandshakeAt' in idle, false);

  const offline = payload.tailnet.find((n) => n.connection === 'offline');
  assert.ok(offline);
  assert.match(offline.key, /^ts-[0-9a-f]{12}$/);
  assert.equal(offline.pathLabel, '离线');
  assert.equal('relayRegion' in offline, false);
  assert.equal('lastHandshakeAt' in offline, false);
  assert.equal(offline.name.includes('100.64.0.40'), false);

  // Strict privacy check: zero IPs, TailscaleIPs, DNSName, PublicKey, User, or tailnet suffix
  const serialized = JSON.stringify(payload);
  for (const forbidden of ['100.64.', '198.51.100.', 'fd7a:', 'ts.net', 'nodekey:', 'owner@example.com', 'Owner Private', 'nMAC001', 'nSELF001']) {
    assert.equal(serialized.includes(forbidden), false, `Payload leaked forbidden string: ${forbidden}`);
  }

  // Deterministic key stability across runs
  const second = convertTailscaleStatus(rawStatus, cfg, nowMs);
  assert.deepEqual(second.tailnet.map((n) => n.key), payload.tailnet.map((n) => n.key));
});

test('tailnet peer names and outgoing identifiers keep addresses and account names local', () => {
  const dottedHost = 'host.example.invalid';
  for (const raw of ['::1', '[::1]:41641', 'test@example.invalid', dottedHost, 'host.demo.ts.net', '100.64.0.1', 'nodekey:face']) {
    const peer = { ID: 'stable-peer', HostName: raw, Online: false };
    const { tailnet } = convertTailscaleStatus({ Peer: { peer } });
    assert.match(tailnet[0].name, /^节点 [0-9a-f]{6}$/);
    if (raw === dottedHost) continue; // Operator-chosen dotted aliases remain valid.
    const node = { key: 'ts-peer', name: '测试节点', connection: 'direct' };
    for (const field of ['key', 'deviceKey']) {
      const redactedError = (err) => !err.message.includes(raw);
      assert.throws(() => normalizeTailnetNodeItem({ ...node, [field]: raw }), redactedError);
      assert.throws(() => validateTailscaleDerpConfig({ nodes: [{ ...node, matchId: peer.ID, [field]: raw }] }), redactedError);
    }
  }
});

test('validateTailscaleDerpConfig, normalizeTailnetPayload, sendTailnetStatus, and tailscale-derp.mjs CLI block public domain, strip sensitive fields, omit paths, and never leak token', async () => {
  assert.throws(
    () => validateTailscaleDerpConfig({ endpoint: 'https://stonehousedesk.cn/v1/ingest/homelab/network' }),
    /public domain/i,
  );
  assert.throws(
    () => validateTailscaleDerpConfig({ endpoint: 'http://127.0.0.1:5175/v1/ingest/homelab/network', hostHeader: 'stonehousedesk.cn' }),
    /public Host/i,
  );
  assert.throws(
    () => normalizeTailnetNodeItem({ key: 'ts-bad', name: '100.64.0.10', connection: 'direct' }),
    /sensitive/i,
  );
  assert.throws(
    () => normalizeTailnetNodeItem({ key: 'ts-bad', name: 'mac.tail1234.ts.net', connection: 'direct' }),
    /sensitive/i,
  );
  assert.throws(
    () => normalizeTailnetNodeItem({ key: 'ts-bad', name: 'Mac', connection: 'direct', pathLabel: 'nodekey:abcdef' }),
    /sensitive/i,
  );
  assert.throws(
    () => normalizeTailnetPayload({ at: '2026-11-21T15:00:00', tailnet: [{ key: 'ts-mac', name: 'Mac', connection: 'direct' }] }),
    /timezone offset/i,
  );

  // Normalization strips extra sensitive fields, drops relayRegion on direct/offline, omits null latency, and omits paths
  const normalized = normalizeTailnetPayload({
    at: '2026-11-21T07:00:00Z',
    paths: [{ key: 'should-not-pass' }],
    tailnet: [
      {
        key: 'ts-mac',
        name: '  MacBook Air  ',
        connection: 'direct',
        relayRegion: '新加坡', // dropped for direct
        pathLabel: '直连点对点',
        latencyMs: 9.4,
        TailscaleIPs: ['100.64.0.10'],
        CurAddr: '198.51.100.10:41641',
        DNSName: 'mac.tail99999.ts.net.',
        PublicKey: 'nodekey:deadbeef',
        User: { LoginName: 'owner@example.com' },
      },
      {
        key: 'ts-iphone',
        name: 'iPhone',
        connection: 'relay',
        relayRegion: '香港',
        latencyMs: null,
      },
    ],
  });
  assert.deepEqual(normalized, {
    at: '2026-11-21T07:00:00Z',
    tailnet: [
      { key: 'ts-mac', name: 'MacBook Air', connection: 'direct', pathLabel: '直连点对点', latencyMs: 9.4 },
      { key: 'ts-iphone', name: 'iPhone', connection: 'relay', relayRegion: '香港' },
    ],
  });
  assert.equal('paths' in normalized, false);
  assert.equal('relayRegion' in normalized.tailnet[0], false);
  assert.equal('latencyMs' in normalized.tailnet[1], false);

  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push({ method: req.method, url: req.url, host: req.headers.host, authorization: req.headers.authorization, body });
      res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': `req-ts-${requests.length}` });
      res.end(JSON.stringify({ ok: true, accepted: body.tailnet.length }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-homelab-tailnet-test-'));
  const tokenFile = path.join(tmpDir, 'token');
  const configFile = path.join(tmpDir, 'tailscale-derp.config.json');
  const rawInputFile = path.join(tmpDir, 'raw-status.json');
  const normInputFile = path.join(tmpDir, 'normalized-tailnet.json');
  const secretToken = 'shi_isolated_tailscale_derp_token_only';
  fs.writeFileSync(tokenFile, `${secretToken}\n`, { mode: 0o600 });

  const cfg = validateTailscaleDerpConfig({
    endpoint: `http://127.0.0.1:${port}/v1/ingest/homelab/network`,
    hostHeader: 'localhost:5175',
    tokenFile,
    nodes: [
      { matchHostName: 'macbook-air', key: 'ts-mac', name: 'MacBook Air' },
      { matchHostName: 'iphone', key: 'ts-iphone', name: 'iPhone' },
      { matchHostName: 'home-nas', key: 'ts-nas', name: '存储服务器' },
    ],
  });
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2));
  fs.writeFileSync(rawInputFile, JSON.stringify({
    BackendState: 'Running',
    CurrentTailnet: { Name: 'private@example.com', MagicDNSSuffix: 'tail00001.ts.net' },
    Peer: {
      'nodekey:1111': { ID: 'n1', HostName: 'macbook-air', TailscaleIPs: ['100.64.1.1'], CurAddr: '192.168.1.2:41641', Relay: 'sin', Online: true, Active: true, LastHandshake: '2026-11-21T06:59:50Z' },
      'nodekey:2222': { ID: 'n2', HostName: 'iphone', TailscaleIPs: ['100.64.1.2'], CurAddr: '', Relay: 'hkg', Online: true, Active: true, LastHandshake: '2026-11-21T06:59:00Z' },
      'nodekey:3333': { ID: 'n3', HostName: 'home-nas', TailscaleIPs: ['100.64.1.3'], CurAddr: '', Relay: 'sin', Online: false, Active: false, LastHandshake: '0001-01-01T00:00:00Z' },
    },
  }, null, 2));
  fs.writeFileSync(normInputFile, JSON.stringify({
    at: '2026-11-21T15:05:00+08:00',
    tailnet: [
      { key: 'ts-mac', name: 'MacBook Air', connection: 'direct', pathLabel: '直连点对点', latencyMs: 8 },
      { key: 'ts-iphone', name: 'iPhone', connection: 'relay', relayRegion: '香港', latencyMs: 42 },
    ],
  }, null, 2));

  try {
    // 1. Direct sendTailnetStatus
    const direct = await sendTailnetStatus({
      endpoint: cfg.endpoint,
      hostHeader: cfg.hostHeader,
      token: secretToken,
      payload: {
        at: '2026-11-21T15:00:00+08:00',
        tailnet: [{ key: 'ts-mac', name: 'MacBook Air', connection: 'direct', pathLabel: '直连点对点' }],
      },
    });
    assert.deepEqual(direct, { status: 200, ok: true, accepted: 1, requestId: 'req-ts-1' });
    assert.equal(requests[0].host, 'localhost:5175');
    assert.equal(requests[0].authorization, `Bearer ${secretToken}`);
    assert.equal('paths' in requests[0].body, false);

    // 2. CLI --dry-run --input raw tailscale status --json
    const dry = await execFileAsync(process.execPath, [TAILSCALE_DERP_CLI, '--config', configFile, '--input', rawInputFile, '--dry-run']);
    assert.equal(dry.stdout.includes(secretToken), false);
    assert.equal(dry.stdout.includes('100.64.'), false);
    assert.equal(dry.stdout.includes('192.168.1.2'), false);
    assert.equal(dry.stdout.includes('ts.net'), false);
    assert.equal(dry.stdout.includes('nodekey:'), false);
    const dryJson = JSON.parse(dry.stdout);
    assert.equal('paths' in dryJson, false);
    assert.equal(dryJson.tailnet.length, 3);
    assert.deepEqual(Object.fromEntries(dryJson.tailnet.map((n) => [n.key, n.connection])), {
      'ts-mac': 'direct',
      'ts-iphone': 'relay',
      'ts-nas': 'offline',
    });

    // 3. CLI --input raw status sends sanitized payload
    const rawSend = await execFileAsync(process.execPath, [TAILSCALE_DERP_CLI, '--config', configFile, '--input', rawInputFile]);
    assert.equal(rawSend.stdout.includes(secretToken), false);
    const rawReceipt = JSON.parse(rawSend.stdout.trim());
    assert.equal(rawReceipt.status, 200);
    assert.equal(rawReceipt.accepted, 3);
    assert.deepEqual(rawReceipt.counts, { direct: 1, relay: 1, offline: 1 });
    assert.equal('paths' in requests[1].body, false);

    // 4. CLI --input normalized JSON
    const normSend = await execFileAsync(process.execPath, [TAILSCALE_DERP_CLI, '--config', configFile, '--input', normInputFile]);
    assert.equal(normSend.stdout.includes(secretToken), false);
    const normReceipt = JSON.parse(normSend.stdout.trim());
    assert.equal(normReceipt.status, 200);
    assert.equal(normReceipt.accepted, 2);
    assert.deepEqual(normReceipt.counts, { direct: 1, relay: 1, offline: 0 });
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Windows reports installed GPUs and physical memory using native values', async () => {
  const metrics = await collectHostMetrics({ cpu: false, hardware: true }, {
    platform: 'win32', cpus: () => [{ model: 'Test CPU' }],
    totalmem: () => 16 * 1024 ** 3, freemem: () => 5 * 1024 ** 3,
    execFile: async () => ({ stdout: 'GPU A\r\nGPU B\r\n' }),
  });
  assert.deepEqual(metrics, { cpuModel: 'Test CPU', gpuModel: 'GPU A / GPU B', memTotalGb: 16, memUsedGb: 11 });
});

test('selectPreferredGpuModels filters virtual display adapters and prefers discrete GPUs', () => {
  assert.equal(
    selectPreferredGpuModels([
      'GameViewer Virtual Display Adapter',
      'AMD Radeon(TM) Graphics',
      'NVIDIA GeForce RTX 4060 Ti',
      'Parsec Virtual Display Adapter',
    ]),
    'NVIDIA GeForce RTX 4060 Ti',
  );
  assert.equal(
    selectPreferredGpuModels(['Microsoft Basic Display Adapter', 'AMD Radeon(TM) Graphics']),
    'AMD Radeon(TM) Graphics',
  );
  assert.equal(
    selectPreferredGpuModels(['VMware SVGA 3D']),
    'VMware SVGA 3D',
  );
});

test('collectDiskVolumes skips unmounted directories sharing root dev and aggregates totals', async () => {
  const GiB = 1024 ** 3;
  const statsByPath = {
    '/': { dev: 1, blocks: 60, bfree: 36, bsize: GiB },
    '/srv/stone-house-private': { dev: 2, blocks: 4, bfree: 3.5, bsize: GiB },
    '/srv/stone-house-chat': { dev: 1, blocks: 60, bfree: 36, bsize: GiB }, // unmounted: same dev as /
  };
  const volumes = collectDiskVolumes([
    { id: 'root', name: '系统盘 /', path: '/' },
    { id: 'private', name: '主加密卷', path: '/srv/stone-house-private' },
    { id: 'chat', name: '聊天加密卷', path: '/srv/stone-house-chat' },
  ], {
    statSync: (p) => ({ dev: statsByPath[p].dev }),
    statfsSync: (p) => statsByPath[p],
  });
  assert.deepEqual(volumes, [
    { id: 'root', name: '系统盘 /', usedGb: 24, totalGb: 60 },
    { id: 'private', name: '主加密卷', usedGb: 0.5, totalGb: 4 },
  ]);

  const metrics = await collectHostMetrics({
    cpu: false,
    memory: false,
    diskPaths: [
      { id: 'root', name: '系统盘 /', path: '/' },
      { id: 'private', name: '主加密卷', path: '/srv/stone-house-private' },
    ],
  }, {
    statSync: (p) => ({ dev: statsByPath[p].dev }),
    statfsSync: (p) => statsByPath[p],
  });
  assert.equal(metrics.diskTotalGb, 64);
  assert.equal(metrics.diskUsedGb, 24.5);
  assert.equal(metrics.disks.length, 2);
});

test('parseTailscalePingResult and probeLatency record RTT without leaking peer IPs', async () => {
  assert.deepEqual(parseTailscalePingResult('pong from desktop (100.64.0.20) via 198.51.100.2:41641 in 12.4ms'), {
    latencyMs: 12.4,
    connection: 'direct',
    derpCode: null,
  });
  assert.deepEqual(parseTailscalePingResult('pong from iphone (100.64.0.30) via DERP(sin) in 38ms'), {
    latencyMs: 38,
    connection: 'relay',
    derpCode: 'sin',
  });

  const cfg = validateTailscaleDerpConfig({
    endpoint: 'http://127.0.0.1:5175/v1/ingest/homelab/network',
    probeLatency: true,
    probeOfflineNodes: true,
    allowOnlyMappedNodes: true,
    nodes: [
      { matchId: 'nWIN', key: 'ts-win', name: 'Windows 主机', deviceKey: 'windows-desktop' },
      { matchId: 'nIPHONE', key: 'ts-iphone', name: 'iPhone 18 Pro', deviceKey: 'iphone-18-pro' },
    ],
  });

  const rawStatus = {
    BackendState: 'Running',
    Peer: {
      winKey: { ID: 'nWIN', HostName: 'desktop', Online: true, CurAddr: '198.51.100.2:41641', TailscaleIPs: ['100.64.0.20'] },
      iosKey: { ID: 'nIPHONE', HostName: 'localhost', Online: false, Relay: 'sin', TailscaleIPs: ['100.64.0.30'] },
    },
  };

  const payload = await collectTailscaleStatus(cfg, {
    now: () => Date.parse('2026-11-26T23:00:00+08:00'),
    execFile: async (_bin, args) => {
      if (args[0] === 'status') return { stdout: JSON.stringify(rawStatus), stderr: '' };
      assert.equal(args.includes('--until-direct=false'), true);
      if (args.includes('100.64.0.20')) return { stdout: 'pong from desktop (100.64.0.20) via 198.51.100.2:41641 in 11.2ms\n', stderr: '' };
      if (args.includes('100.64.0.30')) return { stdout: 'pong from iphone (100.64.0.30) via DERP(sin) in 42.6ms\n', stderr: '' };
      throw new Error('timeout');
    },
  });

  assert.equal(JSON.stringify(payload).includes('100.64.'), false);
  assert.equal(JSON.stringify(payload).includes('198.51.100.'), false);
  const win = payload.tailnet.find((n) => n.key === 'ts-win');
  const ios = payload.tailnet.find((n) => n.key === 'ts-iphone');
  assert.deepEqual(win, { key: 'ts-win', name: 'Windows 主机', deviceKey: 'windows-desktop', connection: 'direct', pathLabel: '直连点对点', latencyMs: 11.2 });
  assert.deepEqual(ios, { key: 'ts-iphone', name: 'iPhone 18 Pro', deviceKey: 'iphone-18-pro', connection: 'relay', relayRegion: '新加坡', pathLabel: 'DERP 新加坡', latencyMs: 42.6 });
});

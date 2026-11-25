#!/usr/bin/env node
import fs from 'node:fs';
import {
  buildHeartbeatPayload,
  buildNetworkPathsPayload,
  buildSamplesPayload,
  formatBeijingIso,
  loadToken,
  sendHeartbeat,
  sendNetworkPaths,
  sendSamples,
  validateConfig,
} from './collector.mjs';

function parseArgs(argv) {
  const opts = { configPath: process.env.STONE_HOMELAB_CONFIG ?? '', once: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config' || arg === '-c') {
      opts.configPath = argv[++i] ?? '';
    } else if (arg === '--once') {
      opts.once = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node deploy/homelab-agent/agent.mjs --config <path> [--once | --dry-run]\n'
        + '  --config, -c   Path to JSON config file (or set STONE_HOMELAB_CONFIG)\n'
        + '  --once         Send a single heartbeat, print sanitized receipt, and exit\n'
        + '  --dry-run      Collect metrics & probe apps, print heartbeat JSON without sending',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.configPath) throw new Error('Missing --config <path> (or STONE_HOMELAB_CONFIG)');
  return opts;
}

async function runOnce(config, token) {
  const payload = await buildHeartbeatPayload(config);
  const receipt = await sendHeartbeat({
    endpoint: config.endpoint,
    hostHeader: config.hostHeader,
    token,
    payload,
    timeoutMs: config.timeoutMs,
  });
  const out = {
    at: payload.at,
    deviceKey: payload.device.key,
    appsCount: payload.apps.length,
    appStatuses: Object.fromEntries(payload.apps.map((a) => [a.key, a.status])),
    status: receipt.status,
    accepted: receipt.accepted,
    requestId: receipt.requestId,
    lastSuccessAt: formatBeijingIso(),
  };
  if (config.customMetrics?.length) {
    const samplesPayload = await buildSamplesPayload(config);
    if (samplesPayload.series.length > 0) {
      const sampleReceipt = await sendSamples({
        endpoint: config.samplesEndpoint,
        hostHeader: config.hostHeader,
        token,
        payload: samplesPayload,
        timeoutMs: config.timeoutMs,
      });
      out.customSamples = {
        seriesCount: samplesPayload.series.length,
        accepted: sampleReceipt.accepted,
        requestId: sampleReceipt.requestId,
      };
    } else {
      out.customSamples = { seriesCount: 0, accepted: 0, requestId: null };
    }
  }
  if (config.networkPaths?.length) {
    const networkPayload = await buildNetworkPathsPayload({ paths: config.networkPaths });
    if (networkPayload.paths.length > 0) {
      const networkReceipt = await sendNetworkPaths({
        endpoint: config.networkEndpoint,
        hostHeader: config.hostHeader,
        token,
        payload: networkPayload,
        timeoutMs: config.timeoutMs,
      });
      out.networkPaths = {
        pathsCount: networkPayload.paths.length,
        pathStatuses: Object.fromEntries(networkPayload.paths.map((p) => [p.key, p.status])),
        accepted: networkReceipt.accepted,
        requestId: networkReceipt.requestId,
      };
    } else {
      out.networkPaths = { pathsCount: 0, pathStatuses: {}, accepted: 0, requestId: null };
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const raw = JSON.parse(fs.readFileSync(args.configPath, 'utf8'));
  const config = validateConfig(raw);

  if (args.dryRun) {
    const payload = await buildHeartbeatPayload(config);
    if (config.customMetrics?.length || config.networkPaths?.length) {
      const combined = { heartbeat: payload };
      if (config.customMetrics?.length) combined.samples = await buildSamplesPayload(config);
      if (config.networkPaths?.length) combined.networkPaths = await buildNetworkPathsPayload({ paths: config.networkPaths });
      console.log(JSON.stringify(combined, null, 2));
    } else {
      console.log(JSON.stringify(payload, null, 2));
    }
    return;
  }

  const token = loadToken(config);
  if (args.once) {
    const receipt = await runOnce(config, token);
    console.log(JSON.stringify(receipt));
    return;
  }

  let running = false;
  let lastSuccessAt = null;
  let timer = null;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const receipt = await runOnce(config, token);
      lastSuccessAt = receipt.lastSuccessAt;
      console.log(JSON.stringify({ event: 'heartbeat.ok', ...receipt }));
    } catch (err) {
      console.error(JSON.stringify({
        event: 'heartbeat.error',
        at: formatBeijingIso(),
        deviceKey: config.device.key,
        code: err.code ?? 'SEND_FAILED',
        status: err.status ?? null,
        message: err.message,
        requestId: err.requestId ?? null,
        lastSuccessAt,
      }));
    } finally {
      running = false;
    }
  };

  const stop = (signal) => {
    if (timer) clearInterval(timer);
    console.log(JSON.stringify({ event: 'agent.stopped', at: formatBeijingIso(), signal, lastSuccessAt }));
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  await tick();
  timer = setInterval(tick, config.intervalSeconds * 1000);
}

main().catch((err) => {
  console.error(JSON.stringify({
    event: 'agent.fatal',
    at: formatBeijingIso(),
    code: err.code ?? 'FATAL',
    message: err.message,
  }));
  process.exit(1);
});

#!/usr/bin/env node
import fs from 'node:fs';
import {
  buildNetworkPathsPayload,
  formatBeijingIso,
  loadToken,
  normalizeNetworkPathsPayload,
  sendNetworkPaths,
  validateNetworkPathsConfig,
} from './collector.mjs';

function parseArgs(argv) {
  const opts = {
    configPath: process.env.STONE_HOMELAB_NETWORK_CONFIG ?? '',
    inputPath: '',
    once: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config' || arg === '-c') {
      opts.configPath = argv[++i] ?? '';
    } else if (arg === '--input' || arg === '-i') {
      opts.inputPath = argv[++i] ?? '';
    } else if (arg === '--once') {
      opts.once = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node deploy/homelab-agent/network-paths.mjs --config <path> [--once | --dry-run | --input <paths.json | ->]\n'
        + '  --config, -c   Path to network paths JSON config (or set STONE_HOMELAB_NETWORK_CONFIG)\n'
        + '  --input, -i    Send or dry-run an explicit { at, paths: [...] } JSON file (or "-" for stdin)\n'
        + '  --once         Probe configured network paths once, print sanitized receipt, and exit\n'
        + '  --dry-run      Probe or validate payload and print sanitized JSON without sending',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.configPath) throw new Error('Missing --config <path> (or STONE_HOMELAB_NETWORK_CONFIG)');
  return opts;
}

function readInputJson(inputPath) {
  const rawText = inputPath === '-'
    ? fs.readFileSync(0, 'utf8')
    : fs.readFileSync(inputPath, 'utf8');
  return JSON.parse(rawText);
}

async function runBatch(config, token, payload) {
  if (!payload.paths.length) {
    return {
      at: payload.at ?? formatBeijingIso(),
      pathKeys: [],
      pathStatuses: {},
      pathsCount: 0,
      status: null,
      accepted: 0,
      requestId: null,
      skipped: true,
      lastSuccessAt: null,
    };
  }
  const receipt = await sendNetworkPaths({
    endpoint: config.endpoint,
    hostHeader: config.hostHeader,
    token,
    payload,
    timeoutMs: config.timeoutMs,
  });
  return {
    at: payload.at,
    pathKeys: payload.paths.map((p) => p.key),
    pathStatuses: Object.fromEntries(payload.paths.map((p) => [p.key, p.status])),
    pathLatencies: Object.fromEntries(payload.paths.map((p) => [p.key, p.latencyMs ?? null])),
    pathsCount: payload.paths.length,
    status: receipt.status,
    accepted: receipt.accepted,
    requestId: receipt.requestId,
    lastSuccessAt: formatBeijingIso(),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawConfig = JSON.parse(fs.readFileSync(args.configPath, 'utf8'));
  const config = validateNetworkPathsConfig(rawConfig);

  if (args.inputPath) {
    const rawInput = readInputJson(args.inputPath);
    const payload = normalizeNetworkPathsPayload(rawInput);
    if (args.dryRun) {
      console.log(JSON.stringify(payload, null, 2));
      return;
    }
    const token = loadToken(config);
    const receipt = await runBatch(config, token, payload);
    console.log(JSON.stringify(receipt));
    return;
  }

  if (args.dryRun) {
    const payload = await buildNetworkPathsPayload(config);
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const token = loadToken(config);
  if (args.once) {
    const payload = await buildNetworkPathsPayload(config);
    const receipt = await runBatch(config, token, payload);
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
      const payload = await buildNetworkPathsPayload(config);
      const receipt = await runBatch(config, token, payload);
      if (receipt.skipped) {
        console.log(JSON.stringify({ event: 'network_paths.empty', at: receipt.at, lastSuccessAt }));
      } else {
        lastSuccessAt = receipt.lastSuccessAt;
        console.log(JSON.stringify({ event: 'network_paths.ok', ...receipt }));
      }
    } catch (err) {
      console.error(JSON.stringify({
        event: 'network_paths.error',
        at: formatBeijingIso(),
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
    console.log(JSON.stringify({ event: 'network_paths.stopped', at: formatBeijingIso(), signal, lastSuccessAt }));
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  await tick();
  timer = setInterval(tick, config.intervalSeconds * 1000);
}

main().catch((err) => {
  console.error(JSON.stringify({
    event: 'network_paths.fatal',
    at: formatBeijingIso(),
    code: err.code ?? 'FATAL',
    status: err.status ?? null,
    message: err instanceof SyntaxError ? 'Invalid JSON in network path configuration or input' : err.message,
    requestId: err.requestId ?? null,
  }));
  process.exit(1);
});

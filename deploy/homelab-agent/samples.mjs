#!/usr/bin/env node
import fs from 'node:fs';
import {
  buildSamplesPayload,
  formatBeijingIso,
  loadToken,
  normalizeSamplesPayload,
  sendSamples,
  validateSamplesConfig,
} from './collector.mjs';

function parseArgs(argv) {
  const opts = {
    configPath: process.env.STONE_HOMELAB_SAMPLES_CONFIG ?? '',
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
        'Usage: node deploy/homelab-agent/samples.mjs --config <path> [--once | --dry-run | --input <points.json>]\n'
        + '  --config, -c   Path to samples JSON config (or set STONE_HOMELAB_SAMPLES_CONFIG)\n'
        + '  --input, -i    Send or dry-run an explicit { series: [...] } JSON file (replay / backfill)\n'
        + '  --once         Collect configured custom metrics once, print sanitized receipt, and exit\n'
        + '  --dry-run      Build or validate payload and print JSON without sending',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.configPath) throw new Error('Missing --config <path> (or STONE_HOMELAB_SAMPLES_CONFIG)');
  return opts;
}

async function runBatch(config, token, payload) {
  const pointsCount = payload.series.reduce((sum, s) => sum + s.points.length, 0);
  if (pointsCount === 0) {
    return {
      at: formatBeijingIso(),
      seriesKeys: [],
      pointsCount: 0,
      status: null,
      accepted: 0,
      requestId: null,
      skipped: true,
      lastSuccessAt: null,
    };
  }
  const receipt = await sendSamples({
    endpoint: config.endpoint,
    hostHeader: config.hostHeader,
    token,
    payload,
    timeoutMs: config.timeoutMs,
  });
  return {
    at: formatBeijingIso(),
    seriesKeys: payload.series.map((s) => s.key),
    pointsCount,
    status: receipt.status,
    accepted: receipt.accepted,
    requestId: receipt.requestId,
    lastSuccessAt: formatBeijingIso(),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawConfig = JSON.parse(fs.readFileSync(args.configPath, 'utf8'));
  const config = validateSamplesConfig(rawConfig);

  if (args.inputPath) {
    const rawInput = JSON.parse(fs.readFileSync(args.inputPath, 'utf8'));
    const payload = normalizeSamplesPayload(rawInput);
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
    const payload = await buildSamplesPayload(config);
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const token = loadToken(config);
  if (args.once) {
    const payload = await buildSamplesPayload(config);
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
      const payload = await buildSamplesPayload(config);
      const receipt = await runBatch(config, token, payload);
      if (receipt.skipped) {
        console.log(JSON.stringify({ event: 'samples.empty', at: receipt.at, lastSuccessAt }));
      } else {
        lastSuccessAt = receipt.lastSuccessAt;
        console.log(JSON.stringify({ event: 'samples.ok', ...receipt }));
      }
    } catch (err) {
      console.error(JSON.stringify({
        event: 'samples.error',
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
    console.log(JSON.stringify({ event: 'samples.stopped', at: formatBeijingIso(), signal, lastSuccessAt }));
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  await tick();
  timer = setInterval(tick, config.intervalSeconds * 1000);
}

main().catch((err) => {
  console.error(JSON.stringify({
    event: 'samples.fatal',
    at: formatBeijingIso(),
    code: err.code ?? 'FATAL',
    message: err.message,
  }));
  process.exit(1);
});

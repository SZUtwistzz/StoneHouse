#!/usr/bin/env node
import fs from 'node:fs';
import {
  collectTailscaleStatus,
  convertTailscaleStatus,
  formatBeijingIso,
  loadToken,
  normalizeTailnetPayload,
  sendTailnetStatus,
  validateTailscaleDerpConfig,
} from './collector.mjs';

function parseArgs(argv) {
  const opts = {
    configPath: process.env.STONE_HOMELAB_TAILNET_CONFIG ?? '',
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
        'Usage: node deploy/homelab-agent/tailscale-derp.mjs --config <path> [--once | --dry-run | --input <status.json | ->]\n'
        + '  --config, -c   Path to Tailscale DERP JSON config (or set STONE_HOMELAB_TAILNET_CONFIG)\n'
        + '  --input, -i    Read raw `tailscale status --json` or normalized `{ at, tailnet }` JSON file (or "-" for stdin)\n'
        + '  --once         Collect from local tailscale CLI once, print sanitized receipt, and exit\n'
        + '  --dry-run      Collect/convert and print sanitized `{ at, tailnet }` JSON without sending',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.configPath) throw new Error('Missing --config <path> (or STONE_HOMELAB_TAILNET_CONFIG)');
  return opts;
}

function readInputJson(inputPath) {
  const rawText = inputPath === '-'
    ? fs.readFileSync(0, 'utf8')
    : fs.readFileSync(inputPath, 'utf8');
  return JSON.parse(rawText);
}

function diagnosticMessage(err) {
  // JSON parsers quote input fragments and execFile appends the child's stderr.
  if (err instanceof SyntaxError) return 'Invalid JSON in Tailscale configuration or status';
  if ('stderr' in err) return 'Unable to read status from the configured Tailscale CLI';
  return err.message;
}

function prepareInputPayload(rawInput, config) {
  if (rawInput && typeof rawInput === 'object' && Array.isArray(rawInput.tailnet)) {
    return normalizeTailnetPayload(rawInput);
  }
  return convertTailscaleStatus(rawInput, config);
}

function summarizeConnections(tailnet) {
  const counts = { direct: 0, relay: 0, offline: 0 };
  for (const n of tailnet) {
    if (n.connection in counts) counts[n.connection]++;
  }
  return counts;
}

async function runBatch(config, token, payload) {
  if (!payload.tailnet.length) {
    return {
      at: payload.at ?? formatBeijingIso(),
      nodeKeys: [],
      nodeConnections: {},
      counts: { direct: 0, relay: 0, offline: 0 },
      nodesCount: 0,
      status: null,
      accepted: 0,
      requestId: null,
      skipped: true,
      lastSuccessAt: null,
    };
  }
  const receipt = await sendTailnetStatus({
    endpoint: config.endpoint,
    hostHeader: config.hostHeader,
    token,
    payload,
    timeoutMs: config.timeoutMs,
  });
  return {
    at: payload.at,
    nodeKeys: payload.tailnet.map((n) => n.key),
    nodeConnections: Object.fromEntries(payload.tailnet.map((n) => [n.key, n.connection])),
    counts: summarizeConnections(payload.tailnet),
    nodesCount: payload.tailnet.length,
    status: receipt.status,
    accepted: receipt.accepted,
    requestId: receipt.requestId,
    lastSuccessAt: formatBeijingIso(),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawConfig = JSON.parse(fs.readFileSync(args.configPath, 'utf8'));
  const config = validateTailscaleDerpConfig(rawConfig);

  if (args.inputPath) {
    const rawInput = readInputJson(args.inputPath);
    const payload = prepareInputPayload(rawInput, config);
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
    const payload = await collectTailscaleStatus(config);
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const token = loadToken(config);
  if (args.once) {
    const payload = await collectTailscaleStatus(config);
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
      const payload = await collectTailscaleStatus(config);
      const receipt = await runBatch(config, token, payload);
      if (receipt.skipped) {
        console.log(JSON.stringify({ event: 'tailscale_derp.empty', at: receipt.at, lastSuccessAt }));
      } else {
        lastSuccessAt = receipt.lastSuccessAt;
        console.log(JSON.stringify({ event: 'tailscale_derp.ok', ...receipt }));
      }
    } catch (err) {
      console.error(JSON.stringify({
        event: 'tailscale_derp.error',
        at: formatBeijingIso(),
        code: err.code ?? 'SEND_FAILED',
        status: err.status ?? null,
        message: diagnosticMessage(err),
        requestId: err.requestId ?? null,
        lastSuccessAt,
      }));
    } finally {
      running = false;
    }
  };

  const stop = (signal) => {
    if (timer) clearInterval(timer);
    console.log(JSON.stringify({ event: 'tailscale_derp.stopped', at: formatBeijingIso(), signal, lastSuccessAt }));
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  await tick();
  timer = setInterval(tick, config.intervalSeconds * 1000);
}

main().catch((err) => {
  console.error(JSON.stringify({
    event: 'tailscale_derp.fatal',
    at: formatBeijingIso(),
    code: err.code ?? 'FATAL',
    status: err.status ?? null,
    message: diagnosticMessage(err),
    requestId: err.requestId ?? null,
  }));
  process.exit(1);
});

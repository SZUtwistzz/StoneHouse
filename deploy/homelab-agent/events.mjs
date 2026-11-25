#!/usr/bin/env node
import fs from 'node:fs';
import {
  formatBeijingIso,
  loadToken,
  normalizeEventsPayload,
  sendEvents,
  validateEventsConfig,
} from './collector.mjs';

function parseArgs(argv) {
  const opts = {
    configPath: process.env.STONE_HOMELAB_EVENTS_CONFIG ?? '',
    inputPath: '',
    dryRun: false,
    event: {},
    hasSingleFlags: false,
  };
  const flagMap = {
    '--fingerprint': 'fingerprint',
    '--status': 'status',
    '--title': 'title',
    '--service': 'service',
    '--metric': 'metric',
    '--unit': 'unit',
    '--series': 'series',
    '--device-key': 'deviceKey',
    '--app-key': 'appKey',
    '--summary': 'summary',
    '--detail': 'detail',
    '--peak-label': 'peakLabel',
    '--current-label': 'currentLabel',
    '--at': 'at',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config' || arg === '-c') {
      opts.configPath = argv[++i] ?? '';
    } else if (arg === '--input' || arg === '-i') {
      opts.inputPath = argv[++i] ?? '';
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node deploy/homelab-agent/events.mjs --config <path> [--dry-run] (--input <file.json | -> | --fingerprint <fp> --status <firing|resolved> --title <title> [options])\n'
        + '  --config, -c       Path to events JSON config (or set STONE_HOMELAB_EVENTS_CONFIG)\n'
        + '  --input, -i        Path to { events: [...] } JSON file, or "-" to read JSON from stdin\n'
        + '  --fingerprint      Stable upstream fingerprint for single-event mode\n'
        + '  --status           firing | resolved\n'
        + '  --title            Human-readable event title\n'
        + '  --service          Optional service name\n'
        + '  --metric           Optional metric name\n'
        + '  --unit             Optional unit (e.g. s, ms, %)\n'
        + '  --series           Optional linked series key (e.g. custom:edge-gw.p99_s)\n'
        + '  --device-key       Optional linked device agent_key\n'
        + '  --app-key          Optional linked app agent_key\n'
        + '  --summary          Optional summary text\n'
        + '  --detail           Optional timeline transition detail\n'
        + '  --peak-label       Optional peak label (e.g. "1.82 s")\n'
        + '  --current-label    Optional current label (e.g. "146 ms")\n'
        + '  --at               Optional source ISO 8601 timestamp with timezone offset\n'
        + '  --dry-run          Validate and print normalized JSON payload without sending',
      );
      process.exit(0);
    } else if (Object.hasOwn(flagMap, arg)) {
      opts.event[flagMap[arg]] = argv[++i] ?? '';
      opts.hasSingleFlags = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.configPath) throw new Error('Missing --config <path> (or STONE_HOMELAB_EVENTS_CONFIG)');
  if (!opts.inputPath && !opts.hasSingleFlags) {
    throw new Error('Provide either --input <file.json | -> or --fingerprint/--status/--title flags');
  }
  if (opts.inputPath && opts.hasSingleFlags) {
    throw new Error('Cannot combine --input with single-event flags');
  }
  return opts;
}

function readInputJson(inputPath) {
  const rawText = inputPath === '-'
    ? fs.readFileSync(0, 'utf8')
    : fs.readFileSync(inputPath, 'utf8');
  return JSON.parse(rawText);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawConfig = JSON.parse(fs.readFileSync(args.configPath, 'utf8'));
  const config = validateEventsConfig(rawConfig);

  const rawPayload = args.inputPath
    ? readInputJson(args.inputPath)
    : { events: [args.event] };
  const payload = normalizeEventsPayload(rawPayload, config.defaults);

  if (args.dryRun) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const token = loadToken(config);
  const receipt = await sendEvents({
    endpoint: config.endpoint,
    hostHeader: config.hostHeader,
    token,
    payload,
    timeoutMs: config.timeoutMs,
  });

  console.log(JSON.stringify({
    at: formatBeijingIso(),
    count: payload.events.length,
    fingerprints: payload.events.map((e) => e.fingerprint),
    statuses: payload.events.map((e) => e.status),
    status: receipt.status,
    accepted: receipt.accepted,
    requestId: receipt.requestId,
    lastSuccessAt: formatBeijingIso(),
  }));
}

main().catch((err) => {
  console.error(JSON.stringify({
    event: 'events.fatal',
    at: formatBeijingIso(),
    code: err.code ?? 'FATAL',
    status: err.status ?? null,
    message: err.message,
    requestId: err.requestId ?? null,
  }));
  process.exit(1);
});

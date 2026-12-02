import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const CUSTOM_SERIES_RE = /^custom:[A-Za-z0-9_.:-]{1,80}$/;
const SERIES_RE = /^(custom|app|device|path):[A-Za-z0-9_.:-]{1,120}$/;
const EVENT_STATUSES = new Set(['firing', 'resolved']);
const PATH_STATUSES = new Set(['ok', 'degraded', 'down']);
const PING_HOST_RE = /^[A-Za-z0-9_.:-]{1,253}$/;
const OFFSET_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const UNIT_RE = /^[A-Za-z0-9_.@-]{1,128}$/;
const CONTAINER_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const DEVICE_KINDS = new Set(['desktop', 'laptop', 'phone', 'server', 'other']);
const PUBLIC_BLOCKED_HOSTS = new Set(['stonehousedesk.cn', 'www.stonehousedesk.cn']);

const GIB = 1024 ** 3;
const round1 = (n) => Math.round(n * 10) / 10;

function roundPrecision(value, precision) {
  if (!Number.isFinite(value)) return null;
  if (precision == null) return value;
  const p = Number(precision);
  if (!Number.isInteger(p) || p < 0 || p > 6) return value;
  const factor = 10 ** p;
  return Math.round(value * factor) / factor;
}

export function isPublicWorkbenchHost(host) {
  return PUBLIC_BLOCKED_HOSTS.has(String(host ?? '').split(':')[0].toLowerCase().replace(/\.$/, ''));
}

function assertPrivateEndpoint(endpoint, hostHeader) {
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('config.endpoint must use http or https');
  }
  if (isPublicWorkbenchHost(parsed.hostname)) {
    throw new Error('Refusing to send homelab ingest token to public domain; use an approved private ingress');
  }
  if (isPublicWorkbenchHost(hostHeader)) {
    throw new Error('Refusing to send homelab ingest token with public Host header');
  }
  return parsed;
}

export function formatBeijingIso(ms = Date.now(), preserveMilliseconds = false) {
  const shifted = new Date(ms + 8 * 60 * 60_000);
  const y = shifted.getUTCFullYear();
  const mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const h = String(shifted.getUTCHours()).padStart(2, '0');
  const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
  const s = String(shifted.getUTCSeconds()).padStart(2, '0');
  const fraction = preserveMilliseconds && shifted.getUTCMilliseconds()
    ? `.${String(shifted.getUTCMilliseconds()).padStart(3, '0')}`
    : '';
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${fraction}+08:00`;
}

export function computeCpuPercent(startCpus, endCpus) {
  if (!Array.isArray(startCpus) || !Array.isArray(endCpus) || startCpus.length === 0 || startCpus.length !== endCpus.length) {
    return null;
  }
  let idleDelta = 0;
  let totalDelta = 0;
  for (let i = 0; i < startCpus.length; i++) {
    const a = startCpus[i]?.times;
    const b = endCpus[i]?.times;
    if (!a || !b) return null;
    const aTotal = a.user + a.nice + a.sys + a.idle + a.irq;
    const bTotal = b.user + b.nice + b.sys + b.idle + b.irq;
    const dt = bTotal - aTotal;
    const di = b.idle - a.idle;
    if (dt < 0 || di < 0) return null;
    totalDelta += dt;
    idleDelta += di;
  }
  if (totalDelta <= 0) return null;
  const pct = ((totalDelta - idleDelta) / totalDelta) * 100;
  return Math.min(100, Math.max(0, round1(pct)));
}

export function parseLinuxMeminfo(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const kb = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_()]+):\s+(\d+)\s+kB/.exec(line);
    if (match) kb.set(match[1], Number(match[2]));
  }
  const totalKb = kb.get('MemTotal');
  if (!totalKb || totalKb <= 0) return null;
  let availKb = kb.get('MemAvailable');
  if (availKb == null) {
    const free = kb.get('MemFree');
    const buffers = kb.get('Buffers') ?? 0;
    const cached = kb.get('Cached') ?? 0;
    if (free == null) return null;
    availKb = free + buffers + cached;
  }
  const usedBytes = Math.max(0, (totalKb - availKb) * 1024);
  const totalBytes = totalKb * 1024;
  return {
    memUsedGb: round1(usedBytes / GIB),
    memTotalGb: round1(totalBytes / GIB),
  };
}

export function parseMacVmStat(text, totalBytes) {
  if (typeof text !== 'string' || !Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const pageSizeMatch = /page size of (\d+) bytes/i.exec(text);
  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;
  const readPages = (label) => {
    const re = new RegExp(`^${label}:\\s+(\\d+)\\.`, 'm');
    const m = re.exec(text);
    return m ? Number(m[1]) : null;
  };
  const active = readPages('Pages active');
  const wired = readPages('Pages wired down');
  const compressed = readPages('Pages occupied by compressor') ?? 0;
  if (active == null || wired == null) return null;
  const usedBytes = Math.min(totalBytes, Math.max(0, (active + wired + compressed) * pageSize));
  return {
    memUsedGb: round1(usedBytes / GIB),
    memTotalGb: round1(totalBytes / GIB),
  };
}

export function collectDiskStats(diskPath, statfsFn = fs.statfsSync) {
  if (!diskPath || typeof diskPath !== 'string') return null;
  try {
    const stats = statfsFn(diskPath);
    if (!stats || !Number.isFinite(stats.blocks) || !Number.isFinite(stats.bsize) || stats.blocks <= 0 || stats.bsize <= 0) {
      return null;
    }
    const totalBytes = stats.blocks * stats.bsize;
    const freeBytes = Math.max(0, stats.bfree * stats.bsize);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    return {
      diskUsedGb: round1(usedBytes / GIB),
      diskTotalGb: round1(totalBytes / GIB),
    };
  } catch {
    return null;
  }
}

function defaultVolumeId(mountPath) {
  if (mountPath === '/') return 'root';
  const cleaned = mountPath.replace(/^\/+|\/+$/g, '').replace(/[^A-Za-z0-9_.:-]+/g, '-').toLowerCase();
  return (cleaned || 'disk').slice(0, 64);
}

export function collectDiskVolumes(diskPaths, deps = {}) {
  if (!Array.isArray(diskPaths) || diskPaths.length === 0) return [];
  const statfsFn = deps.statfsSync ?? fs.statfsSync;
  const statFn = deps.statSync ?? fs.statSync;
  const seenDevs = new Set();
  const seenIds = new Set();
  const volumes = [];
  for (const raw of diskPaths.slice(0, 32)) {
    const entry = typeof raw === 'string' ? { path: raw } : raw;
    if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string' || !entry.path.trim()) continue;
    const mountPath = entry.path.trim();
    // Skip unmounted mountpoints that fall back to the parent filesystem device (e.g. locked LUKS mount dir on /).
    if (statFn) {
      try {
        const st = statFn(mountPath);
        if (st && st.dev != null) {
          if (seenDevs.has(st.dev)) continue;
          seenDevs.add(st.dev);
        }
      } catch {
        continue;
      }
    }
    const stats = collectDiskStats(mountPath, statfsFn);
    if (!stats || stats.diskTotalGb <= 0) continue;
    const id = (typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : defaultVolumeId(mountPath)).slice(0, 64);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const name = (typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : (mountPath === '/' ? '系统盘 /' : mountPath)).slice(0, 60);
    volumes.push({
      id,
      name,
      usedGb: Math.min(stats.diskTotalGb, stats.diskUsedGb),
      totalGb: stats.diskTotalGb,
    });
  }
  return volumes;
}

const VIRTUAL_GPU_RE = /\b(Virtual|GameViewer|Parsec|Sunlogin|Oray|ToDesk|AnyDesk|TeamViewer|RustDesk|Spacedesk|IddSample|Indirect Display|Remote Display|Basic Display|Basic Render|Mirage|Citrix|VMware|VirtualBox|Hyper-V|QXL|VirtIO|Bochs|LuminonCore|Meta Virtual|Oculus Virtual)\b/i;
const DISCRETE_GPU_RE = /\b(NVIDIA|GeForce|RTX|GTX|Quadro|Tesla|Radeon\s+(?:RX|Pro|VII|R[579])|Intel.*\bArc\b)\b/i;

export function selectPreferredGpuModels(models) {
  if (!Array.isArray(models)) return undefined;
  const cleaned = [...new Set(models.map((name) => (typeof name === 'string' ? name.trim() : '')).filter(Boolean))];
  if (!cleaned.length) return undefined;
  const real = cleaned.filter((name) => !VIRTUAL_GPU_RE.test(name));
  const discrete = real.filter((name) => DISCRETE_GPU_RE.test(name));
  const picked = discrete.length ? discrete : real.length ? real : cleaned;
  return picked.join(' / ').slice(0, 160) || undefined;
}

async function graphicsModel(platform, exec) {
  const options = { timeout: 5000, maxBuffer: 512 * 1024 };
  let models;
  if (platform === 'darwin') {
    const { stdout } = await exec('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json'], options);
    models = JSON.parse(stdout).SPDisplaysDataType.map(gpu => gpu.sppci_model);
  } else if (platform === 'win32') {
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); (Get-CimInstance Win32_VideoController).Name'], options);
    models = stdout.split(/\r?\n/);
  } else if (platform === 'linux') {
    const { stdout } = await exec('lspci', [], { ...options, env: { ...process.env, LC_ALL: 'C' } });
    models = stdout.split('\n').flatMap(line => {
      const device = /(?:VGA compatible controller|3D controller|Display controller): (.+)/.exec(line);
      return device ? [device[1]] : [];
    });
  } else {
    return undefined;
  }
  return selectPreferredGpuModels(models);
}

export async function collectHostMetrics(metricsConfig = {}, deps = {}) {
  const result = {};
  const platform = deps.platform ?? process.platform;
  const sampleMs = Math.max(50, Math.min(5000, Number(metricsConfig.cpuSampleMs ?? 500)));

  if (metricsConfig.hardware === true) {
    const cpuModel = (deps.cpus ?? os.cpus)()[0]?.model?.trim();
    if (cpuModel) result.cpuModel = cpuModel.slice(0, 160);
    try {
      const model = await graphicsModel(platform, deps.execFile ?? execFileAsync);
      if (model) result.gpuModel = model;
    } catch {
      // Graphics inventory is optional on headless hosts.
    }
  }

  if (metricsConfig.cpu !== false) {
    try {
      const cpusFn = deps.cpus ?? os.cpus;
      const sleepFn = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
      const before = cpusFn();
      await sleepFn(sampleMs);
      const after = cpusFn();
      const cpuPercent = computeCpuPercent(before, after);
      if (cpuPercent != null) result.cpuPercent = cpuPercent;
    } catch {
      // Omit cpuPercent when unavailable on this host.
    }
  }

  if (metricsConfig.memory !== false) {
    try {
      let mem = null;
      if (platform === 'linux' || platform === 'android') {
        const readFile = deps.readFileSync ?? fs.readFileSync;
        mem = parseLinuxMeminfo(readFile('/proc/meminfo', 'utf8'));
      } else if (platform === 'darwin') {
        const execFn = deps.execFile ?? execFileAsync;
        const totalBytes = (deps.totalmem ?? os.totalmem)();
        const { stdout } = await execFn('vm_stat', [], { timeout: 3000 });
        mem = parseMacVmStat(stdout, totalBytes);
      } else if (platform === 'win32') {
        const total = (deps.totalmem ?? os.totalmem)();
        const free = (deps.freemem ?? os.freemem)();
        if (total > 0 && free >= 0 && free <= total) {
          mem = { memUsedGb: round1((total - free) / GIB), memTotalGb: round1(total / GIB) };
        }
      }
      if (mem && mem.memTotalGb > 0) {
        result.memUsedGb = mem.memUsedGb;
        result.memTotalGb = mem.memTotalGb;
      }
    } catch {
      // Omit memory fields when unavailable on this host.
    }
  }

  if (Array.isArray(metricsConfig.diskPaths) && metricsConfig.diskPaths.length > 0) {
    const volumes = collectDiskVolumes(metricsConfig.diskPaths, deps);
    if (volumes.length > 0) {
      result.disks = volumes;
      result.diskTotalGb = round1(volumes.reduce((s, d) => s + d.totalGb, 0));
      result.diskUsedGb = Math.min(result.diskTotalGb, round1(volumes.reduce((s, d) => s + d.usedGb, 0)));
    }
  } else if (metricsConfig.diskPath) {
    const disk = collectDiskStats(metricsConfig.diskPath, deps.statfsSync ?? fs.statfsSync);
    if (disk && disk.diskTotalGb > 0) {
      result.diskUsedGb = disk.diskUsedGb;
      result.diskTotalGb = disk.diskTotalGb;
    }
  }

  return result;
}

function httpProbe({ url, expectedStatus, timeoutMs = 4000, headers = {} }) {
  return new Promise((resolve) => {
    const started = performance.now();
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return resolve({ ok: false });
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.request(parsed, { method: 'GET', headers, agent: false, timeout: timeoutMs }, (res) => {
      res.resume();
      res.once('end', () => {
        const latencyMs = Math.max(0, Math.round(performance.now() - started));
        const allowed = Array.isArray(expectedStatus)
          ? expectedStatus.includes(res.statusCode)
          : expectedStatus != null
            ? res.statusCode === expectedStatus
            : res.statusCode >= 200 && res.statusCode < 300;
        resolve({ ok: allowed, latencyMs });
      });
    });
    req.once('timeout', () => {
      req.destroy();
      resolve({ ok: false });
    });
    req.once('error', () => resolve({ ok: false }));
    req.end();
  });
}

function tcpProbe({ host = '127.0.0.1', port, timeoutMs = 3000 }) {
  return new Promise((resolve) => {
    const started = performance.now();
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok ? { ok: true, latencyMs: Math.max(0, Math.round(performance.now() - started)) } : { ok: false });
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export async function probeApp(appConfig, deps = {}) {
  if (!appConfig || !KEY_RE.test(String(appConfig.key ?? ''))) {
    throw new Error(`Invalid app key: ${String(appConfig?.key ?? '')}`);
  }
  const check = appConfig.check;
  if (!check || typeof check !== 'object') {
    throw new Error(`Missing check config for app "${appConfig.key}"`);
  }

  let status = 'down';
  let latencyMs;
  const degradedMs = check.degradedMs != null ? Number(check.degradedMs) : null;

  if (check.type === 'http') {
    const res = await (deps.httpProbe ?? httpProbe)(check);
    if (res.ok) {
      latencyMs = res.latencyMs;
      status = degradedMs != null && latencyMs != null && latencyMs > degradedMs ? 'degraded' : 'up';
    }
  } else if (check.type === 'tcp') {
    const res = await (deps.tcpProbe ?? tcpProbe)(check);
    if (res.ok) {
      latencyMs = res.latencyMs;
      status = degradedMs != null && latencyMs != null && latencyMs > degradedMs ? 'degraded' : 'up';
    }
  } else if (check.type === 'systemd') {
    if (!UNIT_RE.test(String(check.unit ?? ''))) {
      throw new Error(`Invalid systemd unit name for app "${appConfig.key}"`);
    }
    const execFn = deps.execFile ?? execFileAsync;
    const started = performance.now();
    try {
      await execFn('systemctl', ['is-active', '--quiet', check.unit], { timeout: check.timeoutMs ?? 3000 });
      status = 'up';
      latencyMs = Math.max(0, Math.round(performance.now() - started));
    } catch {
      status = 'down';
    }
  } else if (check.type === 'docker') {
    if (!CONTAINER_RE.test(String(check.container ?? ''))) {
      throw new Error(`Invalid docker container name for app "${appConfig.key}"`);
    }
    const execFn = deps.execFile ?? execFileAsync;
    const started = performance.now();
    try {
      const { stdout } = await execFn(
        'docker',
        ['inspect', '-f', '{{.State.Running}}:{{if .State.Health}}{{.State.Health.Status}}{{end}}', check.container],
        { timeout: check.timeoutMs ?? 4000 },
      );
      const [running, health = ''] = stdout.trim().split(':');
      latencyMs = Math.max(0, Math.round(performance.now() - started));
      if (running !== 'true') status = 'down';
      else if (health === '' || health === 'healthy') status = 'up';
      else if (health === 'starting') status = 'degraded';
      else status = 'down';
    } catch {
      status = 'down';
    }
  } else {
    throw new Error(`Unsupported check type "${check.type}" for app "${appConfig.key}"`);
  }

  const entry = { key: appConfig.key, status };
  if (appConfig.name) entry.name = String(appConfig.name).slice(0, 60);
  if (latencyMs != null && status !== 'down') entry.latencyMs = latencyMs;
  if (appConfig.portLabel) entry.portLabel = String(appConfig.portLabel).slice(0, 60);
  if (appConfig.description) entry.description = String(appConfig.description).slice(0, 200);
  return entry;
}

export function validateConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Config must be a JSON object');
  if (!config.device || !KEY_RE.test(String(config.device.key ?? ''))) {
    throw new Error('config.device.key must match ^[A-Za-z0-9_.:-]{1,64}$');
  }
  if (config.device.kind != null && !DEVICE_KINDS.has(config.device.kind)) {
    throw new Error('config.device.kind must be one of desktop, laptop, phone, server, other');
  }
  const endpoint = config.endpoint ?? 'http://127.0.0.1:5175/v1/ingest/homelab/heartbeat';
  const parsed = assertPrivateEndpoint(endpoint, config.hostHeader);
  const apps = Array.isArray(config.apps) ? config.apps : [];
  if (apps.length > 100) throw new Error('config.apps supports at most 100 entries');
  const seen = new Set();
  for (const a of apps) {
    if (!a || !KEY_RE.test(String(a.key ?? ''))) throw new Error(`Invalid app key: ${String(a?.key ?? '')}`);
    if (seen.has(a.key)) throw new Error(`Duplicate app key: ${a.key}`);
    seen.add(a.key);
  }
  const hostHeader = config.hostHeader ?? ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.port === '5175' ? 'localhost:5175' : undefined);
  const out = {
    endpoint,
    hostHeader,
    intervalSeconds: Math.max(15, Number(config.intervalSeconds ?? 60)),
    timeoutMs: Math.max(1000, Math.min(30_000, Number(config.timeoutMs ?? 8000))),
    device: {
      key: config.device.key,
      ...(config.device.name ? { name: String(config.device.name).slice(0, 60) } : {}),
      ...(config.device.kind ? { kind: config.device.kind } : {}),
    },
    metrics: config.metrics ?? {},
    apps,
    tokenFile: config.tokenFile ?? null,
  };
  if (Array.isArray(config.customMetrics) && config.customMetrics.length > 0) {
    const defaultSamplesUrl = new URL('/v1/ingest/homelab/samples', parsed).toString();
    const samplesCfg = validateSamplesConfig({
      endpoint: config.samplesEndpoint ?? defaultSamplesUrl,
      hostHeader,
      intervalSeconds: out.intervalSeconds,
      timeoutMs: out.timeoutMs,
      tokenFile: out.tokenFile,
      customMetrics: config.customMetrics,
    });
    out.samplesEndpoint = samplesCfg.endpoint;
    out.customMetrics = samplesCfg.customMetrics;
  }
  if (Array.isArray(config.networkPaths) && config.networkPaths.length > 0) {
    const defaultNetworkUrl = new URL('/v1/ingest/homelab/network', parsed).toString();
    const networkCfg = validateNetworkPathsConfig({
      endpoint: config.networkEndpoint ?? defaultNetworkUrl,
      hostHeader,
      intervalSeconds: out.intervalSeconds,
      timeoutMs: out.timeoutMs,
      tokenFile: out.tokenFile,
      paths: config.networkPaths,
    });
    out.networkEndpoint = networkCfg.endpoint;
    out.networkPaths = networkCfg.paths;
  }
  return out;
}

export function parseTimestampToIso(raw, fallbackMs = Date.now()) {
  if (raw == null || raw === '') return formatBeijingIso(fallbackMs);
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = Math.abs(raw) > 1e12 ? Math.round(raw) : Math.round(raw * 1000);
    return formatBeijingIso(ms, true);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!OFFSET_ISO_RE.test(trimmed) || Number.isNaN(Date.parse(trimmed))) {
      throw new Error(`Timestamp must be ISO 8601 with timezone offset: ${trimmed}`);
    }
    return trimmed;
  }
  throw new Error(`Unsupported timestamp value: ${String(raw)}`);
}

export function readJsonPath(obj, dotPath) {
  if (obj == null || typeof dotPath !== 'string' || !dotPath.trim()) return undefined;
  let cur = obj;
  for (const part of dotPath.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function sampleNumber(raw) {
  const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return Number.isFinite(value) ? value : null;
}

export function parsePrometheusQueryResult(json) {
  if (!json || json.status !== 'success' || !Array.isArray(json.data?.result) || json.data.result.length === 0) {
    return null;
  }
  const first = json.data.result[0];
  const pair = first?.value;
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const tsSec = sampleNumber(pair[0]);
  const val = sampleNumber(pair[1]);
  if (val === null || tsSec === null) return null;
  return {
    value: val,
    tsMs: Math.round(tsSec * 1000),
  };
}

function parsePrometheusLabels(raw) {
  const labels = {};
  const re = /([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"((?:\\.|[^"\\])*)"/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    labels[m[1]] = m[2].replace(/\\(["\\n])/g, (_, ch) => (ch === 'n' ? '\n' : ch));
  }
  return labels;
}

export function parsePrometheusTextValue(text, metricName, matchLabels = {}) {
  if (typeof text !== 'string' || !metricName) return null;
  const wantedEntries = Object.entries(matchLabels ?? {});
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Za-z_:][A-Za-z0-9_:]*)(?:\{([^}]*)\})?\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[+-]?Inf|NaN)(?:\s+(\d+))?$/.exec(line);
    if (!match || match[1] !== metricName) continue;
    if (wantedEntries.length > 0) {
      const parsedLabels = match[2] ? parsePrometheusLabels(match[2]) : {};
      let ok = true;
      for (const [k, v] of wantedEntries) {
        if (parsedLabels[k] !== String(v)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
    }
    const val = Number(match[3]);
    if (!Number.isFinite(val)) return null;
    const tsMs = match[4] != null ? Number(match[4]) : null;
    return { value: val, tsMs: Number.isFinite(tsMs) ? tsMs : null };
  }
  return null;
}

function httpGetText({ url, headers = {}, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error(`Invalid URL: ${url}`));
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error('Only http and https URLs are supported'));
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.request(parsed, { method: 'GET', headers, agent: false, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > 1024 * 1024) {
          req.destroy();
          reject(new Error('Metric response exceeds 1 MiB limit'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`Metric source returned HTTP ${res.statusCode}`));
          return;
        }
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
    });
    req.once('timeout', () => {
      req.destroy();
      reject(new Error(`Metric source timed out after ${timeoutMs}ms`));
    });
    req.once('error', reject);
    req.end();
  });
}

export async function collectCustomMetric(metricConfig, deps = {}) {
  if (!metricConfig || !CUSTOM_SERIES_RE.test(String(metricConfig.key ?? ''))) {
    throw new Error(`Invalid custom series key: ${String(metricConfig?.key ?? '')}`);
  }
  const source = metricConfig.source;
  if (!source || typeof source !== 'object') {
    throw new Error(`Missing source config for metric "${metricConfig.key}"`);
  }
  const nowFn = deps.now ?? Date.now;
  const fetchText = deps.httpGetText ?? httpGetText;
  const scale = source.scale != null ? Number(source.scale) : 1;
  if (!Number.isFinite(scale)) {
    throw new Error(`Invalid scale for metric "${metricConfig.key}"`);
  }

  let rawValue = null;
  let rawTime = null;

  try {
    if (source.type === 'http_latency') {
      const res = await (deps.httpProbe ?? httpProbe)(source);
      if (!res.ok || !Number.isFinite(res.latencyMs)) return null;
      rawValue = res.latencyMs;
      rawTime = nowFn();
    } else if (source.type === 'http_json') {
      const text = await fetchText({ url: source.url, headers: source.headers, timeoutMs: source.timeoutMs ?? 5000 });
      const json = JSON.parse(text);
      const val = sampleNumber(readJsonPath(json, source.valuePath));
      if (val === null) return null;
      rawValue = val;
      rawTime = source.timePath ? readJsonPath(json, source.timePath) : nowFn();
      if (rawTime == null || rawTime === '') return null;
    } else if (source.type === 'prometheus_query') {
      const target = new URL(source.url);
      if (!target.pathname.endsWith('/api/v1/query')) {
        target.pathname = `${target.pathname.replace(/\/+$/, '')}/api/v1/query`;
      }
      if (source.query) target.searchParams.set('query', source.query);
      const text = await fetchText({ url: target.toString(), headers: source.headers, timeoutMs: source.timeoutMs ?? 5000 });
      const parsed = parsePrometheusQueryResult(JSON.parse(text));
      if (!parsed) return null;
      rawValue = parsed.value;
      rawTime = formatBeijingIso(parsed.tsMs, true);
    } else if (source.type === 'prometheus_text') {
      const text = await fetchText({ url: source.url, headers: source.headers, timeoutMs: source.timeoutMs ?? 5000 });
      const parsed = parsePrometheusTextValue(text, source.metric, source.labels);
      if (!parsed) return null;
      rawValue = parsed.value;
      rawTime = formatBeijingIso(parsed.tsMs ?? nowFn(), true);
    } else {
      throw new Error(`Unsupported custom metric source type "${source.type}"`);
    }
    const value = roundPrecision(rawValue * scale, metricConfig.precision);
    if (value == null) return null;
    return { key: metricConfig.key, point: { at: parseTimestampToIso(rawTime), value } };
  } catch (err) {
    if (String(err?.message ?? '').startsWith('Unsupported custom metric source type')) throw err;
    return null;
  }
}

export function validateSamplesConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Samples config must be a JSON object');
  const endpoint = config.endpoint ?? 'http://127.0.0.1:5175/v1/ingest/homelab/samples';
  const parsed = assertPrivateEndpoint(endpoint, config.hostHeader);
  const customMetrics = Array.isArray(config.customMetrics) ? config.customMetrics : [];
  if (customMetrics.length > 50) throw new Error('config.customMetrics supports at most 50 series');
  const seen = new Set();
  for (const m of customMetrics) {
    if (!m || !CUSTOM_SERIES_RE.test(String(m.key ?? ''))) {
      throw new Error(`Invalid custom series key: ${String(m?.key ?? '')} (must match ^custom:[A-Za-z0-9_.:-]{1,80}$)`);
    }
    if (seen.has(m.key)) throw new Error(`Duplicate custom series key: ${m.key}`);
    seen.add(m.key);
    if (!m.source || typeof m.source !== 'object') {
      throw new Error(`Missing source config for metric "${m.key}"`);
    }
  }
  return {
    endpoint,
    hostHeader: config.hostHeader ?? ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.port === '5175' ? 'localhost:5175' : undefined),
    intervalSeconds: Math.max(15, Number(config.intervalSeconds ?? 60)),
    timeoutMs: Math.max(1000, Math.min(30_000, Number(config.timeoutMs ?? 8000))),
    tokenFile: config.tokenFile ?? null,
    customMetrics,
  };
}

export function normalizeSamplesPayload(rawPayload) {
  if (!rawPayload || typeof rawPayload !== 'object' || !Array.isArray(rawPayload.series)) {
    throw new Error('Samples payload must be an object with a "series" array');
  }
  if (rawPayload.series.length > 50) throw new Error('Samples payload supports at most 50 series per request');
  const series = rawPayload.series.map((s) => {
    if (!s || !CUSTOM_SERIES_RE.test(String(s.key ?? ''))) {
      throw new Error(`Invalid custom series key: ${String(s?.key ?? '')}`);
    }
    if (!Array.isArray(s.points) || s.points.length > 1000) {
      throw new Error(`Invalid points array for series "${s.key}" (max 1000 points)`);
    }
    const points = s.points.map((p) => {
      if (!p || typeof p !== 'object') throw new Error(`Invalid point in series "${s.key}"`);
      const value = sampleNumber(p.value);
      if (value === null) throw new Error(`Non-finite point value in series "${s.key}"`);
      if (p.at == null || p.at === '') throw new Error(`Missing point timestamp in series "${s.key}"`);
      const at = parseTimestampToIso(p.at);
      return { at, value };
    });
    return { key: s.key, points };
  });
  return { series };
}

export async function buildSamplesPayload(validatedConfig, deps = {}) {
  const series = [];
  for (const metricCfg of validatedConfig.customMetrics ?? []) {
    const sample = await collectCustomMetric(metricCfg, deps);
    if (sample) series.push({ key: sample.key, points: [sample.point] });
  }
  return { series };
}

export function loadToken(validatedConfig, env = process.env) {
  const fromEnv = env.STONE_HOMELAB_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  if (validatedConfig.tokenFile) {
    const raw = fs.readFileSync(validatedConfig.tokenFile, 'utf8').trim();
    if (!raw) throw new Error('Token file is empty');
    return raw;
  }
  throw new Error('Missing homelab ingest token: set config.tokenFile or STONE_HOMELAB_TOKEN');
}

export async function buildHeartbeatPayload(validatedConfig, deps = {}) {
  const at = formatBeijingIso((deps.now ?? Date.now)());
  const metrics = await collectHostMetrics(validatedConfig.metrics, deps);
  const apps = [];
  for (const appCfg of validatedConfig.apps) {
    apps.push(await probeApp(appCfg, deps));
  }
  return {
    device: validatedConfig.device,
    at,
    ...metrics,
    apps,
  };
}

function postPrivateJson({
  endpoint, hostHeader, token, payload, timeoutMs = 8000, label = 'Ingest',
  confirmReceipt = json => json?.ok === true,
}) {
  let parsed;
  try {
    parsed = assertPrivateEndpoint(endpoint, hostHeader);
  } catch (err) {
    return Promise.reject(err);
  }
  const body = JSON.stringify(payload);
  const headers = {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    authorization: `Bearer ${token}`,
    ...(hostHeader ? { host: hostHeader } : {}),
  };
  const mod = parsed.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(parsed, { method: 'POST', headers, agent: false, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > 64 * 1024) {
          req.destroy();
          reject(new Error('Response exceeds 64 KiB limit'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
        const requestId = res.headers['x-request-id'] ?? json?.error?.requestId ?? null;
        if (res.statusCode === 200 && confirmReceipt(json)) {
          resolve({ status: 200, ok: true, accepted: json.accepted, requestId });
        } else {
          const code = json?.error?.code ?? `HTTP_${res.statusCode}`;
          const message = json?.error?.message ?? `Unexpected status ${res.statusCode}`;
          const err = new Error(`${code}: ${message}`);
          err.status = res.statusCode;
          err.code = code;
          err.requestId = requestId;
          reject(err);
        }
      });
    });
    req.once('timeout', () => {
      req.destroy();
      reject(new Error(`${label} request timed out after ${timeoutMs}ms`));
    });
    req.once('error', reject);
    req.end(body);
  });
}

export function sendHeartbeat({ endpoint, hostHeader, token, payload, timeoutMs = 8000 }) {
  return postPrivateJson({ endpoint, hostHeader, token, payload, timeoutMs, label: 'Heartbeat' });
}

/** Forward only to the loopback workbench, using the phone's locations-scoped bearer. */
export function sendOverlandBatch({ payload, token, workbenchPort = 5175 }) {
  const endpoint = new URL('http://127.0.0.1:5175/v1/ingest/locations');
  endpoint.port = workbenchPort;
  return postPrivateJson({
    endpoint: endpoint.href,
    hostHeader: 'localhost:5175', token, payload, label: 'Overland',
    confirmReceipt: json => json?.result === 'ok' && Number.isSafeInteger(json.accepted)
      && json.accepted >= 0 && json.accepted <= payload.locations.length,
  });
}

/** Forward one daily total using the phone's health-scoped bearer. */
export function sendDailySteps({ payload, token, workbenchPort = 5175 }) {
  const endpoint = new URL('http://127.0.0.1:5175/v1/ingest/health');
  endpoint.port = workbenchPort;
  return postPrivateJson({
    endpoint: endpoint.href,
    hostHeader: 'localhost:5175', token, payload, label: 'Apple Health',
    confirmReceipt: json => json?.ok === true && json.accepted === 1,
  });
}

export function sendSamples({ endpoint, hostHeader, token, payload, timeoutMs = 8000 }) {
  let normalized;
  try {
    normalized = normalizeSamplesPayload(payload);
  } catch (err) {
    return Promise.reject(err);
  }
  return postPrivateJson({ endpoint, hostHeader, token, payload: normalized, timeoutMs, label: 'Samples' });
}

export function validateEventsConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Events config must be a JSON object');
  const endpoint = config.endpoint ?? 'http://127.0.0.1:5175/v1/ingest/homelab/events';
  const parsed = assertPrivateEndpoint(endpoint, config.hostHeader);
  const rawDefaults = config.defaults && typeof config.defaults === 'object' ? config.defaults : {};
  const defaults = {};
  if (rawDefaults.service != null && String(rawDefaults.service).trim()) {
    defaults.service = String(rawDefaults.service).trim().slice(0, 60);
  }
  if (rawDefaults.metric != null && String(rawDefaults.metric).trim()) {
    defaults.metric = String(rawDefaults.metric).trim().slice(0, 60);
  }
  if (rawDefaults.unit != null && String(rawDefaults.unit).trim()) {
    defaults.unit = String(rawDefaults.unit).trim().slice(0, 10);
  }
  if (rawDefaults.series != null && String(rawDefaults.series).trim()) {
    const s = String(rawDefaults.series).trim();
    if (!SERIES_RE.test(s)) throw new Error(`Invalid default series key: ${s}`);
    defaults.series = s;
  }
  if (rawDefaults.deviceKey != null && String(rawDefaults.deviceKey).trim()) {
    const k = String(rawDefaults.deviceKey).trim();
    if (!KEY_RE.test(k)) throw new Error(`Invalid default deviceKey: ${k}`);
    defaults.deviceKey = k;
  }
  if (rawDefaults.appKey != null && String(rawDefaults.appKey).trim()) {
    const k = String(rawDefaults.appKey).trim();
    if (!KEY_RE.test(k)) throw new Error(`Invalid default appKey: ${k}`);
    defaults.appKey = k;
  }
  return {
    endpoint,
    hostHeader: config.hostHeader ?? ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.port === '5175' ? 'localhost:5175' : undefined),
    timeoutMs: Math.max(1000, Math.min(30_000, Number(config.timeoutMs ?? 8000))),
    tokenFile: config.tokenFile ?? null,
    defaults,
  };
}

export function normalizeEventItem(raw, defaults = {}, fallbackMs = Date.now()) {
  if (!raw || typeof raw !== 'object') throw new Error('Event entry must be an object');
  const fingerprint = String(raw.fingerprint ?? '').trim();
  if (!fingerprint || fingerprint.length > 200) {
    throw new Error('Event fingerprint must be 1..200 non-whitespace characters');
  }
  if (!EVENT_STATUSES.has(raw.status)) {
    throw new Error(`Invalid event status "${String(raw.status ?? '')}" (must be "firing" or "resolved")`);
  }
  const title = String(raw.title ?? '').trim();
  if (!title || title.length > 120) {
    throw new Error('Event title must be 1..120 non-whitespace characters');
  }
  const event = {
    fingerprint,
    status: raw.status,
    title,
    at: parseTimestampToIso(raw.at, fallbackMs),
  };
  const service = raw.service ?? defaults.service;
  if (service != null && String(service).trim()) event.service = String(service).trim().slice(0, 60);
  const metric = raw.metric ?? defaults.metric;
  if (metric != null && String(metric).trim()) event.metric = String(metric).trim().slice(0, 60);
  const unit = raw.unit ?? defaults.unit;
  if (unit != null && String(unit).trim()) event.unit = String(unit).trim().slice(0, 10);
  const series = raw.series ?? defaults.series;
  if (series != null && String(series).trim()) {
    const s = String(series).trim();
    if (!SERIES_RE.test(s)) throw new Error(`Invalid event series key: ${s}`);
    event.series = s;
  }
  const deviceKey = raw.deviceKey ?? defaults.deviceKey;
  if (deviceKey != null && String(deviceKey).trim()) {
    const k = String(deviceKey).trim();
    if (!KEY_RE.test(k)) throw new Error(`Invalid event deviceKey: ${k}`);
    event.deviceKey = k;
  }
  const appKey = raw.appKey ?? defaults.appKey;
  if (appKey != null && String(appKey).trim()) {
    const k = String(appKey).trim();
    if (!KEY_RE.test(k)) throw new Error(`Invalid event appKey: ${k}`);
    event.appKey = k;
  }
  if (raw.summary != null && String(raw.summary).trim()) event.summary = String(raw.summary).trim().slice(0, 300);
  if (raw.detail != null && String(raw.detail).trim()) event.detail = String(raw.detail).trim().slice(0, 300);
  if (raw.peakLabel != null && String(raw.peakLabel).trim()) event.peakLabel = String(raw.peakLabel).trim().slice(0, 40);
  if (raw.currentLabel != null && String(raw.currentLabel).trim()) event.currentLabel = String(raw.currentLabel).trim().slice(0, 40);
  return event;
}

export function normalizeEventsPayload(rawPayload, defaults = {}, fallbackMs = Date.now()) {
  if (!rawPayload || typeof rawPayload !== 'object' || !Array.isArray(rawPayload.events)) {
    throw new Error('Events payload must be an object with an "events" array');
  }
  if (rawPayload.events.length === 0 || rawPayload.events.length > 100) {
    throw new Error('Events payload must contain 1..100 events');
  }
  return {
    events: rawPayload.events.map((item) => normalizeEventItem(item, defaults, fallbackMs)),
  };
}

export function sendEvents({ endpoint, hostHeader, token, payload, defaults = {}, timeoutMs = 8000 }) {
  let normalized;
  try {
    normalized = normalizeEventsPayload(payload, defaults);
  } catch (err) {
    return Promise.reject(err);
  }
  return postPrivateJson({ endpoint, hostHeader, token, payload: normalized, timeoutMs, label: 'Events' });
}

export function parsePingLatencyMs(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) return null;
  const timeMatch = /\btime[=<]\s*(\d+(?:\.\d+)?)\s*ms\b/i.exec(stdout);
  if (timeMatch) {
    const val = Number(timeMatch[1]);
    return Number.isFinite(val) && val >= 0 ? round1(val) : null;
  }
  const avgMatch = /(?:round-trip|rtt)\s+min\/avg\/max\/[a-z]+\s*=\s*\d+(?:\.\d+)?\/(\d+(?:\.\d+)?)\//i.exec(stdout);
  if (avgMatch) {
    const val = Number(avgMatch[1]);
    return Number.isFinite(val) && val >= 0 ? round1(val) : null;
  }
  return null;
}

export async function probeNetworkPath(pathConfig, deps = {}) {
  if (!pathConfig || !KEY_RE.test(String(pathConfig.key ?? ''))) {
    throw new Error(`Invalid network path key: ${String(pathConfig?.key ?? '')}`);
  }
  const name = String(pathConfig.name ?? '').trim();
  if (!name || name.length > 40) {
    throw new Error(`Invalid network path name for "${pathConfig.key}" (must be 1..40 non-whitespace chars)`);
  }
  const role = pathConfig.role != null ? String(pathConfig.role).trim().slice(0, 60) : '';
  const isExit = Boolean(pathConfig.isExit);
  const check = pathConfig.check;
  if (!check || typeof check !== 'object') {
    throw new Error(`Missing check config for network path "${pathConfig.key}"`);
  }

  let status = 'down';
  let latencyMs = null;
  const degradedMs = check.degradedMs != null ? Number(check.degradedMs) : null;
  const includeLatency = check.includeLatency !== false;

  if (check.type === 'http') {
    const res = await (deps.httpProbe ?? httpProbe)(check);
    if (res.ok) {
      const measured = Number.isFinite(res.latencyMs) && res.latencyMs >= 0 ? res.latencyMs : null;
      status = degradedMs != null && measured != null && measured > degradedMs ? 'degraded' : 'ok';
      if (includeLatency && measured != null) latencyMs = measured;
    }
  } else if (check.type === 'tcp') {
    const res = await (deps.tcpProbe ?? tcpProbe)(check);
    if (res.ok) {
      const measured = Number.isFinite(res.latencyMs) && res.latencyMs >= 0 ? res.latencyMs : null;
      status = degradedMs != null && measured != null && measured > degradedMs ? 'degraded' : 'ok';
      if (includeLatency && measured != null) latencyMs = measured;
    }
  } else if (check.type === 'ping') {
    const host = String(check.host ?? '').trim();
    if (!host || host.startsWith('-') || !PING_HOST_RE.test(host)) {
      throw new Error(`Invalid ping host for network path "${pathConfig.key}"`);
    }
    const execFn = deps.execFile ?? execFileAsync;
    const platform = deps.platform ?? process.platform;
    const timeoutMs = Math.max(500, Math.min(15_000, Number(check.timeoutMs ?? 3000)));
    const args = platform === 'darwin'
      ? ['-c', '1', '-W', String(timeoutMs), host]
      : ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), host];
    try {
      const { stdout } = await execFn('ping', args, { timeout: timeoutMs + 1000 });
      const measured = parsePingLatencyMs(stdout);
      status = degradedMs != null && measured != null && measured > degradedMs ? 'degraded' : 'ok';
      if (includeLatency && measured != null) latencyMs = measured;
    } catch {
      status = 'down';
    }
  } else {
    throw new Error(`Unsupported check type "${check.type}" for network path "${pathConfig.key}"`);
  }

  const entry = {
    key: pathConfig.key,
    name,
    role,
    isExit,
    status,
  };
  if (latencyMs != null && status !== 'down') {
    entry.latencyMs = latencyMs;
  }
  return entry;
}

export function validateNetworkPathsConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Network paths config must be a JSON object');
  const endpoint = config.endpoint ?? 'http://127.0.0.1:5175/v1/ingest/homelab/network';
  const parsed = assertPrivateEndpoint(endpoint, config.hostHeader);
  const paths = Array.isArray(config.paths) ? config.paths : [];
  if (paths.length > 30) throw new Error('config.paths supports at most 30 entries');
  const seen = new Set();
  const normalizedPaths = paths.map((p) => {
    if (!p || !KEY_RE.test(String(p.key ?? ''))) {
      throw new Error(`Invalid network path key: ${String(p?.key ?? '')}`);
    }
    if (seen.has(p.key)) throw new Error(`Duplicate network path key: ${p.key}`);
    seen.add(p.key);
    const name = String(p.name ?? '').trim();
    if (!name || name.length > 40) {
      throw new Error(`Invalid network path name for "${p.key}" (must be 1..40 non-whitespace chars)`);
    }
    const role = p.role != null ? String(p.role).trim() : '';
    if (role.length > 60) {
      throw new Error(`Invalid network path role for "${p.key}" (max 60 chars)`);
    }
    if (!p.check || typeof p.check !== 'object') {
      throw new Error(`Missing check config for network path "${p.key}"`);
    }
    return {
      key: p.key,
      name,
      role,
      isExit: Boolean(p.isExit),
      check: p.check,
    };
  });
  return {
    endpoint,
    hostHeader: config.hostHeader ?? ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.port === '5175' ? 'localhost:5175' : undefined),
    intervalSeconds: Math.max(15, Number(config.intervalSeconds ?? 60)),
    timeoutMs: Math.max(1000, Math.min(30_000, Number(config.timeoutMs ?? 8000))),
    tokenFile: config.tokenFile ?? null,
    paths: normalizedPaths,
  };
}

export function normalizeNetworkPathItem(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Network path entry must be an object');
  const key = String(raw.key ?? '').trim();
  if (!KEY_RE.test(key)) {
    throw new Error(`Invalid network path key: ${key}`);
  }
  const name = String(raw.name ?? '').trim();
  if (!name || name.length > 40) {
    throw new Error(`Invalid network path name for "${key}" (must be 1..40 non-whitespace chars)`);
  }
  const role = raw.role != null ? String(raw.role).trim() : '';
  if (role.length > 60) {
    throw new Error(`Invalid network path role for "${key}" (max 60 chars)`);
  }
  if (!PATH_STATUSES.has(raw.status)) {
    throw new Error(`Invalid network path status "${String(raw.status ?? '')}" (must be "ok", "degraded", or "down")`);
  }
  const item = {
    key,
    name,
    role,
    isExit: Boolean(raw.isExit),
    status: raw.status,
  };
  if (raw.latencyMs !== undefined && raw.latencyMs !== null && raw.latencyMs !== '') {
    const val = Number(raw.latencyMs);
    if (!Number.isFinite(val) || val < 0) {
      throw new Error(`Invalid latencyMs for network path "${key}" (must be a non-negative number or null/omitted)`);
    }
    item.latencyMs = round1(val);
  }
  return item;
}

export function normalizeNetworkPathsPayload(rawPayload, fallbackMs = Date.now()) {
  if (!rawPayload || typeof rawPayload !== 'object' || !Array.isArray(rawPayload.paths)) {
    throw new Error('Network paths payload must be an object with a "paths" array');
  }
  if (rawPayload.paths.length === 0 || rawPayload.paths.length > 30) {
    throw new Error('Network paths payload must contain 1..30 paths');
  }
  const seen = new Set();
  const paths = rawPayload.paths.map((item) => {
    const normalized = normalizeNetworkPathItem(item);
    if (seen.has(normalized.key)) {
      throw new Error(`Duplicate network path key in payload: ${normalized.key}`);
    }
    seen.add(normalized.key);
    return normalized;
  });
  return {
    at: parseTimestampToIso(rawPayload.at, fallbackMs),
    paths,
  };
}

export async function buildNetworkPathsPayload(validatedConfig, deps = {}) {
  const at = formatBeijingIso((deps.now ?? Date.now)());
  const paths = [];
  for (const pathCfg of validatedConfig.paths ?? []) {
    paths.push(await probeNetworkPath(pathCfg, deps));
  }
  return { at, paths };
}

export function sendNetworkPaths({ endpoint, hostHeader, token, payload, timeoutMs = 8000 }) {
  let normalized;
  try {
    normalized = normalizeNetworkPathsPayload(payload);
  } catch (err) {
    return Promise.reject(err);
  }
  return postPrivateJson({ endpoint, hostHeader, token, payload: normalized, timeoutMs, label: 'NetworkPaths' });
}

/** 路由与代理 probe results. The payload is built by proxy-probe.mjs and never carries an address. */
export function sendProxyReport({ endpoint, hostHeader, token, payload, timeoutMs = 8000 }) {
  return postPrivateJson({ endpoint, hostHeader, token, payload, timeoutMs, label: 'ProxyReport' });
}

/** The Mac's poll for a「立即检测」request. GET, same private ingress and token rules as every report. */
export function fetchPendingProxyCheck({ endpoint, hostHeader, token, timeoutMs = 8000 }) {
  let parsed;
  try {
    parsed = assertPrivateEndpoint(endpoint.replace(/\/$/, '') + '/pending', hostHeader);
  } catch (err) {
    return Promise.reject(err);
  }
  const mod = parsed.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(parsed, { method: 'GET', agent: false, timeout: timeoutMs, headers: { authorization: `Bearer ${token}`, ...(hostHeader ? { host: hostHeader } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* handled below */ }
        if (res.statusCode === 200 && json && 'request' in json) resolve(json.request);
        else {
          const err = new Error(`${json?.error?.code ?? `HTTP_${res.statusCode}`}: pending poll failed`);
          err.status = res.statusCode;
          reject(err);
        }
      });
    });
    req.once('timeout', () => { req.destroy(); reject(new Error(`Pending poll timed out after ${timeoutMs}ms`)); });
    req.once('error', reject);
    req.end();
  });
}

export function assertPrivateIngestEndpoint(endpoint, hostHeader) {
  return assertPrivateEndpoint(endpoint, hostHeader);
}

const TAILNET_CONNECTIONS = new Set(['direct', 'relay', 'offline']);
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/;
const IPV6_RE = /(?:[0-9a-fA-F]{1,4}:){2,}[0-9a-fA-F:]+/;
const TAILNET_DOMAIN_RE = /\.ts\.net\.?/i;
const NODEKEY_RE = /nodekey:[0-9a-fA-F]+/i;
const DEFAULT_DERP_REGIONS = Object.freeze({
  sin: '新加坡',
  hkg: '香港',
  tok: '东京',
  nrt: '东京',
  sea: '西雅图',
  sfo: '旧金山',
  sjc: '圣何塞',
  lax: '洛杉矶',
  nyc: '纽约',
  ord: '芝加哥',
  dfw: '达拉斯',
  fra: '法兰克福',
  lhr: '伦敦',
  ams: '阿姆斯特丹',
  syd: '悉尼',
  blr: '班加罗尔',
});

function hasSensitiveTailnetPattern(text) {
  return IPV4_RE.test(text) || IPV6_RE.test(text) || text.includes('::') || text.includes('@')
    || TAILNET_DOMAIN_RE.test(text) || NODEKEY_RE.test(text);
}

function assertCleanTailnetText(value, field, maxLen) {
  const s = String(value ?? '').trim();
  if (s.length > maxLen) {
    throw new Error(`Invalid tailnet ${field} (max ${maxLen} chars)`);
  }
  if (hasSensitiveTailnetPattern(s)) {
    throw new Error(`Refusing sensitive IP/domain/key in tailnet ${field}`);
  }
  return s;
}

function tailnetKey(value, field) {
  const key = assertCleanTailnetText(value, field, 64);
  if (!KEY_RE.test(key)) throw new Error(`Invalid tailnet ${field}`);
  return key;
}

export function parseTailscaleHandshakeAt(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !OFFSET_ISO_RE.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms) || ms < Date.UTC(1971, 0, 1)) return null;
  return trimmed;
}

export function resolveDerpRegionLabel(code, customRegions = {}) {
  const raw = String(code ?? '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const mapped = customRegions[lower] ?? DEFAULT_DERP_REGIONS[lower];
  const label = mapped != null ? String(mapped).trim() : raw.toUpperCase();
  if (!label || hasSensitiveTailnetPattern(label)) return null;
  return label.slice(0, 40);
}

export function validateTailscaleDerpConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Tailscale DERP config must be a JSON object');
  const endpoint = config.endpoint ?? 'http://127.0.0.1:5175/v1/ingest/homelab/network';
  const parsed = assertPrivateEndpoint(endpoint, config.hostHeader);
  const tailscaleBin = String(config.tailscaleBin ?? 'tailscale').trim();
  if (!tailscaleBin || tailscaleBin.startsWith('-')) {
    throw new Error('Invalid config.tailscaleBin');
  }
  const derpRegions = {};
  if (config.derpRegions && typeof config.derpRegions === 'object' && !Array.isArray(config.derpRegions)) {
    for (const [code, label] of Object.entries(config.derpRegions)) {
      const k = String(code).trim().toLowerCase();
      if (!k) continue;
      const cleanLabel = assertCleanTailnetText(label, `derpRegions.${k}`, 40);
      if (cleanLabel) derpRegions[k] = cleanLabel;
    }
  }
  const rawNodes = Array.isArray(config.nodes) ? config.nodes : [];
  if (rawNodes.length > 100) throw new Error('config.nodes supports at most 100 entries');
  const seenKeys = new Set();
  const nodes = rawNodes.map((n) => {
    if (!n || typeof n !== 'object') throw new Error('Each config.nodes entry must be an object');
    const key = tailnetKey(n.key, 'node key');
    if (seenKeys.has(key)) throw new Error(`Duplicate tailnet node key in config: ${key}`);
    seenKeys.add(key);
    const matchId = n.matchId != null && String(n.matchId).trim() ? String(n.matchId).trim() : null;
    const matchHostName = n.matchHostName != null && String(n.matchHostName).trim() ? String(n.matchHostName).trim().toLowerCase() : null;
    if (!matchId && !matchHostName) {
      throw new Error(`Tailnet node config "${key}" must specify matchId or matchHostName`);
    }
    const name = n.name != null && String(n.name).trim()
      ? assertCleanTailnetText(n.name, `nodes[${key}].name`, 60)
      : null;
    let deviceKey = null;
    if (n.deviceKey != null && String(n.deviceKey).trim()) {
      deviceKey = tailnetKey(n.deviceKey, 'deviceKey');
    }
    const directPathLabel = n.directPathLabel != null && String(n.directPathLabel).trim()
      ? assertCleanTailnetText(n.directPathLabel, `nodes[${key}].directPathLabel`, 40)
      : null;
    return { key, matchId, matchHostName, name, deviceKey, directPathLabel };
  });
  return {
    endpoint,
    hostHeader: config.hostHeader ?? ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.port === '5175' ? 'localhost:5175' : undefined),
    tailscaleBin,
    intervalSeconds: Math.max(15, Number(config.intervalSeconds ?? 60)),
    timeoutMs: Math.max(1000, Math.min(30_000, Number(config.timeoutMs ?? 8000))),
    tokenFile: config.tokenFile ?? null,
    includeSelf: Boolean(config.includeSelf),
    allowOnlyMappedNodes: Boolean(config.allowOnlyMappedNodes),
    probeLatency: Boolean(config.probeLatency),
    probeOfflineNodes: Boolean(config.probeOfflineNodes),
    probeTimeoutSeconds: Math.max(1, Math.min(8, Number(config.probeTimeoutSeconds ?? 3))),
    derpRegions,
    nodes,
  };
}

function stableNodeKey(peer, pubKey) {
  const seed = String(peer?.ID ?? '').trim() || String(pubKey ?? '').trim() || String(peer?.HostName ?? '').trim();
  const hash = createHash('sha256').update(seed || 'unknown').digest('hex').slice(0, 12);
  return `ts-${hash}`;
}

function safePeerDisplayName(peer, fallbackKey) {
  const host = String(peer?.HostName ?? '').trim();
  if (host && !host.includes('.') && !hasSensitiveTailnetPattern(host)) {
    return host.slice(0, 60);
  }
  return `节点 ${fallbackKey.slice(-6)}`;
}

function matchConfiguredNode(peer, configuredNodes) {
  if (!Array.isArray(configuredNodes) || !configuredNodes.length) return null;
  const peerId = String(peer?.ID ?? '').trim();
  const hostLower = String(peer?.HostName ?? '').trim().toLowerCase();
  for (const rule of configuredNodes) {
    if (rule.matchId && peerId && rule.matchId === peerId) return rule;
  }
  for (const rule of configuredNodes) {
    if (rule.matchHostName && hostLower && rule.matchHostName === hostLower) return rule;
  }
  return null;
}

export function convertTailscaleStatus(rawStatus, config = {}, fallbackMs = Date.now()) {
  if (!rawStatus || typeof rawStatus !== 'object') {
    throw new Error('tailscale status --json output must be a JSON object');
  }
  const backendState = typeof rawStatus.BackendState === 'string' ? rawStatus.BackendState : 'Running';
  if (backendState !== 'Running') return { at: formatBeijingIso(fallbackMs), tailnet: [] };
  const configuredNodes = Array.isArray(config.nodes) ? config.nodes : [];
  const customRegions = config.derpRegions ?? {};
  const allowOnlyMapped = Boolean(config.allowOnlyMappedNodes);
  const includeSelf = Boolean(config.includeSelf);

  const tailnet = [];
  const seenKeys = new Set();

  const pushNode = (item) => {
    if (seenKeys.has(item.key) || tailnet.length >= 100) return;
    seenKeys.add(item.key);
    tailnet.push(item);
  };

  if (rawStatus.Self && typeof rawStatus.Self === 'object') {
    const selfRule = matchConfiguredNode(rawStatus.Self, configuredNodes);
    if (includeSelf || selfRule) {
      const key = selfRule?.key ?? stableNodeKey(rawStatus.Self, 'self');
      const name = selfRule?.name ?? safePeerDisplayName(rawStatus.Self, key);
      const online = rawStatus.Self.Online !== false;
      const entry = {
        key,
        name,
        connection: online ? 'direct' : 'offline',
        pathLabel: online ? (selfRule?.directPathLabel ?? '本机采集端') : '离线',
      };
      if (selfRule?.deviceKey) entry.deviceKey = selfRule.deviceKey;
      pushNode(entry);
    }
  }

  const peerMap = rawStatus.Peer && typeof rawStatus.Peer === 'object' ? rawStatus.Peer : {};
  for (const [pubKey, peer] of Object.entries(peerMap)) {
    if (!peer || typeof peer !== 'object') continue;
    const rule = matchConfiguredNode(peer, configuredNodes);
    if (allowOnlyMapped && !rule) continue;
    const key = rule?.key ?? stableNodeKey(peer, pubKey);
    const name = rule?.name ?? safePeerDisplayName(peer, key);
    const online = peer.Online === true;
    const hasDirectAddr = typeof peer.CurAddr === 'string' && peer.CurAddr.trim().length > 0;

    let connection;
    let relayRegion = null;
    let pathLabel;

    if (!online) {
      connection = 'offline';
      pathLabel = '离线';
    } else if (hasDirectAddr) {
      connection = 'direct';
      pathLabel = rule?.directPathLabel ?? '直连点对点';
    } else {
      connection = 'relay';
      relayRegion = resolveDerpRegionLabel(peer.Relay, customRegions);
      if (relayRegion) {
        pathLabel = peer.Active === false
          ? `DERP ${relayRegion}（归属中继）`.slice(0, 40)
          : `DERP ${relayRegion}`.slice(0, 40);
      } else {
        pathLabel = 'DERP（地区未知）';
      }
    }

    const entry = {
      key,
      name,
      connection,
      pathLabel,
    };
    if (rule?.deviceKey) entry.deviceKey = rule.deviceKey;
    if (connection === 'relay' && relayRegion) entry.relayRegion = relayRegion;
    const lastHandshakeAt = parseTailscaleHandshakeAt(peer.LastHandshake);
    if (lastHandshakeAt) entry.lastHandshakeAt = lastHandshakeAt;
    pushNode(entry);
  }

  return {
    at: formatBeijingIso(fallbackMs),
    tailnet,
  };
}

export function normalizeTailnetNodeItem(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Tailnet node entry must be an object');
  const key = tailnetKey(raw.key, 'node key');
  const name = assertCleanTailnetText(raw.name, 'name', 60);
  if (!name) {
    throw new Error(`Invalid tailnet node name for "${key}" (must be 1..60 non-whitespace chars)`);
  }
  if (!TAILNET_CONNECTIONS.has(raw.connection)) {
    throw new Error(`Invalid tailnet connection "${String(raw.connection ?? '')}" (must be "direct", "relay", or "offline")`);
  }
  const item = {
    key,
    name,
    connection: raw.connection,
  };
  if (raw.deviceKey !== undefined && raw.deviceKey !== null && String(raw.deviceKey).trim() !== '') {
    item.deviceKey = tailnetKey(raw.deviceKey, 'deviceKey');
  }
  if (raw.connection === 'relay' && raw.relayRegion !== undefined && raw.relayRegion !== null && String(raw.relayRegion).trim() !== '') {
    item.relayRegion = assertCleanTailnetText(raw.relayRegion, 'relayRegion', 40);
  }
  if (raw.pathLabel !== undefined && raw.pathLabel !== null && String(raw.pathLabel).trim() !== '') {
    item.pathLabel = assertCleanTailnetText(raw.pathLabel, 'pathLabel', 40);
  }
  if (raw.lastHandshakeAt !== undefined && raw.lastHandshakeAt !== null && String(raw.lastHandshakeAt).trim() !== '') {
    const ts = parseTailscaleHandshakeAt(String(raw.lastHandshakeAt));
    if (!ts) {
      throw new Error(`Invalid lastHandshakeAt for tailnet node "${key}" (must include timezone offset)`);
    }
    item.lastHandshakeAt = ts;
  }
  if (raw.latencyMs !== undefined && raw.latencyMs !== null && raw.latencyMs !== '') {
    const val = Number(raw.latencyMs);
    if (!Number.isFinite(val) || val < 0) {
      throw new Error(`Invalid latencyMs for tailnet node "${key}" (must be a non-negative number or null/omitted)`);
    }
    item.latencyMs = round1(val);
  }
  return item;
}

export function normalizeTailnetPayload(rawPayload, fallbackMs = Date.now()) {
  if (!rawPayload || typeof rawPayload !== 'object' || !Array.isArray(rawPayload.tailnet)) {
    throw new Error('Tailnet payload must be an object with a "tailnet" array');
  }
  if (rawPayload.tailnet.length === 0 || rawPayload.tailnet.length > 100) {
    throw new Error('Tailnet payload must contain 1..100 nodes');
  }
  const seen = new Set();
  const tailnet = rawPayload.tailnet.map((item) => {
    const normalized = normalizeTailnetNodeItem(item);
    if (seen.has(normalized.key)) {
      throw new Error(`Duplicate tailnet node key in payload: ${normalized.key}`);
    }
    seen.add(normalized.key);
    return normalized;
  });
  return {
    at: parseTimestampToIso(rawPayload.at, fallbackMs),
    tailnet,
  };
}

export function parseTailscalePingResult(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) return null;
  for (const line of stdout.split(/\r?\n/)) {
    const m = /\bpong from .+? via (DERP\(([A-Za-z0-9_-]+)\)|[^\s]+) in (\d+(?:\.\d+)?)\s*(ms|s|µs|us)\b/i.exec(line);
    if (!m) continue;
    const rawVal = Number(m[3]);
    if (!Number.isFinite(rawVal) || rawVal < 0) continue;
    const unit = m[4].toLowerCase();
    const ms = unit === 's' ? rawVal * 1000 : (unit === 'µs' || unit === 'us') ? rawVal / 1000 : rawVal;
    const derpCode = m[2] ?? null;
    return {
      latencyMs: round1(ms),
      connection: derpCode ? 'relay' : 'direct',
      derpCode,
    };
  }
  return null;
}

export async function collectTailscaleStatus(validatedConfig, deps = {}) {
  const execFn = deps.execFile ?? execFileAsync;
  const bin = validatedConfig.tailscaleBin ?? 'tailscale';
  const timeout = Math.max(2000, Math.min(15_000, Number(validatedConfig.timeoutMs ?? 8000)));
  const { stdout } = await execFn(bin, ['status', '--json'], { timeout, maxBuffer: 8 * 1024 * 1024 });
  const parsed = JSON.parse(stdout);
  const payload = convertTailscaleStatus(parsed, validatedConfig, (deps.now ?? Date.now)());
  if (!validatedConfig.probeLatency || !payload.tailnet.length) return payload;

  // Build local-only lookup from sanitized node key -> peer Tailscale IP (never leaves this process).
  const ipByKey = new Map();
  const peerMap = parsed?.Peer && typeof parsed.Peer === 'object' ? parsed.Peer : {};
  for (const [pubKey, peer] of Object.entries(peerMap)) {
    if (!peer || typeof peer !== 'object') continue;
    const rule = matchConfiguredNode(peer, validatedConfig.nodes);
    if (validatedConfig.allowOnlyMappedNodes && !rule) continue;
    const key = rule?.key ?? stableNodeKey(peer, pubKey);
    const ip = Array.isArray(peer.TailscaleIPs) ? peer.TailscaleIPs.find((v) => typeof v === 'string' && v.startsWith('100.')) : null;
    if (ip) ipByKey.set(key, { ip, rule });
  }

  const probeSec = Math.max(1, Math.min(8, Number(validatedConfig.probeTimeoutSeconds ?? 3)));
  await Promise.all(payload.tailnet.map(async (node) => {
    const target = ipByKey.get(node.key);
    if (!target) return;
    if (node.connection === 'offline' && !validatedConfig.probeOfflineNodes) return;
    let stdout = '';
    try {
      const res = await execFn(bin, ['ping', '--until-direct=false', '-c', '1', '--timeout', `${probeSec}s`, target.ip], { timeout: (probeSec + 2) * 1000 });
      stdout = res.stdout ?? '';
    } catch (err) {
      stdout = typeof err?.stdout === 'string' ? err.stdout : '';
    }
    const pong = parseTailscalePingResult(stdout);
    if (!pong) return;
    node.latencyMs = pong.latencyMs;
    if (node.connection === 'offline') {
      node.connection = pong.connection;
      if (pong.connection === 'direct') {
        delete node.relayRegion;
        node.pathLabel = target.rule?.directPathLabel ?? '直连点对点';
      } else {
        const region = resolveDerpRegionLabel(pong.derpCode, validatedConfig.derpRegions ?? {});
        if (region) {
          node.relayRegion = region;
          node.pathLabel = `DERP ${region}`.slice(0, 40);
        } else {
          node.pathLabel = 'DERP（地区未知）';
        }
      }
    }
  }));

  return payload;
}

export function sendTailnetStatus({ endpoint, hostHeader, token, payload, timeoutMs = 8000 }) {
  let normalized;
  try {
    normalized = normalizeTailnetPayload(payload);
  } catch (err) {
    return Promise.reject(err);
  }
  return postPrivateJson({ endpoint, hostHeader, token, payload: normalized, timeoutMs, label: 'Tailnet' });
}

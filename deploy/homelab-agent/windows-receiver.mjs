import fs from 'node:fs';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { isPublicWorkbenchHost, loadToken, sendDailySteps, sendHeartbeat, sendOverlandBatch } from './collector.mjs';

const exec = promisify(execFile);
const modelFields = ['cpuModel', 'gpuModel'];
const numericFields = ['cpuPercent', 'memUsedGb', 'memTotalGb', 'diskUsedGb', 'diskTotalGb'];
const appKeyPattern = /^[A-Za-z0-9_.:-]{1,64}$/;
const appFields = new Set(['key', 'name', 'status', 'latencyMs', 'portLabel', 'description']);
const appStatuses = new Set(['up', 'degraded', 'down']);
const MAX_BODY_BYTES = 16384;
const MAX_LOCATION_BYTES = 2 * 1024 * 1024;
const LOCATION_PATH = '/v1/ingest/locations';
const HEALTH_PATH = '/v1/ingest/health';

const windows = { key: 'windows-desktop', name: 'Windows 主机', kind: 'desktop' };
const iphone = { key: 'iphone-18-pro', name: 'iPhone 18 Pro', kind: 'phone' };

function parseDiskList(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 32) throw new Error('Invalid disks');
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid disk entry');
    const keys = Object.keys(item);
    if (keys.some(k => k !== 'id' && k !== 'name' && k !== 'usedGb' && k !== 'totalGb')) throw new Error('Unexpected disk field');
    if (typeof item.id !== 'string' || !item.id.trim() || item.id.trim().length > 64) throw new Error('Invalid disk id');
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 60) throw new Error('Invalid disk name');
    if (typeof item.usedGb !== 'number' || !Number.isFinite(item.usedGb) || item.usedGb < 0) throw new Error('Invalid disk usedGb');
    if (typeof item.totalGb !== 'number' || !Number.isFinite(item.totalGb) || item.totalGb <= 0) throw new Error('Invalid disk totalGb');
    if (item.usedGb > item.totalGb) throw new Error('Invalid disk capacity');
    const id = item.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: item.name.trim(),
      usedGb: Math.round(item.usedGb * 10) / 10,
      totalGb: Math.round(item.totalGb * 10) / 10,
    });
  }
  if (!out.length) throw new Error('Invalid disks');
  return out;
}

function parseAppList(raw) {
  if (!Array.isArray(raw) || raw.length > 32) throw new Error('Invalid apps');
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid app entry');
    for (const k of Object.keys(item)) {
      if (!appFields.has(k)) throw new Error('Unexpected app field');
    }
    if (typeof item.key !== 'string' || !appKeyPattern.test(item.key)) throw new Error('Invalid app key');
    if (typeof item.status !== 'string' || !appStatuses.has(item.status)) throw new Error('Invalid app status');
    const clean = { key: item.key, status: item.status };
    if (item.name !== undefined) {
      if (typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 60) throw new Error('Invalid app name');
      clean.name = item.name.trim();
    }
    if (item.portLabel !== undefined) {
      if (typeof item.portLabel !== 'string' || item.portLabel.trim().length > 60) throw new Error('Invalid app portLabel');
      clean.portLabel = item.portLabel.trim();
    }
    if (item.description !== undefined) {
      if (typeof item.description !== 'string' || item.description.trim().length > 200) throw new Error('Invalid app description');
      clean.description = item.description.trim();
    }
    if (item.latencyMs !== undefined) {
      if (typeof item.latencyMs !== 'number' || !Number.isFinite(item.latencyMs) || item.latencyMs < 0) throw new Error('Invalid app latencyMs');
      clean.latencyMs = Math.round(item.latencyMs);
    }
    if (seen.has(clean.key)) continue;
    seen.add(clean.key);
    out.push(clean);
  }
  return out;
}

export function parseSnapshot(body, now, device = windows, { allowEmpty = false } = {}) {
  const trimmed = body.trim();
  if (!trimmed && allowEmpty) return { device, at: now.toISOString() };
  const data = JSON.parse(trimmed);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid snapshot');
  const fields = Object.keys(data);
  if (!fields.length) {
    if (allowEmpty) return { device, at: now.toISOString() };
    throw new Error('Unexpected field');
  }
  if (fields.some(key => !modelFields.includes(key) && !numericFields.includes(key) && key !== 'disks' && key !== 'apps')) {
    throw new Error('Unexpected field');
  }
  const clean = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === 'disks') {
      clean.disks = parseDiskList(value);
    } else if (key === 'apps') {
      clean.apps = parseAppList(value);
    } else if (modelFields.includes(key)) {
      if (typeof value !== 'string' || !value.trim() || value.length > 160) throw new Error('Invalid model');
      clean[key] = value.trim();
    } else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (key === 'cpuPercent' && value > 100)) {
      throw new Error('Invalid measurement');
    } else {
      clean[key] = value;
    }
  }
  for (const prefix of ['mem', 'disk']) {
    const used = clean[prefix + 'UsedGb'];
    const total = clean[prefix + 'TotalGb'];
    if ((used == null) !== (total == null) || total === 0 || used > total) throw new Error('Invalid capacity');
  }
  return { ...clean, device, at: now.toISOString() };
}

function isDailyStepPayload(payload) {
  if (!Array.isArray(payload?.days) || payload.days.length !== 1 || Object.keys(payload).length !== 1) return false;
  const [day] = payload.days;
  return typeof day?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day.date)
    && Number.isSafeInteger(day.steps) && day.steps >= 0 && day.steps <= 200_000
    && Object.keys(day).length === 2;
}

function buildPeerRoutes(peers) {
  const routes = [];
  for (const peer of peers) {
    const isIphone = peer.profile === 'iphone' || Boolean(peer.iphoneScript);
    const device = peer.device ?? (isIphone ? iphone : windows);
    if (isIphone) {
      if (peer.profile === 'iphone' && peer.locations === true) {
        routes.push({ method: 'POST', url: LOCATION_PATH, kind: 'locations', peer });
      }
      if (peer.profile === 'iphone' && peer.health === true) {
        routes.push({ method: 'POST', url: HEALTH_PATH, kind: 'health', peer });
      }
      if (peer.iphoneScript) {
        routes.push({ method: 'GET', url: '/iphone.py', kind: 'download', peer, device, script: peer.iphoneScript });
      }
      routes.push({ method: 'POST', url: '/iphone/metrics', kind: 'metrics', allowEmpty: false, peer, device });
      routes.push({ method: 'POST', url: '/iphone/ping', kind: 'metrics', allowEmpty: true, peer, device });
    } else {
      routes.push({ method: 'POST', url: '/windows/metrics', kind: 'metrics', allowEmpty: false, peer, device });
    }
  }
  return routes;
}

export function multiPeerReceiver(peers, forward, { workbenchPort = 5175 } = {}) {
  const routes = buildPeerRoutes(peers);
  const server = http.createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    const end = status => res.writeHead(status, { 'Cache-Control': 'no-store' }).end();
    const sendReceipt = receipt => res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' })
      .end(JSON.stringify(receipt));
    const path = (req.url ?? '').split('?')[0];
    if ((path === LOCATION_PATH || path === HEALTH_PATH) && (req.url !== path || isPublicWorkbenchHost(req.headers.host))) return end(404);
    const candidates = routes.filter(r => r.method === req.method && r.url === path);
    if (!candidates.length) return end(404);
    const matched = candidates.find(r => req.socket.remoteAddress === r.peer.peerIp);
    if (!matched) return end(403);
    const locations = matched.kind === 'locations';
    const health = matched.kind === 'health';
    const ingest = locations || health;
    try {
      if (!await matched.peer.isPaired(req.socket.remoteAddress)) return end(403);
      if (matched.kind === 'download') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(matched.script);
      }
      const token = ingest ? /^Bearer (shi_[\w-]+)$/.exec(req.headers.authorization ?? '')?.[1] : undefined;
      if (ingest && !token) return end(401);
      const limit = locations ? MAX_LOCATION_BYTES : MAX_BODY_BYTES;
      const rawLength = req.headers['content-length'];
      const length = rawLength == null ? 0 : Number(rawLength);
      if (!Number.isInteger(length) || length < 0 || length > limit) return end(413);
      const chunkedIngest = ingest && rawLength == null && req.headers['transfer-encoding'] === 'chunked';
      if (!matched.allowEmpty && length < 2 && !chunkedIngest) return end(413);
      const contentType = req.headers['content-type']?.split(';')[0].trim();
      if ((ingest || length > 0) && contentType !== 'application/json') return end(415);
      const chunks = [];
      let totalBytes = 0;
      for await (const chunk of req) {
        totalBytes += chunk.length;
        if (totalBytes > limit) return end(413);
        chunks.push(chunk);
      }
      let payload;
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        payload = ingest ? JSON.parse(body) : parseSnapshot(body, new Date(), matched.device, { allowEmpty: matched.allowEmpty });
      } catch {
        return end(400);
      }
      if (locations) {
        if (!Array.isArray(payload?.locations)) return end(400);
        const { accepted } = await sendOverlandBatch({ payload, token, workbenchPort });
        return sendReceipt({ result: 'ok', accepted });
      }
      if (health) {
        if (!isDailyStepPayload(payload)) return end(400);
        const { ok, accepted } = await sendDailySteps({ payload, token, workbenchPort });
        return sendReceipt({ ok, accepted });
      }
      const receipt = await forward(payload);
      const expectedAccepted = 1 + (payload.apps?.length ?? 0);
      end(receipt.status === 200 && receipt.accepted === expectedAccepted ? 204 : 502);
    } catch (error) {
      end(ingest && [400, 401, 403, 413, 415, 429].includes(error?.status) ? error.status : 502);
    }
  });
  server.setTimeout(12000, socket => socket.destroy());
  return server;
}

export function receiver(peerIp, isPaired, forward, iphoneScript) {
  return multiPeerReceiver([{
    profile: iphoneScript ? 'iphone' : 'windows',
    peerIp,
    isPaired,
    iphoneScript,
  }], forward);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const host = JSON.parse(fs.readFileSync(config.hostConfig, 'utf8'));
  const tailnetIp = ip => typeof ip === 'string' && /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(ip);
  if (!tailnetIp(config.bindIp)) throw new Error('Expected a tailnet bindIp');
  const makeWhois = expectedId => async ip => {
    const { stdout } = await exec(config.tailscaleBin ?? 'tailscale', ['whois', '--json', ip], { timeout: 4000 });
    return JSON.parse(stdout).Node?.StableID === expectedId;
  };
  const forward = payload => sendHeartbeat({ endpoint: host.endpoint, hostHeader: host.hostHeader, token: loadToken(host), payload });
  const renderIphoneScript = () => fs.readFileSync(new URL('./iphone-metrics.py', import.meta.url), 'utf8')
    .replace('__STONEHOUSE_RECEIVER__', 'http://' + config.bindIp + ':' + config.port + '/iphone/metrics');

  let peers;
  if (Array.isArray(config.peers) && config.peers.length > 0) {
    peers = config.peers.map(p => {
      if (!tailnetIp(p.peerIp) || !p.peerId) throw new Error('Expected a paired tailnet peer');
      if (p.profile !== 'windows' && p.profile !== 'iphone') throw new Error('Unknown peer profile');
      return {
        profile: p.profile,
        peerIp: p.peerIp,
        isPaired: makeWhois(p.peerId),
        locations: p.locations === true,
        health: p.health === true,
        device: p.device,
        iphoneScript: p.profile === 'iphone' ? renderIphoneScript() : undefined,
      };
    });
  } else {
    if (!tailnetIp(config.peerIp) || !config.peerId) throw new Error('Expected a paired tailnet node');
    if (config.profile != null && config.profile !== 'iphone' && config.profile !== 'windows') {
      throw new Error('Unknown receiver profile');
    }
    const isIphone = config.profile === 'iphone';
    peers = [{
      profile: isIphone ? 'iphone' : 'windows',
      peerIp: config.peerIp,
      isPaired: makeWhois(config.peerId),
      locations: config.locations === true,
      health: config.health === true,
      iphoneScript: isIphone ? renderIphoneScript() : undefined,
    }];
  }
  multiPeerReceiver(peers, forward).listen(config.port, config.bindIp);
}

import fs from 'node:fs';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { loadToken, sendHeartbeat } from './collector.mjs';

const exec = promisify(execFile);
const modelFields = ['cpuModel', 'gpuModel'];
const numericFields = ['cpuPercent', 'memUsedGb', 'memTotalGb', 'diskUsedGb', 'diskTotalGb'];

export function parseSnapshot(body, now) {
  const data = JSON.parse(body);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid snapshot');
  const fields = Object.keys(data);
  if (!fields.length || fields.some(key => !modelFields.includes(key) && !numericFields.includes(key))) {
    throw new Error('Unexpected field');
  }
  for (const [key, value] of Object.entries(data)) {
    if (modelFields.includes(key)) {
      if (typeof value !== 'string' || !value.trim() || value.length > 160) throw new Error('Invalid model');
    } else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (key === 'cpuPercent' && value > 100)) {
      throw new Error('Invalid measurement');
    }
  }
  for (const prefix of ['mem', 'disk']) {
    const used = data[prefix + 'UsedGb'];
    const total = data[prefix + 'TotalGb'];
    if ((used == null) !== (total == null) || total === 0 || used > total) throw new Error('Invalid capacity');
  }
  return { ...data, device: { key: 'windows-desktop', name: 'Windows 主机', kind: 'desktop' }, at: now.toISOString() };
}

export function receiver(peerIp, isPaired, forward) {
  const server = http.createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    const end = status => res.writeHead(status, { 'Cache-Control': 'no-store' }).end();
    if (req.method !== 'POST' || req.url !== '/windows/metrics') return end(404);
    if (req.socket.remoteAddress !== peerIp) return end(403);
    const length = Number(req.headers['content-length']);
    if (!Number.isInteger(length) || length < 2 || length > 4096) return end(413);
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return end(415);
    try {
      if (!await isPaired(req.socket.remoteAddress)) return end(403);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      let payload;
      try { payload = parseSnapshot(Buffer.concat(chunks).toString('utf8'), new Date()); }
      catch { return end(400); }
      const receipt = await forward(payload);
      end(receipt.status === 200 && receipt.accepted === 1 ? 204 : 502);
    } catch { end(502); }
  });
  server.setTimeout(12000, socket => socket.destroy());
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const host = JSON.parse(fs.readFileSync(config.hostConfig, 'utf8'));
  const tailnetIp = ip => typeof ip === 'string' && /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(ip);
  if (![config.bindIp, config.peerIp].every(tailnetIp) || !config.peerId) throw new Error('Expected a paired tailnet node');
  const whois = async ip => {
    const { stdout } = await exec(config.tailscaleBin, ['whois', '--json', ip], { timeout: 4000 });
    return JSON.parse(stdout).Node?.StableID === config.peerId;
  };
  const forward = payload => sendHeartbeat({ endpoint: host.endpoint, hostHeader: host.hostHeader, token: loadToken(host), payload });
  receiver(config.peerIp, whois, forward).listen(config.port, config.bindIp);
}

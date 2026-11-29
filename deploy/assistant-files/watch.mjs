import { createHash, createHmac, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startup } from './startup.mjs';
import {
  acceptableContents,
  allowedDirectory,
  allowedMaterialName,
  catalogLimit,
  fileByteLimit,
} from '../../backend/src/modules/personal-agent/materials-policy.ts';

class DeviceError extends Error {}
class EndedAuthorization extends DeviceError {}
const invalidFolder = () => new DeviceError('请选择一个普通项目或课程文件夹。');
const changed = () => new DeviceError('文件夹身份或文件版本已变更。');
const grantPattern = /^fg_[0-9a-z]{26}$/;
const tokenPattern = /^shi_[A-Za-z0-9_-]{43}$/;
const localHome =
  process.platform === 'win32'
    ? (process.env.LOCALAPPDATA ?? homedir())
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support')
      : (process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'));
const configDirectory = join(localHome, 'StoneHouse', 'assistant-files');
const broadFolder =
  /^(?:desktop|documents|downloads|pictures|music|movies|videos|public|icloud drive|onedrive|桌面|文档|下载)$/i;
const samePath = (a, b) => relative(a, b) === '';
const contains = (a, b) => {
  const p = relative(a, b);
  return p !== '..' && !p.startsWith('..' + sep) && !isAbsolute(p);
};
const identity = (st) => ({ dev: String(st.dev), ino: String(st.ino) });
const matches = (a, b) => String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino);
const stamp = (st) => [st.dev, st.ino, st.ctimeNs, st.mtimeNs, st.size].join(':');
const inaccessible = (err) => ['EACCES', 'EPERM', 'ENOENT', 'ELOOP'].includes(err?.code);
const digest = (data) => createHash('sha256').update(data).digest('hex');

export function validateOrigin(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new DeviceError('请使用工作台的本机隧道地址。');
  }
  const allowed = [
    'localhost:5175',
    '127.0.0.1:5174',
    '127.0.0.1:5173',
    'localhost:5173',
    '127.0.0.1:8787',
    'localhost:8787',
    '[::1]:5173',
    '[::1]:8787',
  ];
  if (
    url.protocol !== 'http:' ||
    !allowed.includes(url.host) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new DeviceError('请使用工作台的本机隧道地址。');
  return url.origin;
}

export async function selectFolder(raw) {
  if (process.platform === 'win32' && /^[\\/]{2}/.test(raw)) throw invalidFolder();
  const path = resolve(raw);
  const st = await lstat(path, { bigint: true });
  if (!st.isDirectory() || st.isSymbolicLink() || !samePath(path, await realpath(path))) throw invalidFolder();
  const home = await realpath(homedir());
  const temp = await realpath(tmpdir());
  const drive = parse(path).root;
  let base = drive;
  if (contains(home, path)) base = home;
  else if (contains(temp, path)) base = temp;
  else if (process.platform !== 'win32') {
    const anchor = ['/Volumes', '/mnt', '/media'].find((dir) => contains(dir, path));
    if (!anchor) throw invalidFolder();
    const volume = relative(anchor, path).split(sep)[0];
    if (!volume) throw invalidFolder();
    base = join(anchor, volume);
  }
  const parts = relative(base, path).split(sep);
  if (
    samePath(base, path) ||
    parts.some((part) => !allowedDirectory(part)) ||
    (parts.length === 1 && broadFolder.test(parts[0])) ||
    /(?:^|\/)backend\/data(?:\/|$)/i.test(parts.join('/'))
  )
    throw invalidFolder();
  return { path, ...identity(st) };
}

async function verifyFolder(folder) {
  const stat = await lstat(folder.path, { bigint: true });
  if (!stat.isDirectory() || !matches(stat, folder) || !samePath(folder.path, await realpath(folder.path)))
    throw changed();
}

// The server can supply only an opaque catalog key, never an OS path. Recheck the
// opened descriptor and pathname on both sides of each bounded read, including uploads.
async function readOrdinary(folder, path, initial) {
  if (!initial.isFile() || initial.nlink !== 1n || initial.size > BigInt(fileByteLimit)) return null;
  if (!contains(folder.path, path) || !samePath(path, await realpath(path))) return null;
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await fd.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || stamp(before) !== stamp(initial)) throw changed();
    const data = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await fd.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw changed();
      offset += bytesRead;
    }
    const after = await fd.stat({ bigint: true });
    await verifyFolder(folder);
    if (
      stamp(before) !== stamp(after) ||
      after.nlink !== 1n ||
      !samePath(path, await realpath(path)) ||
      stamp(await lstat(path, { bigint: true })) !== stamp(after)
    )
      throw changed();
    return acceptableContents(basename(path), data) ? data : null;
  } finally {
    await fd.close();
  }
}

export async function scanFolder(config, cache = new Map(), paths = new Map()) {
  const { folder } = config;
  const current = await selectFolder(folder.path);
  if (!matches(current, folder)) throw changed();
  const entries = [];
  const seen = new Set();
  let visited = 0;
  async function visit(dir, depth) {
    if (++visited > 12000 || depth > 40) throw new DeviceError('选定范围过大，请选择课题或项目子文件夹。');
    if (!samePath(dir, await realpath(dir))) throw changed();
    const listing = await readdir(dir, { withFileTypes: true });
    for (const leaf of listing) {
      if (leaf.isSymbolicLink()) continue;
      const path = join(dir, leaf.name);
      if (leaf.isDirectory()) {
        if (
          allowedDirectory(leaf.name) &&
          !(basename(dir).toLowerCase() === 'backend' && leaf.name.toLowerCase() === 'data')
        ) {
          try {
            await visit(path, depth + 1);
          } catch (err) {
            if (!inaccessible(err)) throw err;
          }
        }
        continue;
      }
      if (!leaf.isFile() || !allowedMaterialName(leaf.name)) continue;
      const st = await lstat(path, { bigint: true }).catch((err) => {
        if (inaccessible(err)) return null;
        throw err;
      });
      if (!st || !st.isFile() || st.nlink !== 1n || st.size > BigInt(fileByteLimit)) continue;
      const rel = relative(folder.path, path).split(sep).join('/');
      const key = createHmac('sha256', config.salt).update(rel).digest('hex');
      const version = stamp(st);
      let record = cache.get(key);
      if (!record || record.version !== version) {
        const bytes = await readOrdinary(folder, path, st).catch((err) => {
          if (inaccessible(err)) return null;
          throw err;
        });
        record = { version, sha256: bytes && digest(bytes) };
        cache.set(key, record);
      }
      seen.add(key);
      if (!record.sha256) continue;
      if (entries.length >= catalogLimit) throw new DeviceError('目录超过文件数量上限，请选择项目子文件夹。');
      entries.push({ key, name: leaf.name, size: Number(st.size), sha256: record.sha256 });
      paths.set(key, path);
    }
  }
  await visit(folder.path, 0);
  await verifyFolder(folder);
  for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key);
  return entries.sort((a, b) => a.key.localeCompare(b.key));
}

function http(origin, token) {
  const base = validateOrigin(origin);
  if (!tokenPattern.test(token)) throw new DeviceError('设备令牌无效。');
  return async (route, body) => {
    const response = await fetch(base + '/v1/ingest/assistant-files/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401 || response.status === 403) throw new EndedAuthorization('令牌已失效或授权已撤销。');
    if (!response.ok) throw new Error('Device transport');
    return response.json();
  };
}

export async function deliverCycle(config, rpc, state = { cache: new Map() }) {
  let poll = await rpc('pending');
  if (poll.grantId !== config.grantId) throw new DeviceError('令牌与本地选择的文件夹授权不匹配。');
  const paths = new Map();
  const files = await scanFolder(config, state.cache, paths);
  const catalog = digest(JSON.stringify(files));
  if (state.catalog !== catalog || poll.revision !== state.revision) {
    const ack = await rpc('inventory', { revision: poll.revision, files });
    state.catalog = catalog;
    state.revision = ack.revision;
    poll = await rpc('pending');
    if (poll.grantId !== config.grantId) throw new DeviceError('设备授权已改变。');
  }
  const wanted = new Map(files.map((f) => [f.key, f]));
  for (const request of poll.requests) {
    const entry = wanted.get(request.key);
    const path = paths.get(request.key);
    if (!entry || !path || entry.sha256 !== request.sha256) continue;
    let bytes;
    try {
      bytes = await readOrdinary(config.folder, path, await lstat(path, { bigint: true }));
    } catch (err) {
      if (!inaccessible(err)) throw err;
      state.cache.delete(request.key);
      continue;
    }
    if (!bytes || digest(bytes) !== request.sha256) continue;
    await rpc('snapshot', { requestId: request.id, data: bytes.toString('base64') });
  }
}

function secretCommand(exe, args, input) {
  const proc = spawnSync(exe, args, {
    encoding: 'utf8',
    input,
    timeout: 30_000,
    windowsHide: true,
    maxBuffer: 64 * 1024,
  });
  if (proc.status !== 0 || proc.error) throw new DeviceError('无法访问本机凭据存储，请解锁系统钥匙串。');
  return proc.stdout.trim();
}

const service = 'Stone House Assistant Files';
function storeToken(id, token) {
  if (process.platform === 'darwin') {
    // security interactive mode receives the value on stdin, outside argv and logs.
    secretCommand(
      '/usr/bin/security',
      ['-q', '-i'],
      'add-generic-password -U -s "' + service + '" -a ' + id + ' -w ' + token + '\n',
    );
    return undefined;
  }
  if (process.platform === 'win32') {
    const cmd =
      "$ErrorActionPreference='Stop'; $s=ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()) -AsPlainText -Force; ConvertFrom-SecureString $s";
    return secretCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], token);
  }
  secretCommand(
    'secret-tool',
    ['store', '--label=' + service, 'application', 'stonehouse-assistant', 'grant', id],
    token,
  );
  return undefined;
}
function loadToken(config) {
  if (process.platform === 'darwin')
    return secretCommand('/usr/bin/security', ['find-generic-password', '-s', service, '-a', config.grantId, '-w']);
  if (process.platform === 'win32') {
    const cmd =
      "$ErrorActionPreference='Stop'; $s=ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()); [Net.NetworkCredential]::new('', $s).Password";
    return secretCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], config.protectedToken);
  }
  return secretCommand('secret-tool', ['lookup', 'application', 'stonehouse-assistant', 'grant', config.grantId]);
}
function removeToken(id) {
  if (process.platform === 'darwin')
    secretCommand('/usr/bin/security', ['delete-generic-password', '-s', service, '-a', id]);
  else if (process.platform !== 'win32')
    secretCommand('secret-tool', ['clear', 'application', 'stonehouse-assistant', 'grant', id]);
}

async function promptToken() {
  if (!process.stdin.isTTY) {
    let data = '';
    for await (const chunk of process.stdin) {
      data += chunk.toString();
      if (data.length > 128) throw new DeviceError('令牌格式无效。');
    }
    return data.trim();
  }
  process.stderr.write('粘贴一次性文件夹令牌并按回车（输入隐藏）：');
  let data = '';
  const stdin = process.stdin;
  const raw = stdin.isRaw;
  stdin.setRawMode(true);
  try {
    for await (const bytes of stdin.iterator({ destroyOnReturn: false })) {
      for (const ch of bytes.toString()) {
        if (ch === '\r' || ch === '\n') return data.trim();
        if (ch === '\x03' || ch === '\x04') throw new DeviceError('已取消。');
        if (ch === '\x7f' || ch === '\b') data = data.slice(0, -1);
        else data += ch;
        if (data.length > 128) throw new DeviceError('令牌格式无效。');
      }
    }
    throw new DeviceError('未收到令牌。');
  } finally {
    stdin.setRawMode(raw);
    process.stderr.write('\n');
  }
}

async function main(args) {
  const [command, id, folder] = args;
  if (
    !id ||
    !grantPattern.test(id) ||
    !['authorize', 'watch', 'install', 'forget'].includes(command) ||
    args.length !== (command === 'authorize' ? 3 : 2)
  ) {
    throw new DeviceError(
      '用法：watch.mjs authorize GRANT_ID 文件夹，watch.mjs install GRANT_ID，watch.mjs watch GRANT_ID，或 watch.mjs forget GRANT_ID',
    );
  }
  const path = join(configDirectory, id + '.json');
  if (command === 'authorize') {
    const selection = await selectFolder(folder);
    const origin = validateOrigin(process.env.STONEHOUSE_ASSISTANT_ORIGIN ?? 'http://localhost:5175');
    await mkdir(configDirectory, { recursive: true, mode: 0o700 });
    if (
      await lstat(path).then(
        () => true,
        (e) => {
          if (e.code === 'ENOENT') return false;
          throw e;
        },
      )
    )
      throw new DeviceError('这个授权已在本机绑定了文件夹。');
    const token = await promptToken();
    if (!tokenPattern.test(token)) throw new DeviceError('令牌格式无效。');
    const protectedToken = storeToken(id, token);
    await writeFile(
      path,
      JSON.stringify({ grantId: id, folder: selection, origin, salt: randomBytes(32).toString('hex'), protectedToken }),
      { flag: 'wx', mode: 0o600 },
    );
    console.log('文件夹已在本机授权。可用 install 设置登录时启动，或用 watch 在当前终端运行。');
    return;
  }
  if (command === 'forget') {
    await unlink(path);
    if (['darwin', 'win32'].includes(process.platform)) await startup(id, fileURLToPath(import.meta.url), false);
    removeToken(id);
    console.log('已移除本机文件夹绑定。服务器授权可在工作台设置中撤销。');
    return;
  }
  const config = JSON.parse(await readFile(path, 'utf8'));
  if (config.grantId !== id) throw new DeviceError('本机配置与授权不匹配。');
  if (command === 'install') {
    await startup(id, fileURLToPath(import.meta.url), true);
    console.log('文件夹监听已启动，下次登录这台设备时会自动恢复。');
    return;
  }
  const send = http(config.origin, loadToken(config));
  const rpc = async (route, body) => {
    const latest = await readFile(path, 'utf8').catch((err) => {
      if (err.code === 'ENOENT') throw new EndedAuthorization('本机授权已撤销。');
      throw err;
    });
    if (JSON.parse(latest).salt !== config.salt) throw new EndedAuthorization('本机授权已改变。');
    return send(route, body);
  };
  const state = { cache: new Map() };
  let retry = 2000;
  for (;;) {
    try {
      await deliverCycle(config, rpc, state);
      retry = 2000;
      await delay(30_000);
    } catch (err) {
      if (
        err instanceof EndedAuthorization ||
        (err instanceof DeviceError && /令牌|授权已改变|不匹配/.test(err.message))
      )
        throw err;
      if (retry === 2000)
        console.error(err instanceof DeviceError ? err.message : '设备或隧道暂时不可用，恢复后自动重试。');
      await delay(retry);
      retry = Math.min(60_000, retry * 2);
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof DeviceError ? error.message : '无法读取本机文件夹或配置。');
    process.exitCode = error instanceof EndedAuthorization ? 0 : 1;
  }
}

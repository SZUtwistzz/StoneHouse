import { randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { requestedScopes, type FeishuAppConfig } from '../connectors/feishu/client.js';
import type { SecretBox } from './crypto.js';

const configSchema = z
  .object({
    appId: z.string().regex(/^cli_[A-Za-z0-9_-]{1,120}$/),
    appSecret: z
      .string()
      .min(1)
      .max(1024)
      .regex(/^[^\s\x00-\x1f\x7f]+$/),
    resourceChatIds: z.array(z.string().regex(/^oc_[A-Za-z0-9_-]{1,120}$/)).max(64).optional(),
    scopes: z.array(z.string().max(128)).min(1).max(16).optional(),
    callbackUrl: z.string().max(512).optional(),
  })
  .strict();

function parseConfig(input: string, callbackUrl: string, source: 'import' | 'stored'): FeishuAppConfig {
  try {
    const { callbackUrl: suppliedCallback, ...data } = configSchema.parse(JSON.parse(input));
    if (source === 'import' && suppliedCallback && suppliedCallback !== callbackUrl) throw new Error();
    // The deployment selects the trusted origin, including for older encrypted files.
    const client = { ...data, callbackUrl };
    requestedScopes(client);
    return client;
  } catch {
    // JSON.parse and schema errors may quote the offending secret. Keep them off stdout/stderr.
    throw new Error('飞书配置无效，请核对 appId、appSecret、工作台回调地址及用户权限。');
  }
}

export function importFeishuClient(path: string, secrets: SecretBox, input: string, callbackUrl: string): void {
  if (Buffer.byteLength(input) > 8192) throw new Error('飞书配置文件过大。');
  const { appId, appSecret, scopes, resourceChatIds } = parseConfig(input, callbackUrl, 'import');
  const sealed = secrets.seal(JSON.stringify({ appId, appSecret, scopes, resourceChatIds }));
  const temp = path + '.' + randomUUID();
  try {
    const fd = openSync(temp, 'wx', 0o600);
    try {
      writeFileSync(fd, sealed);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
    const parent = openSync(dirname(path), 'r');
    try {
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
  } finally {
    rmSync(temp, { force: true });
  }
}
export function loadFeishuClient(path: string, secrets: SecretBox, callbackUrl: string): FeishuAppConfig | null {
  if (!existsSync(path)) return null;
  try {
    return parseConfig(secrets.open(readFileSync(path, 'utf8')), callbackUrl, 'stored');
  } catch {
    throw new Error('飞书应用配置无法读取，请核对凭据密钥或重新导入。');
  }
}

const devId = z.string().regex(/^\d+:\d+$/);
const proofSchema = z.object({
  bootId: z.string().uuid(),
  chatDevice: devId,
  mailDevice: devId,
  chatUuid: z.string().regex(/^CRYPT-LUKS2-[0-9a-f]{32}-stone-house-chat$/i),
  chatDisk: devId,
  excludedDisks: z.array(devId).min(1).max(128),
});
const linuxPaths = {
  sys: '/sys',
  mountInfo: '/proc/self/mountinfo',
  boot: '/proc/sys/kernel/random/boot_id',
  chat: '/chat',
};

function attr(path: string) {
  return readFileSync(path, 'utf8').trim();
}
function mountAt(lines: string[], point: string) {
  const matches = lines.map((line) => line.split(' - ')).filter(([before]) => before?.split(' ')[4] === point);
  // Stacked mounts at this path are ambiguous. Mount targets and root below are restricted to ASCII constants.
  if (matches.length !== 1) throw new Error('挂载状态不明');
  const [before, after] = matches[0]!;
  const fields = before!.split(' ');
  return { device: fields[2], root: fields[3], options: fields[5]!.split(','), fs: after!.split(' ')[0] };
}
function plainDisk(sys: string, slave: string) {
  let node = realpathSync(slave);
  if (existsSync(join(node, 'partition'))) node = dirname(node);
  if (
    !node.startsWith(join(sys, 'devices') + '/') ||
    node.startsWith(join(sys, 'devices', 'virtual') + '/') ||
    /^(loop|ram|zram|dm-|md\d)/.test(basename(node)) ||
    !existsSync(join(node, 'device')) ||
    !attr(join(node, 'uevent')).split('\n').includes('DEVTYPE=disk') ||
    readdirSync(join(node, 'slaves')).length
  )
    throw new Error('聊天卷底层磁盘不独立');
  return attr(join(node, 'dev'));
}

/** A container overlay root has no usable host block-device ID. The host preflight resolves the
 * root and mail (including its loop backing file) to whole disks and binds that result to this boot.
 * Check the container's own mounts and the live kernel mapper again before opening any chat file. */
export function cloudChatDatabase(attestation: string | undefined, paths = linuxPaths, access: 'read-write' | 'read-only' = 'read-write'): string | undefined {
  if (!attestation) return undefined;
  try {
    const p = proofSchema.parse(JSON.parse(attestation));
    if (p.bootId !== attr(paths.boot) || p.chatDevice === p.mailDevice || p.excludedDisks.includes(p.chatDisk))
      return undefined;
    const lines = attr(paths.mountInfo).split('\n');
    const chat = mountAt(lines, '/chat'),
      mail = mountAt(lines, '/data');
    if (
      mountAt(lines, '/sys').fs !== 'sysfs' ||
      chat.device !== p.chatDevice ||
      mail.device !== p.mailDevice ||
      chat.root !== '/data' ||
      !chat.options.includes(access === 'read-only' ? 'ro' : 'rw') ||
      !['ext4', 'xfs'].includes(chat.fs!)
    )
      return undefined;
    const mapper = realpathSync(join(paths.sys, 'dev', 'block', p.chatDevice));
    if (
      attr(join(mapper, 'dm/name')) !== 'stone-house-chat' ||
      attr(join(mapper, 'dm/uuid')) !== p.chatUuid ||
      attr(join(mapper, 'dm/suspended')) !== '0' ||
      attr(join(mapper, 'ro')) !== '0'
    )
      return undefined;
    const slaves = join(mapper, 'slaves');
    const names = readdirSync(slaves);
    if (names.length !== 1 || plainDisk(paths.sys, join(slaves, names[0]!)) !== p.chatDisk) return undefined;
    if (realpathSync(paths.chat) !== paths.chat) return undefined;
    accessSync(paths.chat, constants.R_OK | constants.X_OK | (access === 'read-write' ? constants.W_OK : 0));
    const path = join(paths.chat, 'chat.db');
    for (const file of [path, path + '-journal', path + '-wal', path + '-shm']) {
      const st = lstatSync(file, { throwIfNoEntry: false });
      if (st && (!st.isFile() || st.nlink !== 1)) return undefined;
    }
    return path;
  } catch {
    return undefined;
  }
}

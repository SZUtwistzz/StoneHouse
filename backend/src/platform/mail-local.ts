import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { WORKBENCH_HTTPS_ORIGIN } from '../config.js';
import { GOOGLE_CALLBACK, GOOGLE_CALLBACK_PATH, type GoogleClient } from '../connectors/mail/types.js';
import type { SecretBox } from './crypto.js';

export function mailPaths(userHome = homedir()) {
  const directory = join(userHome, 'Library', 'Application Support', 'Stone House', 'Mail');
  return { directory, database: join(directory, 'mail.db'), google: join(directory, 'google-client.enc') };
}
type MailPaths = ReturnType<typeof mailPaths>;

export function prepareMailDirectory(paths: MailPaths) {
  mkdirSync(paths.directory, { recursive: true, mode: 0o700 });
  chmodSync(paths.directory, 0o700);
}

const KEYCHAIN_SERVICE = 'Stone House Personal Mail';
const KEYCHAIN_ACCOUNT = 'mail-database-key-v1';
const keychain = {
  read(): string | null {
    const result = spawnSync('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w'],
      { encoding: 'utf8', timeout: 30_000 });
    if (result.status === 44) return null; // errSecItemNotFound
    if (result.status !== 0) throw new Error('无法读取 Stone House 钥匙串项目。请解锁 Mac 登录钥匙串并重试。');
    return result.stdout.trim();
  },
  add(base64Key: string) {
    // Pass generated key material over stdin. The command line only identifies the Keychain client.
    // Omit -U so simultaneous first starts cannot replace an existing encryption key.
    const command = 'add-generic-password -s "' + KEYCHAIN_SERVICE + '" -a ' + KEYCHAIN_ACCOUNT + ' -w ' + base64Key + '\n';
    const result = spawnSync('/usr/bin/security', ['-q', '-i'], { input: command, encoding: 'utf8', timeout: 30_000 });
    if (result.error) throw new Error('无法创建本机邮箱加密密钥。请检查登录钥匙串。');
  },
};

export function loadMasterKey(paths: MailPaths, store = keychain): Buffer {
  let existing = store.read();
  if (!existing) {
    if (existsSync(paths.database) || existsSync(paths.google)) {
      throw new Error('已有本机邮箱数据，但钥匙串中找不到原密钥。请恢复原钥匙串后重新启动。');
    }
    store.add(randomBytes(32).toString('base64'));
    existing = store.read();
  }
  if (!existing || !/^[A-Za-z0-9+/]{43}=$/.test(existing)) throw new Error('未能读取有效的 32 字节本机钥匙串密钥。');
  return Buffer.from(existing, 'base64');
}

function allowedGoogleCallbacks(): string[] {
  if (process.env.STONE_HOUSE_CLOUD === '1' && process.env.STONE_HOUSE_DOMAIN_ACCESS === '1') {
    const domainCallback = WORKBENCH_HTTPS_ORIGIN + GOOGLE_CALLBACK_PATH;
    return GOOGLE_CALLBACK === domainCallback ? [GOOGLE_CALLBACK] : [GOOGLE_CALLBACK, domainCallback];
  }
  return [GOOGLE_CALLBACK];
}

const WebClient = z.object({ web: z.object({
  client_id: z.string().min(1).endsWith('.apps.googleusercontent.com'),
  client_secret: z.string().min(1).max(1024),
  redirect_uris: z.array(z.string()).refine(uris => allowedGoogleCallbacks().some(cb => uris.includes(cb))),
}) });

export function parseGoogleWebClient(value: unknown): GoogleClient {
  const parsed = WebClient.safeParse(value);
  if (!parsed.success) throw new Error('请选择 Web application 客户端的 JSON，并先登记回调地址 ' + allowedGoogleCallbacks().join(' 或 '));
  return { clientId: parsed.data.web.client_id, clientSecret: parsed.data.web.client_secret };
}

export function writeGoogleClient(paths: MailPaths, secrets: SecretBox, client: GoogleClient) {
  const temp = paths.google + '.' + randomUUID();
  try {
    writeFileSync(temp, secrets.seal(JSON.stringify(client)), { mode: 0o600, flag: 'wx' });
    renameSync(temp, paths.google);
  } finally { rmSync(temp, { force: true }); }
}

export function readGoogleClient(paths: MailPaths, secrets: SecretBox): GoogleClient | null {
  if (!existsSync(paths.google)) return null;
  try { return JSON.parse(secrets.open(readFileSync(paths.google, 'utf8'))) as GoogleClient; }
  catch { throw new Error('Google 客户端配置无法解密，请核对本机钥匙串及配置文件。'); }
}

import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { SavedApp, SavedProvider, SavedSources } from '../connectors/saved/types.js';
import { YoutubeSavedAdapter } from '../connectors/saved/youtube.js';
import { XSavedAdapter } from '../connectors/saved/x.js';
import { ZhihuSavedAdapter } from '../connectors/saved/zhihu.js';
import type { SecretBox } from './crypto.js';
import { type mailPaths, parseGoogleWebClient, readGoogleClient, writeGoogleClient } from './mail-local.js';

type Deployment = 'cloud' | 'mac';
const providers = ['youtube', 'x', 'zhihu'] as const;
const limit = 8192;
const field = z.string().min(1).max(2048).regex(/^[^\s\x00-\x1f\x7f]+$/);
const credentials = z.object({ clientId: field, clientSecret: field.optional(), redirectUri: z.string().optional(), projectId: field.optional() }).strict();
const googleWeb = z.object({ web: z.object({ client_id: field, client_secret: field, project_id: field.optional(), redirect_uris: z.array(z.string()) }) }).strict();
const personalKey = z.object({ accessSecret: field }).strict();

type GoogleProject = { clientId: string; projectId?: string };
function requireIndependentProject(a: GoogleProject, b: GoogleProject) {
  const prefix = /^(\d+)(?:-[^.]+)?\.apps\.googleusercontent\.com$/;
  const firstNumber = prefix.exec(a.clientId)?.[1];
  const secondNumber = prefix.exec(b.clientId)?.[1];
  if (a.clientId === b.clientId || (a.projectId && a.projectId === b.projectId) || (firstNumber && firstNumber === secondNumber)) {
    throw new Error('Gmail 和 YouTube 需要各自独立的 Google Cloud 项目。');
  }
}

function parseClient(provider: SavedProvider, deployment: Deployment, input: unknown): SavedApp & GoogleProject {
  if (provider === 'zhihu') return { clientId: '', clientSecret: personalKey.parse(input).accessSecret, redirectUri: '' };
  const origin = deployment === 'mac' ? 'http://127.0.0.1:5174' : provider === 'x' ? 'http://127.0.0.1:5175' : 'http://localhost:5175';
  const redirectUri = origin + '/v1/collections/saved-accounts/' + provider + '/callback';
  let app;
  const google = provider === 'youtube' && googleWeb.safeParse(input);
  if (google && google.success) {
    const { client_id, client_secret, project_id, redirect_uris } = google.data.web;
    if (!redirect_uris.includes(redirectUri)) throw new Error();
    app = { clientId: client_id, clientSecret: client_secret, projectId: project_id };
  } else {
    app = credentials.parse(input);
    if (app.redirectUri !== undefined && app.redirectUri !== redirectUri) throw new Error();
  }
  if (provider === 'youtube' && (!app.clientSecret || !app.clientId.endsWith('.apps.googleusercontent.com'))) throw new Error();
  return { ...app, redirectUri };
}

export function importSavedClient(directory: string, box: SecretBox, deployment: Deployment, provider: SavedProvider, input: string) {
  if (Buffer.byteLength(input) > limit) throw new Error('收藏来源配置过大。');
  let payload: string;
  let app: SavedApp & GoogleProject;
  try {
    app = parseClient(provider, deployment, JSON.parse(input));
    const client = provider === 'zhihu' ? { accessSecret: app.clientSecret } : app;
    payload = JSON.stringify({ provider, client });
  } catch {
    throw new Error('收藏来源配置无效，请核对客户端类型、字段和登记的回调地址。');
  }
  if (provider === 'youtube') checkMailClient(directory, box, app);
  const file = join(directory, 'saved-' + provider + '-client.enc');
  const temp = file + '.' + randomUUID();
  try {
    const fd = openSync(temp, 'wx', 0o600);
    try { writeFileSync(fd, box.seal(payload)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, file);
    const parent = openSync(directory, 'r');
    try { fsyncSync(parent); } finally { closeSync(parent); }
  } finally { rmSync(temp, { force: true }); }
}

function checkMailClient(directory: string, box: SecretBox, youtube: GoogleProject) {
  const gmail = readGoogleClient({ directory, database: join(directory, 'mail.db'), google: join(directory, 'google-client.enc') }, box);
  if (gmail) requireIndependentProject(youtube, gmail);
}

function storedClient(directory: string, box: SecretBox, provider: SavedProvider): unknown | undefined {
  let fd: number;
  try {
    fd = openSync(join(directory, 'saved-' + provider + '-client.enc'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.size > 2 * limit) throw new Error('收藏应用配置权限或文件无效。');
    const stored = JSON.parse(box.open(readFileSync(fd, 'utf8')));
    if (stored.provider !== provider || !stored.client) throw new Error('收藏来源配置不匹配。');
    return stored.client;
  } finally { closeSync(fd); }
}

export function writeSeparateGoogleMailClient(paths: ReturnType<typeof mailPaths>, box: SecretBox, input: unknown) {
  const client = parseGoogleWebClient(input);
  const project = googleWeb.safeParse(input);
  const gmail = { ...client, projectId: project.success ? project.data.web.project_id : undefined };
  let youtube: GoogleProject | undefined;
  try {
    const stored = storedClient(paths.directory, box, 'youtube');
    if (stored !== undefined) youtube = credentials.parse(stored);
  } catch { throw new Error('无法核对已保存的 YouTube 客户端，请先修复收藏来源配置。'); }
  if (youtube) requireIndependentProject(youtube, gmail);
  writeGoogleClient(paths, box, gmail);
}

export async function importSavedClientFromStdin(directory: string, box: SecretBox, deployment: Deployment, args: string[]) {
  const provider = providers.find(name => name === args[0]);
  if (!provider || args.length !== 1 || process.stdin.isTTY) throw new Error('用法：saved-client youtube|x|zhihu，配置须从标准输入读取。');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const data = Buffer.from(chunk);
    size += data.length;
    if (size > limit) throw new Error('收藏来源配置过大。');
    chunks.push(data);
  }
  importSavedClient(directory, box, deployment, provider, Buffer.concat(chunks).toString('utf8'));
  console.log('收藏来源配置已加密保存，重启该工作台后生效。');
}

export function loadSavedSources(directory: string, box: SecretBox, deployment: Deployment): SavedSources {
  const sources: SavedSources = {};
  for (const provider of providers) {
    try {
      const stored = storedClient(directory, box, provider);
      if (stored === undefined) continue;
      const app = parseClient(provider, deployment, stored);
      if (provider === 'youtube') checkMailClient(directory, box, app);
      const adapter = provider === 'youtube' ? new YoutubeSavedAdapter() : provider === 'x' ? new XSavedAdapter() : new ZhihuSavedAdapter();
      sources[provider] = { app, adapter };
    } catch {
      console.warn(provider + ' 收藏来源配置无法读取或与其他项目冲突，该来源已关闭。');
    }
  }
  return sources;
}

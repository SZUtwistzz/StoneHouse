import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import { sha256 } from '../../platform/crypto.js';
import type { ChatSendRequest } from '../types.js';

export interface FeishuAppConfig {
  appId: string;
  appSecret: string;
  callbackUrl: string;
  scopes?: string[];
  resourceChatIds?: string[];
}
export const FEISHU_SCOPES = [
  'offline_access',
  'im:chat:read',
  'search:message',
  'im:message',
  'im:message.p2p_msg:get_as_user',
  'im:message.group_msg:get_as_user',
  'im:message.send_as_user',
];
export function requestedScopes(config: FeishuAppConfig): string[] {
  if (!config.scopes) return [...FEISHU_SCOPES];
  const allowed = new Set([...FEISHU_SCOPES, 'im:message:readonly']);
  if (!config.scopes.length || config.scopes.some((scope) => !allowed.has(scope))) throw new Error('飞书应用授权范围无效');
  return [...new Set(config.scopes)];
}
export function scopeCoveredBy(scope: string, allowed: readonly string[]): boolean {
  return allowed.includes(scope) || (scope === 'im:message:readonly' && allowed.includes('im:message'));
}
export function isRawFeishuSenderId(value: string | null | undefined): boolean {
  const trimmed = (value ?? '').trim();
  return !trimmed || trimmed === '未知发送者' || trimmed === '飞书成员' || /^(?:ou|cli|on)_[A-Za-z0-9_-]+$/.test(trimmed);
}
export function resolveFeishuAccountLabel(name: string, enName: string): string {
  const cn = name.trim();
  const en = enName.trim();
  if ((!cn || /^用户\d{4,}$/.test(cn)) && en) return en;
  return cn || en;
}
export function abilities(scopes: readonly string[]) {
  const granted = new Set(scopes);
  const baseRead = granted.has('im:message') || granted.has('im:message:readonly');
  return {
    directRead: baseRead && granted.has('im:message.p2p_msg:get_as_user'),
    groupRead: baseRead && granted.has('im:message.group_msg:get_as_user'),
    sendAsSelf: granted.has('im:message') && granted.has('im:message.send_as_user'),
    missingScopes: FEISHU_SCOPES.filter((s) => !granted.has(s)),
  };
}

export type FeishuApiErrorKind =
  'auth' | 'permission' | 'rate_limit' | 'invalid_cursor' | 'unavailable' | 'rejected' | 'invalid_response';
export class FeishuApiError extends Error {
  constructor(
    readonly kind: FeishuApiErrorKind,
    readonly providerCode: number | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super('Feishu ' + kind);
  }
}
export interface FeishuGrant {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  refreshExpiresAt: number | null;
  scopes: string[];
}
export interface FeishuChat {
  id: string;
  title: string;
  kind: 'direct' | 'group' | 'unknown';
  avatarUrl?: string;
}

export function safeFeishuAvatarUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 2048 || !URL.canParse(raw)) return undefined;
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.username || u.password) return undefined;
  const host = u.hostname.toLowerCase();
  const ok = ['.feishu.cn', '.larkoffice.com', '.byteimg.com', '.larksuitecdn.com', '.feishucdn.com'].some(
    (suffix) => host === suffix.slice(1) || host.endsWith(suffix),
  );
  return ok ? u.href : undefined;
}
export interface FeishuAttachment { kind: 'image' | 'file'; key: string; name: string }
export interface FeishuMessage {
  attachments?: FeishuAttachment[];
  id: string;
  chatId: string;
  senderId: string;
  senderType?: string;
  senderName: string;
  createdAt: number;
  updatedAt: number;
  text: string;
  threadId: string | null;
  rootId: string | null;
  parentId: string | null;
  deleted: boolean;
  messageType: string;
  mentions: string[];
}
export interface FeishuPage<T> {
  items: T[];
  nextPageToken: string | null;
  partial?: boolean;
}

type ObjectData = Record<string, unknown>;
function object(value: unknown): ObjectData {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FeishuApiError('invalid_response');
  return value as ObjectData;
}
function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
function requiredString(value: unknown) {
  const result = string(value);
  if (!result) throw new FeishuApiError('invalid_response');
  return result;
}
function timestamp(value: unknown): number {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) throw new FeishuApiError('invalid_response');
  return n;
}

function classify(status: number, code: number | null, message: string, cursor: boolean): FeishuApiErrorKind {
  if (status >= 500 || status === 408 || code === 230049) return 'unavailable';
  if (status === 429 || code === 99991400 || code === 99991403 || code === 230020) return 'rate_limit';
  if (code === 99991668 && /not support|unsupported/i.test(message)) return 'permission';
  if (
    status === 401 ||
    [20008, 20009, 20010, 20024, 20026, 20037, 20064, 20066, 20073, 99991663, 99991668, 99991671, 99991677].includes(
      code ?? -1,
    )
  )
    return 'auth';
  if (
    status === 403 ||
    [
      230002, 230006, 230013, 230018, 230027, 230035, 230038, 230050, 230053, 230073, 231203, 231204, 232023, 232025, 232034,
      99991672, 99991676, 99991679, 99991683,
    ].includes(code ?? -1)
  )
    return 'permission';
  if (cursor && /page.?token|cursor|pagination/i.test(message)) return 'invalid_cursor';
  return 'rejected';
}
function retryMs(headers: Headers): number | null {
  const value = headers.get('retry-after') ?? headers.get('x-ogw-ratelimit-reset');
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}
function page<T>(data: ObjectData, normalize: (v: unknown) => T): FeishuPage<T> {
  if (!Array.isArray(data.items) || typeof data.has_more !== 'boolean') throw new FeishuApiError('invalid_response');
  return {
    items: data.items.map(normalize),
    nextPageToken: data.has_more ? requiredString(data.page_token) : null,
    ...(string(data.notice) ? { partial: true } : {}),
  };
}

function messageBody(type: string, body: unknown, deleted: boolean) {
  const attachments: FeishuAttachment[] = [];
  if (deleted) return { text: '消息已撤回', attachments };
  let content: ObjectData = {};
  try {
    content = object(JSON.parse(string(object(body).content)));
  } catch { /* Unsupported bodies keep their message identity. */ }
  function resource(kind: 'image'|'file', key: unknown, name: unknown) {
    const label = string(name).replace(/[\u0000-\u001f\u007f/\\\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 200) || (kind === 'image' ? '图片' : '文件');
    if (attachments.length < 32 && typeof key === 'string' && /^(?:img|file)_[A-Za-z0-9_-]{1,240}$/.test(key)) {
      attachments.push({ kind, key, name: label });
    }
    return '［' + label + '］';
  }
  if (type === 'text' && typeof content.text === 'string') return { text: content.text, attachments };
  if (type === 'file' || type === 'image') {
    const text = type === 'file' ? resource('file', content.file_key, content.file_name) : resource('image', content.image_key, '图片');
    if (attachments.length) return { text, attachments };
  }
  if (type === 'post') {
    // Receive endpoints can return either a single locale or a map of locales.
    const localized = [content, content.zh_cn, content.en_us, content.ja_jp, ...Object.values(content)].find(
      (value): value is ObjectData => !!value && typeof value === 'object' && Array.isArray((value as ObjectData).content),
    );
    if (localized) {
      const lines = [string(localized.title)];
      for (const line of localized.content as unknown[]) {
        if (Array.isArray(line)) lines.push(line.map(node => {
          if (node?.tag === 'img') return resource('image', node.image_key, '图片');
          return string(node?.text) || string(node?.user_name) || string(node?.href);
        }).join(''));
      }
      const text = lines.filter(Boolean).join('\n');
      if (text) return { text, attachments };
    }
  }
  const labels: Record<string,string> = { image: '图片', file: '文件', audio: '语音', media: '视频',
    interactive: '卡片', sticker: '表情', merge_forward: '合并转发' };
  return { text: '［' + (labels[type] ?? '消息') + '，请在飞书查看］', attachments };
}
function normalizeMessage(raw: unknown): FeishuMessage {
  const m = object(raw);
  const sender = object(m.sender ?? {});
  const createdAt = timestamp(m.create_time);
  const type = requiredString(m.msg_type);
  const mentions = Array.isArray(m.mentions) ? m.mentions.map(object) : [];
  const body = messageBody(type, m.body, m.deleted === true);
  let text = body.text;
  for (const mention of mentions) {
    if (string(mention.key) && string(mention.name))
      text = text.replaceAll(string(mention.key), () => '@' + string(mention.name));
  }
  return {
    attachments: body.attachments,
    id: requiredString(m.message_id),
    chatId: requiredString(m.chat_id),
    senderId: string(sender.id),
    senderType: string(sender.sender_type),
    senderName:
      string(sender.sender_name) || string(m.sender_name) || string(sender.name) || string(sender.id) || '未知发送者',
    createdAt,
    updatedAt: m.update_time ? timestamp(m.update_time) : createdAt,
    text,
    threadId: string(m.thread_id) || null,
    rootId: string(m.root_id) || null,
    parentId: string(m.parent_id) || null,
    deleted: m.deleted === true,
    messageType: type,
    mentions: mentions.map((x) => string(x.id)).filter(Boolean),
  };
}
const API = 'https://open.feishu.cn/open-apis/';
const REFRESH_URL = 'https://accounts.feishu.cn/oauth/v3/token';
function pagination(size: number, cursor?: string) {
  const query = new URLSearchParams({ page_size: String(size) });
  if (cursor) query.set('page_token', cursor);
  return query;
}
const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
  scope: z.string(),
  token_type: z.string().regex(/^Bearer$/i),
});

export class FeishuClient {
  private readonly checks = new AsyncLocalStorage<(scope?: string) => void>();
  guarded<T>(check: (scope?: string) => void, op: () => Promise<T>) {
    check();
    return this.checks.run(check, op);
  }
  constructor(private readonly request: typeof fetch = fetch) {}

  private async json(url: URL | string, init: RequestInit): Promise<ObjectData> {
    this.checks.getStore()?.();
    let response: Response;
    try {
      response = await this.request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new FeishuApiError('unavailable');
    }
    let data: ObjectData;
    try {
      data = object(await response.json());
    } catch {
      const kind = response.ok ? 'invalid_response' : classify(response.status, null, '', false);
      throw new FeishuApiError(kind === 'rejected' ? 'invalid_response' : kind, null, retryMs(response.headers));
    }
    const code = typeof data.code === 'number' ? data.code : null;
    if (!response.ok || code !== 0) {
      if (code == null && response.ok) throw new FeishuApiError('invalid_response');
      const kind = classify(
        response.status,
        code,
        string(data.msg),
        url instanceof URL && url.searchParams.has('page_token'),
      );
      throw new FeishuApiError(kind, code, retryMs(response.headers));
    }
    return data;
  }
  private async api(token: string, path: string, query?: URLSearchParams, body?: ObjectData) {
    const url = new URL(API + path);
    if (query) url.search = query.toString();
    const data = await this.json(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=utf-8' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return object(data.data);
  }
  private async grant(config: FeishuAppConfig, fields: Record<string, string>, scopes: string[]): Promise<FeishuGrant> {
    const allowed = requestedScopes(config);
    if (!scopes.length || scopes.some((scope) => !allowed.includes(scope))) throw new FeishuApiError('permission', 20068);
    // Feishu's authorization-code endpoint pairs S256 with the v2 JSON exchange.
    const exchangingCode = fields.grant_type === 'authorization_code';
    const body = {
      client_id: config.appId,
      client_secret: config.appSecret,
      ...fields,
      scope: [...new Set(scopes)].join(' '),
    };
    const response = await this.json(exchangingCode ? API + 'authen/v2/oauth/token' : REFRESH_URL, {
      method: 'POST',
      headers: { 'Content-Type': exchangingCode ? 'application/json; charset=utf-8' : 'application/x-www-form-urlencoded' },
      body: exchangingCode ? JSON.stringify(body) : new URLSearchParams(body),
    });
    const parsed = tokenResponse.safeParse(response);
    if (!parsed.success) throw new FeishuApiError('invalid_response');
    const now = Date.now(),
      grant = parsed.data;
    const actual = grant.scope.split(/\s+/).filter(Boolean);
    if (actual.some((scope) => !scopes.includes(scope))) throw new FeishuApiError('permission', 20068);
    return {
      accessToken: grant.access_token,
      refreshToken: actual.includes('offline_access') ? grant.refresh_token ?? null : null,
      expiresAt: now + grant.expires_in * 1000,
      refreshExpiresAt: grant.refresh_token_expires_in ? now + grant.refresh_token_expires_in * 1000 : null,
      scopes: actual,
    };
  }
  async downloadGroupResource(config: FeishuAppConfig, messageId: string, asset: FeishuAttachment, check: () => void) {
    check();
    if (!/^om_[A-Za-z0-9_-]+$/.test(messageId) || !/^(img|file)_[A-Za-z0-9_-]+$/.test(asset.key)) {
      throw new FeishuApiError('invalid_response');
    }
    // This endpoint requires a bot identity. A failed bot grant must not revoke the owner's user grant.
    const issued = await this.json(API + 'auth/v3/tenant_access_token/internal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret }),
    });
    const token = requiredString(issued.tenant_access_token);
    check();
    const url = new URL(API + 'im/v1/messages/' + messageId + '/resources/' + asset.key);
    url.searchParams.set('type', asset.kind);
    const res = await this.request(url, { redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok || !res.body || (res.headers.get('content-type')?.startsWith('application/json') && !res.headers.get('content-disposition'))) {
      await res.body?.cancel();
      throw new FeishuApiError(res.status === 429 ? 'rate_limit' : res.status >= 500 ? 'unavailable' : 'permission');
    }
    const max = 16 * 1024 * 1024;
    if (Number(res.headers.get('content-length')) > max) { await res.body.cancel(); throw new RangeError('resource too large'); }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > max) throw new RangeError('resource too large');
        chunks.push(value);
      }
      check();
      if (!length) throw new FeishuApiError('invalid_response');
      return Buffer.concat(chunks, length);
    } finally { await reader.cancel().catch(() => {}); }
  }

  async downloadAvatar(rawUrl: string): Promise<Buffer | null> {
    const safe = safeFeishuAvatarUrl(rawUrl);
    if (!safe) return null;
    try {
      const res = await this.request(safe, {
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok || !res.body) {
        await res.body?.cancel();
        return null;
      }
      const max = 2 * 1024 * 1024;
      if (Number(res.headers.get('content-length')) > max) {
        await res.body.cancel();
        return null;
      }
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > max) return null;
          chunks.push(value);
        }
        return length ? Buffer.concat(chunks, length) : null;
      } finally {
        await reader.cancel().catch(() => {});
      }
    } catch {
      return null;
    }
  }

  async exchange(config: FeishuAppConfig, code: string, verifier: string, scopes = requestedScopes(config)) {
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new FeishuApiError('invalid_response');
    return this.grant(config, {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: config.callbackUrl,
    }, scopes);
  }
  refresh(config: FeishuAppConfig, refreshToken: string, scopes: string[]) {
    return this.grant(config, { grant_type: 'refresh_token', refresh_token: refreshToken }, scopes);
  }
  async identity(token: string) {
    const data = await this.api(token, 'authen/v1/user_info');
    return {
      openId: requiredString(data.open_id),
      tenantKey: requiredString(data.tenant_key),
      name: resolveFeishuAccountLabel(string(data.name), string(data.en_name)),
    };
  }
  async listChats(
    token: string,
    pageToken?: string,
    types: ('p2p' | 'group')[] = ['group'],
    sort: 'ByCreateTimeAsc' | 'ByActiveTimeDesc' = 'ByCreateTimeAsc',
  ): Promise<FeishuPage<FeishuChat>> {
    this.checks.getStore()?.('im:chat:read');
    // A legacy response may omit chat_mode for every row; the stable page size
    // leaves room to verify each unknown audience within one bounded work turn.
    const query = pagination(sort === 'ByCreateTimeAsc' ? 6 : 20, pageToken);
    query.set('types', types.join(','));
    query.set('user_id_type', 'open_id');
    query.set('sort_type', sort);
    const data = await this.api(token, 'im/v1/chats', query);
    return page(data, (item) => {
      const chat = object(item);
      const mode = string(chat.chat_mode);
      const peer =
        !mode &&
        ['user', 'bot', 'app'].includes(string(chat.p2p_target_type)) &&
        /^(?:ou|cli)_[A-Za-z0-9_-]+$/.test(string(chat.p2p_target_id));
      let kind: FeishuChat['kind'] = 'unknown';
      if (mode === 'p2p' || peer) kind = 'direct';
      if (mode === 'group' || mode === 'topic') kind = 'group';
      const avatarUrl = safeFeishuAvatarUrl(chat.avatar);
      return { id: requiredString(chat.chat_id), title: string(chat.name), kind, ...(avatarUrl ? { avatarUrl } : {}) };
    });
  }
  async getChat(token: string, id: string): Promise<FeishuChat> {
    this.checks.getStore()?.('im:chat:read');
    const data = await this.api(token, 'im/v1/chats/' + encodeURIComponent(id));
    const kind =
      data.chat_mode === 'p2p' ? 'direct' : ['group', 'topic'].includes(string(data.chat_mode)) ? 'group' : 'unknown';
    const avatarUrl = safeFeishuAvatarUrl(data.avatar);
    return { id, title: string(data.name), kind, ...(avatarUrl ? { avatarUrl } : {}) };
  }
  async searchMessages(
    token: string,
    input: { startMs: number; endMs: number; pageToken?: string; chatType?: 'p2p' | 'group' },
  ): Promise<FeishuPage<string>> {
    this.checks.getStore()?.('search:message');
    const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const filter = {
      time_range: { start_time: iso(input.startMs), end_time: iso(Math.ceil(input.endMs / 1000) * 1000) },
      chat_type: input.chatType,
    };
    const data = await this.api(token, 'im/v1/messages/search', pagination(30, input.pageToken), { filter });
    return page(data, (item) => requiredString(object(item).id));
  }
  async getMessages(token: string, ids: string[]): Promise<FeishuMessage[]> {
    const result: FeishuMessage[] = [];
    for (let offset = 0; offset < ids.length; offset += 50) {
      const requested = new Set(ids.slice(offset, offset + 50));
      const query = new URLSearchParams({ with_sender_name: 'true' });
      for (const id of requested) query.append('message_ids', id);
      const data = await this.api(token, 'im/v1/messages/mget', query);
      if (!Array.isArray(data.items)) throw new FeishuApiError('invalid_response');
      const messages = data.items.map(normalizeMessage);
      if (messages.some((m) => !requested.has(m.id))) throw new FeishuApiError('invalid_response');
      result.push(...messages);
    }
    return result;
  }
  async history(
    token: string,
    input: { containerId: string; containerType: 'chat' | 'thread'; startMs?: number; endMs?: number; pageToken?: string },
  ): Promise<FeishuPage<FeishuMessage>> {
    const query = pagination(50, input.pageToken);
    query.set('container_id_type', input.containerType);
    query.set('container_id', input.containerId);
    query.set('sort_type', 'ByCreateTimeDesc');
    if (input.containerType === 'chat') {
      if (input.startMs != null) query.set('start_time', String(Math.floor(input.startMs / 1000)));
      if (input.endMs != null) query.set('end_time', String(Math.ceil(input.endMs / 1000)));
    }
    return page(await this.api(token, 'im/v1/messages', query), normalizeMessage);
  }
  async send(token: string, openId: string, req: ChatSendRequest & { threadRootId?: string; expectedThreadId?: string }) {
    this.checks.getStore()?.('im:message');
    this.checks.getStore()?.('im:message.send_as_user');
    const uuid = sha256(
      JSON.stringify([
        openId,
        req.externalConversationId,
        req.expectedThreadId ?? null,
        req.threadRootId ?? null,
        req.clientMessageId,
      ]),
    );
    const body = { uuid, msg_type: 'text', content: JSON.stringify({ text: req.text }) };
    const root = req.threadRootId;
    const data = root
      ? await this.api(token, 'im/v1/messages/' + encodeURIComponent(root) + '/reply', undefined, {
          ...body,
          reply_in_thread: true,
        })
      : await this.api(token, 'im/v1/messages', new URLSearchParams({ receive_id_type: 'chat_id' }), {
          ...body,
          receive_id: req.externalConversationId,
        });
    const sender = object(data.sender);
    // Feishu returns the thread root as parent_id even when the selected message is a child.
    const correctThread = req.expectedThreadId
      ? data.thread_id === req.expectedThreadId
      : !!string(data.thread_id) && (data.root_id === root || data.parent_id === root);
    if (
      data.chat_id !== req.externalConversationId ||
      sender.id !== openId ||
      sender.sender_type !== 'user' ||
      sender.id_type !== 'open_id' ||
      !/^om_[A-Za-z0-9_-]+$/.test(string(data.message_id)) ||
      (root && !correctThread)
    ) {
      throw new FeishuApiError('invalid_response');
    }
    return {
      outcome: 'accepted' as const,
      externalMessageId: requiredString(data.message_id),
      acceptedAt: timestamp(data.create_time),
    };
  }
}

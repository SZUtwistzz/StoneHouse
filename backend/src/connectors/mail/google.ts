import { setTimeout as delay } from 'node:timers/promises';
import libmime from 'libmime';
import { z } from 'zod';
import {
  authError,
  checkActive,
  displayHeader,
  sender,
  gone,
  MAX_TEXT_BYTES,
  MailContentTooLargeError,
  readableContent,
  temporary,
  type DisplayPart,
} from './content.js';
import {
  GOOGLE_CALLBACK,
  GOOGLE_MAIL_SCOPE,
  MailProviderError,
  type GoogleClient,
  type MailChanges,
  type MailContent,
  type MailCredentials,
  type MailHeader,
} from './types.js';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const MAX_HISTORY_MESSAGES = 10_000;
const MAX_HISTORY_PAGES = 200;
class WindowExceeded extends MailProviderError {
  constructor() {
    super('temporary', '邮箱服务单次同步数据量超限');
  }
}
type Get = (path: string, params?: URLSearchParams) => Promise<unknown>;

class AccessExpired extends MailProviderError {
  constructor() {
    super('auth', '邮箱访问令牌已失效');
  }
}

class QuotaLimited extends MailProviderError {
  readonly retryAfterMs: number;
  constructor(header: string | null) {
    super('temporary', '邮箱服务暂时限制读取频率');
    const seconds = header && /^\d+$/.test(header) ? Number(header) : NaN;
    const until = header ? Date.parse(header) : NaN;
    this.retryAfterMs = Number.isFinite(seconds)
      ? seconds * 1000
      : Number.isFinite(until)
        ? Math.max(0, until - Date.now())
        : 0;
  }
}

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const historyId = z.string().regex(/^\d{1,32}$/);
const internalDate = z.string().regex(/^\d{1,16}$/);
const header = z.object({ name: z.string(), value: z.string() });
const tokenResponse = z.object({
  access_token: z.string().min(1),
  token_type: z.string(),
  scope: z.string().optional(),
  refresh_token: z.string().min(1).optional(),
});
const profileResponse = z.object({ emailAddress: z.email(), historyId });
const pageFields = { nextPageToken: z.string().min(1).max(4096).optional() };
const reference = z.object({ id: idSchema });
const listPage = z.object({ ...pageFields, messages: z.array(reference).optional() });
const change = z.object({ message: reference });
const historyPage = z.object({
  ...pageFields,
  historyId,
  history: z
    .array(
      z.object({
        id: historyId,
        messages: z.array(reference).optional(),
        messagesAdded: z.array(change).optional(),
        messagesDeleted: z.array(change).optional(),
        labelsAdded: z.array(change).optional(),
        labelsRemoved: z.array(change).optional(),
      }),
    )
    .optional(),
});
const metadata = z.object({
  id: idSchema,
  threadId: idSchema.optional(),
  internalDate,
  labelIds: z.array(z.string()).optional(),
  snippet: z.string().optional(),
  payload: z.object({ headers: z.array(header).optional() }).optional(),
});
const partSchema = z.object({
  mimeType: z.string(),
  filename: z.string().optional(),
  headers: z.array(header).optional(),
  body: z
    .object({
      data: z.string().optional(),
      size: z.number().nonnegative().optional(),
      attachmentId: z
        .string()
        .regex(/^[a-zA-Z0-9_=-]{1,8192}$/)
        .optional(),
    })
    .optional(),
  parts: z.array(z.unknown()).optional(),
});
const membership = z.object({
  id: idSchema,
  labelIds: z.array(z.string()).optional(),
  internalDate: internalDate.optional(),
});
const fullMessage = membership.extend({ payload: z.unknown() });
type GoogleCredentials = Extract<MailCredentials, { provider: 'gmail' }>;

function parsed<T>(schema: z.ZodType<T>, object: unknown): T {
  const result = schema.safeParse(object);
  if (!result.success) throw temporary();
  return result.data;
}

function getHeader(headers: z.infer<typeof header>[] = [], name: string): string {
  return headers.find((h) => h.name.toLowerCase() === name)?.value ?? '';
}

async function json(response: Response, limit: number, bodyResponse = false): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw temporary();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        if (bodyResponse) throw new MailContentTooLargeError();
        throw temporary();
      }
      chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (error instanceof MailContentTooLargeError) throw error;
    throw temporary();
  }
}

export class GoogleMail {
  constructor(
    private readonly getClient: () => GoogleClient | null,
    private readonly fetcher: typeof fetch,
    private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void> = (ms, signal) =>
      delay(ms, undefined, { signal }),
  ) {}

  private async request(url: URL | string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    checkActive(signal);
    const timeout = AbortSignal.timeout(15_000);
    try {
      const response = await this.fetcher(url, {
        ...init,
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      checkActive(signal);
      return response;
    } catch {
      throw temporary();
    }
  }

  private async token(params: Record<string, string>, signal?: AbortSignal) {
    checkActive(signal);
    const client = this.getClient();
    if (!client?.clientId || !client.clientSecret) throw authError();
    const body = new URLSearchParams({ ...params, client_id: client.clientId, client_secret: client.clientSecret });
    const response = await this.request(TOKEN_URL, { method: 'POST', body }, signal);
    if (!response.ok) {
      const error = z.object({ error: z.string() }).safeParse(await json(response, 16384).catch(() => null));
      checkActive(signal);
      if (
        response.status === 401 ||
        (error.success &&
          ['invalid_grant', 'invalid_client', 'unauthorized_client', 'access_denied'].includes(error.data.error))
      )
        throw authError();
      throw temporary();
    }
    const result = parsed(tokenResponse, await json(response, 32 * 1024));
    checkActive(signal);
    // A refresh response may omit an unchanged scope (RFC 6749 §5.1). The initial grant must prove it.
    const initial = params.grant_type === 'authorization_code';
    if (
      result.token_type.toLowerCase() !== 'bearer' ||
      ((initial || result.scope !== undefined) && result.scope?.trim() !== GOOGLE_MAIL_SCOPE)
    )
      throw authError();
    return result;
  }

  private async api(
    path: string,
    access: string,
    query = new URLSearchParams(),
    signal?: AbortSignal,
    limit = 2 * 1024 * 1024,
  ) {
    const url = new URL(API + path);
    url.search = query.toString();
    const response = await this.request(url, { headers: { Authorization: 'Bearer ' + access } }, signal);
    if (!response.ok) {
      if (response.status === 403) {
        const result = z
          .object({ error: z.object({ errors: z.array(z.object({ reason: z.string() })).optional() }) })
          .safeParse(await json(response, 16 * 1024).catch(() => null));
        checkActive(signal);
        if (
          result.success &&
          result.data.error.errors?.some((e) => ['rateLimitExceeded', 'userRateLimitExceeded'].includes(e.reason))
        ) {
          throw new QuotaLimited(response.headers.get('retry-after'));
        }
        if (
          result.success &&
          result.data.error.errors?.some((e) => e.reason === 'insufficientPermissions' || e.reason === 'authError')
        )
          throw authError();
      } else {
        await response.body?.cancel().catch(() => undefined);
      }
      checkActive(signal);
      if (response.status === 401) throw new AccessExpired();
      if (response.status === 429) throw new QuotaLimited(response.headers.get('retry-after'));
      if (response.status === 404) throw gone();
      throw temporary();
    }
    const data = await json(response, limit, query.get('format') === 'full');
    checkActive(signal);
    return data;
  }

  async exchange(code: string, verifier: string, signal?: AbortSignal, redirectUri = GOOGLE_CALLBACK) {
    const grant = await this.token(
      {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      },
      signal,
    );
    if (!grant.refresh_token) throw authError();
    const profile = parsed(profileResponse, await this.api('profile', grant.access_token, undefined, signal));
    return { email: profile.emailAddress, refreshToken: grant.refresh_token };
  }

  async revoke(refreshToken: string): Promise<boolean> {
    try {
      const response = await this.request(REVOKE_URL, {
        method: 'POST',
        body: new URLSearchParams({ token: refreshToken }),
      });
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  }

  private async access(credentials: GoogleCredentials, signal?: AbortSignal) {
    return (await this.token({ grant_type: 'refresh_token', refresh_token: credentials.refreshToken }, signal)).access_token;
  }

  private syncReader(credentials: GoogleCredentials, signal: AbortSignal): Get {
    let session = this.access(credentials, signal);
    return async (path, params) => {
      let renewed = false;
      let retries = 0;
      while (true) {
        const used = session;
        const access = await used;
        try {
          return await this.api(path, access, params, signal);
        } catch (error) {
          checkActive(signal);
          if (error instanceof AccessExpired && !renewed) {
            // Concurrent requests share one renewed access token.
            if (session === used) session = this.access(credentials, signal);
            renewed = true;
            continue;
          }
          if (!(error instanceof QuotaLimited) || retries >= 6 || error.retryAfterMs > 64_000) throw error;
          const backoff = 2 ** retries++ * 1000 + Math.floor(Math.random() * 500);
          await this.sleep(Math.max(error.retryAfterMs, backoff), signal).catch(() => {
            throw temporary();
          });
          checkActive(signal);
        }
      }
    };
  }

  private async inInbox(id: string, get: Get, sinceMs?: number) {
    const params = new URLSearchParams(
      sinceMs === undefined
        ? { format: 'minimal', fields: 'id,labelIds' }
        : { format: 'metadata', fields: 'id,labelIds,internalDate' },
    );
    const raw = await get('messages/' + id, params);
    const current = parsed(membership, raw);
    if (current.id !== id) throw temporary();
    if (!current.labelIds?.includes('INBOX')) return false;
    if (sinceMs === undefined) return true;
    const date = Number(current.internalDate);
    if (!Number.isSafeInteger(date)) throw temporary();
    return date >= sinceMs;
  }

  private async readHeader(id: string, get: Get, sinceMs: number): Promise<MailHeader | null> {
    const params = new URLSearchParams({
      format: 'metadata',
      fields: 'id,threadId,internalDate,labelIds,snippet,payload/headers',
    });
    for (const name of ['Subject', 'From']) params.append('metadataHeaders', name);
    let message: z.infer<typeof metadata>;
    try {
      // Search rounds to seconds and history spans the whole mailbox. Suppress personal headers until membership and time qualify.
      if (!(await this.inInbox(id, get, sinceMs))) return null;
      message = parsed(metadata, await get('messages/' + id, params));
    } catch (error) {
      if (error instanceof MailProviderError && error.kind === 'gone') return null;
      throw error;
    }
    if (message.id !== id) throw temporary();
    const receivedAt = Number(message.internalDate);
    if (!Number.isSafeInteger(receivedAt)) throw temporary();
    if (!message.labelIds?.includes('INBOX') || receivedAt < sinceMs) return null;
    const headers = message.payload?.headers;
    return {
      externalId: id,
      threadExternalId: message.threadId,
      receivedAt,
      unread: message.labelIds.includes('UNREAD'),
      ...sender(getHeader(headers, 'from')),
      subject: displayHeader(getHeader(headers, 'subject')),
      preview: (message.snippet ?? '').slice(0, 500),
      attachments: [],
    };
  }

  private async pages<T extends { nextPageToken?: string }>(
    get: (token: string | null) => Promise<T>,
    visit: (page: T) => void,
    maxPages = Infinity,
  ) {
    let token: string | null = null;
    const seen = new Set<string>();
    for (let i = 0; i < maxPages; i++) {
      const page = await get(token);
      visit(page);
      token = page.nextPageToken ?? null;
      if (!token) return;
      if (seen.has(token)) throw temporary();
      seen.add(token);
    }
    throw new WindowExceeded();
  }

  async sync(
    credentials: GoogleCredentials,
    cursor: string | null,
    sinceMs: number,
    caller?: AbortSignal,
  ): Promise<MailChanges> {
    checkActive(caller);
    // A failed batch must also stop sibling requests before the caller releases its cancellation handle.
    const batch = new AbortController();
    const signal = caller ? AbortSignal.any([caller, batch.signal]) : batch.signal;
    try {
      return await this.scan(credentials, cursor, sinceMs, signal);
    } finally {
      batch.abort();
    }
  }

  private async scan(
    credentials: GoogleCredentials,
    cursor: string | null,
    sinceMs: number,
    signal: AbortSignal,
  ): Promise<MailChanges> {
    const get = this.syncReader(credentials, signal);
    const ids = new Set<string>();
    let snapshot = !cursor || !historyId.safeParse(cursor).success;
    let next = '';
    const add = (id: string) => {
      ids.add(id);
      if (!snapshot && ids.size > MAX_HISTORY_MESSAGES) throw new WindowExceeded();
    };
    if (!snapshot && cursor) {
      try {
        await this.pages(
          async (token) => {
            const params = new URLSearchParams({
              startHistoryId: cursor,
              maxResults: '500',
              fields:
                'nextPageToken,historyId,history(id,messages/id,messagesAdded/message/id,messagesDeleted/message/id,labelsAdded/message/id,labelsRemoved/message/id)',
            });
            if (token) params.set('pageToken', token);
            return parsed(historyPage, await get('history', params));
          },
          (page) => {
            if (BigInt(page.historyId) < BigInt(cursor)) throw temporary();
            next = page.historyId;
            for (const h of page.history ?? []) {
              for (const m of h.messages ?? []) add(m.id);
              for (const batch of [h.messagesAdded, h.messagesDeleted, h.labelsAdded, h.labelsRemoved]) {
                for (const event of batch ?? []) add(event.message.id);
              }
            }
          },
          MAX_HISTORY_PAGES,
        );
      } catch (error) {
        if (!(error instanceof WindowExceeded) && !(error instanceof MailProviderError && error.kind === 'gone'))
          throw error;
        snapshot = true;
        ids.clear();
      }
    }
    if (snapshot) {
      // A change during pagination will be replayed from this earlier watermark.
      const profile = parsed(
        profileResponse,
        await get('profile', new URLSearchParams({ fields: 'emailAddress,historyId' })),
      );
      if (profile.emailAddress.toLowerCase() !== credentials.email.toLowerCase()) throw authError();
      next = profile.historyId;
      await this.pages(
        async (token) => {
          const params = new URLSearchParams({
            labelIds: 'INBOX',
            q: 'after:' + (Math.floor(sinceMs / 1000) - 1),
            maxResults: '500',
            fields: 'messages/id,nextPageToken',
          });
          if (token) params.set('pageToken', token);
          return parsed(listPage, await get('messages', params));
        },
        (page) => {
          for (const message of page.messages ?? []) add(message.id);
        },
      );
    }
    const messages: MailHeader[] = [];
    const removed: string[] = [];
    const ordered = [...ids];
    for (let i = 0; i < ordered.length; i += 6) {
      checkActive(signal);
      const batch = ordered.slice(i, i + 6);
      const result = await Promise.all(batch.map((id) => this.readHeader(id, get, sinceMs)));
      result.forEach((message, index) => {
        if (message) messages.push(message);
        else if (!snapshot) removed.push(batch[index]!);
      });
    }
    checkActive(signal);
    return { snapshot, messages, removed, cursor: next };
  }

  async readBody(credentials: GoogleCredentials, id: string, signal?: AbortSignal): Promise<MailContent> {
    checkActive(signal);
    if (!idSchema.safeParse(id).success) throw gone();
    const access = await this.access(credentials, signal);
    if (!(await this.inInbox(id, (path, params) => this.api(path, access, params, signal)))) throw gone();
    const message = parsed(
      fullMessage,
      await this.api(
        'messages/' + id,
        access,
        new URLSearchParams({ format: 'full', fields: 'id,labelIds,payload' }),
        signal,
        8 * 1024 * 1024,
      ),
    );
    if (message.id !== id) throw temporary();
    if (!message.labelIds?.includes('INBOX')) throw gone();
    let nodes = 0;
    const part = (value: unknown, depth: number): DisplayPart => {
      if (++nodes > 1200 || depth > 32) throw temporary();
      const p = parsed(partSchema, value);
      const disposition = libmime.parseHeaderValue(getHeader(p.headers, 'content-disposition'));
      const contentType = libmime.parseHeaderValue(getHeader(p.headers, 'content-type'));
      const filename = p.filename || disposition.params.filename || contentType.params.name;
      const type = p.mimeType.toLowerCase();
      if (filename || disposition.value.toLowerCase() === 'attachment') return { type, attachment: filename ?? '' };
      if (type.startsWith('multipart/')) return { type, children: (p.parts ?? []).map((child) => part(child, depth + 1)) };
      return {
        type,
        text: async () => {
          const body = p.body;
          if ((body?.size ?? 0) > MAX_TEXT_BYTES) throw new MailContentTooLargeError();
          let data = body?.data;
          // Gmail may store even a displayable text part separately. Only the chosen text leaf gets this call.
          if (!data && body?.attachmentId) {
            const response = await this.api(
              'messages/' + id + '/attachments/' + encodeURIComponent(body.attachmentId),
              access,
              undefined,
              signal,
            ).catch((error) => {
              if (error instanceof MailProviderError && error.kind === 'gone') throw temporary();
              throw error;
            });
            data = parsed(z.object({ data: z.string() }), response).data;
          }
          if (!data && body?.size) throw temporary();
          const bytes = Buffer.from(data ?? '', 'base64url');
          if (bytes.length > MAX_TEXT_BYTES) throw new MailContentTooLargeError();
          try {
            return new TextDecoder(contentType.params.charset || 'utf-8').decode(bytes);
          } catch {
            return bytes.toString('utf8');
          }
        },
      };
    };
    const content = await readableContent(part(message.payload, 0));
    checkActive(signal);
    return content;
  }
}

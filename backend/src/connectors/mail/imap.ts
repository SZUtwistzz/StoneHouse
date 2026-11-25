import { addAbortSignal } from 'node:stream';
import libmime from 'libmime';
import {
  ImapFlow,
  type FetchMessageObject,
  type FetchQueryObject,
  type ImapFlowOptions,
  type MessageStructureObject,
} from 'imapflow';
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
import { MailProviderError, type MailChanges, type MailCredentials, type MailHeader } from './types.js';

type ImapCredentials = Extract<MailCredentials, { authCode: string }>;
const hosts = { qqmail: 'imap.qq.com', netease: 'imap.163.com',
  szu_exmail: process.env.STONE_HOUSE_CLOUD === '1' ? 'hwimap.exmail.qq.com' : 'imap.exmail.qq.com' };
const uid = z.number().int().min(1).max(0xffffffff);
type UidState = { receivedAt: number; unread: boolean };
const cursorSchema = z.object({
  validity: z.string(),
  cutoff: z.number(),
  states: z.array(z.tuple([uid, z.number(), z.boolean()])),
});

function previousState(cursor: string | null, validity: string) {
  if (!cursor) return null;
  try {
    const old = cursorSchema.parse(JSON.parse(cursor));
    if (old.validity !== validity) return null;
    return {
      cutoff: old.cutoff,
      states: new Map(old.states.map(([id, receivedAt, unread]) => [id, { receivedAt, unread }])),
    };
  } catch {
    return null;
  }
}

function flagsOf(message: FetchMessageObject) {
  if (!message.flags || !message.internalDate) throw temporary();
  const receivedAt = new Date(message.internalDate).getTime();
  if (!Number.isFinite(receivedAt)) throw temporary();
  return { unread: !message.flags.has('\\Seen'), deleted: message.flags.has('\\Deleted'), receivedAt };
}

async function fetchBatch(client: ImapFlow, ids: number[], query: FetchQueryObject, signal?: AbortSignal) {
  checkActive(signal);
  if (!ids.length) return [];
  const fetched = await client.fetchAll(ids, query, { uid: true });
  checkActive(signal);
  const remaining = new Set(ids);
  for (const message of fetched) if (!remaining.delete(message.uid)) throw temporary();
  // An expunge between SEARCH and FETCH is reconciled by the next complete scan.
  if (remaining.size) throw temporary();
  return fetched;
}

const TRANSIENT_IMAP_CODES = new Set(['UNAVAILABLE', 'TRYAGAIN', 'INUSE', 'LIMIT', 'OVERQUOTA', 'SERVERBUG']);
const AUTH_IMAP_CODES = new Set(['AUTHENTICATIONFAILED', 'AUTHORIZATIONFAILED', 'EXPIRED', 'PRIVACYREQUIRED']);
const TRANSIENT_LOGIN_TEXT =
  /\b(try again later|temporarily unavailable|service unavailable|system busy|server busy|too many|rate[- ]?limit|throttl|frequency|over[- ]?quota)\b|频繁|繁忙|稍后|连接数/i;

function classifyImapError(error: unknown): MailProviderError {
  if (error instanceof MailProviderError) return error;
  if (error && typeof error === 'object') {
    const info = error as {
      authenticationFailed?: unknown;
      code?: unknown;
      serverResponseCode?: unknown;
      responseText?: unknown;
      response?: unknown;
    };
    const serverCode = typeof info.serverResponseCode === 'string' ? info.serverResponseCode.toUpperCase() : '';
    if (info.code === 'ETHROTTLE' || TRANSIENT_IMAP_CODES.has(serverCode)) return temporary();
    if (AUTH_IMAP_CODES.has(serverCode)) return authError();
    if (info.authenticationFailed) {
      const text = [info.responseText, info.response].filter((v): v is string => typeof v === 'string').join(' ');
      if (TRANSIENT_LOGIN_TEXT.test(text)) return temporary();
      return authError();
    }
  }
  return temporary();
}

export class ImapMail {
  constructor(private readonly createClient: (options: ImapFlowOptions) => ImapFlow) {}

  private async inbox<T>(
    credentials: ImapCredentials,
    signal: AbortSignal | undefined,
    action: (client: ImapFlow, validity: string) => Promise<T>,
  ) {
    checkActive(signal);
    const host = hosts[credentials.provider];
    const client = this.createClient({
      host,
      servername: host,
      port: 993,
      secure: true,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
      auth: { user: credentials.email, pass: credentials.authCode },
      clientInfo: { name: 'Stone House', version: '0.1.0', vendor: 'Stone House' },
      logger: false,
      logRaw: false,
      emitLogs: false,
      disableAutoIdle: true,
      disableBinary: true,
      connectionTimeout: 12_000,
      greetingTimeout: 12_000,
      socketTimeout: 20_000,
      maxLineLength: 2 * 1024 * 1024,
      maxLiteralSize: 2 * 1024 * 1024,
      maxResponseSize: 4 * 1024 * 1024,
    });
    // Socket errors can arrive outside the lifetime of a command. The aborted command rejects separately.
    const close = () => client.close();
    client.on('error', close);
    signal?.addEventListener('abort', close, { once: true });
    try {
      checkActive(signal);
      await client.connect();
      checkActive(signal);
      const mailbox = await client.mailboxOpen('INBOX', { readOnly: true });
      checkActive(signal);
      if (!mailbox.uidValidity || !mailbox.readOnly) throw temporary();
      return await action(client, String(mailbox.uidValidity));
    } catch (error) {
      checkActive(signal);
      throw classifyImapError(error);
    } finally {
      if (!signal?.aborted) await client.logout().catch(() => undefined);
      signal?.removeEventListener('abort', close);
      client.close();
      checkActive(signal);
    }
  }

  verify(credentials: ImapCredentials, signal?: AbortSignal) {
    return this.inbox(credentials, signal, async () => undefined);
  }

  async sync(
    credentials: ImapCredentials,
    cursor: string | null,
    sinceMs: number,
    signal?: AbortSignal,
  ): Promise<MailChanges> {
    return this.inbox(credentials, signal, async (client, validity) => {
      const previous = previousState(cursor, validity);
      // IMAP SINCE matches calendar days in the server's timezone. Enforce the exact instant below.
      const query = { since: new Date(sinceMs - 86_400_000), deleted: false };
      const search = async (unreadOnly: boolean) => {
        checkActive(signal);
        const result = await client.search(unreadOnly ? { ...query, seen: false } : query, { uid: true, strict: true });
        checkActive(signal);
        if (!Array.isArray(result)) throw temporary();
        return result;
      };
      const ids = await search(false);
      const unseen = previous && ids.length ? new Set(await search(true)) : new Set<number>();
      const states = new Map<number, UidState>();
      const changed: number[] = [];
      for (const id of ids) {
        const old = previous?.states.get(id);
        if (old && (old.receivedAt < sinceMs || (old.receivedAt >= previous!.cutoff && old.unread === unseen.has(id)))) {
          states.set(id, old);
        } else {
          changed.push(id);
        }
      }
      const messages: MailHeader[] = [];
      for (let start = 0; start < changed.length; start += 100) {
        const batch = changed.slice(start, start + 100);
        // INTERNALDATE is stable within this UIDVALIDITY epoch. Only fetch content-bearing headers
        // for UIDs which passed the exact millisecond cutoff.
        const metadata = await fetchBatch(client, batch, { uid: true, flags: true, internalDate: true }, signal);
        const eligible: number[] = [];
        for (const item of metadata) {
          const { unread, deleted, receivedAt } = flagsOf(item);
          if (deleted) continue;
          states.set(item.uid, { receivedAt, unread });
          if (receivedAt >= sinceMs) eligible.push(item.uid);
        }
        const fetched = await fetchBatch(client, eligible, { uid: true, headers: ['From', 'Subject'] }, signal);
        for (const message of fetched) {
          const { receivedAt, unread } = states.get(message.uid)!;
          if (!message.headers) throw temporary();
          const headers = libmime.decodeHeaders(message.headers.toString('utf8'), { skipPrototypeKeys: true });
          messages.push({
            externalId: validity + ':' + message.uid,
            ...sender(headers.from?.[0] ?? ''),
            subject: displayHeader(headers.subject?.[0]),
            preview: '',
            receivedAt,
            unread,
            attachments: [],
          });
        }
      }
      const removed: string[] = [];
      for (const [id, old] of previous?.states ?? []) {
        if (old.receivedAt >= previous!.cutoff && (states.get(id)?.receivedAt ?? -Infinity) < sinceMs)
          removed.push(validity + ':' + id);
      }
      const next = {
        validity,
        cutoff: sinceMs,
        states: [...states].map(([id, state]) => [id, state.receivedAt, state.unread]),
      };
      return { snapshot: !previous, cursor: JSON.stringify(next), messages, removed };
    });
  }

  async readBody(credentials: ImapCredentials, externalId: string, signal?: AbortSignal) {
    checkActive(signal);
    const match = /^([1-9]\d{0,9}):([1-9]\d{0,9})$/.exec(externalId);
    if (!match || !uid.safeParse(Number(match[2])).success) throw gone();
    return this.inbox(credentials, signal, async (client, validity) => {
      if (match[1] !== validity) throw gone();
      const id = match[2]!;
      checkActive(signal);
      const message = await client.fetchOne(id, { uid: true, flags: true, bodyStructure: true }, { uid: true });
      checkActive(signal);
      if (!message) throw gone();
      if (message.uid !== Number(id)) throw temporary();
      if (message.flags?.has('\\Deleted')) throw gone();
      if (!message.bodyStructure || !message.flags) throw temporary();
      let nodes = 0;
      const part = (node: MessageStructureObject, depth: number): DisplayPart => {
        if (++nodes > 1200 || depth > 32) throw temporary();
        const type = node.type.toLowerCase();
        const name = node.dispositionParameters?.filename || node.parameters?.name;
        if (name || node.disposition?.toLowerCase() === 'attachment') return { type, attachment: name ?? '' };
        if (type.startsWith('multipart/'))
          return { type, children: (node.childNodes ?? []).map((child) => part(child, depth + 1)) };
        return {
          type,
          text: async () => {
            const key = node.part ?? (depth === 0 ? '1' : '');
            if (!/^[1-9]\d*(\.[1-9]\d*)*$/.test(key)) throw temporary();
            // ImapFlow uses BODY.PEEK, decodes transfer encoding, and converts textual charsets to UTF-8.
            checkActive(signal);
            const { content } = await client.download(id, key, { uid: true, maxBytes: MAX_TEXT_BYTES + 1 });
            if (signal?.aborted) content?.destroy();
            checkActive(signal);
            if (!content) throw temporary();
            if (signal) addAbortSignal(signal, content);
            const chunks: Buffer[] = [];
            let length = 0;
            for await (const chunk of content) {
              checkActive(signal);
              const bytes = Buffer.from(chunk);
              length += bytes.length;
              if (length > MAX_TEXT_BYTES) throw new MailContentTooLargeError();
              chunks.push(bytes);
            }
            return Buffer.concat(chunks).toString('utf8');
          },
        };
      };
      return readableContent(part(message.bodyStructure, 0));
    });
  }
}

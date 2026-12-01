import { withFeishuAccount } from './accounts.js';
import type { AppContext } from '../../context.js';
import { FeishuApiError, isRawFeishuSenderId, type FeishuMessage, type FeishuChat, type FeishuPage } from '../../connectors/feishu/client.js';
import {
  CHAT_RETENTION,
  chatMeta,
  scheduleChatExpiry,
  startChatRetention,
  expireFeishuChat,
  ingestFeishuMessage,
  rememberChat,
} from './store.js';
import { getConnectionRow } from '../connections/repo.js';
import { chatAvatarFresh, decodeRasterBytes, upsertChatAvatar, type DecodedRaster } from '../bridge/chat-media-store.js';
import { AppError } from '../../platform/errors.js';

export { setupFeishuChatStore, rememberChat, ingestFeishuMessage, expireFeishuChat, feishuCoverage } from './store.js';
const SYNC_JOB = 'feishu.sync';
const MINUTE = 60_000;
const HOT = 10_000;
type ScopeKind =
  'list_sweep' | 'list_recent' | 'p2p' | 'group' | 'p2p_recent' | 'group_recent' | 'p2p_retry' | 'group_retry' | 'chat' | 'thread' | 'audit';
interface Scope {
  connection_id: string;
  kind: ScopeKind;
  external_id: string;
  conversation_id: string | null;
  page_token: string | null;
  cursor_at: number | null;
  window_start: number | null;
  window_end: number | null;
  failures: number;
  window_truncated: number;
  last_success: number | null;
}
interface Activity {
  initial_before: number;
  last_queued: number;
  focused_id: string | null;
  backoff_until: number;
  epoch: number | null;
}
interface Account {
  epoch: number;
  openId: string;
  directRead: boolean;
  groupRead: boolean;
}

function enqueue(ctx: AppContext, ownerId: string, id: string, focus: string | null, visible: boolean) {
  if (!ctx.db.chatStorageReady || !ctx.feishu) return false;
  const { db } = ctx;
  const c = getConnectionRow(ctx, ownerId, id);
  if (c.adapter !== 'feishu-user' || c.is_demo || c.status !== 'ok' || !c.can_read) return false;
  const now = ctx.clock.now();
  return db.tx(() => {
    const a = db.chatTable('feishu_activity');
    db.run(`INSERT OR IGNORE INTO ${a}(connection_id,initial_before) VALUES(?,?)`, [id, now]);
    const state = db.get<Activity>(`SELECT * FROM ${a} WHERE connection_id=?`, [id])!;
    if (visible && focus) db.run(`UPDATE ${a} SET focused_id=? WHERE connection_id=?`, [focus, id]);
    if (state.backoff_until > now || state.last_queued > now - (visible ? HOT : MINUTE)) return false;
    const job = ctx.jobs.enqueue(
      SYNC_JOB,
      { connectionId: id },
      { ownerId, dedupeKey: 'feishu.sync:' + id, serialKey: 'feishu.sync:' + id, maxAttempts: 2 },
    );
    if (!job) return false;
    db.run(`UPDATE ${a} SET last_queued=?,focused_id=? WHERE connection_id=?`, [now, visible ? focus : null, id]);
    return true;
  });
}

export function syncFeishuConnection(ctx: AppContext, ownerId: string, connectionId: string) {
  return enqueue(ctx, ownerId, connectionId, null, true);
}

export function chatActivity(ctx: AppContext, ownerId: string, conversationId?: string) {
  if (!ctx.db.chatStorageReady || !ctx.feishu) return false;
  const ids = ctx.db.all<{ id: string }>(`SELECT id FROM connections WHERE owner_id=? AND adapter='feishu-user' AND is_demo=0`, [ownerId]);
  let focus: string | null = null;
  if (conversationId) {
    const c = ctx.db.get<{ connection_id: string }>('SELECT connection_id FROM conversations WHERE id=? AND owner_id=?', [
      conversationId,
      ownerId,
    ]);
    if (!c) throw new AppError(404, 'NOT_FOUND', '会话不存在或无权访问');
    focus = c.connection_id;
  }
  let queued = false;
  for (const c of ids) {
    if (enqueue(ctx, ownerId, c.id, c.id === focus ? conversationId! : null, true)) queued = true;
  }
  return queued;
}

function ensureEpoch(ctx: AppContext, scope: Scope, epoch: number) {
  const row = ctx.db.get<{ feishu_auth_epoch: number; status: string; can_read: number }>(
    'SELECT feishu_auth_epoch,status,can_read FROM connections WHERE id=?',
    [scope.connection_id],
  );
  if (row?.feishu_auth_epoch !== epoch || row.status !== 'ok' || !row.can_read) throw new AppError(409, 'FEISHU_AUTH_CHANGED', '飞书授权已变更');
}

function errorState(err: unknown) {
  if (err instanceof AppError && err.code === 'FEISHU_SCOPE_MISMATCH') return { code: 'PERMISSION_DENIED', retryAfterMs: 0 };
  const e = err instanceof FeishuApiError ? err : null;
  const kinds: Record<string, string> = {
    permission: 'PERMISSION_DENIED',
    rate_limit: 'RATE_LIMITED',
    invalid_cursor: 'INVALID_CURSOR',
    auth: 'AUTH_EXPIRED',
    unavailable: 'UNAVAILABLE',
    invalid_response: 'INVALID_RESPONSE',
    rejected: 'PLATFORM_REJECTED',
  };
  return { code: e ? (kinds[e.kind] ?? 'UNAVAILABLE') : 'UNAVAILABLE', retryAfterMs: e?.retryAfterMs ?? 0 };
}

type ChatType = 'p2p' | 'group';
const MAX_RETRY_IDS = 240;
const RETRY_PAGE_SIZE = 20;

async function hydrate(ctx: AppContext, connection: string, kind: ChatType, token: string, self: string, ids: string[]) {
  let messages: FeishuMessage[] = [];
  if (ids.length) {
    try {
      messages = await ctx.feishu.getMessages(token, ids);
    } catch (error) {
      // A single hidden ID can reject the whole batch. Retry unresolved IDs individually
      // after the first retry page, preserving authorization and provider-wide backoff.
      if (!(error instanceof FeishuApiError) || error.kind !== 'permission') throw error;
    }
  }
  const found = new Set(messages.map((m) => m.id));
  const missing = ids.filter((id) => !found.has(id));
  const chats: FeishuChat[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    if (seen.has(m.chatId)) continue;
    seen.add(m.chatId);
    const chatKind = kind === 'p2p' ? 'direct' : 'group';
    const known = ctx.db.get<{ chat_type: string }>('SELECT chat_type FROM conversations WHERE connection_id=? AND external_id=?', [
      connection,
      m.chatId,
    ]);
    if (known) {
      if (known.chat_type !== chatKind) throw new FeishuApiError('invalid_response');
      continue;
    }
    const name = chatKind === 'direct' && m.senderId !== self ? m.senderName : '';
    chats.push({ id: m.chatId, kind: chatKind, title: name || (chatKind === 'direct' ? '飞书单聊 ' : '飞书群聊 ') + m.chatId.slice(-8) });
  }
  return { messages, chats, missing };
}

/** The page cursor moves forward in the same transaction as this separate, bounded retry queue. */
function recordMissing(ctx: AppContext, scope: Scope, missing: string[], now: number, windowEnd: number, incompleteWindow = false) {
  const { db } = ctx,
    gaps = db.chatTable('feishu_message_gaps'),
    scopes = db.chatTable('feishu_scopes');
  const kind = scope.kind.startsWith('p2p') ? 'p2p' : 'group';
  const retryKind = kind + '_retry';
  const count = db.get<{ n: number }>(`SELECT count(*) n FROM ${gaps} WHERE connection_id=? AND kind=?`, [scope.connection_id, kind])!.n;
  const space = Math.max(0, MAX_RETRY_IDS - count);
  const expires = windowEnd + CHAT_RETENTION;
  for (const id of missing.slice(0, space)) {
    db.run(`INSERT OR IGNORE INTO ${gaps}(connection_id,kind,external_id,next_due,expires_at) VALUES(?,?,?,?,?)`, [
      scope.connection_id,
      kind,
      id,
      now + MINUTE,
      expires,
    ]);
  }
  scheduleChatExpiry(ctx, windowEnd);
  if (missing.length > space || incompleteWindow) {
    db.run(
      `INSERT INTO ${db.chatTable('feishu_gap_overflow')} VALUES(?,?,?) ON CONFLICT(connection_id,kind) DO UPDATE SET expires_at=max(expires_at,excluded.expires_at)`,
      [scope.connection_id, kind, expires],
    );
  }
  db.run(
    `INSERT INTO ${scopes}(connection_id,kind,external_id,error,next_due) VALUES(?,?,'','PARTIAL_RESULTS',?)
    ON CONFLICT(connection_id,kind,external_id) DO UPDATE SET error='PARTIAL_RESULTS',next_due=min(next_due,excluded.next_due)`,
    [scope.connection_id, retryKind, now + MINUTE],
  );
}

function finishGapRetry(ctx: AppContext, scope: Scope, ids: string[], missing: string[], now: number) {
  const { db } = ctx,
    key = [scope.connection_id, scope.kind.startsWith('p2p') ? 'p2p' : 'group'];
  const gaps = db.chatTable('feishu_message_gaps'),
    overflow = db.chatTable('feishu_gap_overflow');
  const absent = new Set(missing);
  for (const id of ids) {
    if (absent.has(id))
      db.run(
        `UPDATE ${gaps} SET attempts=attempts+1,next_due=MIN(expires_at,? + (60000 << MIN(attempts+1,8))) WHERE connection_id=? AND kind=? AND external_id=?`,
        [now, ...key, id],
      );
    else db.run(`DELETE FROM ${gaps} WHERE connection_id=? AND kind=? AND external_id=?`, [...key, id]);
  }
  db.run(`DELETE FROM ${gaps} WHERE connection_id=? AND kind=? AND expires_at<=?`, [...key, now]);
  db.run(`DELETE FROM ${overflow} WHERE connection_id=? AND kind=? AND expires_at<=?`, [...key, now]);
  const next = db.get<{ due: number | null }>(
    `SELECT MIN(at) due FROM (
    SELECT MIN(next_due) at FROM ${gaps} WHERE connection_id=? AND kind=? UNION ALL SELECT expires_at FROM ${overflow} WHERE connection_id=? AND kind=?)`,
    [...key, ...key],
  )?.due;
  db.run(
    `UPDATE ${db.chatTable('feishu_scopes')} SET error=?,last_attempt=?,last_success=CASE WHEN ? THEN ? ELSE last_success END,next_due=?,failures=0
    WHERE connection_id=? AND kind=? AND external_id=''`,
    [next == null ? null : 'PARTIAL_RESULTS', now, next == null, now, next ?? Number.MAX_SAFE_INTEGER, scope.connection_id, scope.kind],
  );
}

async function readPage(ctx: AppContext, owner: string, scope: Scope, token: string, account: Account, start: number, end: number) {
  const client = ctx.feishu!;
  const pageToken = scope.page_token ?? undefined;
  let messages: FeishuMessage[] = [];
  let chats: FeishuChat[] = [];
  let next: string | null = null;
  let partial = false;
  let providerRead = true;
  let missing: string[] = [];
  let retryIds: string[] = [];
  if (scope.kind === 'list_sweep' || scope.kind === 'list_recent') {
    const types: ChatType[] = [];
    if (account.directRead) types.push('p2p');
    if (account.groupRead) types.push('group');
    const sweep = scope.kind === 'list_sweep';
    const page = await client.listChats(token, sweep ? pageToken : undefined, types, sweep ? 'ByCreateTimeAsc' : 'ByActiveTimeDesc');
    let detailBudget = sweep ? 6 : 8;
    for (const item of page.items) {
      let chat = item;
      if (chat.kind === 'unknown') {
        const known = ctx.db.get<{ chat_type: 'direct' | 'group' }>(
          `SELECT c.chat_type FROM conversations c
          JOIN ${ctx.db.chatTable('feishu_chat_meta')} x ON x.conversation_id=c.id WHERE c.connection_id=? AND c.external_id=? AND x.audience_confirmed=1`,
          [scope.connection_id, chat.id],
        );
        if (known) chat = { ...chat, kind: known.chat_type };
      }
      if (chat.kind === 'unknown' && detailBudget > 0) {
        detailBudget--;
        try {
          chat = await client.getChat(token, item.id);
        } catch (error) {
          if (!(error instanceof FeishuApiError) || error.kind !== 'permission') throw error;
        }
      }
      if (chat.kind === 'unknown') partial = true;
      if ((chat.kind === 'direct' && account.directRead) || (chat.kind === 'group' && account.groupRead)) chats.push(chat);
    }
    next = sweep ? page.nextPageToken : null;
  } else if (scope.kind === 'p2p' || scope.kind === 'group' || scope.kind === 'p2p_recent' || scope.kind === 'group_recent') {
    const chatType = scope.kind.startsWith('p2p') ? 'p2p' : 'group';
    const page = await client.searchMessages(token, { startMs: start, endMs: end, chatType, pageToken });
    const ids = [...new Set(page.items)].filter(
      (id) =>
        !ctx.db.get(`SELECT 1 FROM ${ctx.db.chatTable('feishu_message_gaps')} WHERE connection_id=? AND kind=? AND external_id=?`, [
          scope.connection_id,
          chatType,
          id,
        ]),
    );
    ({ messages, chats, missing } = await hydrate(ctx, scope.connection_id, chatType, token, account.openId, ids));
    next = page.nextPageToken;
    partial = Boolean(page.partial);
  } else if (scope.kind === 'p2p_retry' || scope.kind === 'group_retry') {
    const kind = scope.kind === 'p2p_retry' ? 'p2p' : 'group';
    const now = ctx.clock.now();
    const due = ctx.db.all<{ external_id: string; attempts: number }>(
      `SELECT external_id,attempts FROM ${ctx.db.chatTable('feishu_message_gaps')}
      WHERE connection_id=? AND kind=? AND next_due<=? AND expires_at>? ORDER BY next_due,external_id LIMIT ?`,
      [scope.connection_id, kind, now, now, RETRY_PAGE_SIZE],
    );
    retryIds = (due[0]?.attempts ? due.slice(0, 1) : due).map((row) => row.external_id);
    ({ messages, chats, missing } = await hydrate(ctx, scope.connection_id, kind, token, account.openId, retryIds));
    providerRead = retryIds.length > 0;
  } else if (scope.kind === 'audit') {
    // Rotate over the full retained period. Creation-time filters alone miss edits and recalls.
    const rows = ctx.db.all<{ external_id: string; id: string }>(
      `SELECT m.external_id,m.id FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE m.owner_id=? AND m.connection_id=? AND m.external_id IS NOT NULL AND m.sent_at>? AND m.id>?
      AND ((c.chat_type='direct' AND ?) OR (c.chat_type='group' AND ?)) ORDER BY m.id LIMIT 30`,
      [owner, scope.connection_id, start, pageToken ?? '', account.directRead, account.groupRead],
    );
    providerRead = rows.length > 0;
    if (rows.length)
      messages = await client.getMessages(
        token,
        rows.map((m) => m.external_id),
      );
    partial = rows.some((r) => !messages.some((m) => m.id === r.external_id));
    next = rows.length === 30 ? rows.at(-1)!.id : null;
  } else {
    const page: FeishuPage<FeishuMessage> = await client.history(token, {
      containerId: scope.external_id,
      containerType: scope.kind,
      startMs: start,
      endMs: end,
      pageToken,
    });
    messages = page.items;
    const expectedChat = scope.kind === 'thread' && scope.conversation_id ? chatMeta(ctx, scope.conversation_id)?.chat_id : scope.external_id;
    if (messages.some((m) => m.chatId !== expectedChat || (scope.kind === 'thread' && m.threadId !== scope.external_id)))
      throw new FeishuApiError('invalid_response');
    next = page.nextPageToken;
    // Feishu thread history is newest-first and ignores date bounds.
    if (scope.kind === 'thread' && messages.some((m) => m.createdAt <= start)) next = null;
    messages = messages.filter((m) => m.createdAt >= start && m.createdAt <= end);
    const needNames = messages
      .filter((m) => !m.deleted && m.senderId !== account.openId && isRawFeishuSenderId(m.senderName))
      .map((m) => m.id);
    if (needNames.length) {
      try {
        const enriched = await client.getMessages(token, needNames);
        const byId = new Map(enriched.map((item) => [item.id, item]));
        messages = messages.map((m) => {
          const hit = byId.get(m.id);
          return hit && !isRawFeishuSenderId(hit.senderName) ? { ...m, senderName: hit.senderName } : m;
        });
      } catch (err) {
        if (err instanceof FeishuApiError && (err.kind === 'auth' || err.kind === 'rate_limit')) throw err;
        // Best-effort sender name enrichment; never block history ingestion on partial mget rejections.
      }
    }
    if (scope.kind === 'chat' && scope.last_success === null && scope.conversation_id && !pageToken) {
      try {
        const chat = await client.getChat(token, scope.external_id);
        if ((chat.kind === 'direct' && !account.directRead) || (chat.kind === 'group' && !account.groupRead))
          throw new AppError(403, 'FEISHU_SCOPE_MISMATCH', '会话类型不在授权范围');
        if (chat.title && chat.kind !== 'unknown') chats.push(chat);
      } catch (err) {
        // Lack of chat-profile access leaves previously discovered conversation titles usable.
        if ((err as { kind?: string }).kind !== 'permission') throw err;
      }
    }
  }
  if (pageToken && pageToken === next) throw new FeishuApiError('invalid_cursor');
  return { messages, chats, next, partial, providerRead, missing, retryIds };
}

async function processScope(ctx: AppContext, owner: string, scope: Scope, initialBefore: number, expectedEpoch: number) {
  const { db } = ctx;
  const tab = db.chatTable('feishu_scopes');
  const key = [scope.connection_id, scope.kind, scope.external_id];
  const where = 'connection_id=? AND kind=? AND external_id=?';
  const now = ctx.clock.now();
  const cutoff = now - CHAT_RETENTION;
  // Freeze the query bounds together with the provider page token, including across restarts.
  const cold = scope.kind === 'group' || scope.kind === 'p2p';
  const searchRecent = scope.kind === 'p2p_recent' || scope.kind === 'group_recent';
  const initialCursor = scope.kind.endsWith('_recent') ? initialBefore : cutoff;
  const cursor = scope.cursor_at ?? initialCursor;
  const overlap = cold ? 0 : searchRecent ? 10 * MINUTE : 2 * MINUTE;
  const nextStart = scope.kind === 'audit' ? cutoff : cursor - overlap;
  const start = scope.window_start ?? Math.max(cutoff, nextStart);
  const end = scope.window_end ?? (cold ? initialBefore : now);
  try {
    const result = await withFeishuAccount(ctx, owner, scope.connection_id, async (token, account) => {
      if (account.epoch !== expectedEpoch) throw new AppError(409, 'FEISHU_AUTH_CHANGED', '飞书授权已变更');
      const result = await readPage(ctx, owner, scope, token, account, start, end);
      const avatars: Array<{ chatId: string; decoded: DecodedRaster }> = [];
      for (const c of result.chats) {
        if (!c.avatarUrl || avatars.length >= 3) continue;
        if (chatAvatarFresh(ctx, scope.connection_id, 'feishu:chat:' + c.id, now)) continue;
        try {
          const raw = await ctx.feishu!.downloadAvatar(c.avatarUrl);
          if (raw) avatars.push({ chatId: c.id, decoded: await decodeRasterBytes(raw, 'avatar') });
        } catch {
          // Best-effort avatar cache; never block message synchronization.
        }
      }
      return { ...result, avatars, self: account.openId };
    });
    db.tx(() => {
      ensureEpoch(ctx, scope, expectedEpoch);
      const listScope = scope.kind === 'list_sweep' || scope.kind === 'list_recent';
      const modeProven = listScope || scope.kind === 'chat';
      for (const c of result.chats) rememberChat(ctx, owner, scope.connection_id, c, undefined, undefined, modeProven);
      for (const item of result.avatars) {
        upsertChatAvatar(ctx, scope.connection_id, 'feishu:chat:' + item.chatId, item.decoded, now);
      }
      // A type-filtered search result can be displayed immediately. Confirm its source
      // through history before enabling a send to this newly discovered audience.
      if (scope.kind === 'chat')
        db.run(
          `UPDATE ${db.chatTable('feishu_chat_meta')} SET audience_confirmed=1
        WHERE chat_id=? AND conversation_id IN(SELECT id FROM conversations WHERE connection_id=?)`,
          [scope.external_id, scope.connection_id],
        );
      for (const m of result.messages) ingestFeishuMessage(ctx, owner, scope.connection_id, result.self, m, initialBefore);
      if (scope.kind.endsWith('_retry')) {
        finishGapRetry(ctx, scope, result.retryIds, result.missing, now);
        return;
      }
      if (result.missing.length) recordMissing(ctx, scope, result.missing, now, end);
      const truncated = result.partial || scope.window_truncated === 1;
      if (truncated && result.next && scope.kind !== 'audit') {
        db.run(
          `UPDATE ${tab} SET window_truncated=1,page_token=?,window_start=?,window_end=?,last_attempt=?,error='PARTIAL_RESULTS',next_due=? WHERE ${where}`,
          [result.next, start, end, now, now + HOT, ...key],
        );
        return;
      }
      if (truncated && !listScope && scope.kind !== 'audit' && end - start <= 1000) {
        // The API rounds to whole seconds. Cannot split this provider-limited range further.
        recordMissing(ctx, scope, [], now, end, true);
      } else if (truncated && !listScope) {
        // A truncated search window can be retried in smaller time slices; cursors belong to
        // a single unchanged query. Audit omissions are inconclusive, never proof of deletion.
        const narrowed = scope.kind === 'audit' ? end : Math.max(start + 1, Math.floor((start + end) / 2));
        db.run(
          `UPDATE ${tab} SET window_truncated=0,page_token=?,window_start=?,window_end=?,last_attempt=?,error='PARTIAL_RESULTS',failures=failures+1,next_due=? WHERE ${where}`,
          [scope.kind === 'audit' ? result.next : null, start, narrowed, now, now + MINUTE, ...key],
        );
        return;
      }
      let nextDue = now + HOT;
      if (!result.next) {
        if (cold && end >= initialBefore) nextDue = Number.MAX_SAFE_INTEGER;
        if (scope.kind === 'list_sweep') nextDue = now + 5 * MINUTE;
        if (scope.kind === 'audit') nextDue = now + MINUTE;
      }
      const incompleteList = listScope && truncated;
      const continueSlice = scope.window_start !== null && end < now && scope.kind !== 'audit' && !listScope;
      db.run(
        `UPDATE ${tab} SET window_truncated=0,page_token=?,window_start=?,window_end=?,cursor_at=?,next_due=?,last_attempt=?,last_success=?,failures=0,error=? WHERE ${where}`,
        [
          result.next,
          result.next ? start : continueSlice ? end : null,
          result.next ? end : null,
          result.next ? scope.cursor_at : end,
          nextDue,
          now,
          result.next || incompleteList ? scope.last_success : now,
          incompleteList ? 'PARTIAL_RESULTS' : null,
          ...key,
        ],
      );
      if (result.providerRead) db.run('UPDATE connections SET last_success_at=? WHERE id=?', [now, scope.connection_id]);
    });
  } catch (err) {
    // A revoked/re-authorized account must never accept or publish results from its former grant.
    const current = db.get<{ feishu_auth_epoch: number; status: string }>('SELECT feishu_auth_epoch,status FROM connections WHERE id=?', [
      scope.connection_id,
    ]);
    if (!current || current.status !== 'ok' || current.feishu_auth_epoch !== expectedEpoch) return false;
    const { code, retryAfterMs } = errorState(err);
    const due = now + Math.max(retryAfterMs, Math.min(30 * MINUTE, MINUTE * 2 ** Math.min(scope.failures, 5)));
    db.tx(() => {
      db.run(
        `UPDATE ${tab} SET last_attempt=?,next_due=?,failures=failures+1,error=?,
        page_token=CASE WHEN ?='INVALID_CURSOR' THEN NULL ELSE page_token END WHERE ${where}`,
        [now, due, code, code, ...key],
      );
      if (code==='PERMISSION_DENIED' && scope.conversation_id)
        db.run(`INSERT INTO housebot_read_generations VALUES(?,'chat-scope',?,1)
          ON CONFLICT(owner_id,kind,source_id) DO UPDATE SET generation=generation+1`,[owner,scope.conversation_id]);
      if (code === 'RATE_LIMITED') {
        const appWide = err instanceof FeishuApiError && err.providerCode === 99991400;
        const applyTo = appWide ? '' : ' WHERE connection_id=?';
        db.run(
          `UPDATE ${db.chatTable('feishu_activity')} SET backoff_until=MAX(backoff_until,?)${applyTo}`,
          appWide ? [due] : [due, scope.connection_id],
        );
      }
      ctx.events.record(owner, 'connection.updated', 'connection', scope.connection_id, { reason: 'feishu_scope_failed' });
    });
    return code !== 'RATE_LIMITED';
  }
  return true;
}

export async function runFeishuSync(ctx: AppContext, owner: string, id: string) {
  expireFeishuChat(ctx);
  if (!ctx.db.chatStorageReady || !ctx.feishu) return;
  const { db } = ctx;
  const c = db.get<{ status: string; can_read: number; config: string; feishu_auth_epoch: number }>(
    "SELECT status,can_read,config,feishu_auth_epoch FROM connections WHERE id=? AND owner_id=? AND adapter='feishu-user' AND is_demo=0",
    [id, owner],
  );
  if (c?.status !== 'ok' || !c.can_read) return;
  const cfg = JSON.parse(c.config) as { directRead?: boolean; groupRead?: boolean; scopes?: string[] };
  const now = ctx.clock.now();
  const a = db.chatTable('feishu_activity');
  const s = db.chatTable('feishu_scopes');
  const state = db.get<Activity>(`SELECT * FROM ${a} WHERE connection_id=?`, [id]);
  if (!state || state.backoff_until > now) return;
  db.tx(() => {
    if (state.epoch !== c.feishu_auth_epoch) {
      db.run(
        `UPDATE ${s} SET window_truncated=0,page_token=NULL,window_start=NULL,window_end=NULL,next_due=0,failures=0,error=NULL WHERE connection_id=?`,
        [id],
      );
      db.run(`UPDATE ${a} SET epoch=? WHERE connection_id=?`, [c.feishu_auth_epoch, id]);
    }
    for (const kind of ['list_sweep', 'list_recent', 'p2p', 'group', 'p2p_recent', 'group_recent', 'audit']) {
      if (kind === 'list_recent' && !cfg.scopes?.includes('im:chat:read')) continue;
      if ((kind.startsWith('p2p') && !cfg.directRead) || (kind.startsWith('group') && !cfg.groupRead)) continue;
      db.run(`INSERT OR IGNORE INTO ${s}(connection_id,kind,external_id) VALUES(?,?,'')`, [id, kind]);
    }
  });
  // Keep a lane for recent direct/group messages while older pages, profile/recall audits and
  // lower-activity chats catch up. An open conversation wins at most one of the three other slots.
  const recent = db.all<Scope>(
    `SELECT * FROM ${s} WHERE connection_id=? AND next_due<=? AND
    ((kind='p2p_recent' AND ?) OR (kind='group_recent' AND ?) OR (kind='list_recent' AND ?)) ORDER BY last_attempt,kind`,
    [id, now, cfg.directRead, cfg.groupRead, cfg.scopes?.includes('im:chat:read')],
  );
  const rest = db.all<Scope>(
    `SELECT s.* FROM ${s} s LEFT JOIN conversations c ON c.id=s.conversation_id
    WHERE s.connection_id=? AND s.next_due<=? AND (
      (s.kind IN('p2p','p2p_retry') AND ?) OR (s.kind IN('group','group_retry') AND ?) OR s.kind='list_sweep' OR s.kind='audit' OR
      (c.chat_type='group' AND ?) OR (c.chat_type='direct' AND ?))
    ORDER BY CASE WHEN s.conversation_id=? THEN 0 WHEN s.kind='list_sweep' AND s.page_token IS NOT NULL THEN 1 ELSE 2 END,s.last_attempt,CASE s.kind WHEN 'p2p' THEN 0 WHEN 'group' THEN 1 WHEN 'list_sweep' THEN 2 ELSE 3 END,s.external_id LIMIT 3`,
    [id, now, cfg.directRead, cfg.groupRead, cfg.groupRead, cfg.directRead, state.focused_id],
  );
  const scopes = [...recent, ...rest];
  for (const scope of scopes) if (!(await processScope(ctx, owner, scope, state.initial_before, c.feishu_auth_epoch))) break;
  if (scopes.length) ctx.events.record(owner, 'connection.updated', 'connection', id, { reason: 'feishu_sync' });
}

export function registerFeishuSyncJobs(ctx: AppContext) {
  ctx.jobs.register<{ connectionId: string }>(
    SYNC_JOB,
    async (job) => {
      if (job.ownerId) await runFeishuSync(ctx, job.ownerId, job.payload.connectionId);
    },
    { concurrency: 1 },
  );
}

export function startFeishuSync(ctx: AppContext): () => void {
  if (!ctx.db.chatStorageReady) return () => {};
  const stopExpiry = startChatRetention(ctx);
  const tick = () => {
    expireFeishuChat(ctx);
    if (!ctx.feishu) return;
    for (const c of ctx.db.all<{ id: string; owner_id: string }>(
      "SELECT id,owner_id FROM connections WHERE adapter='feishu-user' AND status='ok' AND can_read=1 AND is_demo=0",
    ))
      enqueue(ctx, c.owner_id, c.id, null, false);
  };
  tick();
  const timer = setInterval(() => {
    try {
      tick();
    } catch {
      ctx.log.warn('feishu scheduler unavailable');
    }
  }, MINUTE);
  timer.unref();
  return () => {
    clearInterval(timer);
    stopExpiry();
  };
}

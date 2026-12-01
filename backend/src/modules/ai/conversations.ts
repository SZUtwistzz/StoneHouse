import type { z } from 'zod';
import type { AppContext } from '../../context.js';
import type { Migration } from '../../platform/db/db.js';
import { sha256 } from '../../platform/crypto.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { RateLimiter } from '../../platform/ratelimit.js';
import { toBjIso } from '../../platform/time.js';
import { canComparePrivateCommunications } from '../personal-agent/pi-guard.js';
import { protectedAssistantText } from './assistant-privacy.js';
import { checkHardBlockedIntent } from './tools.js';
import { resolveRecordContext, readableSources, unchangedSources, storedSources, type ContextSource } from './record-context.js';
import { conversationFocus } from './assignment-commands.js';
import {
  AssistantTurnInputSchema,
  unavailableRecordTurn,
  refreshAssistantResponse,
  runAssistantTurn,
  type AssistantTurnResponse,
} from './assistant.js';

export const assistantConversationMigration: Migration = {
  id: 'housebot_conversations_v1',
  sql: `CREATE TABLE assistant_conversations (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
    title TEXT NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(owner_id,id)
  );
  CREATE INDEX assistant_conversation_list ON assistant_conversations(owner_id,updated_at DESC);
  CREATE TABLE assistant_conversation_turns (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('user','assistant')), text TEXT NOT NULL, response_json TEXT,
    ordinary INTEGER NOT NULL CHECK(ordinary IN (0,1)), request_key TEXT, request_digest TEXT,
    FOREIGN KEY(owner_id,conversation_id) REFERENCES assistant_conversations(owner_id,id) ON DELETE CASCADE,
    UNIQUE(owner_id,request_key)
  );
  CREATE INDEX assistant_conversation_timeline ON assistant_conversation_turns(owner_id,conversation_id);`,
};

type Input = z.infer<typeof AssistantTurnInputSchema>;
type History = Input['history'];
type Row = { id: string; title: string; updated_at: number };
type Provenance = { context_sources: string | null };
type Turn = History[number] & Provenance & { id: string; response_json: string | null };
const undisclosed = '这条消息含有受保护的信息。';
const genericTitle = 'HouseBot 对话';

function header(ctx: AppContext, ownerId: string, id: string) {
  const row = ctx.db.get<Row>('SELECT id,title,updated_at FROM assistant_conversations WHERE owner_id=? AND id=?', [ownerId, id]);
  if (!row) throw Errors.notFound('对话');
  return row;
}

function summary(ctx: AppContext, ownerId: string, row: Row) {
  const first = ctx.db.get<Provenance>('SELECT context_sources FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=? ORDER BY rowid LIMIT 1', [ownerId, row.id]);
  return {
    id: row.id,
    title: !readableSources(ctx, ownerId, storedSources(first?.context_sources)) || protectedAssistantText(ctx, ownerId, row.title) ? genericTitle : row.title,
    updatedAt: toBjIso(row.updated_at),
  };
}

export function listAssistantConversations(ctx: AppContext, ownerId: string) {
  const rows = ctx.db.all<Row>(
    'SELECT id,title,updated_at FROM assistant_conversations WHERE owner_id=? ORDER BY updated_at DESC,rowid DESC',
    [ownerId],
  );
  return { items: rows.map(row => summary(ctx, ownerId, row)) };
}

export function getAssistantConversation(ctx: AppContext, ownerId: string, id: string) {
  const row = header(ctx, ownerId, id);
  const turns = ctx.db.all<Turn>(
    'SELECT id,role,text,response_json,context_sources FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=? ORDER BY rowid',
    [ownerId, id],
  );
  return {
    ...summary(ctx, ownerId, row),
    turns: turns.map(turn => {
      if (!readableSources(ctx, ownerId, storedSources(turn.context_sources))) {
        return { id: turn.id, role: turn.role, text: undisclosed };
      }
      if (turn.response_json) {
        const response = refreshAssistantResponse(ctx, ownerId, JSON.parse(turn.response_json));
        return { id: turn.id, role: turn.role, text: response.reply, response };
      }
      return { id: turn.id, role: turn.role, text: protectedAssistantText(ctx, ownerId, turn.text) ? undisclosed : turn.text };
    }),
  };
}

export function deleteAssistantConversation(ctx: AppContext, ownerId: string, id: string) {
  return ctx.db.tx(() => {
    header(ctx, ownerId, id);
    // Retire HTTP receipts too. Replaying a deleted first turn must not restore its text or delegate twice.
    const retired = JSON.stringify({ error: {
      code: 'CONVERSATION_DELETED', message: '这段对话已删除。', retryable: false,
      nextAction: { kind: 'none' }, requestId: id,
    } });
    ctx.db.run(`UPDATE idempotency_keys SET status_code=410,response_body=?,completed_at=?
      WHERE owner_id=? AND route='/v1/ai/assistant/turn' AND key IN
      (SELECT request_key FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=?)`,
    [retired, Date.now(), ownerId, ownerId, id]);
    ctx.db.run('DELETE FROM assistant_conversations WHERE owner_id=? AND id=?', [ownerId, id]);
    ctx.events.record(ownerId, 'assistant.conversation.deleted', 'assistant_conversation', id);
    return { ok: true as const };
  });
}

function safeHistory(ctx: AppContext, ownerId: string, turns: History): History {
  if (!canComparePrivateCommunications(ctx, ownerId)) return [];
  const safe = (turn: History[number]) => turn.text !== undisclosed && !checkHardBlockedIntent(turn.text)
    && !protectedAssistantText(ctx, ownerId, turn.text);
  const result: History = [];
  for (let i = 0; i < turns.length; i++) {
    const first = turns[i]!;
    const next = turns[i + 1];
    const pair = first.role === 'user' && next?.role === 'assistant' ? [first, turns[++i]!] : [first];
    if (pair.every(safe)) result.push(...pair.map(t => ({ role: t.role, text: t.text.slice(0, 1200) })));
  }
  return result;
}

const words = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const filler = new Set('之前 以前 上次 刚才 上回 先前 对话 聊天 提过 提到 聊过 问过 聊的 讨论 说过 谈过 那个 那个问题 那些 这个 我们 记得 还记得 关于 有关 相关 参考 继续 什么 帮我 请问 问题 怎么 如何 一个 一份 再次 帮忙 有没有 昨天 今天 然后 可以 还有 知道 想想 说说 说的 事情'.split(' '));
function topicWords(text: string) {
  return [...new Set(Array.from(words.segment(text.toLowerCase()), item => item.segment)
    .filter(word => /^[\p{L}\p{N}][\p{L}\p{N}-]+$/u.test(word) && !filler.has(word)))].slice(0, 10);
}

// The current owner's own words constrain lookup. A model or quoted historical instruction cannot
// select an unrelated conversation by id or ask for the whole archive.
function relatedExchanges(ctx: AppContext, ownerId: string, current: string, message: string, query: string, sources: Set<string>, allowSources: (row: Provenance) => boolean): History {
  if (!canComparePrivateCommunications(ctx, ownerId)) return [];
  const terms = topicWords(query).filter(term => message.toLowerCase().includes(term));
  if (!terms.length) return [];
  const score = terms.map(() => '(instr(lower(t.text),?)>0)').join('+');
  const hits = ctx.db.all<{ seq: number; conversation_id: string; role: 'user' | 'assistant' }>(
    `SELECT t.rowid AS seq,t.conversation_id,t.role,(${score}) AS relevance
      FROM assistant_conversation_turns t WHERE t.owner_id=? AND t.conversation_id<>? AND t.ordinary=1 AND relevance>0
      ORDER BY relevance DESC,(t.role='user') DESC,t.rowid DESC LIMIT 4`, [...terms, ownerId, current],
  );
  const result: History = [];
  const seen = new Set<number>();
  for (const hit of hits) {
    const pair = ctx.db.all<History[number] & Provenance & { seq: number }>(
      `SELECT rowid AS seq,role,text,context_sources FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=?
        AND ordinary=1 AND rowid BETWEEN ? AND ? ORDER BY rowid`,
      [ownerId, hit.conversation_id, hit.seq - Number(hit.role === 'assistant'), hit.seq + Number(hit.role === 'user')],
    );
    // Recheck the whole exchange after changes to real sources and authorizations.
    if (pair.some(turn => !allowSources(turn) || protectedAssistantText(ctx, ownerId, turn.text) || checkHardBlockedIntent(turn.text))) continue;
    for (const turn of pair) if (!seen.has(turn.seq) && (hit.role === 'user' || turn.seq === hit.seq)) {
      seen.add(turn.seq);
      sources.add(hit.conversation_id);
      result.push({ role: turn.role, text: turn.text.slice(0, 800) });
    }
    if (result.length >= 4) break;
  }
  return result;
}

/** Serialize devices on their shared conversation. Independent conversations can enter Pi immediately. */
export function createConversationTurnRunner(ctx: AppContext) {
  const pending = new Map<string, Promise<void>>();
  const limiter = new RateLimiter(30, 60_000);
  return async (ownerId: string, input: Input, requestKey: string, timing: (queueMs: number, serviceMs: number) => void) => {
    const limit = limiter.check(ownerId);
    if (limit) throw Errors.rateLimited(limit);
    const key = JSON.stringify([ownerId, input.conversationId ?? null, input.conversationId ? null : requestKey]);
    const admitted = performance.now();
    const run = (pending.get(key) ?? Promise.resolve()).then(async () => {
      const started = performance.now();
      try {
        return await retainedAssistantTurn(ctx, ownerId, input, requestKey);
      } finally {
        const queueMs = Math.round(started - admitted), serviceMs = Math.round(performance.now() - started);
        timing(queueMs, serviceMs);
        ctx.log.info({ queueMs, serviceMs }, 'HouseBot foreground turn');
      }
    });
    const tail = run.then(() => {}, () => {});
    pending.set(key, tail);
    try { return await run; }
    finally { if (pending.get(key) === tail) pending.delete(key); }
  };
}

async function retainedAssistantTurn(ctx: AppContext, ownerId: string, input: Input, requestKey: string) {
  const digest = sha256(JSON.stringify(input));
  const savedReply = () => {
    const receipt = ctx.db.get<Provenance & { request_digest: string; response_json: string }>(
      'SELECT request_digest,response_json,context_sources FROM assistant_conversation_turns WHERE owner_id=? AND request_key=?', [ownerId, requestKey],
    );
    if (!receipt) return;
    if (receipt.request_digest !== digest) throw Errors.idempotencyMismatch();
    const original: AssistantTurnResponse = JSON.parse(receipt.response_json);
    return readableSources(ctx, ownerId, storedSources(receipt.context_sources))
      ? refreshAssistantResponse(ctx, ownerId, original) : { ...unavailableRecordTurn(), conversationId: original.conversationId };
  };
  const replay = savedReply();
  if (replay) return replay;
  const id = input.conversationId ?? newId('ach');
  // An existing server conversation is authoritative. Old clients can bring their session-only
  // transcript on the first turn, but cannot inject it into another or impersonate a stored turn.
  const usedSources = new Map<string, ContextSource>();
  const rememberSource = (source: ContextSource) => usedSources.set([source.type, source.id, source.digest].join('/'), source);
  const allowSources = (row: Provenance) => {
    const current: ContextSource[] = [];
    for (const ref of storedSources(row.context_sources)) {
      const resolved = resolveRecordContext(ctx, ownerId, ref);
      if (!resolved) return false;
      current.push(resolved.source);
    }
    current.forEach(rememberSource);
    return true;
  };
  const page = input.contextRef && resolveRecordContext(ctx, ownerId, input.contextRef);
  if (page) rememberSource(page.source);
  const readHead = () => ctx.db.get<{ id: string }>(
    'SELECT id FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=? ORDER BY rowid DESC LIMIT 1',
    [ownerId, id],
  )?.id;
  const { head, recent } = input.conversationId ? ctx.db.tx(() => {
    header(ctx, ownerId, id);
    return { head: readHead(), recent: ctx.db.all<History[number] & Provenance>(
      `SELECT role,text,context_sources FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=?
        AND (response_json IS NULL OR response_json->>'blocked' IS NULL) ORDER BY rowid DESC LIMIT 12`, [ownerId, id],
    ).reverse().filter(allowSources) };
  }) : { head: undefined, recent: input.contextRef ? [] : input.history };
  const history = safeHistory(ctx, ownerId, recent);

  const sources = new Set<string>();
  function assertCurrent() {
    if (input.conversationId) {
      header(ctx, ownerId, id);
      if (readHead() !== head) throw Errors.conflict('CONVERSATION_CHANGED', '另一台设备更新了对话，请查看最新回复后重新提问。');
    }
    if (!unchangedSources(ctx, ownerId, [...usedSources.values()])) {
      throw Errors.conflict('RECORD_CONTEXT_CHANGED', '引用的记录已更新或无法使用，请重新提问。');
    }
    for (const source of sources) {
      if (!ctx.db.get('SELECT 1 FROM assistant_conversations WHERE owner_id=? AND id=?', [ownerId, source]))
        throw Errors.conflict('CONVERSATION_HISTORY_CHANGED', '参考的旧对话已删除，请重新提问。');
    }
  }

  function complete(makeReply: () => AssistantTurnResponse) {
    return ctx.db.tx(() => {
      const raced = savedReply();
      if (raced) return raced;
      assertCurrent(); // Check the persisted head under the same SQLite writer lock as the actions and exchange.
      const response = { ...refreshAssistantResponse(ctx, ownerId, makeReply()), conversationId: id };
      const safeUserText = canComparePrivateCommunications(ctx, ownerId) && !protectedAssistantText(ctx, ownerId, input.message) && response.tierUsed !== 'L3' && response.blocked?.code !== 'RECORD_CONTEXT_UNAVAILABLE';
      const userText = safeUserText ? input.message : undisclosed;
      const now = Date.now();
      if (!input.conversationId) {
        const title = safeUserText ? (history.find(t => t.role === 'user')?.text ?? userText).split(/\r?\n/)[0]!.slice(0, 56) : genericTitle;
        ctx.db.run('INSERT INTO assistant_conversations(id,owner_id,title,updated_at) VALUES(?,?,?,?)', [id, ownerId, title, now]);
        for (const turn of history) {
          ctx.db.run('INSERT INTO assistant_conversation_turns(id,owner_id,conversation_id,role,text,ordinary) VALUES(?,?,?,?,?,0)',
            [newId('att'), ownerId, id, turn.role, turn.text]);
        }
      } else ctx.db.run('UPDATE assistant_conversations SET updated_at=? WHERE id=? AND owner_id=?', [now, id, ownerId]);
      const ordinary = safeUserText && response.tierUsed === 'L0' && !response.blocked && !response.proposals.length && !response.executedActions.length;
      const provenance = usedSources.size ? JSON.stringify([...usedSources.values()].map(({ type, id }) => ({ type, id }))) : null;
      ctx.db.run("INSERT INTO assistant_conversation_turns(id,owner_id,conversation_id,role,text,ordinary,context_sources) VALUES(?,?,?,'user',?,?,?)",
        [newId('att'), ownerId, id, userText, ordinary, provenance]);
      ctx.db.run(`INSERT INTO assistant_conversation_turns(id,owner_id,conversation_id,role,text,response_json,ordinary,request_key,request_digest,context_sources)
        VALUES(?,?,?,'assistant',?,?,?,?,?,?)`, [newId('att'), ownerId, id, response.reply, JSON.stringify(response), ordinary, requestKey, digest, provenance]);
      ctx.events.record(ownerId, 'assistant.conversation.updated', 'assistant_conversation', id);
      return response;
    });
  }
  const focusTaskId = input.contextRef ? (page && input.contextRef.type === 'task' && page.page.assignment ? input.contextRef.id : undefined)
    : input.focusTaskId ?? (input.conversationId ? conversationFocus(ctx, ownerId, id, input.message) : undefined);
  return runAssistantTurn(ctx, ownerId, { ...input, route: input.contextRef ? undefined : input.route, focusTaskId, history }, {
    complete,
    page: page?.page,
    assertCurrent,
    related: query => relatedExchanges(ctx, ownerId, id, input.message, query, sources, allowSources),
  });
}

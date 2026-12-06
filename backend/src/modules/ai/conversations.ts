import type { z } from 'zod';
import type { AppContext } from '../../context.js';
import type { Migration } from '../../platform/db/db.js';
import { sha256 } from '../../platform/crypto.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { bjParts, toBjIso } from '../../platform/time.js';
import { redactSecrets, redactValues } from './redact-secrets.js';
import type { SourceRef } from './source-access.js';
import type { ChatUpdate } from './chat-events.js';
import { datedConclusion, indexSources, retentionStatus, type Retention } from './source-retention.js';
import { protectedAssistantText } from './assistant-privacy.js';
import { checkHardBlockedIntent } from './tools.js';
import { conversationFocus } from './assignment-commands.js';
import {
  ReviewNoteSchema,
  StreamSegmentSchema,
  StreamTurnOriginSchema,
  TurnMetadataAnchorSchema,
  type StreamAnchor,
  type StreamTurnOrigin,
  type TurnMetadataAnchor,
} from './stream-schema.js';
import {
  AssistantTurnInputSchema,
  getProposal,
  refreshAssistantResponse,
  runAssistantTurn,
  type AssistantStreamResponse,
  type AssistantTurnResponse,
  type ProposalView,
  type StreamTurn,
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

const chatSourceKinds = "('assistant_history','material_file')";
function protectChatRetention(table: string, column: string, refs: string, clearing: string, owner = 'OLD.owner_id') {
  return `CREATE TRIGGER housebot_chat_protect_${table} BEFORE UPDATE OF ${column} ON ${table}
    WHEN (${clearing}) AND EXISTS (SELECT 1 FROM json_each(${refs}) r WHERE r.value->>'kind' IN ${chatSourceKinds})
    AND NOT EXISTS (SELECT 1 FROM json_each(${refs}) r JOIN housebot_read_generations g
      ON g.owner_id=${owner} AND g.kind='chat-retired' AND g.source_id=json_array(
        r.value->>'ownerId',r.value->>'kind',r.value->>'id',COALESCE(r.value->>'accountId',''),
        COALESCE(r.value->>'parentId',''),COALESCE(r.value->>'generation','')))
    BEGIN SELECT RAISE(IGNORE); END;`;
}

export const assistantChatMigration: Migration = {
  id: 'housebot_unified_chat_v1',
  sql: `CREATE TABLE assistant_deleted_turn_keys (
    owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL, request_digest TEXT NOT NULL, PRIMARY KEY(owner_id,request_key)
  );
  CREATE TRIGGER housebot_chat_keep_deleted_keys BEFORE DELETE ON assistant_conversations
    WHEN EXISTS (SELECT 1 FROM owners WHERE id=OLD.owner_id) BEGIN
    INSERT OR IGNORE INTO assistant_deleted_turn_keys(owner_id,request_key,request_digest)
    SELECT owner_id,request_key,request_digest FROM assistant_conversation_turns
    WHERE owner_id=OLD.owner_id AND conversation_id=OLD.id AND request_digest IS NOT NULL AND request_key IS NOT NULL;
  END;
  CREATE TRIGGER housebot_chat_no_deleted_replay BEFORE INSERT ON assistant_conversation_turns
    WHEN NEW.request_key IS NOT NULL AND EXISTS (SELECT 1 FROM assistant_deleted_turn_keys
      WHERE owner_id=NEW.owner_id AND request_key=NEW.request_key)
    BEGIN SELECT RAISE(ABORT,'assistant turn deleted'); END;
  ${protectChatRetention('assistant_conversation_turns', 'retention_json', "OLD.retention_json->'refs'", "NEW.retention_json->>'retired'=1")}
  ${protectChatRetention('personal_agent_tasks', 'instruction', 'OLD.instruction_source_refs', "NEW.instruction='委托来源当前不可用。' AND NEW.source_title IS NULL AND NEW.revision_instruction IS NULL")}
  ${protectChatRetention('personal_agent_revisions', 'body', 'OLD.source_refs', "NEW.citations='[]' AND NEW.run_ids='[]'", '(SELECT owner_id FROM personal_agent_tasks WHERE task_id=OLD.task_id)')}
  ${protectChatRetention('personal_agent_candidates', 'payload', 'OLD.source_refs', "NEW.status='cancelled' AND NEW.instruction='' AND NEW.evidence='[]'")}
  ${protectChatRetention('agent_material_runs', 'retired', 'OLD.source_refs', "NEW.retired=1 AND NEW.error_code='SOURCE_REVOKED'")}
  ${protectChatRetention('agent_material_snapshots', 'retired', 'OLD.source_refs', 'NEW.retired=1')}
  `,
};

export const assistantSingleStreamMigration: Migration = {
  id: 'housebot_single_stream_v1',
  sql: `ALTER TABLE assistant_conversations ADD COLUMN kind TEXT NOT NULL DEFAULT 'archived' CHECK(kind IN ('primary','archived'));
  ALTER TABLE assistant_conversations ADD COLUMN last_read_turn_rowid INTEGER NOT NULL DEFAULT 0;
  CREATE UNIQUE INDEX assistant_primary_conversation ON assistant_conversations(owner_id) WHERE kind='primary';
  ALTER TABLE assistant_conversation_turns ADD COLUMN origin TEXT NOT NULL DEFAULT 'reply';
  ALTER TABLE assistant_conversation_turns ADD COLUMN headline TEXT;
  ALTER TABLE assistant_conversation_turns ADD COLUMN segments_json TEXT;
  ALTER TABLE assistant_conversation_turns ADD COLUMN anchor_json TEXT;
  ALTER TABLE assistant_conversation_turns ADD COLUMN review_note_json TEXT;
  ALTER TABLE assistant_conversation_turns ADD COLUMN dedupe_key TEXT;
  CREATE UNIQUE INDEX assistant_stream_dedupe ON assistant_conversation_turns(owner_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
  ALTER TABLE personal_agent_tasks ADD COLUMN quiet_if_unchanged INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE personal_agent_tasks ADD COLUMN routine_schedule TEXT;
  CREATE TABLE IF NOT EXISTS assistant_stream_summaries (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    through_rowid INTEGER NOT NULL,
    summary TEXT NOT NULL,
    source_refs TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    FOREIGN KEY(owner_id, conversation_id) REFERENCES assistant_conversations(owner_id, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS assistant_stream_summaries_conv ON assistant_stream_summaries(owner_id, conversation_id, through_rowid DESC);`,
};

type Input = z.infer<typeof AssistantTurnInputSchema>;
type History = Input['history'];
type Row = { id: string; title: string; updated_at: number; kind?: 'primary' | 'archived'; last_read_turn_rowid?: number };
type Turn = History[number] & {
  rowid?: number;
  id: string;
  conversation_id: string;
  response_json: string | null;
  retention_json: string | null;
  answered_at: number | null;
  request_key: string | null;
  origin?: string | null;
  headline?: string | null;
  segments_json?: string | null;
  anchor_json?: string | null;
  review_note_json?: string | null;
  dedupe_key?: string | null;
};
const turnColumns = 'id,conversation_id,role,text,response_json,retention_json,answered_at,request_key,origin,headline,segments_json,anchor_json,review_note_json,dedupe_key';
const PROACTIVE_ORIGINS_SQL = "('urgent','delivery','watch','briefing','reminder')";
const PRIMARY_TITLE = 'HouseBot 主对话';
const IMPLICIT_FOCUS_WINDOW_MS = 30 * 60_000;

/** A reply whose sources are gone keeps only its dated conclusion. The process trace keeps its step titles and
 * timings, which carry no source text, and loses the model's reasoning, which may. */
function withdrawn(stored: AssistantTurnResponse, reply: string): AssistantTurnResponse {
  const { activity, segments: _segments, ...rest } = stored;
  return { ...rest, reply, citations:[], proposals:[], executedActions:[], blocked:null,
    ...(activity && { activity: { ...activity, thinking: null } }) };
}

function projectTurnState(ctx: AppContext, owner: string, turn: Turn, observe?: (refs:SourceRef[])=>void) {
  const stored = turn.response_json ? JSON.parse(turn.response_json) as AssistantTurnResponse : undefined;
  const retention: Retention | undefined = turn.retention_json ? JSON.parse(turn.retention_json) : undefined;
  if (retention && !retention.retired && retentionStatus(ctx,owner,retention.refs)==='readable') {
    observe?.(retention.refs);
    const response = stored && refreshAssistantResponse(ctx,owner,stored);
    return { readable: true, projected: {id:turn.id,role:turn.role,text:response?.reply ?? redactSecrets(turn.text),...(response && {response})} };
  }
  // Historical imports do not have a reliable response date or a separately retained private conclusion.
  const text = turn.role==='assistant' ? datedConclusion(retention?.conclusion ?? null,turn.answered_at) : undisclosed;
  const response:AssistantTurnResponse|undefined = stored && withdrawn(stored,text);
  if (retention && !retention.retired && retentionStatus(ctx,owner,retention.refs)==='revoked') {
    const json = response ? JSON.stringify(response) : null;
    const updated = ctx.db.run(
      'UPDATE assistant_conversation_turns SET text=?,response_json=?,retention_json=?,headline=NULL,segments_json=NULL,review_note_json=NULL WHERE owner_id=? AND id=?',
      [text,json,JSON.stringify({...retention,retired:true}),owner,turn.id],
    );
    if (turn.request_key && json) ctx.db.run("UPDATE idempotency_keys SET response_body=? WHERE owner_id=? AND key=? AND route='/v1/ai/assistant/turn' AND status_code=200",
      [json,owner,turn.request_key]);
    if (updated.changes && turn.role === 'assistant')
      ctx.events.record(owner, 'assistant.conversation.updated', 'assistant_conversation', turn.conversation_id);
  }
  return { readable: false, projected: {id:turn.id,role:turn.role,text,...(response && {response})} };
}

function projectTurn(ctx: AppContext, owner: string, turn: Turn, observe?: (refs:SourceRef[])=>void) {
  return projectTurnState(ctx, owner, turn, observe).projected;
}

export function purgeRetainedTurn(ctx:AppContext,owner:string,id:string) {
  const row = ctx.db.get<Turn>('SELECT '+turnColumns+' FROM assistant_conversation_turns WHERE owner_id=? AND id=?',[owner,id]);
  if (row) projectTurn(ctx,owner,row);
}

export function refreshRetainedReceipt(ctx:AppContext,owner:string,key:string) {
  const record = ctx.db.get<Turn>('SELECT '+turnColumns+' FROM assistant_conversation_turns WHERE owner_id=? AND request_key=?', [owner,key]);
  const receipt = ctx.db.get<{ response_body: string }>("SELECT response_body FROM idempotency_keys WHERE owner_id=? AND key=? AND route='/v1/ai/assistant/turn' AND status_code=200",[owner,key]);
  if (!receipt) return;
  const stored = record ? projectTurn(ctx,owner,record).response : undefined;
  const fallback = !stored && JSON.parse(receipt.response_body) as AssistantTurnResponse | undefined;
  const projected = stored ?? (fallback && withdrawn(fallback,datedConclusion(null,null)));
  if (projected) ctx.db.run('UPDATE idempotency_keys SET response_body=? WHERE owner_id=? AND key=?',[JSON.stringify(redactValues(projected)),owner,key]);
}
const undisclosed = '这条消息含有受保护的信息。';
const genericTitle = 'HouseBot 对话';

function header(ctx: AppContext, ownerId: string, id: string) {
  const row = ctx.db.get<Row>('SELECT id,title,updated_at,kind,last_read_turn_rowid FROM assistant_conversations WHERE owner_id=? AND id=?', [ownerId, id]);
  if (!row) throw Errors.notFound('对话');
  return row;
}

export function ensurePrimaryConversation(ctx: AppContext, ownerId: string): Required<Row> {
  return ctx.db.tx(() => {
    const existing = ctx.db.get<Required<Row>>(
      "SELECT id,title,updated_at,kind,last_read_turn_rowid FROM assistant_conversations WHERE owner_id=? AND kind='primary'",
      [ownerId],
    );
    if (existing) return existing;
    const latest = ctx.db.get<Required<Row>>(
      'SELECT id,title,updated_at,kind,last_read_turn_rowid FROM assistant_conversations WHERE owner_id=? ORDER BY updated_at DESC,rowid DESC LIMIT 1',
      [ownerId],
    );
    if (latest) {
      const maxRow = ctx.db.get<{ max_rowid: number | null }>(
        'SELECT MAX(rowid) AS max_rowid FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=?',
        [ownerId, latest.id],
      )?.max_rowid ?? 0;
      ctx.db.run(
        "UPDATE assistant_conversations SET kind='primary',last_read_turn_rowid=? WHERE owner_id=? AND id=?",
        [maxRow, ownerId, latest.id],
      );
      return { ...latest, kind: 'primary', last_read_turn_rowid: maxRow };
    }
    const id = newId('ach');
    const now = ctx.clock.now();
    ctx.db.run(
      "INSERT INTO assistant_conversations(id,owner_id,title,updated_at,kind,last_read_turn_rowid) VALUES(?,?,?,?,'primary',0)",
      [id, ownerId, PRIMARY_TITLE, now],
    );
    return { id, title: PRIMARY_TITLE, updated_at: now, kind: 'primary', last_read_turn_rowid: 0 };
  });
}

function parseAnchor(raw: string | null | undefined): TurnMetadataAnchor | undefined {
  if (!raw) return undefined;
  try {
    const parsed = TurnMetadataAnchorSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function parseOrigin(role: 'user' | 'assistant', raw: string | null | undefined): StreamTurnOrigin {
  if (role === 'user') return 'owner';
  const parsed = StreamTurnOriginSchema.safeParse(raw);
  return parsed.success && parsed.data !== 'owner' ? parsed.data : 'reply';
}

function toStreamTurn(ctx: AppContext, ownerId: string, turn: Turn, observe?: (refs: SourceRef[]) => void): StreamTurn {
  const { readable, projected } = projectTurnState(ctx, ownerId, turn, observe);
  const anchor = parseAnchor(turn.anchor_json);
  const origin = parseOrigin(turn.role, turn.origin);
  const at = toBjIso(turn.answered_at ?? ctx.clock.now());
  if (!readable) {
    return {
      id: turn.id,
      role: turn.role,
      origin,
      at,
      text: projected.text,
      proposals: [],
      citations: [],
      executedActions: [],
      blocked: null,
      ...(projected.response?.activity ? { activity: projected.response.activity } : {}),
      ...(anchor?.taskId ? { taskId: anchor.taskId } : {}),
    };
  }
  let segments = projected.response?.segments;
  if (!segments && turn.segments_json) {
    try {
      const parsed = StreamSegmentSchema.array().safeParse(JSON.parse(turn.segments_json));
      if (parsed.success && parsed.data.length) segments = parsed.data;
    } catch {
      // ignore malformed stored segments
    }
  }
  let reviewNote: StreamTurn['reviewNote'];
  if (turn.review_note_json) {
    try {
      const parsed = ReviewNoteSchema.safeParse(JSON.parse(turn.review_note_json));
      if (parsed.success) reviewNote = parsed.data;
    } catch {
      // ignore malformed review note
    }
  }
  const proposals: ProposalView[] = [...(projected.response?.proposals ?? [])];
  if (anchor?.proposalId && !proposals.some(p => p.id === anchor.proposalId)) {
    try {
      proposals.push(getProposal(ctx, ownerId, anchor.proposalId));
    } catch {
      // proposal may have been purged or removed
    }
  }
  return {
    id: turn.id,
    role: turn.role,
    origin,
    at,
    ...(turn.headline ? { headline: redactSecrets(turn.headline) } : {}),
    ...(segments?.length ? { segments } : {}),
    text: projected.text,
    ...(proposals.length ? { proposals } : {}),
    ...(projected.response?.citations?.length ? { citations: projected.response.citations } : {}),
    ...(projected.response?.executedActions?.length ? { executedActions: projected.response.executedActions } : {}),
    ...(projected.response?.blocked ? { blocked: projected.response.blocked } : {}),
    ...(projected.response?.activity ? { activity: projected.response.activity } : {}),
    ...(reviewNote ? { reviewNote } : {}),
    ...(anchor?.replyTo ? { replyTo: anchor.replyTo } : {}),
    ...(anchor?.taskId ? { taskId: anchor.taskId } : {}),
    ...(anchor?.revisionId ? { revisionId: anchor.revisionId } : {}),
  };
}

export function countUnreadStreamTurns(ctx: AppContext, ownerId: string, conversationId: string, lastReadRowid: number): number {
  const row = ctx.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM assistant_conversation_turns
     WHERE owner_id=? AND conversation_id=? AND rowid>? AND origin IN ${PROACTIVE_ORIGINS_SQL}`,
    [ownerId, conversationId, lastReadRowid],
  );
  return row?.n ?? 0;
}

export function getAssistantStream(
  ctx: AppContext,
  ownerId: string,
  opts: { before?: string; limit?: number } = {},
): AssistantStreamResponse {
  const primary = ensurePrimaryConversation(ctx, ownerId);
  const limit = Math.max(1, Math.min(80, opts.limit ?? 40));
  let rows: Turn[];
  if (opts.before) {
    const cursor = ctx.db.get<{ rowid: number }>(
      'SELECT rowid FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=? AND id=?',
      [ownerId, primary.id, opts.before],
    );
    if (!cursor) {
      rows = [];
    } else {
      rows = ctx.db.all<Turn>(
        `SELECT rowid,${turnColumns} FROM assistant_conversation_turns
         WHERE owner_id=? AND conversation_id=? AND rowid<? ORDER BY rowid DESC LIMIT ?`,
        [ownerId, primary.id, cursor.rowid, limit + 1],
      );
    }
  } else {
    rows = ctx.db.all<Turn>(
      `SELECT rowid,${turnColumns} FROM assistant_conversation_turns
       WHERE owner_id=? AND conversation_id=? ORDER BY rowid DESC LIMIT ?`,
      [ownerId, primary.id, limit + 1],
    );
  }
  const hasMore = rows.length > limit;
  const page = (hasMore ? rows.slice(0, limit) : rows).reverse();
  const nextCursor = hasMore && page.length ? page[0]!.id : null;
  const unreadCount = countUnreadStreamTurns(ctx, ownerId, primary.id, primary.last_read_turn_rowid);
  const archivedCount = ctx.db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM assistant_conversations WHERE owner_id=? AND kind='archived'",
    [ownerId],
  )?.n ?? 0;
  return {
    conversationId: primary.id,
    today: bjParts(ctx.clock.now()).date,
    unreadCount,
    archivedCount,
    hasMore,
    nextCursor,
    turns: page.map(turn => toStreamTurn(ctx, ownerId, turn)),
  };
}

export function markAssistantStreamRead(
  ctx: AppContext,
  ownerId: string,
  throughTurnId?: string,
): { ok: true; unreadCount: number } {
  return ctx.db.tx(() => {
    const primary = ensurePrimaryConversation(ctx, ownerId);
    let targetRowid: number;
    if (throughTurnId) {
      const turn = ctx.db.get<{ rowid: number }>(
        'SELECT rowid FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=? AND id=?',
        [ownerId, primary.id, throughTurnId],
      );
      if (!turn) throw Errors.notFound('消息');
      targetRowid = turn.rowid;
    } else {
      targetRowid = ctx.db.get<{ max_rowid: number | null }>(
        'SELECT MAX(rowid) AS max_rowid FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=?',
        [ownerId, primary.id],
      )?.max_rowid ?? 0;
    }
    const nextRead = Math.max(primary.last_read_turn_rowid, targetRowid);
    if (nextRead > primary.last_read_turn_rowid) {
      ctx.db.run(
        'UPDATE assistant_conversations SET last_read_turn_rowid=? WHERE owner_id=? AND id=?',
        [nextRead, ownerId, primary.id],
      );
      ctx.events.record(ownerId, 'assistant.stream.read', 'assistant_conversation', primary.id);
    }
    return {
      ok: true as const,
      unreadCount: countUnreadStreamTurns(ctx, ownerId, primary.id, nextRead),
    };
  });
}

function getLatestReadableStreamSummary(
  ctx: AppContext,
  ownerId: string,
  conversationId: string,
  observe: (refs: SourceRef[]) => void,
): string | null {
  const row = ctx.db.get<{ id: string; summary: string; source_refs: string }>(
    `SELECT id,summary,source_refs FROM assistant_stream_summaries
     WHERE owner_id=? AND conversation_id=? ORDER BY through_rowid DESC LIMIT 1`,
    [ownerId, conversationId],
  );
  if (!row) return null;
  const refs = JSON.parse(row.source_refs || '[]') as SourceRef[];
  const status = retentionStatus(ctx, ownerId, refs);
  if (status === 'revoked') {
    ctx.db.run('DELETE FROM assistant_stream_summaries WHERE owner_id=? AND id=?', [ownerId, row.id]);
    return null;
  }
  if (status !== 'readable') return null;
  observe(refs);
  const text = redactSecrets(row.summary).trim();
  if (!text || protectedAssistantText(ctx, ownerId, text)) return null;
  return text.slice(0, SUMMARY_LIMIT);
}

const SUMMARY_LIMIT = 900;
const clip = (text: string, n: number) => {
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  return chars.length > n ? chars.slice(0, n).join('') + '…' : chars.join('');
};
const decided = /已(?:完成|建立|创建|保存|记录|确认|安排|设置|更新|调整|改为|提交|删除|暂停|恢复)|决定|定为|改到|改为|就按/;
const open = /[？?]|待确认|待定|需要你|请确认|还没|尚未|未完成|稍后|等待|等你|下一步/;
const anchor = /\/(?:tasks|assignments|courses|calendar|ledger|journal|portfolio|collection|email|messages|subscriptions|homelab|memories)\/[\w\/.%-]{1,80}|\b\d{4}-\d{2}-\d{2}\b|\d{1,2}月\d{1,2}日|(?<![\d:])\d{1,2}:\d{2}(?![\d:])|\b[A-Z]\d{3}\b/g;

/**
 * Deterministic structured compaction of an older chunk of the stream: the owner's goals,
 * what was settled, what is still open, and the anchors (records, dates, times, rooms)
 * a later turn would otherwise have to look up again.
 */
export function structuredStreamSummary(turns: { role: 'user' | 'assistant'; text: string }[]): string | null {
  const pick = (items: string[], max: number, latest = false) => {
    const unique = [...new Set(items.filter(Boolean))];
    return (latest ? unique.slice(-max) : unique.slice(0, max)).map(t => clip(t, 60));
  };
  const sentences = (text: string) => text.split(/(?<=[。！!？?；;\n])/).map(t => t.trim()).filter(Boolean);
  const goals = pick(turns.filter(t => t.role === 'user').map(t => sentences(t.text)[0] ?? ''), 3);
  const assistant = turns.filter(t => t.role === 'assistant').flatMap(t => sentences(t.text));
  const decisions = pick(assistant.filter(t => decided.test(t) && !open.test(t)), 4, true);
  const pending = pick(turns.flatMap(t => sentences(t.text)).filter(t => open.test(t) && !decided.test(t)), 3, true);
  const anchors = [...new Set(turns.flatMap(t => [...t.text.matchAll(anchor)].map(m => m[0])))].slice(-8);
  const sections = [
    ['核心目标', goals],
    ['已确认决定', decisions],
    ['未决事项', pending],
    ['关键锚点', anchors],
  ] as const;
  if (!goals.length && !decisions.length && !pending.length && !anchors.length) return null;
  const text = sections.map(([label, items]) => label + '：' + (items.length ? items.join('；') : '无')).join('\n');
  return [...text].slice(0, SUMMARY_LIMIT).join('');
}

function maybeRollStreamSummary(ctx: AppContext, ownerId: string, conversationId: string): void {
  const lastThrough = ctx.db.get<{ through_rowid: number }>(
    'SELECT through_rowid FROM assistant_stream_summaries WHERE owner_id=? AND conversation_id=? ORDER BY through_rowid DESC LIMIT 1',
    [ownerId, conversationId],
  )?.through_rowid ?? 0;
  const pending = ctx.db.all<Turn & { rowid: number }>(
    `SELECT rowid,${turnColumns} FROM assistant_conversation_turns
     WHERE owner_id=? AND conversation_id=? AND rowid>? ORDER BY rowid ASC LIMIT 80`,
    [ownerId, conversationId, lastThrough],
  );
  // Keep at least 20 latest turns raw in the hot window; compact earlier chunks when >= 60 accumulate.
  if (pending.length < 60) return;
  const chunk = pending.slice(0, 40);
  const refs = new Map<string, SourceRef>();
  const turns: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const turn of chunk) {
    const { readable, projected } = projectTurnState(ctx, ownerId, turn, items => {
      for (const item of items) refs.set(JSON.stringify(item), item);
    });
    if (!readable || projected.text === undisclosed || protectedAssistantText(ctx, ownerId, projected.text) || checkHardBlockedIntent(projected.text)) {
      continue;
    }
    turns.push({ role: turn.role, text: projected.text });
  }
  const structured = structuredStreamSummary(turns);
  if (!structured) return;
  const summaryText = redactSecrets(structured);
  const throughRowid = chunk[chunk.length - 1]!.rowid;
  ctx.db.run(
    `INSERT INTO assistant_stream_summaries(id,owner_id,conversation_id,through_rowid,summary,source_refs,created_at)
     VALUES(?,?,?,?,?,?,?)`,
    [newId('ass'), ownerId, conversationId, throughRowid, summaryText, JSON.stringify([...refs.values()]), ctx.clock.now()],
  );
}

function safeTitleFromText(ctx: AppContext, ownerId: string, raw: string | null | undefined): string | null {
  if (!raw) return null;
  const line = redactSecrets(raw).split(/\r?\n/)[0]?.trim().slice(0, 56) ?? '';
  if (!line || line === undisclosed || checkHardBlockedIntent(line) || protectedAssistantText(ctx, ownerId, line)) return null;
  return line;
}

function summary(ctx: AppContext, ownerId: string, row: Row) {
  let title = row.title;
  const firstUser = ctx.db.get<Turn>(
    'SELECT ' + turnColumns + " FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=? AND role='user' ORDER BY rowid LIMIT 1",
    [ownerId, row.id],
  );
  if (firstUser) {
    const projected = projectTurn(ctx, ownerId, firstUser);
    if (projected.text === undisclosed) {
      title = genericTitle;
    } else if (title === genericTitle) {
      title = safeTitleFromText(ctx, ownerId, projected.text) ?? genericTitle;
    }
  }
  return {
    id: row.id,
    title: protectedAssistantText(ctx, ownerId, title) ? genericTitle : title,
    updatedAt: toBjIso(row.updated_at),
  };
}

export function listAssistantConversations(ctx: AppContext, ownerId: string, kind: 'all' | 'archived' = 'all') {
  const filter = kind === 'archived' ? " AND kind='archived'" : '';
  const rows = ctx.db.all<Row>(
    `SELECT id,title,updated_at FROM assistant_conversations WHERE owner_id=?${filter} ORDER BY updated_at DESC,rowid DESC`,
    [ownerId],
  );
  return { items: rows.map(row => summary(ctx, ownerId, row)) };
}

export function getAssistantConversation(ctx: AppContext, ownerId: string, id: string) {
  const row = header(ctx, ownerId, id);
  const turns = ctx.db.all<Turn>(
    'SELECT '+turnColumns+' FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=? ORDER BY rowid',
    [ownerId, id],
  );
  return {
    ...summary(ctx, ownerId, row),
    turns: turns.map(turn => projectTurn(ctx,ownerId,turn)),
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
  const safe = (turn: History[number]) => turn.text !== undisclosed && !checkHardBlockedIntent(turn.text)
    && !protectedAssistantText(ctx, ownerId, turn.text);
  const result: History = [];
  for (let i = 0; i < turns.length; i++) {
    const first = turns[i]!;
    const next = turns[i + 1];
    const pair = first.role === 'user' && next?.role === 'assistant' ? [first, turns[++i]!] : [first];
    if (pair.length===2 && first.text===undisclosed && safe(pair[1]!)) {
      result.push({role:'assistant',text:redactSecrets(pair[1]!.text).slice(0,1200)});
      continue;
    }
    if (pair.every(safe)) result.push(...pair.map(t => ({ role: t.role, text: redactSecrets(t.text).slice(0, 1200) })));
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
export function searchAssistantHistory(ctx: AppContext, ownerId: string, current: string, message: string, query: string, observe: (refs: SourceRef[]) => void): History {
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
    const refs: SourceRef[] = [];
    const pair = ctx.db.all<Turn & { seq: number }>(
      `SELECT rowid AS seq,${turnColumns} FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=?
        AND ordinary=1 AND rowid BETWEEN ? AND ? ORDER BY rowid`,
      [ownerId, hit.conversation_id, hit.seq - Number(hit.role === 'assistant'), hit.seq + Number(hit.role === 'user')],
    ).map(turn => ({ ...projectTurn(ctx, ownerId, turn, items => refs.push(...items)), seq: turn.seq }));
    // Recheck the whole exchange after changes to real sources and authorizations.
    if (pair.some(turn => protectedAssistantText(ctx, ownerId, turn.text) || checkHardBlockedIntent(turn.text))) continue;
    for (const turn of pair) if (turn.text !== undisclosed && !seen.has(turn.seq) && (hit.role === 'user' || turn.seq === hit.seq)) {
      seen.add(turn.seq);
      observe([{ ownerId, kind: 'assistant_history', id: hit.conversation_id }, ...refs]);
      result.push({ role: turn.role, text: turn.text.slice(0, 800) });
    }
    if (result.length >= 4) break;
  }
  return result;
}

export async function retainedAssistantTurn(ctx: AppContext, ownerId: string, input: Input, requestKey: string,
  options?: { signal?: AbortSignal; emit?: (event: ChatUpdate) => void; assertSession?: () => void }) {
  options?.signal?.throwIfAborted();
  options?.assertSession?.();
  const digest = sha256(JSON.stringify(input));
  const deleted = ctx.db.get<{ request_digest: string }>('SELECT request_digest FROM assistant_deleted_turn_keys WHERE owner_id=? AND request_key=?', [ownerId, requestKey]);
  if (deleted) {
    if (deleted.request_digest !== digest) throw Errors.idempotencyMismatch();
    throw new AppError(410, 'CONVERSATION_DELETED', '这段对话已删除。');
  }
  const savedReply = () => {
    const receipt = ctx.db.get<Turn & { request_digest: string }>(
      'SELECT '+turnColumns+',request_digest FROM assistant_conversation_turns WHERE owner_id=? AND request_key=?', [ownerId, requestKey],
    );
    if (!receipt) return;
    if (receipt.request_digest !== digest) throw Errors.idempotencyMismatch();
    return projectTurn(ctx,ownerId,receipt).response;
  };
  const replay = savedReply();
  if (replay) return replay;
  const usePrimaryAlias = input.conversationId === 'primary';
  const existingHeader = usePrimaryAlias
    ? ensurePrimaryConversation(ctx, ownerId)
    : input.conversationId
      ? header(ctx, ownerId, input.conversationId)
      : undefined;
  const id = existingHeader?.id ?? newId('ach');
  const hasConversation = !!existingHeader;
  const isPrimary = existingHeader?.kind === 'primary';
  // An existing server conversation is authoritative. Old clients can bring their session-only
  // transcript on the first turn, but cannot inject it into another or impersonate a stored turn.
  const refs = new Map<string,SourceRef>();
  const observe = (items:SourceRef[]) => { for (const item of items) refs.set(JSON.stringify(item),item); };
  // Sources this turn read or quoted on purpose. Replayed history still binds retention through
  // `refs`, but only these decide whether an owner-direct L1 write needs a confirmation.
  const turnRefs = new Map<string,SourceRef>();
  const observeTurn = (items:SourceRef[]) => {
    observe(items);
    for (const item of items) turnRefs.set(JSON.stringify(item),item);
  };
  let conclusion:string|null = null;

  let replyToAnchor: StreamAnchor | undefined;
  let replyTaskId: string | undefined;
  if (input.replyToTurnId && hasConversation) {
    const quoted = ctx.db.get<Turn>(
      `SELECT ${turnColumns} FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=? AND id=?`,
      [ownerId, id, input.replyToTurnId],
    );
    if (quoted) {
      const { readable, projected } = projectTurnState(ctx, ownerId, quoted, observeTurn);
      const anchor = parseAnchor(quoted.anchor_json);
      if (anchor?.taskId) replyTaskId = anchor.taskId;
      if (readable && projected.text !== undisclosed && !protectedAssistantText(ctx, ownerId, projected.text) && !checkHardBlockedIntent(projected.text)) {
        replyToAnchor = {
          turnId: quoted.id,
          author: quoted.role === 'user' ? 'owner' : 'pebble',
          excerpt: redactSecrets(projected.text).replace(/\s+/g, ' ').trim().slice(0, 120),
        };
      }
    }
  }

  const recentRows = hasConversation ? ctx.db.all<Turn>(
    `SELECT ${turnColumns} FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=?
      AND (response_json IS NULL OR response_json->>'blocked' IS NULL) ORDER BY rowid DESC LIMIT 14`, [ownerId, id],
  ).reverse() : [];
  const recent = hasConversation
    ? recentRows.map(turn => projectTurn(ctx, ownerId, turn, observe))
    : input.history.map(turn => turn.role === 'assistant' ? { ...turn, text: datedConclusion(null, null) } : turn);
  const assembledHistory: History = [];
  if (isPrimary) {
    const rollingSummary = getLatestReadableStreamSummary(ctx, ownerId, id, observe);
    if (rollingSummary) assembledHistory.push({ role: 'assistant', text: '【较早对话摘要】' + rollingSummary });
  }
  if (replyToAnchor && !recentRows.some(t => t.id === replyToAnchor!.turnId)) {
    assembledHistory.push({
      role: replyToAnchor.author === 'owner' ? 'user' : 'assistant',
      text: '【引用历史消息】' + replyToAnchor.excerpt,
    });
  }
  assembledHistory.push(...safeHistory(ctx, ownerId, recent));
  const history = assembledHistory;

  function assertCurrent() {
    options?.signal?.throwIfAborted();
    options?.assertSession?.();
    if (retentionStatus(ctx,ownerId,[...refs.values()]) !== 'readable') {
      throw Errors.conflict('ASSISTANT_SOURCE_CHANGED','原件或授权已变化，请重新核对。');
    }
    if (hasConversation) header(ctx, ownerId, id);
  }

  let implicitFocusTaskId: string | undefined;
  if (isPrimary && !input.focusTaskId && !replyTaskId) {
    const latestAssistant = [...recentRows].reverse().find(t => t.role === 'assistant');
    const latestAnchor = parseAnchor(latestAssistant?.anchor_json);
    if (
      latestAssistant
      && latestAnchor?.taskId
      && latestAssistant.answered_at !== null
      && Math.abs(ctx.clock.now() - latestAssistant.answered_at) <= IMPLICIT_FOCUS_WINDOW_MS
    ) {
      const openQuestion = ctx.db.get<{ task_id: string }>(
        "SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND task_id=? AND state='waiting' AND question IS NOT NULL",
        [ownerId, latestAnchor.taskId],
      );
      if (openQuestion) implicitFocusTaskId = openQuestion.task_id;
    }
  }
  const focusTaskId = input.focusTaskId ?? replyTaskId ?? implicitFocusTaskId ?? (hasConversation ? conversationFocus(ctx, ownerId, id, input.message) : undefined);

  function complete(makeReply: () => AssistantTurnResponse) {
    return ctx.db.tx(() => {
      assertCurrent(); // A model call can race deletion of either the open conversation or recalled material.
      const raced = savedReply();
      if (raced) return raced;
      const questionId = newId('att'), answerId = newId('att');
      const response = { ...refreshAssistantResponse(ctx, ownerId, makeReply()), conversationId: id, turnId: answerId };
      const safeUserText = response.tierUsed !== 'L3';
      const userText = safeUserText ? redactSecrets(input.message) : undisclosed;
      const retained:Retention = { refs:[...refs.values()],conclusion:conclusion && redactSecrets(conclusion) };
      const now = ctx.clock.now();
      if (!hasConversation) {
        const candidate = safeUserText ? (history.find(t => t.role === 'user')?.text ?? userText) : null;
        const title = safeTitleFromText(ctx, ownerId, candidate) ?? genericTitle;
        ctx.db.run('INSERT INTO assistant_conversations(id,owner_id,title,updated_at) VALUES(?,?,?,?)', [id, ownerId, title, now]);
        for (const turn of history) {
          ctx.db.run(
            'INSERT INTO assistant_conversation_turns(id,owner_id,conversation_id,role,text,ordinary,retention_json,origin) VALUES(?,?,?,?,?,0,?,?)',
            [
              newId('att'), ownerId, id, turn.role,
              turn.role === 'assistant' ? datedConclusion(null, null) : turn.text,
              turn.role === 'user' && !refs.size ? JSON.stringify({ refs: [], conclusion: null }) : null,
              turn.role === 'user' ? 'owner' : 'reply',
            ],
          );
        }
      } else ctx.db.run('UPDATE assistant_conversations SET updated_at=? WHERE id=? AND owner_id=?', [now, id, ownerId]);
      const ordinary = safeUserText && response.tierUsed === 'L0' && !response.blocked && !response.proposals.length && !response.executedActions.length;
      const userAnchor = replyToAnchor || focusTaskId
        ? JSON.stringify({ ...(replyToAnchor ? { replyTo: replyToAnchor } : {}), ...(focusTaskId ? { taskId: focusTaskId } : {}) })
        : null;
      const segmentsJson = response.segments?.length ? JSON.stringify(response.segments) : null;
      const assistantAnchor = focusTaskId ? JSON.stringify({ taskId: focusTaskId }) : null;
      ctx.db.run(
        "INSERT INTO assistant_conversation_turns(id,owner_id,conversation_id,role,text,ordinary,answered_at,retention_json,origin,anchor_json) VALUES(?,?,?,'user',?,?,?,?,'owner',?)",
        [questionId,ownerId,id,userText,ordinary,now,JSON.stringify({...retained,conclusion:null}),userAnchor],
      );
      ctx.db.run(
        `INSERT INTO assistant_conversation_turns(id,owner_id,conversation_id,role,text,response_json,ordinary,request_key,request_digest,answered_at,retention_json,origin,segments_json,anchor_json)
         VALUES(?,?,?,'assistant',?,?,?,?,?,?,?,'reply',?,?)`,
        [answerId, ownerId,id,response.reply,JSON.stringify(response),ordinary,requestKey,digest,now,JSON.stringify(retained),segmentsJson,assistantAnchor],
      );
      indexSources(ctx,ownerId,'turn',questionId,retained.refs);
      indexSources(ctx,ownerId,'turn',answerId,retained.refs);
      if (isPrimary) {
        const answerRowid = ctx.db.get<{ rowid: number }>(
          'SELECT rowid FROM assistant_conversation_turns WHERE owner_id=? AND id=?',
          [ownerId, answerId],
        )?.rowid ?? 0;
        ctx.db.run(
          'UPDATE assistant_conversations SET last_read_turn_rowid=MAX(last_read_turn_rowid,?) WHERE owner_id=? AND id=?',
          [answerRowid, ownerId, id],
        );
        maybeRollStreamSummary(ctx, ownerId, id);
        ctx.events.record(ownerId, 'assistant.stream.appended', 'assistant_conversation', id);
      }
      ctx.events.record(ownerId, 'assistant.conversation.updated', 'assistant_conversation', id);
      return response;
    });
  }
  return runAssistantTurn(ctx, ownerId, { ...input, focusTaskId, history }, {
    skillScope: 'chat_' + sha256(JSON.stringify([ownerId, requestKey, digest])),
    autoExecuteDirectL1: isPrimary,
    signal: options?.signal,
    emit: options?.emit,
    complete,
    assertCurrent,
    currentSources: () => [...refs.values()],
    turnSources: () => [...turnRefs.values()],
    observeSources: observeTurn,
    retainConclusion: value => { conclusion=value; },
    related: query => searchAssistantHistory(ctx, ownerId, id, input.message, query, observeTurn),
  });
}

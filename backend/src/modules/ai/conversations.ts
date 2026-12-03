import type { z } from 'zod';
import type { AppContext } from '../../context.js';
import type { Migration } from '../../platform/db/db.js';
import { sha256 } from '../../platform/crypto.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { toBjIso } from '../../platform/time.js';
import { redactSecrets, redactValues } from './redact-secrets.js';
import type { SourceRef } from './source-access.js';
import type { ChatUpdate } from './chat-events.js';
import { datedConclusion, indexSources, retentionStatus, type Retention } from './source-retention.js';
import { protectedAssistantText } from './assistant-privacy.js';
import { checkHardBlockedIntent } from './tools.js';
import { conversationFocus } from './assignment-commands.js';
import {
  AssistantTurnInputSchema,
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

type Input = z.infer<typeof AssistantTurnInputSchema>;
type History = Input['history'];
type Row = { id: string; title: string; updated_at: number };
type Turn = History[number] & { id: string; conversation_id: string; response_json: string | null; retention_json:string|null; answered_at:number|null; request_key:string|null; };
const turnColumns = 'id,conversation_id,role,text,response_json,retention_json,answered_at,request_key';

/** A reply whose sources are gone keeps only its dated conclusion. The process trace keeps its step titles and
 * timings, which carry no source text, and loses the model's reasoning, which may. */
function withdrawn(stored: AssistantTurnResponse, reply: string): AssistantTurnResponse {
  const { activity, ...rest } = stored;
  return { ...rest, reply, citations:[], proposals:[], executedActions:[], blocked:null,
    ...(activity && { activity: { ...activity, thinking: null } }) };
}

function projectTurn(ctx: AppContext, owner: string, turn: Turn, observe?: (refs:SourceRef[])=>void) {
  const stored = turn.response_json ? JSON.parse(turn.response_json) as AssistantTurnResponse : undefined;
  const retention: Retention | undefined = turn.retention_json ? JSON.parse(turn.retention_json) : undefined;
  if (retention && !retention.retired && retentionStatus(ctx,owner,retention.refs)==='readable') {
    observe?.(retention.refs);
    const response = stored && refreshAssistantResponse(ctx,owner,stored);
    return {id:turn.id,role:turn.role,text:response?.reply ?? redactSecrets(turn.text),...(response && {response})};
  }
  // Historical imports do not have a reliable response date or a separately retained private conclusion.
  const text = turn.role==='assistant' ? datedConclusion(retention?.conclusion ?? null,turn.answered_at) : undisclosed;
  const response:AssistantTurnResponse|undefined = stored && withdrawn(stored,text);
  if (retention && !retention.retired && retentionStatus(ctx,owner,retention.refs)==='revoked') {
    const json = response ? JSON.stringify(response) : null;
    const updated = ctx.db.run('UPDATE assistant_conversation_turns SET text=?,response_json=?,retention_json=? WHERE owner_id=? AND id=?',
      [text,json,JSON.stringify({...retention,retired:true}),owner,turn.id]);
    if (turn.request_key && json) ctx.db.run("UPDATE idempotency_keys SET response_body=? WHERE owner_id=? AND key=? AND route='/v1/ai/assistant/turn' AND status_code=200",
      [json,owner,turn.request_key]);
    if (updated.changes && turn.role === 'assistant')
      ctx.events.record(owner, 'assistant.conversation.updated', 'assistant_conversation', turn.conversation_id);
  }
  return {id:turn.id,role:turn.role,text,...(response && {response})};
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
  const row = ctx.db.get<Row>('SELECT id,title,updated_at FROM assistant_conversations WHERE owner_id=? AND id=?', [ownerId, id]);
  if (!row) throw Errors.notFound('对话');
  return row;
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
  const id = input.conversationId ?? newId('ach');
  if (input.conversationId) header(ctx, ownerId, id);
  // An existing server conversation is authoritative. Old clients can bring their session-only
  // transcript on the first turn, but cannot inject it into another or impersonate a stored turn.
  const refs = new Map<string,SourceRef>();
  const observe = (items:SourceRef[]) => { for (const item of items) refs.set(JSON.stringify(item),item); };
  let conclusion:string|null = null;
  const recent = input.conversationId ? ctx.db.all<Turn>(
    `SELECT ${turnColumns} FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=?
      AND (response_json IS NULL OR response_json->>'blocked' IS NULL) ORDER BY rowid DESC LIMIT 12`, [ownerId, id],
  ).reverse().map(turn=>projectTurn(ctx,ownerId,turn,observe)) : input.history.map(turn=>turn.role==='assistant' ? { ...turn, text: datedConclusion(null,null) } : turn);
  const history = safeHistory(ctx, ownerId, recent);

  function assertCurrent() {
    options?.signal?.throwIfAborted();
    options?.assertSession?.();
    if (retentionStatus(ctx,ownerId,[...refs.values()]) !== 'readable') {
      throw Errors.conflict('ASSISTANT_SOURCE_CHANGED','原件或授权已变化，请重新核对。');
    }
    if (input.conversationId) header(ctx, ownerId, id);
  }

  function complete(makeReply: () => AssistantTurnResponse) {
    return ctx.db.tx(() => {
      assertCurrent(); // A model call can race deletion of either the open conversation or recalled material.
      const raced = savedReply();
      if (raced) return raced;
      const response = { ...refreshAssistantResponse(ctx, ownerId, makeReply()), conversationId: id };
      const safeUserText = response.tierUsed !== 'L3';
      const userText = safeUserText ? redactSecrets(input.message) : undisclosed;
      const retained:Retention = { refs:[...refs.values()],conclusion:conclusion && redactSecrets(conclusion) };
      const now = Date.now();
      if (!input.conversationId) {
        const candidate = safeUserText ? (history.find(t => t.role === 'user')?.text ?? userText) : null;
        const title = safeTitleFromText(ctx, ownerId, candidate) ?? genericTitle;
        ctx.db.run('INSERT INTO assistant_conversations(id,owner_id,title,updated_at) VALUES(?,?,?,?)', [id, ownerId, title, now]);
        for (const turn of history) {
          ctx.db.run('INSERT INTO assistant_conversation_turns(id,owner_id,conversation_id,role,text,ordinary,retention_json) VALUES(?,?,?,?,?,0,?)',
            [newId('att'), ownerId, id, turn.role, turn.role==='assistant'?datedConclusion(null,null):turn.text,turn.role==='user' && !refs.size ? JSON.stringify({refs:[],conclusion:null}):null]);
        }
      } else ctx.db.run('UPDATE assistant_conversations SET updated_at=? WHERE id=? AND owner_id=?', [now, id, ownerId]);
      const ordinary = safeUserText && response.tierUsed === 'L0' && !response.blocked && !response.proposals.length && !response.executedActions.length;
      const questionId=newId('att'), answerId=newId('att');
      ctx.db.run("INSERT INTO assistant_conversation_turns(id,owner_id,conversation_id,role,text,ordinary,answered_at,retention_json) VALUES(?,?,?,'user',?,?,?,?)",
        [questionId,ownerId,id,userText,ordinary,now,JSON.stringify({...retained,conclusion:null})]);
      ctx.db.run(`INSERT INTO assistant_conversation_turns(id,owner_id,conversation_id,role,text,response_json,ordinary,request_key,request_digest,answered_at,retention_json)
        VALUES(?,?,?,'assistant',?,?,?,?,?,?,?)`, [answerId, ownerId,id,response.reply,JSON.stringify(response),ordinary,requestKey,digest,now,JSON.stringify(retained)]);
      indexSources(ctx,ownerId,'turn',questionId,retained.refs);
      indexSources(ctx,ownerId,'turn',answerId,retained.refs);
      ctx.events.record(ownerId, 'assistant.conversation.updated', 'assistant_conversation', id);
      return response;
    });
  }
  const focusTaskId = input.focusTaskId ?? (input.conversationId ? conversationFocus(ctx, ownerId, id, input.message) : undefined);
  return runAssistantTurn(ctx, ownerId, { ...input, focusTaskId, history }, {
    skillScope: 'chat_' + sha256(JSON.stringify([ownerId, requestKey, digest])),
    signal: options?.signal,
    emit: options?.emit,
    complete,
    assertCurrent,
    currentSources: () => [...refs.values()],
    observeSources: observe,
    retainConclusion: value => { conclusion=value; },
    related: query => searchAssistantHistory(ctx, ownerId, id, input.message, query, observe),
  });
}

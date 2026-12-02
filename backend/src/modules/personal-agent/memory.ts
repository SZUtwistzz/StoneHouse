import type { AppContext } from '../../context.js';
import { newId } from '../../platform/ids.js';
import type { SourceRef } from '../ai/source-access.js';
import { indexSources, retentionStatus } from '../ai/source-retention.js';
import {
  digest,
  dreamLabel,
  ownerEndorses,
  resolveDreamRecord,
  type DreamRecord,
  type MemoryEvidence,
} from './dream-evidence.js';

export type MemoryKind = 'playbook' | 'knowledge_link' | 'lesson';
type MemoryRow = {
  id: string;
  owner_id: string;
  kind: MemoryKind;
  summary: string;
  confidence: number;
  evidence: string;
  topic_hash: string;
  evidence_hash: string;
  generation: string;
  last_used_at: number | null;
  updated_at: number;
};
type MemoryState = 'readable' | 'unavailable' | 'revoked';
const day = 86_400_000;
const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
const sameSource = (e: MemoryEvidence) => JSON.stringify([e.domain, e.key]);

export function originalsState(ctx: AppContext, owner: string, evidence: MemoryEvidence[]): MemoryState {
  let unavailable = false;
  for (const e of evidence) {
    const state = retentionStatus(ctx, owner, e.refs);
    if (state === 'revoked') return state;
    if (state === 'unavailable') {
      unavailable = true;
      continue;
    }
    if (resolveDreamRecord(ctx, owner, e)?.pointer.digest !== e.digest) return 'revoked';
  }
  return unavailable ? 'unavailable' : 'readable';
}

function stateOf(ctx: AppContext, row: MemoryRow): MemoryState {
  if (
    Math.max(row.last_used_at ?? 0, row.updated_at) < ctx.clock.now() - 90 * day ||
    row.updated_at < ctx.clock.now() - 180 * day
  )
    return 'revoked';
  return originalsState(ctx, row.owner_id, JSON.parse(row.evidence));
}

// SourceRef also fences previously generated work when the owner forgets an entry, a cited project
// becomes private, or a course, ledger, health or location fact changes without a permission change.
export function memorySourceStatus(ctx: AppContext, owner: string, ref: SourceRef): MemoryState {
  if (ref.kind === 'dream_source') {
    const d = ctx.db.get<{ evidence: string; generation: string }>(
      'SELECT evidence,generation FROM personal_agent_dream_discoveries WHERE owner_id=? AND id=?',
      [owner, ref.id],
    );
    if (!d || !d.generation || d.generation !== ref.generation) return 'revoked';
    return originalsState(ctx, owner, JSON.parse(d.evidence));
  }
  const row = ctx.db.get<MemoryRow>('SELECT * FROM personal_agent_memory WHERE owner_id=? AND id=?', [owner, ref.id]);
  if (!row || ref.ownerId !== owner || row.generation !== ref.generation) return 'revoked';
  return stateOf(ctx, row);
}
export function purgeDreamSource(
  ctx: AppContext,
  owner: string,
  id: string,
  target: 'memory' | 'dream_feedback' | 'dream_source',
) {
  if (target === 'dream_source') {
    const d = ctx.db.get<{
      id: string;
      evidence: string;
      logical_key: string;
      generation: string;
      outbox_id: string | null;
    }>('SELECT * FROM personal_agent_dream_discoveries WHERE owner_id=? AND id=?', [owner, id]);
    if (!d?.generation || originalsState(ctx, owner, JSON.parse(d.evidence)) !== 'revoked') return;
    ctx.db.tx(() => {
      // The owner may already have accepted this discovery. Only its outstanding preview and
      // its unsent neutral notification are withdrawn; any later derivative revalidates the ref.
      ctx.db.run(
        `UPDATE ai_proposals SET status='cancelled',summary='来源当前不可用',diff_json='[]',
        payload_json=json_object('_sourceRefs',json_extract(payload_json,'$._sourceRefs'))
        WHERE owner_id=? AND status IN ('pending','expired') AND id IN (
          SELECT proposal_id FROM personal_agent_suggestions WHERE owner_id=? AND logical_key=?)`,
        [owner, owner, d.logical_key],
      );
      if (d.outbox_id)
        ctx.db.run('DELETE FROM personal_agent_outbox WHERE owner_id=? AND id=? AND delivered_at IS NULL', [
          owner,
          d.outbox_id,
        ]);
      ctx.db.run(
        "UPDATE personal_agent_dream_discoveries SET evidence='[]',generation='',outbox_id=NULL WHERE owner_id=? AND id=?",
        [owner, id],
      );
      ctx.db.run("DELETE FROM housebot_source_uses WHERE owner_id=? AND target='dream_source' AND target_id=?", [owner, id]);
    });
    return;
  }
  if (target === 'dream_feedback') {
    const f = ctx.db.get<{ source_refs: string }>(
      'SELECT source_refs FROM personal_agent_dream_feedback WHERE owner_id=? AND id=?',
      [owner, id],
    );
    if (f && retentionStatus(ctx, owner, JSON.parse(f.source_refs)) === 'revoked')
      ctx.db.run('DELETE FROM personal_agent_dream_feedback WHERE owner_id=? AND id=?', [owner, id]);
    return;
  }
  const row = ctx.db.get<MemoryRow>('SELECT * FROM personal_agent_memory WHERE owner_id=? AND id=?', [owner, id]);
  if (row && stateOf(ctx, row) === 'revoked')
    ctx.db.run('DELETE FROM personal_agent_memory WHERE owner_id=? AND id=?', [owner, id]);
}

function readableRows(ctx: AppContext, owner: string) {
  return ctx.db
    .all<MemoryRow>('SELECT * FROM personal_agent_memory WHERE owner_id=? ORDER BY updated_at DESC,id', [owner])
    .filter((row) => {
      const state = stateOf(ctx, row);
      if (state === 'revoked')
        ctx.db.run('DELETE FROM personal_agent_memory WHERE owner_id=? AND id=? AND generation=?', [
          owner,
          row.id,
          row.generation,
        ]);
      return state === 'readable';
    });
}
export function listMemory(ctx: AppContext, owner: string) {
  return readableRows(ctx, owner).map((row) => ({
    id: row.id,
    kind: row.kind,
    summary: row.summary,
    confidence: row.confidence,
    sources: (JSON.parse(row.evidence) as MemoryEvidence[]).map((e) => ({ label: dreamLabel(e.domain), href: e.href })),
    lastUsedAt: row.last_used_at,
    updatedAt: row.updated_at,
  }));
}

export function forgetMemory(ctx: AppContext, owner: string, id: string): boolean {
  return ctx.db.tx(() => {
    const row = ctx.db.get<MemoryRow>('SELECT * FROM personal_agent_memory WHERE owner_id=? AND id=?', [owner, id]);
    if (!row) return false;
    ctx.db.run(
      `INSERT OR IGNORE INTO personal_agent_forgotten SELECT owner_id,fingerprint FROM personal_agent_memory_keys
      WHERE owner_id=? AND memory_id=?`,
      [owner, id],
    );
    for (const hash of [row.topic_hash, row.evidence_hash])
      ctx.db.run('INSERT OR IGNORE INTO personal_agent_forgotten VALUES(?,?)', [owner, hash]);
    ctx.db.run('DELETE FROM personal_agent_memory WHERE owner_id=? AND id=?', [owner, id]);
    ctx.events.record(owner, 'assistant.memory.forgotten', 'memory', id);
    return true;
  });
}

export function retainDreamMemory(
  ctx: AppContext,
  owner: string,
  kind: MemoryKind,
  when: string,
  summary: string,
  confidence: number,
  records: DreamRecord[],
): boolean {
  if (!ownerEndorses(kind, records)) return false;
  const incoming = records.map((r) => r.pointer);
  const topic = digest([kind, normalize(when)]);
  const group = digest([kind, incoming.map(sameSource).sort()]);
  return ctx.db.tx(() => {
    if (
      originalsState(ctx, owner, incoming) !== 'readable' ||
      ctx.db.get('SELECT 1 FROM personal_agent_forgotten WHERE owner_id=? AND fingerprint IN (?,?)', [owner, topic, group])
    )
      return false;
    // The most recent extraction alone supports the new summary. Older clickable evidence is
    // retained only while readable, and can never push one of its actual inputs out of the row.
    const matches = ctx.db.all<MemoryRow>(
      `SELECT * FROM personal_agent_memory WHERE owner_id=? AND kind=? AND id IN (
      SELECT memory_id FROM personal_agent_memory_keys WHERE owner_id=? AND fingerprint IN (?,?))
      ORDER BY updated_at DESC,id`,
      [owner, kind, owner, topic, group],
    );
    const prev = matches.find((m) => stateOf(ctx, m) === 'readable');
    const evidence = new Map(incoming.map((e) => [sameSource(e), e]));
    if (prev)
      for (const e of JSON.parse(prev.evidence) as MemoryEvidence[])
        if (!evidence.has(sameSource(e)) && evidence.size < 8) evidence.set(sameSource(e), e);
    const pointers = [...evidence.values()];
    const generation = digest([summary, pointers]);
    const id = prev?.id ?? newId('mem');
    const at = ctx.clock.now();
    const keys = new Set([topic, group]);
    for (const m of matches)
      for (const k of ctx.db.all<{ fingerprint: string }>(
        'SELECT fingerprint FROM personal_agent_memory_keys WHERE owner_id=? AND memory_id=?',
        [owner, m.id],
      ))
        keys.add(k.fingerprint);
    for (const m of matches)
      if (m.id !== id) ctx.db.run('DELETE FROM personal_agent_memory WHERE owner_id=? AND id=?', [owner, m.id]);
    ctx.db.run(
      `INSERT INTO personal_agent_memory(id,owner_id,kind,summary,confidence,evidence,topic_hash,evidence_hash,generation,last_used_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,confidence=excluded.confidence,evidence=excluded.evidence,
      topic_hash=excluded.topic_hash,evidence_hash=excluded.evidence_hash,generation=excluded.generation,updated_at=excluded.updated_at`,
      [
        id,
        owner,
        kind,
        summary,
        confidence,
        JSON.stringify(pointers),
        topic,
        group,
        generation,
        prev?.last_used_at ?? null,
        at,
      ],
    );
    ctx.db.run("DELETE FROM housebot_source_uses WHERE owner_id=? AND target='memory' AND target_id=?", [owner, id]);
    indexSources(
      ctx,
      owner,
      'memory',
      id,
      pointers.flatMap((p) => p.refs),
    );
    for (const e of pointers)
      if (!e.refs.some((ref) => ref.id === e.key))
        ctx.db.run(`INSERT OR IGNORE INTO housebot_source_uses VALUES(?,?,?,?,?,'memory',?)`, [
          owner,
          'dream_' + e.domain,
          e.key,
          e.account ?? '',
          '',
          id,
        ]);
    for (const hash of keys) ctx.db.run('INSERT OR IGNORE INTO personal_agent_memory_keys VALUES(?,?,?)', [owner, hash, id]);
    ctx.db.run(
      `DELETE FROM personal_agent_memory WHERE owner_id=? AND id IN (
      SELECT id FROM personal_agent_memory WHERE owner_id=? ORDER BY MAX(updated_at,COALESCE(last_used_at,0)) DESC,confidence DESC,id LIMIT -1 OFFSET 64)`,
      [owner, owner],
    );
    return !prev || generation !== prev.generation;
  });
}

export function pruneDreamMemory(ctx: AppContext, owner: string) {
  // Feedback quoted from an owner's revision is bounded by the same absolute retention horizon.
  ctx.db.run('DELETE FROM personal_agent_dream_feedback WHERE owner_id=? AND created_at<?', [
    owner,
    ctx.clock.now() - 180 * day,
  ]);
  readableRows(ctx, owner);
}

const common = new Set([
  '整理',
  '核对',
  '资料',
  '任务',
  '工作',
  '需要',
  '时候',
  '进行',
  '再次',
  '请帮',
  '检查',
  '查看',
  '这次',
  '之前',
  '一下',
  'the',
  'and',
  'for',
  'with',
]);
function words(text: string) {
  const terms = new Set<string>();
  for (const match of text
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/[\p{Script=Han}]+|[a-z0-9]{2,}/gu)) {
    const word = match[0];
    if (/^[a-z0-9]/.test(word)) {
      if (!common.has(word)) terms.add(word);
      continue;
    }
    for (let i = 1; i < word.length; i++) {
      const term = word.slice(i - 1, i + 1);
      if (!common.has(term)) terms.add(term);
    }
  }
  return terms;
}

// The Pi preference channel revalidates these refs again before every model/tool call.
// Reading the settings page never counts as actually using a memory.
export function recallMemory(ctx: AppContext, owner: string, taskText: string) {
  const terms = words(taskText);
  if (!terms.size) return [];
  return ctx.db.tx(() => {
    const matches = readableRows(ctx, owner)
      .map((row) => {
        const score = [...words(row.summary)].filter((term) => terms.has(term)).length;
        return { row, score };
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score || b.row.confidence - a.row.confidence || b.row.updated_at - a.row.updated_at)
      .slice(0, 3);
    return matches.map(({ row }) => {
      ctx.db.run('UPDATE personal_agent_memory SET last_used_at=? WHERE owner_id=? AND id=?', [
        ctx.clock.now(),
        owner,
        row.id,
      ]);
      const refs = (JSON.parse(row.evidence) as MemoryEvidence[]).flatMap((e) => e.refs);
      const sourceRefs: SourceRef[] = [{ ownerId: owner, kind: 'memory', id: row.id, generation: row.generation }, ...refs];
      return {
        key: '以往经验 · ' + { lesson: '修订经验', knowledge_link: '关联资料', playbook: '处理步骤' }[row.kind],
        value: row.summary,
        sourceRefs,
      };
    });
  });
}

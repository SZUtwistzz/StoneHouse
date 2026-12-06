import type { AppContext } from '../../context.js';
import { blobToVector, EmbeddingUnavailableError, vectorToBlob } from '../../platform/embeddings.js';
import { newId } from '../../platform/ids.js';
import { redactSecrets } from '../ai/redact-secrets.js';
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
import { bodyLines, effectiveRefs, readableMemoryFiles } from './memory-files.js';
import { protectedText } from './pi-guard.js';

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

export function readableRows(ctx: AppContext, owner: string) {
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

export type MemoryQueryVector = { model: string; vector: Float32Array } | null;
export const RECALL_WEIGHTS = { semantic: 0.55, lexical: 0.3, recency: 0.1, salience: 0.05 } as const;
/** Below this cosine a memory with no shared term is not relevant, whatever its recency. */
export const SEMANTIC_FLOOR = 0.45;

export function memoryTerms(text: string) {
  return words(text);
}
function lexicalOverlap(query: Set<string>, text: string) {
  if (!query.size) return 0;
  let shared = 0;
  for (const term of words(text)) if (query.has(term)) shared++;
  return shared / query.size;
}
function cosine(a: Float32Array, b: Float32Array) {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return dot;
}
/** Confidence and how often the memory proved useful, both in [0, 1]. */
const salience = (confidence: number, hits: number) => 0.5 * confidence + 0.5 * Math.min(1, Math.log1p(hits) / Math.log1p(20));

/**
 * The query vector, when an embedding provider is configured and the text may leave the process.
 * External providers never see a tainted turn's query or protected text. Null keeps lexical recall.
 */
export async function memoryQueryVector(ctx: AppContext, owner: string, text: string, tainted: boolean): Promise<MemoryQueryVector> {
  const provider = ctx.hybrid.vectors?.provider;
  if (!provider) return null;
  if (provider.external && (tainted || protectedText(ctx, owner, text))) return null;
  const vector = await ctx.hybrid.embedQuery(redactSecrets(text).slice(0, 1000));
  return vector ? { model: provider.id, vector } : null;
}

/** Embeds Tier-2 files whose text changed. Files with protected text or third-party lineage stay local-only. */
export async function refreshMemoryVectors(ctx: AppContext, owner: string): Promise<number> {
  const provider = ctx.hybrid.vectors?.provider;
  if (!provider) return 0;
  const stale = ctx.db.tx(() =>
    readableMemoryFiles(ctx, owner).filter((f) => {
      const text = f.title + '\n' + f.content;
      if (
        provider.external &&
        (protectedText(ctx, owner, text) || effectiveRefs(ctx, owner, f).some((r) => ['email', 'message', 'conversation', 'dream_source'].includes(r.kind)))
      )
        return false;
      const row = ctx.db.get<{ content_sha256: string }>(
        'SELECT v.content_sha256 FROM personal_agent_memory_vectors v JOIN personal_agent_memory_files f USING(owner_id,path) WHERE v.owner_id=? AND v.path=? AND v.model=? AND v.content_sha256=f.content_sha256',
        [owner, f.path, provider.id],
      );
      return !row;
    }),
  );
  if (!stale.length) return 0;
  try {
    const vectors = await provider.embed(stale.map((f) => redactSecrets(f.title + '\n' + f.content)), 'document', AbortSignal.timeout(15_000));
    ctx.db.tx(() => {
      stale.forEach((f, i) => {
        const v = vectors[i];
        const live = ctx.db.get<{ content_sha256: string }>('SELECT content_sha256 FROM personal_agent_memory_files WHERE owner_id=? AND path=?', [owner, f.path]);
        if (!v || !live) return;
        ctx.db.run(
          `INSERT INTO personal_agent_memory_vectors VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,path,model) DO UPDATE SET
          dims=excluded.dims,content_sha256=excluded.content_sha256,vector=excluded.vector,updated_at=excluded.updated_at`,
          [owner, f.path, provider.id, v.length, live.content_sha256, vectorToBlob(v), ctx.clock.now()],
        );
      });
    });
    return stale.length;
  } catch (err) {
    ctx.log.warn({ code: err instanceof EmbeddingUnavailableError ? err.code : 'embedding_failed' }, '长期记忆向量暂未更新，召回使用词面匹配');
    return 0;
  }
}

type Recalled = { key: string; value: string; sourceRefs: SourceRef[]; path?: string; score: number };

/**
 * Hybrid recall over Tier-2 files and legacy rows Dreaming has not organized yet:
 * 0.55 semantic + 0.30 lexical + 0.10 recency + 0.05 salience. A memory must share a term
 * with the task, or clear SEMANTIC_FLOOR, before recency and salience can rank it.
 * The Pi preference channel revalidates the returned refs before every model/tool call.
 * Reading the settings page never counts as actually using a memory.
 */
export function scoreMemory(ctx: AppContext, owner: string, taskText: string, query: MemoryQueryVector = null, limit = 3): Recalled[] {
  const terms = words(taskText);
  if (!terms.size && !query) return [];
  const now = ctx.clock.now();
  const files = readableMemoryFiles(ctx, owner).filter((f) => f.tier === 2);
  const covered = new Set(files.flatMap((f) => f.lines.map((l) => l.memoryId)));
  const vectors = new Map<string, Float32Array>();
  if (query)
    for (const v of ctx.db.all<{ path: string; vector: Uint8Array }>(
      `SELECT v.path,v.vector FROM personal_agent_memory_vectors v JOIN personal_agent_memory_files f USING(owner_id,path)
      WHERE v.owner_id=? AND v.model=? AND v.content_sha256=f.content_sha256`,
      [owner, query.model],
    ))
      vectors.set(v.path, blobToVector(v.vector));
  const score = (lexical: number, semantic: number, updatedAt: number, confidence: number, hits: number) => {
    if (lexical === 0 && semantic < SEMANTIC_FLOOR) return null;
    const recency = Math.exp(-Math.max(0, now - updatedAt) / day / 60);
    return (
      RECALL_WEIGHTS.semantic * semantic +
      RECALL_WEIGHTS.lexical * lexical +
      RECALL_WEIGHTS.recency * recency +
      RECALL_WEIGHTS.salience * salience(confidence, hits)
    );
  };
  const out: (Recalled & { confidence: number; updatedAt: number })[] = [];
  for (const f of files) {
    const vector = vectors.get(f.path);
    const s = score(
      lexicalOverlap(terms, f.title + '\n' + f.content),
      query && vector ? cosine(query.vector, vector) : 0,
      f.updatedAt,
      f.confidence,
      f.recallHits,
    );
    if (s === null) continue;
    const lines = bodyLines(f.content);
    const best = lines.reduce((a, b) => (lexicalOverlap(terms, b) > lexicalOverlap(terms, a) ? b : a), lines[0] ?? f.title);
    out.push({
      key: '长期记忆 · ' + f.title + ' · ' + f.path,
      value: best,
      path: f.path,
      sourceRefs: effectiveRefs(ctx, owner, f),
      score: s,
      confidence: f.confidence,
      updatedAt: f.updatedAt,
    });
  }
  for (const row of readableRows(ctx, owner)) {
    if (covered.has(row.id)) continue;
    const s = score(lexicalOverlap(terms, row.summary), 0, row.updated_at, row.confidence, 0);
    if (s === null) continue;
    const refs = (JSON.parse(row.evidence) as MemoryEvidence[]).flatMap((e) => e.refs);
    out.push({
      key: '以往经验 · ' + { lesson: '修订经验', knowledge_link: '关联资料', playbook: '处理步骤' }[row.kind],
      value: row.summary,
      sourceRefs: [{ ownerId: owner, kind: 'memory', id: row.id, generation: row.generation }, ...refs],
      score: s,
      confidence: row.confidence,
      updatedAt: row.updated_at,
    });
  }
  return out
    .sort((a, b) => b.score - a.score || b.confidence - a.confidence || b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

export function recallMemory(ctx: AppContext, owner: string, taskText: string, query: MemoryQueryVector = null) {
  return ctx.db.tx(() =>
    scoreMemory(ctx, owner, taskText, query).map((hit) => {
      const now = ctx.clock.now();
      if (hit.path)
        ctx.db.run('UPDATE personal_agent_memory_files SET recall_hits=recall_hits+1,last_used_at=? WHERE owner_id=? AND path=?', [
          now,
          owner,
          hit.path,
        ]);
      // A file hit is also a use of every Dreaming row it carries, so their own horizon keeps moving.
      for (const ref of hit.sourceRefs)
        if (ref.kind === 'memory')
          ctx.db.run('UPDATE personal_agent_memory SET last_used_at=? WHERE owner_id=? AND id=?', [now, owner, ref.id]);
      return { key: hit.key, value: hit.value, sourceRefs: hit.sourceRefs };
    }),
  );
}

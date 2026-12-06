import type { AppContext } from '../../context.js';
import { memoryTerms, readableRows } from './memory.js';
import {
  bodyLines,
  FILE_LIMIT,
  GLOBAL_LIMIT,
  GLOBAL_PATH,
  MAX_FILES,
  memoryTextProblem,
  parseMemoryPath,
  purgeMemoryFile,
  readableMemoryFiles,
  slugFor,
  storeMemoryFile,
  type DreamLine,
  type MemoryFile,
} from './memory-files.js';

export type OrganizerOp =
  | 'create'
  | 'append'
  | 'merge'
  | 'supersede'
  | 'promote'
  | 'demote'
  | 'skip_budget'
  | 'skip_guard';
export interface OrganizerReport {
  committed: boolean;
  reason?: string;
  ops: { op: OrganizerOp; path: string; memoryId?: string }[];
  retired: string[];
}

const day = 86_400_000;
const DIR = { playbook: 'playbooks', lesson: 'lessons', knowledge_link: 'entities' } as const;
const SECTION = '## 常用经验（夜间整理）';
const HEADING = '# 长期记忆总览';
const SAME_FILE = 0.5;
const SAME_TOPIC = 0.6;
const DUPLICATE = 0.85;
const PROMOTE_HITS = 3;
const PROMOTE_WINDOW = 30 * day;

/** Overlap coefficient over the recall terms: robust to one side being a longer phrasing. */
export function similarity(a: string, b: string) {
  const x = memoryTerms(a);
  const y = memoryTerms(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return shared / Math.min(x.size, y.size);
}
/** Jaccard over the same terms: a rewrite only counts as a duplicate when neither side adds much. */
function sameClaim(a: string, b: string) {
  const x = memoryTerms(a);
  const y = memoryTerms(b);
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  const union = x.size + y.size - shared;
  return union > 0 && shared / union >= DUPLICATE;
}
const topicOf = (summary: string) => summary.split(/[，,]/)[0]!.trim();
const bullet = (line: string) => '- ' + line;

type Staged = MemoryFile & { op?: OrganizerOp; reasons: string[] };
type Row = ReturnType<typeof readableRows>[number];

/**
 * Stage 2 + 3 of Dreaming. Works on an in-memory copy of the readable /memories tree:
 * merges near-duplicates, supersedes an older rule on the same topic instead of keeping both,
 * and promotes Tier-2 files that keep proving useful into global.md (demoting stale ones).
 * Every line is re-gated, every budget re-checked, and only then is the copy written, inside
 * the caller's transaction. Any invariant failure discards the whole copy.
 */
export function organizeMemory(ctx: AppContext, owner: string): OrganizerReport {
  const now = ctx.clock.now();
  const live = readableMemoryFiles(ctx, owner);
  const staged = new Map<string, Staged>(live.map((f) => [f.path, { ...f, lines: [...f.lines], sourceRefs: [...f.sourceRefs], reasons: [] }]));
  const report: OrganizerReport = { committed: false, ops: [], retired: [] };
  const rows = readableRows(ctx, owner);
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Readable files only carry lines whose row generation still matches, so a changed row is simply unplaced.
  const placed = new Set([...staged.values()].flatMap((f) => f.lines.map((l) => l.memoryId)));
  const retire = new Set<string>();

  const mark = (file: Staged, op: OrganizerOp, memoryId?: string) => {
    file.op = file.op === 'create' ? 'create' : op;
    file.reasons.push(op);
    report.ops.push({ op, path: file.path, ...(memoryId ? { memoryId } : {}) });
  };
  const replaceLine = (file: Staged, old: string, next: DreamLine) => {
    file.content = file.content
      .split('\n')
      .map((c) => (/^\s*[-*]/.test(c) && c.replace(/^\s*[-*]\s+/, '').trim() === old ? bullet(next.line) : c))
      .join('\n');
    const displaced = file.lines.filter((l) => l.line === old);
    file.lines = [...file.lines.filter((l) => l.line !== old), next];
    for (const l of displaced) if (l.memoryId !== next.memoryId) retire.add(l.memoryId);
  };

  const pending = rows
    .filter((r) => !placed.has(r.id))
    .sort((a, b) => a.updated_at - b.updated_at || a.id.localeCompare(b.id));
  for (const row of pending) place(row);

  function place(row: Row) {
    const line: DreamLine = { memoryId: row.id, generation: row.generation, line: row.summary };
    const dir = DIR[row.kind];
    const topic = topicOf(row.summary);
    // A row re-extracted from evidence that already lost to a newer rule must not flip it back.
    if (memoryTextProblem(ctx, owner, row.summary) || ctx.db.get('SELECT 1 FROM personal_agent_forgotten WHERE owner_id=? AND fingerprint=?', [owner, row.evidence_hash])) {
      report.ops.push({ op: 'skip_guard', path: '/memories/' + dir, memoryId: row.id });
      return;
    }
    const candidates = [...staged.values()]
      .filter((f) => f.tier === 2 && f.path.startsWith('/memories/' + dir + '/'))
      .map((f) => ({ f, s: Math.max(similarity(f.title, topic), similarity(f.title, row.summary)) }))
      .filter((c) => c.s >= SAME_FILE)
      .sort((a, b) => b.s - a.s);
    const target = candidates[0]?.f;
    if (target) {
      const rival = bodyLines(target.content)
        .map((text) => ({ text, s: similarity(topicOf(text), topic) }))
        .filter((c) => c.s >= SAME_TOPIC)
        .sort((a, b) => b.s - a.s)[0];
      const next = rival ? target.content : target.content + '\n' + bullet(row.summary);
      if (next.length > FILE_LIMIT) {
        report.ops.push({ op: 'skip_budget', path: target.path, memoryId: row.id });
        return;
      }
      if (rival) {
        replaceLine(target, rival.text, line);
        mark(target, sameClaim(rival.text, row.summary) ? 'merge' : 'supersede', row.id);
      } else {
        target.content = next;
        target.lines.push(line);
        mark(target, 'append', row.id);
      }
      target.confidence = Math.max(target.confidence, row.confidence);
      return;
    }
    if (staged.size >= MAX_FILES) {
      report.ops.push({ op: 'skip_budget', path: '/memories/' + dir, memoryId: row.id });
      return;
    }
    let slug = slugFor(topic);
    for (let n = 2; staged.has(`/memories/${dir}/${slug}.md`); n++) slug = slugFor(topic).slice(0, 36) + '-' + n;
    const path = `/memories/${dir}/${slug}.md`;
    const parsed = parseMemoryPath(path);
    if (parsed.type !== 'file') return;
    const file: Staged = {
      path,
      kind: parsed.kind,
      tier: 2,
      title: topic,
      content: '# ' + topic + '\n' + bullet(row.summary),
      confidence: row.confidence,
      lines: [line],
      sourceRefs: [],
      recallHits: 0,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
      reasons: [],
    };
    staged.set(path, file);
    mark(file, 'create', row.id);
  }

  promote();

  function promote() {
    const global = staged.get(GLOBAL_PATH);
    // The heading Dreaming adds itself is not owner content; without promoted lines the file goes.
    const head = (global?.content.split(SECTION)[0] ?? '').trim();
    const ownerPart = head === HEADING ? '' : head;
    const before = new Set(
      (global?.content.split(SECTION)[1] ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('- ')),
    );
    const promoted: { text: string; line?: DreamLine; file: Staged }[] = [];
    let budget = GLOBAL_LIMIT - (ownerPart || HEADING).length - SECTION.length - 4;
    for (const f of [...staged.values()]
      .filter((f) => f.tier === 2 && f.recallHits >= PROMOTE_HITS && (f.lastUsedAt ?? 0) >= now - PROMOTE_WINDOW && f.confidence >= 0.7)
      .sort((a, b) => b.recallHits - a.recallHits || a.path.localeCompare(b.path))) {
      const first = bodyLines(f.content)[0];
      if (!first) continue;
      const text = `${first}（详见 ${f.path}）`;
      if (text.length + 3 > budget) continue;
      budget -= text.length + 3;
      promoted.push({ text, line: f.lines.find((l) => l.line === first), file: f });
    }
    const after = new Set(promoted.map((p) => '- ' + p.text));
    if ([...before].every((l) => after.has(l)) && before.size === after.size) return;
    for (const p of promoted) if (!before.has('- ' + p.text)) report.ops.push({ op: 'promote', path: p.file.path });
    for (const l of before) if (!after.has(l)) report.ops.push({ op: 'demote', path: GLOBAL_PATH });
    const content = [ownerPart || HEADING, ...(promoted.length ? ['', SECTION, ...after] : [])].join('\n');
    const lines = promoted.flatMap((p) => (p.line ? [{ ...p.line, line: p.text }] : []));
    const refs = promoted.flatMap((p) => (p.line ? [] : p.file.sourceRefs));
    if (!promoted.length && !ownerPart) {
      if (global) staged.set(GLOBAL_PATH, { ...global, content: '', lines: [], op: 'demote', reasons: ['demote'] });
      return;
    }
    staged.set(GLOBAL_PATH, {
      ...(global ?? {
        path: GLOBAL_PATH,
        kind: 'global' as const,
        tier: 1 as const,
        title: '长期记忆总览',
        confidence: 1,
        recallHits: 0,
        lastUsedAt: null,
        createdAt: now,
        updatedAt: now,
        sourceRefs: [],
        lines: [],
        content: '',
      }),
      content,
      lines: [...(global?.lines.filter((l) => ownerPart.includes(l.line)) ?? []), ...lines],
      sourceRefs: [...(global?.sourceRefs ?? []), ...refs],
      op: global ? 'promote' : 'create',
      reasons: ['promote'],
    });
  }

  // Stage 3: deterministic gates over the whole copy before anything is written.
  const changed = [...staged.values()].filter((f) => f.op);
  const total = [...staged.values()].filter((f) => f.content).length;
  for (const f of changed) {
    if (!f.content) continue;
    const limit = f.tier === 1 ? GLOBAL_LIMIT : FILE_LIMIT;
    const problem =
      parseMemoryPath(f.path).type !== 'file'
        ? 'path'
        : f.content.length > limit
          ? 'size'
          : memoryTextProblem(ctx, owner, f.lines.map((l) => l.line).join('\n'));
    if (problem) return { ...report, reason: 'invariant:' + f.path + ':' + problem };
  }
  if (total > MAX_FILES) return { ...report, reason: 'invariant:file_count' };
  if (!changed.length && !retire.size) return { ...report, committed: true };

  ctx.db.tx(() => {
    const liveByPath = new Map(live.map((f) => [f.path, f]));
    for (const f of changed) {
      if (!f.content) {
        purgeMemoryFile(ctx, owner, f.path, '夜间整理：降级后为空', 'dreaming');
        continue;
      }
      storeMemoryFile(
        ctx,
        owner,
        f,
        f.op === 'create' && !liveByPath.has(f.path) ? 'create' : (f.op ?? 'update'),
        'dreaming',
        '夜间整理：' + [...new Set(f.reasons)].join('、'),
        liveByPath.get(f.path),
      );
    }
    for (const id of retire) {
      const row = byId.get(id) ?? ctx.db.get<Row>('SELECT * FROM personal_agent_memory WHERE owner_id=? AND id=?', [owner, id]);
      if (!row) continue;
      // A superseded rule cannot come back from the same evidence it was extracted from.
      ctx.db.run('INSERT OR IGNORE INTO personal_agent_forgotten VALUES(?,?)', [owner, row.evidence_hash]);
      ctx.db.run('DELETE FROM personal_agent_memory WHERE owner_id=? AND id=?', [owner, id]);
      report.retired.push(id);
    }
  });
  return { ...report, committed: true };
}

import { z } from 'zod';
import type { AppContext } from '../../context.js';
import type { Migration } from '../../platform/db/db.js';
import { inspectTaskMaterial } from './materials-preview.js';
import { protectedInput } from './pi-privacy.js';
import {
  EvidenceChanged,
  ProgressFeedback,
  ProgressSources,
  Source,
  linksIn,
  type Observation,
  type Scalar,
} from './progress-sources.js';

const bytes = 4096;
export const taskProgressMigration: Migration = {
  id: 'personal_agent_task_progress_v1',
  sql: `ALTER TABLE personal_agent_tasks ADD COLUMN progress_version INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE personal_agent_tasks ADD COLUMN progress_json TEXT CHECK(progress_json IS NULL OR
    (json_valid(progress_json) AND length(CAST(progress_json AS BLOB))<=4096));`,
};
export interface ProgressLease {
  id: string;
  taskVersion: number;
  revisionNumber: number;
  wallNow: () => number;
}
const key = z.string().regex(/^[\p{L}\p{N}_.-]{1,80}$/u);
const ref = z.string().min(1).max(2048);
const selector = z.strictObject({
  subject: key,
  property: key,
  source: ref,
  field: z.string().regex(/^[a-zA-Z]\w*(?:\.\w+){0,5}$/),
});
const chosen = selector.extend({ quote: z.string().min(1).max(512).optional() });
const note = z.strictObject({ text: z.string().trim().min(1).max(512), sources: z.array(ref).min(1).max(24) });
const conflict = z.strictObject({
  conflict: z.literal(true),
  subject: key,
  property: key,
  sources: z.array(ref).min(1).max(24),
});
export const SaveProgress = z.strictObject({
  facts: z.array(chosen).max(12),
  unresolved: z.array(note).max(4),
  nextAction: note.nullable(),
});
const storedFact = selector.extend({
  value: z.union([z.string().max(2048), z.number(), z.boolean(), z.null()]),
  quoted: z.literal(true).optional(),
});
const Snapshot = z.strictObject({
  version: z.int().nonnegative(),
  sources: z.array(Source).max(36),
  facts: z.array(storedFact).max(12),
  unresolved: z.array(z.union([note, conflict])).max(4),
  nextAction: note.nullable(),
});
type Snapshot = z.infer<typeof Snapshot>;
type Fact = z.infer<typeof storedFact>;
const empty = (version: number): Snapshot => ({ version, sources: [], facts: [], unresolved: [], nextAction: null });
const factKey = (f: { subject: string; property: string }) => JSON.stringify([f.subject, f.property]);
const neutralNotes = new Set(['核对引用来源', '等待来源更新', '整理已核实事实', '对照冲突来源']);
const active = `owner_id=? AND task_id=? AND state='running' AND lease_id=? AND lease_until>?
  AND EXISTS(SELECT 1 FROM personal_agent_owners o WHERE o.owner_id=personal_agent_tasks.owner_id AND o.enabled=1)
  AND NOT EXISTS(SELECT 1 FROM ai_assistant_prefs p WHERE p.owner_id=personal_agent_tasks.owner_id AND p.enabled=0)
  AND EXISTS(SELECT 1 FROM tasks t WHERE t.owner_id=personal_agent_tasks.owner_id AND t.id=personal_agent_tasks.task_id AND t.version=?)
  AND (SELECT COALESCE(MAX(number),0) FROM personal_agent_revisions r WHERE r.task_id=personal_agent_tasks.task_id)=?`;

/** A single checkpoint overwritten under the same SQLite write lock as source and
 * task authorization. Never derive the expected lease from the latest DB row. */
export class TaskProgress {
  private state = empty(0);
  refreshed = false;
  constructor(
    private ctx: AppContext,
    private owner: string,
    private task: string,
    private lease: ProgressLease,
    private evidence: ProgressSources,
    private mayRetain: () => boolean,
  ) {}
  private binding() {
    return [
      this.owner,
      this.task,
      this.lease.id,
      this.lease.wallNow(),
      this.lease.taskVersion,
      this.lease.revisionNumber,
    ];
  }
  private row() {
    const row = this.ctx.db.get<{ progress_json: string | null; progress_version: number }>(
      'SELECT progress_json,progress_version FROM personal_agent_tasks WHERE ' + active,
      this.binding(),
    );
    if (!row) throw Error('任务租约或工作版本已变更');
    return row;
  }
  assertActive() {
    if (this.row().progress_version !== this.state.version) throw Error('进度版本已变更');
  }
  private safe(text: string, refs: Set<string>) {
    if (protectedInput(this.ctx, this.owner, text)) return false;
    // A link found inside a quote or a model's plan does not grant authority to it.
    return linksIn(text).every((link) => refs.has(link));
  }
  private clean(original: Snapshot): Snapshot {
    if (!this.mayRetain()) return empty(original.version);
    const live = new Map<string, Observation>();
    const unchanged = new Set<string>();
    for (const src of original.sources) {
      const current = this.evidence.current(src);
      if (!current) continue;
      const same = current.source.version === src.version;
      live.set(src.ref, { source: same ? src : current.source, fields: current.fields });
      if (same) unchanged.add(src.ref);
    }
    const refs = new Set(live.keys());
    const facts = original.facts.flatMap((f) => {
      const read = live.get(f.source);
      if (!read?.fields.has(f.field) || !this.safe(f.subject, refs) || !this.safe(f.property, refs)) return [];
      const value = read.fields.get(f.field)!;
      if (f.quoted && (typeof value !== 'string' || typeof f.value !== 'string' || !value.includes(f.value))) return [];
      const next = f.quoted ? f.value : value;
      return typeof next === 'string' && (next.length > 2048 || !this.safe(next, new Set([f.source])))
        ? []
        : [{ ...f, value: next }];
    });
    const authorized = (n: { sources: string[] }) => n.sources.every((r) => unchanged.has(r));
    const unresolved = original.unresolved.filter(
      (n) => authorized(n) && ('text' in n ? this.safe(n.text, refs) : this.safe(n.subject + ' ' + n.property, refs)),
    );
    const nextAction =
      original.nextAction && authorized(original.nextAction) && this.safe(original.nextAction.text, refs)
        ? original.nextAction
        : null;
    // A source field can grow between days. Keep the refreshed projection inside
    // the same byte limit even when the original checkpoint fit exactly.
    for (;;) {
      const used = new Set([
        ...facts.map((f) => f.source),
        ...unresolved.flatMap((n) => n.sources),
        ...(nextAction?.sources ?? []),
      ]);
      const result = {
        version: original.version,
        sources: [...live.values()].map((o) => o.source).filter((s) => used.has(s.ref)),
        facts,
        unresolved,
        nextAction,
      };
      if (Buffer.byteLength(JSON.stringify({ ...result, version: result.version + 1 })) <= bytes) return result;
      if (!facts.length) return empty(original.version);
      const grown = facts.findIndex((f) => !unchanged.has(f.source));
      facts.splice(grown === -1 ? facts.length - 1 : grown, 1);
    }
  }
  private write(candidate: Snapshot) {
    const next = { ...candidate, version: this.state.version + 1 };
    const encoded = JSON.stringify(next);
    if (Buffer.byteLength(encoded, 'utf8') > bytes || !Snapshot.safeParse(next).success)
      throw new ProgressFeedback('进度超过条数或 4096 字节限制，请精简后重试');
    const ok = this.ctx.db.run(
      `UPDATE personal_agent_tasks SET progress_json=?,progress_version=? WHERE ${active} AND progress_version=?`,
      [encoded, next.version, ...this.binding(), this.state.version],
    );
    if (!ok.changes) throw Error('进度或任务租约已失效');
    this.state = next;
  }
  async resume(signal: AbortSignal, verify: () => void): Promise<Snapshot | null> {
    const row = this.row();
    this.state = empty(row.progress_version);
    if (!row.progress_json) return null;
    const result = Snapshot.safeParse(JSON.parse(row.progress_json));
    if (!result.success || result.data.version !== row.progress_version) {
      this.ctx.db.tx(() => this.write(this.state));
      return null;
    }
    this.state = result.data;
    if (this.mayRetain()) {
      // Reopen retained inputs before projecting a single derived word. Inspection
      // also re-runs the material screen against current protected communications.
      for (const src of this.state.sources) {
        verify();
        if (src.kind === 'material' && /^material:[\w-]{1,100}$/.test(src.ref)) {
          try {
            const item = await inspectTaskMaterial(this.ctx, this.owner, this.task, src.ref.slice('material:'.length));
            verify();
            if (item.sha256 === src.version) this.evidence.observeMaterial(item);
          } catch {
            signal.throwIfAborted();
            verify();
          }
        }
      }
      const localSources = this.state.sources.filter((s) => s.kind !== 'page');
      const pages = this.state.sources.filter((s) => s.kind === 'page');
      const mayFetch = () =>
        this.mayRetain() &&
        !protectedInput(this.ctx, this.owner, JSON.stringify(this.state)) &&
        localSources.every((s) => this.evidence.current(s)?.source.version === s.version);
      for (const src of pages) {
        if (!mayFetch()) break;
        await this.evidence.refreshPage(src, signal, () => {
          verify();
          if (!mayFetch()) throw new EvidenceChanged();
        });
      }
    }
    return this.ctx.db.tx(() => {
      this.assertActive();
      const safe = this.clean(this.state);
      if (JSON.stringify(safe) !== JSON.stringify(this.state)) {
        this.write(safe);
        this.refreshed = true;
      }
      // Only the fields visible in the checkpoint become selectors for this turn.
      this.evidence.seen.clear();
      for (const s of this.state.sources) {
        const current = this.evidence.current(s);
        if (!current) continue;
        this.evidence.seen.set(s.ref, { source: s, fields: new Map() });
        const fields = this.evidence.seen.get(s.ref)!.fields;
        for (const f of this.state.facts) if (f.source === s.ref) fields.set(f.field, f.value);
      }
      return this.state.sources.length ? this.state : null;
    });
  }
  invalidate() {
    this.ctx.db.tx(() => {
      this.assertActive();
      const safe = this.clean(this.state);
      if (JSON.stringify(safe) !== JSON.stringify(this.state)) {
        this.write(safe);
        this.refreshed = true;
      }
    });
  }
  save(input: z.infer<typeof SaveProgress>) {
    return this.ctx.db.tx(() => {
      this.assertActive();
      if (!this.mayRetain()) throw new EvidenceChanged();
      this.evidence.assertCurrent();
      const previous = this.clean(this.state);
      const facts = new Map<string, Fact>();
      const conflicts = new Map<string, z.infer<typeof conflict>>();
      for (const n of previous.unresolved) if ('conflict' in n) conflicts.set(factKey(n), n);
      const seen = this.evidence.seen;
      const refs = new Set(this.evidence.sources().map((s) => s.ref));
      for (const { quote, ...f } of input.facts) {
        const field = seen.get(f.source)?.fields;
        if (!field?.has(f.field)) throw new ProgressFeedback('先读取该具体来源及字段，再保存已核实事实');
        let value: Scalar = field.get(f.field)!;
        if (quote !== undefined) {
          if (typeof value !== 'string' || !value.includes(quote))
            throw new ProgressFeedback('摘录须逐字来自已读取字段');
          value = quote;
        }
        if (![f.subject, f.property, String(value)].every((s) => this.safe(s, new Set([f.source]))))
          throw new ProgressFeedback('该事实不可保留');
        const id = factKey(f);
        const existing = facts.get(id) ?? previous.facts.find((old) => factKey(old) === id);
        if (
          conflicts.has(id) ||
          (existing &&
            existing.value !== value &&
            (existing.source !== f.source || existing.field !== f.field || existing.quoted))
        ) {
          const sources = [
            ...new Set([...(conflicts.get(id)?.sources ?? []), ...(existing ? [existing.source] : []), f.source]),
          ];
          conflicts.set(id, { conflict: true, subject: f.subject, property: f.property, sources });
          facts.delete(id);
        } else {
          const retainedQuote = previous.facts.some(
            (old) => old.quoted && old.source === f.source && old.field === f.field && old.value === value,
          );
          facts.set(id, { ...f, value, ...(quote !== undefined || retainedQuote ? { quoted: true as const } : {}) });
        }
      }
      const bind = (n: z.infer<typeof note>) => {
        if (
          (!this.evidence.canBindProse && !neutralNotes.has(n.text)) ||
          n.sources.some((r) => !refs.has(r)) ||
          !this.safe(n.text, refs)
        )
          throw new ProgressFeedback('请引用已读来源。如已读未核实的检索摘要或脚本回执，可把下一步写为“核对引用来源”');
        // Free prose can incorporate any tool result even when the model cites just one.
        return { text: n.text, sources: [...new Set([...n.sources, ...this.evidence.proseDependencies()])] };
      };
      const unresolved = [...conflicts.values(), ...input.unresolved.map(bind)];
      const nextAction = input.nextAction ? bind(input.nextAction) : null;
      const used = new Set(
        [...facts.values()]
          .map((f) => f.source)
          .concat(
            unresolved.flatMap((n) => n.sources),
            nextAction?.sources ?? [],
          ),
      );
      const receipts = new Map(this.evidence.sources().map((s) => [s.ref, s]));
      const sources = [...used].map((r) => receipts.get(r)!);
      this.write({ version: previous.version, sources, facts: [...facts.values()], unresolved, nextAction });
      return { version: this.state.version, facts: this.state.facts.length, unresolved: this.state.unresolved.length };
    });
  }
}

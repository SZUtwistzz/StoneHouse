import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { listAuthorizedFiles, listTaskMaterials } from './materials-files.js';
import { protectedMaterialName } from './materials-permission.js';
import { protectedInput, publicPageUrl } from './pi-privacy.js';
import { readEvidenceRecord, readWorkspace, WorkspaceQuery, type Evidence } from './pi-workspace.js';
import { readPublicPage } from './pi-web.js';
import { assignmentContext, findAssignment } from './store.js';
import { taskModelAccess } from '../tasks/model-privacy.js';

const routes = {
  assignment: 'assignments',
  course: 'courses',
  task: 'tasks',
  collection: 'collection/(?:article|video)',
  portfolio: 'portfolio',
  transaction: 'ledger',
} as const;
export const Source = z.strictObject({
  kind: z.enum([
    'assignment',
    'course',
    'task',
    'collection',
    'portfolio',
    'transaction',
    'material',
    'page',
    'workspace',
    'catalog',
    'delegation',
  ]),
  ref: z.string().min(1).max(2048),
  version: z.string().min(1).max(100),
  observedAt: z.int().nonnegative(),
});
export type Source = z.infer<typeof Source>;
export type Scalar = string | boolean | number | null;
type Fields = Map<string, Scalar>;
export interface Observation {
  source: Source;
  fields: Fields;
}
export class EvidenceChanged extends Error {}
export class ProgressFeedback extends Error {}
const hash = (text: string) => createHash('sha256').update(text).digest('base64url');

export function linksIn(text: string): string[] {
  const literals =
    text.match(/(?:[a-z][a-z\d+.-]*:\/\/|(?<!:)\/\/|\b(?:mailto|javascript|data):|\bwww\.)[^\s<>"'）。，、)\]]+/gi) ??
    [];
  const markdown = [...text.matchAll(/\]\(\s*<?([^\s)>]+)>?/g)].map((match) => match[1]!);
  return [...literals, ...markdown];
}

function kindOf(ref: string): Source['kind'] | undefined {
  for (const [kind, path] of Object.entries(routes)) {
    if (new RegExp('^/' + path + '/[\\w-]+' + (kind === 'task' ? '/edit$' : '$')).test(ref))
      return kind as keyof typeof routes;
  }
  if (/^delegation:[\w-]{1,100}$/.test(ref)) return 'delegation';
  if (ref.startsWith('workspace:')) return 'workspace';
  if (ref.startsWith('catalog:')) return 'catalog';
  if (/^material:[\w-]{1,100}$/.test(ref)) return 'material';
  if (publicPageUrl(ref) === ref) return 'page';
}

function fieldsOf(value: unknown, path = '', result: Fields = new Map()): Fields {
  if (value === null || ['string', 'boolean', 'number'].includes(typeof value)) {
    if (path) result.set(path, value as Scalar);
  } else if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      // Relative labels depend on today's clock. Persist the absolute deadline instead.
      if (!['shortLabel', 'remainingMinutes', 'overdue', 'references'].includes(key))
        fieldsOf(child, path ? path + '.' + key : key, result);
    }
  }
  return result;
}

/** The receipt contains the actual tool projection. A guessed record, a search URL,
 * or a task link attached to a file is never a material or web receipt. */
export class ProgressSources {
  readonly seen = new Map<string, Observation>();
  private retained = new Map<string, Observation>();
  canBindProse = true;
  private snapshotScopes = new Map<string, Source>();
  private catalogReceipts = new Map<string, Set<string>>();
  private coveredRecords = new Set<string>();
  constructor(
    private ctx: AppContext,
    private owner: string,
  ) {}

  private observation(kind: Source['kind'], ref: string, fields: Fields, version = hash(JSON.stringify([...fields]))) {
    return { source: { kind, ref, version, observedAt: this.ctx.clock.now() }, fields };
  }
  private record(ref: string): Observation | undefined {
    const kind = kindOf(ref);
    if (!kind || !(kind in routes)) return;
    try {
      const out = readEvidenceRecord(this.ctx, this.owner, ref);
      if (protectedInput(this.ctx, this.owner, JSON.stringify(out))) return;
      const fields = fieldsOf(out.data);
      if ([...fields.values()].some((v) => typeof v === 'string' && protectedInput(this.ctx, this.owner, v))) return;
      return this.observation(kind, ref, fields);
    } catch {
      return;
    } // Deleted, restricted, or no longer visible in the owner's current source.
  }
  observeRecord(out: Evidence, detail: boolean) {
    const data = out.data as { items?: unknown[]; courses?: unknown[] } | null;
    const rows = Array.isArray(data) ? data : [...(data?.items ?? []), ...(data?.courses ?? [])];
    for (const { href } of out.citations) {
      const entry = detail
        ? out.data
        : rows.find((row) => {
            if (!row || typeof row !== 'object') return false;
            const r = row as { href?: string; id?: string };
            return r.href === href || (r.id && href.split('/').includes(r.id));
          });
      if (!entry) continue;
      const kind = kindOf(href);
      const current =
        detail && kind && kind in routes ? this.observation(kind, href, fieldsOf(entry)) : this.record(href);
      if (!current) continue;
      const prior = this.seen.get(href);
      if (detail) this.coveredRecords.delete(href);
      else if (!prior) this.coveredRecords.add(href);
      const visible = prior?.source.version === current.source.version ? prior.fields : new Map<string, Scalar>();
      for (const [key, value] of fieldsOf(entry)) {
        if (current.fields.has(key) && current.fields.get(key) === value) visible.set(key, value);
      }
      this.seen.set(href, { source: current.source, fields: visible });
    }
  }
  private scope(kind: 'workspace' | 'catalog', ref: string, value: unknown) {
    const version = hash(JSON.stringify(value, (key, v) => (key === 'remainingMinutes' ? undefined : v)));
    return this.observation(kind, ref, new Map(), version);
  }
  watchScope(kind: 'workspace' | 'catalog', args: unknown, value: unknown) {
    const ref = kind + ':' + JSON.stringify(args);
    const entry = this.scope(kind, ref, value);
    const old = this.snapshotScopes.get(ref);
    if (old && old.version !== entry.source.version) throw new EvidenceChanged();
    this.snapshotScopes.set(ref, entry.source);
    if (kind === 'catalog') this.catalogReceipts.set(ref, this.catalogRows(value));
    if (linksIn(ref).length) this.canBindProse = false;
    return ref;
  }
  sources(): Source[] {
    return [...this.seen.values()]
      .map((e) => e.source)
      .concat([...this.snapshotScopes.values()].filter((s) => !linksIn(s.ref).length));
  }
  proseDependencies() {
    // A workspace query rechecks every row it projected. Keep that single receipt
    // instead of repeating dozens of covered item references in every pending step.
    return this.sources()
      .filter((s) => !this.coveredRecords.has(s.ref))
      .map((s) => s.ref);
  }
  private catalogRows(value: unknown): Set<string> {
    const groups = Array.isArray(value) ? [value] : Object.values(value as Record<string, unknown[]>);
    return new Set(groups.flatMap((group: unknown[]) => group.map((row) => JSON.stringify(row))));
  }
  private readScope(source: Source) {
    try {
      const args: unknown = JSON.parse(source.ref.slice(source.kind.length + 1));
      if (source.kind === 'workspace') {
        const query = WorkspaceQuery.strict().parse(args);
        const value = readWorkspace(this.ctx, this.owner, query);
        if (protectedInput(this.ctx, this.owner, JSON.stringify(value))) return;
        return this.scope('workspace', source.ref, value);
      }
      const { task, query } = z
        .strictObject({
          task: z
            .string()
            .regex(/^[\w-]{1,100}$/)
            .optional(),
          query: z.string().max(120).optional(),
        })
        .parse(args);
      const value = task
        ? listTaskMaterials(this.ctx, this.owner, task, query)
        : listAuthorizedFiles(this.ctx, this.owner, query);
      if (protectedInput(this.ctx, this.owner, JSON.stringify(value))) return;
      // Appending a new script artifact is an ordinary effect of this very run.
      // All rows already shown must still be visible and byte-for-byte unchanged.
      const prior = this.catalogReceipts.get(source.ref);
      const rows = this.catalogRows(value);
      if (prior && [...prior].every((row) => rows.has(row))) return { source, fields: new Map() };
      return this.scope('catalog', source.ref, value);
    } catch {
      return;
    }
  }
  private delegation(ref: string) {
    const id = ref.slice('delegation:'.length);
    const row = findAssignment(this.ctx, this.owner, id);
    if (!row || taskModelAccess(this.ctx, this.owner, id) !== 'public') return;
    const { title, instruction } = assignmentContext(this.ctx, row);
    if ([title, instruction].some((t) => protectedInput(this.ctx, this.owner, t))) return;
    // The owner's instruction can ground a pending step, but it cannot establish
    // a verified material fact. Only a read tool contributes selectable fields.
    return this.observation('delegation', ref, new Map(), hash(JSON.stringify([title, instruction])));
  }
  observeDelegation(task: string) {
    const entry = this.delegation('delegation:' + task);
    if (!entry) throw new EvidenceChanged();
    this.seen.set(entry.source.ref, entry);
    return entry.source.ref;
  }
  observePage(out: Evidence) {
    const data = out.data as { href: string; title: string; excerpt: string };
    if (kindOf(data.href) !== 'page' || !out.citations.some((c) => c.href === data.href)) throw new EvidenceChanged();
    const entry = this.observation(
      'page',
      data.href,
      fieldsOf({ title: data.title, excerpt: data.excerpt, href: data.href }),
    );
    if (this.retained.has(data.href) && this.retained.get(data.href)!.source.version !== entry.source.version)
      throw new EvidenceChanged();
    this.retained.set(data.href, entry);
    this.seen.set(data.href, entry);
    return entry;
  }
  observeMaterial(item: { id: string; sha256: string; name: string; preview: string | null }) {
    if (!item.preview) return;
    const ref = 'material:' + item.id;
    const entry = this.observation('material', ref, fieldsOf({ name: item.name, preview: item.preview }), item.sha256);
    this.retained.set(ref, entry);
    if (!this.current(entry.source)) throw new EvidenceChanged();
    this.seen.set(ref, entry);
  }
  current(source: Source): Observation | undefined {
    const { ref, kind } = source;
    if (kindOf(ref) !== kind || protectedInput(this.ctx, this.owner, ref)) return;
    if (kind === 'workspace' || kind === 'catalog') {
      if (linksIn(ref).length && !this.snapshotScopes.has(ref)) return;
      return this.readScope(source);
    }
    if (kind === 'delegation') return this.delegation(source.ref);
    if (kind === 'page') {
      const entry = this.retained.get(ref);
      if (
        entry &&
        [...entry.fields.values()].some((v) => typeof v === 'string' && protectedInput(this.ctx, this.owner, v))
      )
        return;
      return entry;
    }
    if (kind !== 'material') return this.record(ref);
    // Retention is owner scoped and independent of an old task or device grant. A UI
    // task href cannot stand in for the exact positively reviewed immutable bytes.
    const item = this.ctx.db.get<{ name: string; sha256: string }>(
      `SELECT s.name,s.sha256 FROM agent_material_snapshots s JOIN agent_material_model_names n
       ON n.owner_id=s.owner_id AND n.name=s.name WHERE s.owner_id=? AND s.id=? AND s.preview_allowed=1`,
      [this.owner, ref.slice('material:'.length)],
    );
    const opened = this.retained.get(ref);
    if (
      !item ||
      !opened ||
      item.sha256 !== source.version ||
      opened.fields.get('name') !== item.name ||
      protectedMaterialName(this.ctx, this.owner, item.name) ||
      protectedInput(this.ctx, this.owner, String(opened.fields.get('preview')))
    )
      return;
    return opened;
  }
  async refreshPage(source: Source, signal: AbortSignal, verify: () => void) {
    verify();
    if (source.kind !== 'page' || kindOf(source.ref) !== 'page' || protectedInput(this.ctx, this.owner, source.ref))
      return;
    try {
      const out = await readPublicPage(this.ctx, this.owner, source.ref, new Set([source.ref]), signal, verify);
      verify();
      if (out.citations[0]?.href !== source.ref || protectedInput(this.ctx, this.owner, JSON.stringify(out))) return;
      this.observePage(out);
    } catch {
      signal.throwIfAborted();
      verify();
    }
  }
  async recheckPages(signal: AbortSignal, verify: () => void) {
    for (const { source } of this.seen.values()) {
      if (source.kind !== 'page') continue;
      verify();
      try {
        const out = await readPublicPage(this.ctx, this.owner, source.ref, new Set([source.ref]), signal, verify);
        verify();
        if (out.citations[0]?.href !== source.ref || protectedInput(this.ctx, this.owner, JSON.stringify(out)))
          throw new EvidenceChanged();
        this.observePage(out);
      } catch {
        // A failed reread, redirect or revision invalidates both the retained text
        // and model prose derived from it, including a response already in flight.
        this.retained.delete(source.ref);
        signal.throwIfAborted();
        throw new EvidenceChanged();
      }
    }
  }
  assertCurrent() {
    for (const s of this.snapshotScopes.values())
      if (this.current(s)?.source.version !== s.version) throw new EvidenceChanged();
    for (const { source, fields } of this.seen.values()) {
      if (
        this.current(source)?.source.version !== source.version ||
        [...fields.values()].some((v) => typeof v === 'string' && protectedInput(this.ctx, this.owner, v))
      )
        throw new EvidenceChanged();
    }
  }
}

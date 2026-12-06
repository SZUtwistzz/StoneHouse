import { createHash } from 'node:crypto';
import { redactSecrets } from '../modules/ai/redact-secrets.js';
import type { Db } from './db/db.js';
import { blobToVector, EmbeddingUnavailableError, vectorToBlob, type EmbeddingProvider } from './embeddings.js';
import type { SearchEntityType, SearchObserver } from './search.js';

export interface VectorHit {
  entityType: SearchEntityType;
  entityId: string;
  similarity: number;
}

export interface ReconcileStats {
  embedded: number;
  reused: number;
  skipped: number;
  removed: number;
  failed: string | null;
}

interface Log {
  warn(obj: object, msg: string): void;
  info?(obj: object, msg: string): void;
}

export interface VectorIndexOptions {
  log?: Log;
  /** External providers only: false keeps the entity out of the outbound request. */
  allowExternal?: (ownerId: string, type: SearchEntityType, id: string) => boolean;
  batchSize?: number;
  /** Embeddings per reconcile pass before yielding; the pass reschedules itself. */
  maxPerPass?: number;
  debounceMs?: number;
  sweepMs?: number;
}

/**
 * What is embedded for an index row. Mail is embedded from its subject only (metadata),
 * never its body; everything else from title + the start of the indexed body. Always redacted.
 */
export function embeddingText(type: SearchEntityType, title: string, body: string): string {
  const raw = type === 'email' ? title : `${title}\n${body.slice(0, 1200)}`;
  return redactSecrets(raw.replace(/\s+/g, ' ').trim());
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

interface Matrix {
  stamp: string;
  dims: number;
  data: Float32Array;
  types: SearchEntityType[];
  ids: string[];
}

/**
 * Vector side of hybrid search, kept beside main.search_index in the main database.
 *
 * Writes never wait for a provider: the FTS upsert stays synchronous, a content hash
 * guard drops a vector whose text changed, and a debounced background pass embeds
 * what is missing. The pass diffs FTS rowids (cheap) and, on its first run per process,
 * re-hashes every row, so edits made by an older release that ignores this table are
 * caught after an upgrade. Unchanged content is never re-embedded.
 */
export class VectorIndex implements SearchObserver {
  private tableReady: boolean | null = null;
  private active = false;
  private verified = false;
  /** Rows already hashed during the first (full) verification, keyed to the rowid seen. */
  private readonly checked = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private sweep: NodeJS.Timeout | null = null;
  private running: Promise<ReconcileStats> | null = null;
  private pending = false;
  private stopped = false;
  private backoffUntil = 0;
  private readonly cache = new Map<string, Matrix>();

  constructor(
    private readonly db: Db,
    readonly provider: EmbeddingProvider,
    private readonly opts: VectorIndexOptions = {},
  ) {}

  get ready(): boolean {
    this.tableReady ??= !!this.db.get("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='search_vectors'");
    return this.tableReady;
  }

  setPrivacyGate(gate: VectorIndexOptions['allowExternal']): void {
    this.opts.allowExternal = gate;
  }

  // ---- SearchObserver (runs inside the caller's synchronous write) ----

  upserted(ownerId: string, type: SearchEntityType, id: string, title: string, body: string): void {
    if (type === 'message' || !this.ready) return;
    const sha = sha256(embeddingText(type, title, body));
    this.db.run(
      'DELETE FROM search_vectors WHERE owner_id = ? AND entity_type = ? AND entity_id = ? AND content_sha256 <> ?',
      [ownerId, type, id, sha],
    );
    this.cache.delete(ownerId);
    this.schedule();
  }

  removed(ownerId: string, type: SearchEntityType, id: string): void {
    if (type === 'message' || !this.ready) return;
    this.db.run('DELETE FROM search_vectors WHERE owner_id = ? AND entity_type = ? AND entity_id = ?', [ownerId, type, id]);
    this.cache.delete(ownerId);
  }

  // ---- background sync ----

  /** Starts the background pass: one full verification soon after boot, then periodic sweeps. */
  start(): void {
    if (!this.ready || this.stopped) return;
    this.active = true;
    this.schedule(this.opts.debounceMs ?? 3000);
    this.sweep = setInterval(() => this.schedule(0), this.opts.sweepMs ?? 5 * 60_000);
    this.sweep.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.sweep) clearInterval(this.sweep);
    this.timer = this.sweep = null;
    await this.running?.catch(() => undefined);
  }

  schedule(delay = this.opts.debounceMs ?? 1500): void {
    if (this.stopped || !this.active) return;
    if (this.running) {
      this.pending = true;
      return;
    }
    if (this.timer) return;
    const wait = Math.max(delay, this.backoffUntil - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.reconcile().catch(() => undefined);
    }, wait);
    this.timer.unref();
  }

  /** Brings vectors in line with main.search_index. Safe to call concurrently. */
  reconcile(): Promise<ReconcileStats> {
    if (this.running) {
      this.pending = true;
      return this.running;
    }
    this.running = this.pass().finally(() => {
      this.running = null;
      if (this.pending && !this.stopped) {
        this.pending = false;
        this.schedule(this.backoffUntil > Date.now() ? 0 : 50);
      }
    });
    return this.running;
  }

  /** Runs passes until nothing is left (or the provider fails). For tests and the eval script. */
  async drain(): Promise<ReconcileStats> {
    const total: ReconcileStats = { embedded: 0, reused: 0, skipped: 0, removed: 0, failed: null };
    for (let i = 0; i < 10_000; i++) {
      const s = await this.reconcile();
      total.embedded += s.embedded;
      total.reused += s.reused;
      total.skipped += s.skipped;
      total.removed += s.removed;
      total.failed = s.failed;
      if (s.failed || (!s.embedded && !s.reused && !s.skipped && !s.removed)) return total;
    }
    return total;
  }

  private async pass(): Promise<ReconcileStats> {
    const stats: ReconcileStats = { embedded: 0, reused: 0, skipped: 0, removed: 0, failed: null };
    if (!this.ready || this.stopped) return stats;
    const model = this.provider.id;
    const full = !this.verified;

    const fts = this.db.all<{ rowid: number; owner_id: string; entity_type: SearchEntityType; entity_id: string }>(
      "SELECT rowid, owner_id, entity_type, entity_id FROM main.search_index WHERE entity_type <> 'message'",
    );
    const live = new Map<string, { rowid: number; owner: string; type: SearchEntityType; id: string }>();
    for (const r of fts) {
      const key = `${r.owner_id}\u0000${r.entity_type}\u0000${r.entity_id}`;
      const prev = live.get(key);
      if (!prev || prev.rowid < r.rowid) live.set(key, { rowid: r.rowid, owner: r.owner_id, type: r.entity_type, id: r.entity_id });
    }
    const stored = this.db.all<{ owner_id: string; entity_type: string; entity_id: string; model: string; source_rowid: number; content_sha256: string }>(
      'SELECT owner_id, entity_type, entity_id, model, source_rowid, content_sha256 FROM search_vectors',
    );
    const have = new Map<string, { rowid: number; sha: string }>();
    const drop: Array<[string, string, string, string]> = [];
    for (const v of stored) {
      const key = `${v.owner_id}\u0000${v.entity_type}\u0000${v.entity_id}`;
      if (v.model !== model || !live.has(key)) drop.push([v.owner_id, v.entity_type, v.entity_id, v.model]);
      else have.set(key, { rowid: v.source_rowid, sha: v.content_sha256 });
    }
    if (drop.length) {
      this.db.tx(() => {
        for (const d of drop)
          this.db.run('DELETE FROM search_vectors WHERE owner_id = ? AND entity_type = ? AND entity_id = ? AND model = ?', d);
      });
      stats.removed = drop.length;
      for (const d of drop) this.cache.delete(d[0]);
    }

    const todo: Array<{ rowid: number; owner: string; type: SearchEntityType; id: string; text: string; sha: string }> = [];
    const relink: Array<[number, string, string, string]> = [];
    const limit = this.opts.maxPerPass ?? 256;
    for (const [key, row] of live) {
      const prev = have.get(key);
      if (prev && prev.rowid === row.rowid && (!full || this.checked.get(key) === row.rowid)) continue;
      const content = this.db.get<{ title: string; body: string }>('SELECT title, body FROM main.search_index WHERE rowid = ?', [row.rowid]);
      if (!content) continue;
      const text = embeddingText(row.type, content.title, content.body);
      const sha = sha256(text);
      if (prev && prev.sha === sha) {
        if (prev.rowid !== row.rowid) relink.push([row.rowid, row.owner, row.type, row.id]);
        if (full) this.checked.set(key, row.rowid);
        continue;
      }
      if (todo.length < limit) todo.push({ ...row, text, sha });
      else this.pending = true;
    }
    if (relink.length) {
      this.db.tx(() => {
        for (const r of relink)
          this.db.run('UPDATE search_vectors SET source_rowid = ? WHERE owner_id = ? AND entity_type = ? AND entity_id = ? AND model = ?', [
            ...r,
            model,
          ]);
      });
      stats.reused = relink.length;
    }

    const gate = this.provider.external ? this.opts.allowExternal : undefined;
    const allowed: typeof todo = [];
    const withheld: typeof todo = [];
    for (const t of todo) (gate && !gate(t.owner, t.type, t.id) ? withheld : allowed).push(t);
    if (withheld.length) {
      this.write(withheld.map((t) => ({ ...t, vector: null })), model);
      stats.skipped = withheld.length;
    }

    const size = Math.max(1, this.opts.batchSize ?? 32);
    for (let i = 0; i < allowed.length && !this.stopped; i += size) {
      const batch = allowed.slice(i, i + size);
      let vectors: Float32Array[];
      try {
        vectors = await this.provider.embed(batch.map((b) => b.text), 'document');
      } catch (err) {
        stats.failed = err instanceof EmbeddingUnavailableError ? err.code : 'embedding_failed';
        this.backoffUntil = Date.now() + 60_000;
        this.opts.log?.warn({ code: stats.failed, model }, '语义索引暂不可用，搜索继续使用全文检索');
        break;
      }
      stats.embedded += this.write(batch.map((b, j) => ({ ...b, vector: vectors[j]! })), model);
    }
    if (full && !stats.failed && !this.pending) {
      this.verified = true;
      this.checked.clear();
    }
    return stats;
  }

  /** Writes only rows whose FTS source is still the one that was embedded (removals win races). */
  private write(rows: Array<{ rowid: number; owner: string; type: SearchEntityType; id: string; sha: string; vector: Float32Array | null }>, model: string): number {
    let n = 0;
    const now = Date.now();
    this.db.tx(() => {
      for (const r of rows) {
        const still = this.db.get('SELECT 1 AS ok FROM main.search_index WHERE rowid = ? AND owner_id = ? AND entity_type = ? AND entity_id = ?', [
          r.rowid,
          r.owner,
          r.type,
          r.id,
        ]);
        if (!still) continue;
        this.db.run(
          `INSERT OR REPLACE INTO search_vectors (owner_id, entity_type, entity_id, model, dims, content_sha256, source_rowid, vector, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [r.owner, r.type, r.id, model, r.vector?.length ?? 0, r.sha, r.rowid, r.vector ? vectorToBlob(r.vector) : new Uint8Array(0), now],
        );
        this.cache.delete(r.owner);
        n++;
      }
    });
    return n;
  }

  // ---- query ----

  private matrix(ownerId: string): Matrix | null {
    const model = this.provider.id;
    const s = this.db.get<{ n: number; u: number | null }>(
      'SELECT count(*) AS n, max(updated_at) AS u FROM search_vectors WHERE owner_id = ? AND model = ?',
      [ownerId, model],
    )!;
    const stamp = `${s.n}:${s.u ?? 0}`;
    const hit = this.cache.get(ownerId);
    if (hit && hit.stamp === stamp) return hit;
    const rows = this.db.all<{ entity_type: SearchEntityType; entity_id: string; dims: number; vector: Uint8Array }>(
      'SELECT entity_type, entity_id, dims, vector FROM search_vectors WHERE owner_id = ? AND model = ? AND dims > 0',
      [ownerId, model],
    );
    if (!rows.length) {
      const empty = { stamp, dims: 0, data: new Float32Array(0), types: [], ids: [] };
      this.cache.set(ownerId, empty);
      return empty;
    }
    const dims = rows[0]!.dims;
    const usable = rows.filter((r) => r.dims === dims);
    const data = new Float32Array(usable.length * dims);
    usable.forEach((r, i) => data.set(blobToVector(r.vector), i * dims));
    const m = { stamp, dims, data, types: usable.map((r) => r.entity_type), ids: usable.map((r) => r.entity_id) };
    this.cache.set(ownerId, m);
    return m;
  }

  /** Cosine top-k over the owner's vectors (normalised, so a dot product). */
  topK(ownerId: string, query: Float32Array, types: SearchEntityType[] | null, k: number, minSimilarity: number): VectorHit[] {
    if (!this.ready) return [];
    const m = this.matrix(ownerId);
    if (!m || !m.ids.length || m.dims !== query.length) return [];
    const allow = types?.length ? new Set(types) : null;
    const best: Array<{ i: number; s: number }> = [];
    const { data, dims } = m;
    for (let i = 0, off = 0; i < m.ids.length; i++, off += dims) {
      if (allow && !allow.has(m.types[i]!)) continue;
      let s = 0;
      for (let d = 0; d < dims; d++) s += data[off + d]! * query[d]!;
      if (s < minSimilarity) continue;
      if (best.length < k) {
        best.push({ i, s });
        if (best.length === k) best.sort((a, b) => b.s - a.s);
      } else if (s > best[k - 1]!.s) {
        let j = k - 1;
        while (j > 0 && best[j - 1]!.s < s) {
          best[j] = best[j - 1]!;
          j--;
        }
        best[j] = { i, s };
      }
    }
    return best
      .sort((a, b) => b.s - a.s || (m.ids[a.i]! < m.ids[b.i]! ? -1 : 1))
      .map((b) => ({ entityType: m.types[b.i]!, entityId: m.ids[b.i]!, similarity: b.s }));
  }

  /** Approximate resident size of cached matrices, for the eval report. */
  cachedBytes(): number {
    let n = 0;
    for (const m of this.cache.values()) n += m.data.byteLength;
    return n;
  }
}

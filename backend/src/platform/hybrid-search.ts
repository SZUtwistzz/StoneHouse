import { EmbeddingUnavailableError } from './embeddings.js';
import type { SearchEntityType, SearchIndex } from './search.js';
import type { VectorHit, VectorIndex } from './vector-index.js';

export interface RankedHit {
  entityType: SearchEntityType;
  entityId: string;
  rank: number;
}

export interface FusedHit {
  entityType: SearchEntityType;
  entityId: string;
  score: number;
  /** 1-based rank per input list; absent when the list did not return the hit. */
  ranks: Array<number | undefined>;
}

/**
 * Reciprocal Rank Fusion: score = Σ wᵢ / (k + rankᵢ). Ties go to the earlier list
 * (FTS first, so an exact match never loses to a semantic-only hit), then to its rank.
 */
export function reciprocalRankFusion(
  lists: Array<{ weight: number; hits: Array<{ entityType: SearchEntityType; entityId: string }> }>,
  k = 60,
): FusedHit[] {
  const byKey = new Map<string, FusedHit>();
  lists.forEach((list, li) => {
    const seen = new Set<string>();
    list.hits.forEach((h, i) => {
      const key = h.entityType + '\u0000' + h.entityId;
      if (seen.has(key)) return;
      seen.add(key);
      const f = byKey.get(key) ?? { entityType: h.entityType, entityId: h.entityId, score: 0, ranks: lists.map(() => undefined) };
      f.ranks[li] = seen.size;
      f.score += list.weight / (k + seen.size);
      byKey.set(key, f);
    });
  });
  const firstList = (f: FusedHit) => f.ranks.findIndex((r) => r !== undefined);
  return [...byKey.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const la = firstList(a);
    const lb = firstList(b);
    if (la !== lb) return la - lb;
    return (a.ranks[la] ?? 0) - (b.ranks[lb] ?? 0);
  });
}

export interface HybridOptions {
  rrfK?: number;
  ftsWeight?: number;
  vectorWeight?: number;
  /** Vector hits below this cosine similarity are not candidates at all. */
  minSimilarity?: number;
  queryTimeoutMs?: number;
  log?: { warn(obj: object, msg: string): void };
}

export const SEMANTIC_TYPES: SearchEntityType[] = ['assignment', 'course', 'email', 'task', 'collection', 'portfolio', 'journal', 'transaction'];

/**
 * FTS5 + vector search fused with RRF. With no vector index (no provider configured,
 * migration absent) or a failing provider, every call returns exactly the FTS result,
 * so `/v1/search` and HouseBot behave as before.
 */
export class HybridSearch {
  private readonly queryCache = new Map<string, Float32Array>();
  private breakerUntil = 0;

  constructor(
    readonly fts: SearchIndex,
    readonly vectors: VectorIndex | null,
    private readonly opts: HybridOptions = {},
  ) {}

  get enabled(): boolean {
    return !!this.vectors?.ready;
  }

  get settings() {
    return {
      rrfK: this.opts.rrfK ?? 60,
      ftsWeight: this.opts.ftsWeight ?? 1,
      vectorWeight: this.opts.vectorWeight ?? 1,
      minSimilarity: this.opts.minSimilarity ?? 0.3,
    };
  }

  /** Embeds the query (cached, with a short timeout). Null means "semantic side unavailable". */
  async embedQuery(q: string): Promise<Float32Array | null> {
    const v = this.vectors;
    const text = q.trim();
    if (!v || !v.ready || [...text].length < 2 || Date.now() < this.breakerUntil) return null;
    const key = v.provider.id + '\u0000' + text;
    const hit = this.queryCache.get(key);
    if (hit) return hit;
    try {
      const [vec] = await v.provider.embed([text], 'query', AbortSignal.timeout(this.opts.queryTimeoutMs ?? 1500));
      if (!vec) return null;
      if (this.queryCache.size >= 128) this.queryCache.delete(this.queryCache.keys().next().value!);
      this.queryCache.set(key, vec);
      return vec;
    } catch (err) {
      this.breakerUntil = Date.now() + 30_000;
      this.opts.log?.warn({ code: err instanceof EmbeddingUnavailableError ? err.code : 'embedding_failed' }, '查询向量生成失败，本次使用全文检索');
      return null;
    }
  }

  /** Semantic candidates for non-chat types; null when the semantic side is unavailable. */
  async semanticHits(ownerId: string, q: string, types: SearchEntityType[] | null, k: number): Promise<VectorHit[] | null> {
    const wanted = (types?.length ? types : SEMANTIC_TYPES).filter((t) => t !== 'message');
    if (!wanted.length) return null;
    const vec = await this.embedQuery(q);
    if (!vec || !this.vectors) return null;
    return this.vectors.topK(ownerId, vec, wanted, k, this.settings.minSimilarity);
  }

  /** Same shape and contract as SearchIndex.query; `rank` ascends (−RRF score) in hybrid mode. */
  async query(ownerId: string, q: string, types: SearchEntityType[] | null, limit: number): Promise<RankedHit[]> {
    const pool = Math.max(limit, 50);
    const semantic = this.enabled ? await this.semanticHits(ownerId, q, types, pool) : null;
    if (!semantic) return this.fts.query(ownerId, q, types, limit);
    return this.fuse(this.fts.query(ownerId, q, types, pool), semantic).slice(0, limit);
  }

  fuse(fts: Array<{ entityType: SearchEntityType; entityId: string }>, semantic: VectorHit[]): RankedHit[] {
    const s = this.settings;
    return reciprocalRankFusion(
      [
        { weight: s.ftsWeight, hits: fts },
        { weight: s.vectorWeight, hits: semantic },
      ],
      s.rrfK,
    ).map((f) => ({ entityType: f.entityType, entityId: f.entityId, rank: -f.score }));
  }
}

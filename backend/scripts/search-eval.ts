/**
 * Hybrid retrieval ablation: FTS5-only vs Vector-only vs Hybrid (FTS5 + vector, RRF).
 * Runs on a fully synthetic, isolated in-memory corpus (scripts/search-eval/corpus.ts);
 * never opens a workbench database.
 *
 *   npm run search:eval                    # offline, deterministic local-hash embeddings (free, no network)
 *   npm run search:eval -- --real          # EMBEDDING_BASE_URL / EMBEDDING_MODEL / EMBEDDING_API_KEY from .env.local
 *   npm run search:eval -- --min-sim 0.25  # vector similarity floor; --no-scale skips the 1k–50k timing run
 *   npm run search:eval -- --out ../docs/evidence/foo   # report.md / report.json destination
 *
 * Only synthetic text is ever sent to a real embedding endpoint.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, platform, arch } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { loadConfig } from '../src/config.js';
import { Db, migrate } from '../src/platform/db/db.js';
import { migrations } from '../src/platform/db/migrations/index.js';
import { createEmbeddingProvider, LocalHashEmbeddingProvider, normalize, vectorToBlob, type EmbeddingProvider } from '../src/platform/embeddings.js';
import { HybridSearch } from '../src/platform/hybrid-search.js';
import { SearchIndex } from '../src/platform/search.js';
import { VectorIndex } from '../src/platform/vector-index.js';
import { CATEGORY_LABEL, DOCS, QUERIES, type EvalCategory, type EvalQuery } from './search-eval/corpus.js';

// ---------------------------------------------------------------- args

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
const opt = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const REAL = flag('--real');
const REPS = Number(opt('--reps') ?? 20);
const SCALE = flag('--no-scale') ? [] : (opt('--scale') ?? '1000,10000,50000').split(',').map(Number).filter((n) => n > 0);
const OUT = resolve(opt('--out') ?? 'data/search-eval');
const OWNER = 'own_eval';
const MODES = ['FTS5-only', 'Vector-only', 'Hybrid (FTS5 + Vector RRF)'] as const;
type Mode = (typeof MODES)[number];

setFlagsFromString('--expose_gc');
const gc = runInNewContext('gc') as () => void;
const mem = () => {
  gc();
  const m = process.memoryUsage();
  return { rss: m.rss, heap: m.heapUsed, buffers: m.arrayBuffers };
};
const mb = (b: number) => (b / 1024 / 1024).toFixed(2);
const ms = (n: number) => (n < 1 ? n.toFixed(3) : n.toFixed(2));
const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const f3 = (n: number) => n.toFixed(3);

// ---------------------------------------------------------------- provider

const config = loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv);
let provider: EmbeddingProvider;
if (REAL) {
  const cfg = config.search?.embedding;
  const p = cfg && cfg.provider === 'openai-compatible' ? createEmbeddingProvider(cfg) : null;
  if (!p) {
    console.error('--real 需要 EMBEDDING_BASE_URL 与 EMBEDDING_MODEL（可选 EMBEDDING_API_KEY / EMBEDDING_DIMENSIONS），写在 backend/.env.local。');
    process.exit(1);
  }
  provider = p;
} else {
  provider = new LocalHashEmbeddingProvider(384);
}
const MIN_SIM = Number(opt('--min-sim') ?? config.search?.minSimilarity ?? 0.3);
const RRF_K = config.search?.rrfK ?? 60;
const VECTOR_WEIGHT = config.search?.vectorWeight ?? 1;

// ---------------------------------------------------------------- build

function freshDb(): Db {
  const db = new Db(':memory:');
  migrate(db, migrations);
  return db;
}

const rawProvider = provider;
const queryVecCache = new Map<string, Float32Array>();
provider = {
  id: rawProvider.id,
  external: rawProvider.external,
  async embed(texts, kind, signal) {
    if (kind !== 'query') return rawProvider.embed(texts, kind, signal);
    const missing = texts.filter((t) => !queryVecCache.has(t));
    if (missing.length) {
      const fresh = await rawProvider.embed(missing, 'query', signal);
      missing.forEach((t, i) => queryVecCache.set(t, fresh[i]!));
    }
    return texts.map((t) => queryVecCache.get(t)!);
  },
};

const db = freshDb();
const fts = new SearchIndex(db);
const vectors = new VectorIndex(db, provider, { batchSize: 32, maxPerPass: 10_000 });
fts.observe(vectors);
const hybrid = (minSimilarity = MIN_SIM) =>
  new HybridSearch(fts, vectors, { rrfK: RRF_K, vectorWeight: VECTOR_WEIGHT, minSimilarity, queryTimeoutMs: 30_000 });
const main = hybrid();

const m0 = mem();
let t = performance.now();
db.tx(() => {
  for (const doc of DOCS) fts.upsert(OWNER, doc.type, doc.id, doc.title, doc.body);
});
const ftsBuildMs = performance.now() - t;
t = performance.now();
const built = await vectors.drain();
const vectorBuildMs = performance.now() - t;
if (built.failed) {
  console.error(`向量建索引失败：${built.failed}`);
  process.exit(1);
}
const m1 = mem();
const stored = db.get<{ n: number; bytes: number; dims: number }>(
  'SELECT count(*) AS n, coalesce(sum(length(vector)), 0) AS bytes, max(dims) AS dims FROM search_vectors',
)!;
const DIMS = stored.dims;

// ---------------------------------------------------------------- run

const run = async (mode: Mode, q: string, h = main): Promise<string[]> => {
  if (mode === 'FTS5-only') return fts.query(OWNER, q, null, 10).map((x) => x.entityId);
  if (mode === 'Vector-only') return ((await h.semanticHits(OWNER, q, null, 10)) ?? []).map((x) => x.entityId);
  return (await h.query(OWNER, q, null, 10)).map((x) => x.entityId);
};

// Cold query embedding latency (the only network hop in --real mode), measured once per query.
const embedMs: number[] = [];
for (const query of QUERIES) {
  const t0 = performance.now();
  await main.embedQuery(query.q);
  embedMs.push(performance.now() - t0);
}

interface Scored {
  recall1: number;
  recall5: number;
  mrr10: number;
  ndcg5: number;
  firstRank: number | null;
  top: string[];
}

function score(query: EvalQuery, ids: string[]): Scored {
  const relevant = Object.keys(query.rel);
  const inTop = (k: number) => ids.slice(0, k).filter((id) => query.rel[id]).length;
  const firstIdx = ids.slice(0, 10).findIndex((id) => query.rel[id]);
  const dcg = ids.slice(0, 5).reduce((s, id, i) => s + ((2 ** (query.rel[id] ?? 0) - 1) / Math.log2(i + 2)), 0);
  const ideal = Object.values(query.rel)
    .sort((a, b) => b - a)
    .slice(0, 5)
    .reduce((s, r, i) => s + (2 ** r - 1) / Math.log2(i + 2), 0);
  return {
    recall1: relevant.length ? inTop(1) / relevant.length : 0,
    recall5: relevant.length ? inTop(5) / relevant.length : 0,
    mrr10: firstIdx >= 0 ? 1 / (firstIdx + 1) : 0,
    ndcg5: ideal ? dcg / ideal : 0,
    firstRank: firstIdx >= 0 ? firstIdx + 1 : null,
    top: ids.slice(0, 5),
  };
}

const results = new Map<Mode, Map<string, Scored>>();
const latency = new Map<Mode, number[]>();
for (const mode of MODES) {
  const per = new Map<string, Scored>();
  const lat: number[] = [];
  for (const query of QUERIES) {
    per.set(query.id, score(query, await run(mode, query.q)));
    for (let r = 0; r < REPS; r++) {
      const t0 = performance.now();
      await run(mode, query.q);
      lat.push(performance.now() - t0);
    }
  }
  results.set(mode, per);
  latency.set(mode, lat);
}
const matrixBytes = vectors.cachedBytes();

const positives = QUERIES.filter((q) => Object.keys(q.rel).length);
const negatives = QUERIES.filter((q) => !Object.keys(q.rel).length);
function aggregate(mode: Mode, qs: EvalQuery[]) {
  const per = results.get(mode)!;
  const s = qs.map((q) => per.get(q.id)!);
  return {
    n: qs.length,
    recall1: mean(s.map((x) => x.recall1)),
    recall5: mean(s.map((x) => x.recall5)),
    mrr10: mean(s.map((x) => x.mrr10)),
    ndcg5: mean(s.map((x) => x.ndcg5)),
  };
}
const falseRecall = (mode: Mode, h?: Map<string, Scored>) => {
  const per = h ?? results.get(mode)!;
  return negatives.filter((q) => per.get(q.id)!.top.length > 0).length;
};

// Similarity floor sensitivity for the hybrid mode (same eval set: indicative, not a tuned optimum).
const sweep: Array<{ minSim: number; recall5: number; mrr10: number; exactMrr: number; falseRecall: number }> = [];
for (const minSim of REAL ? [0.2, 0.3, 0.4, 0.5, 0.6] : [0, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4]) {
  const h = hybrid(minSim);
  const per = new Map<string, Scored>();
  for (const query of QUERIES) per.set(query.id, score(query, await run('Hybrid (FTS5 + Vector RRF)', query.q, h)));
  const pos = positives.map((q) => per.get(q.id)!);
  const exact = QUERIES.filter((q) => q.category === 'exact').map((q) => per.get(q.id)!);
  sweep.push({
    minSim,
    recall5: mean(pos.map((x) => x.recall5)),
    mrr10: mean(pos.map((x) => x.mrr10)),
    exactMrr: mean(exact.map((x) => x.mrr10)),
    falseRecall: falseRecall('Hybrid (FTS5 + Vector RRF)', per),
  });
}

// ---------------------------------------------------------------- scale (1k–50k)

function prng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const randomUnit = (rand: () => number, dims: number) => {
  const v = new Float32Array(dims);
  for (let i = 0; i < dims; i++) v[i] = rand() * 2 - 1;
  return normalize(v);
};
const VOCAB = [...new Set(DOCS.flatMap((x) => `${x.title} ${x.body}`.split(/[\s·：，、（）《》]+/)).filter((w) => [...w].length >= 2))];
const SCALE_TYPES = ['assignment', 'task', 'collection', 'transaction', 'journal'] as const;

interface ScaleRow {
  docs: number;
  dims: number;
  insertMs: number;
  coldMs: number;
  p50: number;
  p95: number;
  matrixMb: number;
  ftsP50: number;
  ftsP95: number;
}
const scaleRows: ScaleRow[] = [];
for (const n of SCALE) {
  const ftsDb = freshDb();
  const ftsIdx = new SearchIndex(ftsDb);
  const rand = prng(n);
  // Bulk load: SearchIndex.upsert deletes by UNINDEXED columns first (a full FTS scan per call).
  ftsDb.tx(() => {
    for (let i = 0; i < n; i++) {
      const words = Array.from({ length: 12 }, () => VOCAB[Math.floor(rand() * VOCAB.length)]!);
      ftsDb.run('INSERT INTO search_index (owner_id, entity_type, entity_id, title, body) VALUES (?, ?, ?, ?, ?)', [
        'own_scale',
        SCALE_TYPES[i % SCALE_TYPES.length]!,
        `s${i}`,
        words.slice(0, 4).join(' '),
        words.slice(4).join(' '),
      ]);
    }
  });
  const ftsLat: number[] = [];
  for (let r = 0; r < 60; r++) {
    const term = VOCAB[Math.floor(rand() * VOCAB.length)]!;
    const t0 = performance.now();
    ftsIdx.query('own_scale', term, null, 50);
    ftsLat.push(performance.now() - t0);
  }
  ftsDb.close();

  for (const dims of [...new Set([DIMS, 1024])]) {
    const vdb = freshDb();
    const model = `scale:${dims}`;
    const fake: EmbeddingProvider = { id: model, external: false, embed: async () => [] };
    const idx = new VectorIndex(vdb, fake);
    const t0 = performance.now();
    vdb.tx(() => {
      for (let i = 0; i < n; i++)
        vdb.run(
          `INSERT INTO search_vectors (owner_id, entity_type, entity_id, model, dims, content_sha256, source_rowid, vector, updated_at)
           VALUES ('own_scale', ?, ?, ?, ?, 'x', ?, ?, 1)`,
          [SCALE_TYPES[i % SCALE_TYPES.length]!, `s${i}`, model, dims, i, vectorToBlob(randomUnit(rand, dims))],
        );
    });
    const insertMs = performance.now() - t0;
    const q0 = randomUnit(rand, dims);
    const c0 = performance.now();
    idx.topK('own_scale', q0, null, 50, -1);
    const coldMs = performance.now() - c0;
    const lat: number[] = [];
    for (let r = 0; r < 40; r++) {
      const q = randomUnit(rand, dims);
      const s0 = performance.now();
      idx.topK('own_scale', q, null, 50, -1);
      lat.push(performance.now() - s0);
    }
    scaleRows.push({
      docs: n,
      dims,
      insertMs,
      coldMs,
      p50: pct(lat, 50),
      p95: pct(lat, 95),
      matrixMb: idx.cachedBytes() / 1024 / 1024,
      ftsP50: pct(ftsLat, 50),
      ftsP95: pct(ftsLat, 95),
    });
    vdb.close();
  }
}

// ---------------------------------------------------------------- report

const now = new Date();
const stamp = now.toISOString();
const modeLabel = REAL ? `--real（真实 Embedding：${provider.id}）` : `离线模式（${provider.id}，确定性特征哈希，无网络）`;
const overall = MODES.map((mode) => ({
  mode,
  ...aggregate(mode, positives),
  falseRecall: falseRecall(mode),
  p50: pct(latency.get(mode)!, 50),
  p95: pct(latency.get(mode)!, 95),
}));
const byCategory = (Object.keys(CATEGORY_LABEL) as EvalCategory[]).map((category) => ({
  category,
  label: CATEGORY_LABEL[category],
  modes: MODES.map((mode) => ({ mode, ...aggregate(mode, positives.filter((q) => q.category === category)) })),
}));

const md: string[] = [];
md.push(`# 混合检索召回消融基准（FTS5 vs 向量 vs RRF）`, '');
md.push(`> 运行模式：**${modeLabel}** · 生成于 ${stamp} · \`npm --prefix backend run search:eval${REAL ? ' -- --real' : ''}\``, '');
md.push(`## 1. 运行条件`, '');
md.push(`| 项 | 值 |`, `| --- | --- |`);
md.push(`| 语料 | 合成个人语料 ${DOCS.length} 条（${[...new Set(DOCS.map((x) => x.type))].join(' / ')}），隔离内存库，不读任何工作台数据 |`);
md.push(`| 查询 | ${QUERIES.length} 条（正样本 ${positives.length} · 负样本 ${negatives.length}），分级相关性 2/1 |`);
md.push(`| Embedding | \`${provider.id}\` · ${DIMS} 维 · ${provider.external ? '外部 HTTP（入参先经 redactSecrets）' : '进程内，无外网'} |`);
md.push(`| 融合 | RRF \`score = Σ wᵢ / (k + rankᵢ)\`，k = ${RRF_K}，w_fts = 1，w_vec = ${VECTOR_WEIGHT}；向量候选相似度下限 ${MIN_SIM} |`);
md.push(`| 候选池 | FTS5 与向量各取 max(limit, 50)，评测取 Top-10 |`);
md.push(`| 机器 | ${platform()} ${arch()} · ${cpus()[0]?.model ?? 'cpu'} × ${cpus().length} · Node ${process.version} |`, '');

md.push(`## 2. 总体指标（${positives.length} 条正样本）`, '');
md.push(`| 对比组 | Recall@1 | Recall@5 | MRR@10 | NDCG@5 | 负样本误召回 | 检索 p50 (ms) | 检索 p95 (ms) |`);
md.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const o of overall)
  md.push(`| ${o.mode} | ${f3(o.recall1)} | ${f3(o.recall5)} | ${f3(o.mrr10)} | ${f3(o.ndcg5)} | ${o.falseRecall}/${negatives.length} | ${ms(o.p50)} | ${ms(o.p95)} |`);
md.push('');
md.push(
  `检索耗时为每题重复 ${REPS} 次的进程内耗时，查询向量已缓存（不含网络）；冷启动查询向量化另计：p50 ${ms(pct(embedMs, 50))} ms · p95 ${ms(pct(embedMs, 95))} ms。Recall@k = Top-k 中相关条数 / 相关总数（多相关题的 Recall@1 上限 < 1）。`,
  '',
);

md.push(`## 3. 分场景指标`, '');
md.push(`| 场景 | 对比组 | n | Recall@1 | Recall@5 | MRR@10 | NDCG@5 |`, `| --- | --- | ---: | ---: | ---: | ---: | ---: |`);
for (const c of byCategory)
  for (const m of c.modes) md.push(`| ${c.label} | ${m.mode} | ${m.n} | ${f3(m.recall1)} | ${f3(m.recall5)} | ${f3(m.mrr10)} | ${f3(m.ndcg5)} |`);
md.push('');

md.push(`## 4. 建索引（${DOCS.length} 条）`, '');
md.push(`| 项 | 值 |`, `| --- | --- |`);
md.push(`| FTS5 写入 | ${ms(ftsBuildMs)} ms |`);
md.push(`| 向量回填（含 Embedding 计算${provider.external ? '与网络' : ''}） | ${ms(vectorBuildMs)} ms · 新算 ${built.embedded} 条 · 跳过 ${built.skipped} 条 |`);
md.push(`| 单次建索引内存增量 | RSS ${mb(m1.rss - m0.rss)} MB · Heap ${mb(m1.heap - m0.heap)} MB · ArrayBuffers ${mb(m1.buffers - m0.buffers)} MB |`);
md.push(`| SQLite 向量 BLOB | ${stored.n} 行 · ${mb(stored.bytes)} MB |`);
md.push(`| 查询矩阵常驻内存 | ${mb(matrixBytes)} MB |`, '');

if (scaleRows.length) {
  md.push(`## 5. 规模实测（个人工作台 1k–50k 条，随机单位向量，Top-50）`, '');
  md.push(`| 文档数 | 维度 | 写入 (ms) | 首查（含装载矩阵, ms） | 余弦 Top-K p50 (ms) | p95 (ms) | 矩阵内存 (MB) | 同规模 FTS5 p50 / p95 (ms) |`);
  md.push(`| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |`);
  for (const r of scaleRows)
    md.push(`| ${r.docs} | ${r.dims} | ${ms(r.insertMs)} | ${ms(r.coldMs)} | ${ms(r.p50)} | ${ms(r.p95)} | ${r.matrixMb.toFixed(1)} | ${ms(r.ftsP50)} / ${ms(r.ftsP95)} |`);
  md.push('', '矩阵按所有者缓存，写入后按 `count + max(updated_at)` 失效重载；暴力余弦为 O(N·D)，未引入 ANN。', '');
}

md.push(`## 6. 相似度下限敏感度（Hybrid）`, '');
md.push(`| 下限 | Recall@5 | MRR@10 | 精确题 MRR@10 | 负样本误召回 |`, `| ---: | ---: | ---: | ---: | ---: |`);
for (const s of sweep) md.push(`| ${s.minSim} | ${f3(s.recall5)} | ${f3(s.mrr10)} | ${f3(s.exactMrr)} | ${s.falseRecall}/${negatives.length} |`);
md.push('', '在同一评测集上扫描，仅作参考，存在对 30 题过拟合的风险。', '');

md.push(`## 7. 逐题明细（首个相关结果名次，— 为 Top-10 未命中）`, '');
md.push(`| # | 场景 | 查询 | 相关 | FTS5 | Vector | Hybrid | Hybrid Top-3 |`, `| --- | --- | --- | --- | ---: | ---: | ---: | --- |`);
for (const q of QUERIES) {
  const r = MODES.map((mode) => results.get(mode)!.get(q.id)!);
  const rank = (s: Scored) => (Object.keys(q.rel).length ? (s.firstRank ?? '—') : s.top.length ? `误召回 ${s.top.length}` : '✓ 空');
  md.push(
    `| ${q.id} | ${CATEGORY_LABEL[q.category].slice(2)} | ${q.q} | ${Object.keys(q.rel).join(', ') || '（负样本）'} | ${rank(r[0]!)} | ${rank(r[1]!)} | ${rank(r[2]!)} | ${r[2]!.top.slice(0, 3).join(', ')} |`,
  );
}
md.push('');

md.push(`## 8. 限制因素`, '');
const limits = [
  REAL
    ? `真实模型 \`${provider.id}\` 的结果依赖该模型与端点；更换模型需重建向量（按 model 键隔离，不混用）。`
    : '离线 provider 是确定性特征哈希（CJK 单/双字 + 拉丁词/三字母），本质是「软词面匹配」：能补回 FTS5 整句短语匹配漏掉的部分重叠，但**不懂同义词**（如「咖啡」↔「星巴克」）。同义/口语场景的真实增益需 `--real` 验证。',
  `语料仅 ${DOCS.length} 条、30 题，相关性由作者标注；指标用于对照趋势，不代表生产召回率。`,
  'FTS5 基线沿用现网行为：≥ 3 字整句短语 MATCH，< 3 字回退 LIKE；多词查询（含空格）在 FTS5 中按整句匹配。',
  `向量检索为进程内暴力余弦（O(N·D)），50k × 1024 维约 ${mb(50_000 * 1024 * 4)} MB 常驻；更大规模需 ANN 或降维。`,
  '邮件只嵌入主题（元数据），正文仍只走 FTS5；聊天消息不进入向量库（独立聊天卷）。',
  '耗时与内存随机器负载波动；内存增量在 gc 后采样。',
];
for (const l of limits) md.push(`- ${l}`);
md.push('');

const report = {
  generatedAt: stamp,
  mode: REAL ? 'real' : 'offline',
  provider: { id: provider.id, external: provider.external, dims: DIMS },
  fusion: { rrfK: RRF_K, ftsWeight: 1, vectorWeight: VECTOR_WEIGHT, minSimilarity: MIN_SIM },
  corpus: { docs: DOCS.length, queries: QUERIES.length, positives: positives.length, negatives: negatives.length },
  overall,
  byCategory,
  queryEmbedMs: { p50: pct(embedMs, 50), p95: pct(embedMs, 95) },
  build: {
    ftsMs: ftsBuildMs,
    vectorMs: vectorBuildMs,
    embedded: built.embedded,
    skipped: built.skipped,
    memoryDelta: { rss: m1.rss - m0.rss, heap: m1.heap - m0.heap, arrayBuffers: m1.buffers - m0.buffers },
    storedVectorBytes: stored.bytes,
    matrixBytes,
  },
  scale: scaleRows,
  sweep,
  perQuery: QUERIES.map((q) => ({
    id: q.id,
    category: q.category,
    q: q.q,
    rel: q.rel,
    ...Object.fromEntries(MODES.map((mode) => [mode, results.get(mode)!.get(q.id)])),
  })),
  machine: { platform: platform(), arch: arch(), cpu: cpus()[0]?.model, cores: cpus().length, node: process.version },
};

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'report.md'), md.join('\n'));
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2) + '\n');
db.close();
console.log(md.join('\n'));
console.log(`\n报告已写入 ${join(OUT, 'report.md')} 与 report.json`);

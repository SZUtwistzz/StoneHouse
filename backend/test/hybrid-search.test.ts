import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db, migrate } from '../src/platform/db/db.js';
import { migrations } from '../src/platform/db/migrations/index.js';
import { loadConfig } from '../src/config.js';
import {
  createEmbeddingProvider,
  EmbeddingUnavailableError,
  LocalHashEmbeddingProvider,
  OpenAICompatibleEmbeddingProvider,
  type EmbeddingProvider,
} from '../src/platform/embeddings.js';
import { HybridSearch, reciprocalRankFusion } from '../src/platform/hybrid-search.js';
import { SearchIndex } from '../src/platform/search.js';
import { VectorIndex } from '../src/platform/vector-index.js';
import { mayEmbedQuery, readWorkspace } from '../src/modules/personal-agent/pi-workspace.js';
import { makeApp, type TestApp } from './helpers.js';

const OWNER = 'own_demo';
const local = () => new LocalHashEmbeddingProvider(384);
const vectorRows = (db: Db, type?: string) =>
  db.all<{ entity_type: string; entity_id: string; dims: number }>(
    'SELECT entity_type, entity_id, dims FROM search_vectors' + (type ? ' WHERE entity_type = ?' : ''),
    type ? [type] : [],
  );

/** OpenAI-compatible endpoint double: records every outbound input, answers with local vectors. */
function recordingEndpoint() {
  const inputs: string[] = [];
  const hash = local();
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { input: string[] };
    inputs.push(...body.input);
    return new Response(
      JSON.stringify({ data: body.input.map((t, index) => ({ index, embedding: [...hash.embedSync(t)] })) }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  const provider = new OpenAICompatibleEmbeddingProvider({ baseUrl: 'https://embed.test/v1', model: 'synthetic-embed', fetch: fetchImpl });
  return { inputs, provider };
}

let apps: TestApp[] = [];
afterEach(async () => {
  for (const a of apps) await a.close();
  apps = [];
});
const app = async (embeddingProvider?: EmbeddingProvider | null) => {
  const a = await makeApp({}, { embeddingProvider });
  apps.push(a);
  return a;
};

describe('Reciprocal Rank Fusion', () => {
  it('sums w/(k+rank) across lists, dedupes within a list, and breaks ties toward FTS', () => {
    const h = (id: string) => ({ entityType: 'task' as const, entityId: id });
    const fused = reciprocalRankFusion(
      [
        { weight: 1, hits: [h('a'), h('b'), h('a')] },
        { weight: 1, hits: [h('c'), h('b')] },
      ],
      60,
    );
    expect(fused.map((f) => f.entityId)).toEqual(['b', 'a', 'c']);
    expect(fused[0]!.score).toBeCloseTo(1 / 62 + 1 / 62, 12);
    expect(fused[0]!.ranks).toEqual([2, 2]);
    // a (FTS rank 1) and c (vector rank 1) tie on 1/61: the exact FTS hit wins.
    expect(fused[1]!.score).toBe(fused[2]!.score);
    expect(fused[1]!.ranks).toEqual([1, undefined]);
  });

  it('vector weight 0 reproduces the FTS order', () => {
    const fts = ['x', 'y', 'z'].map((id) => ({ entityType: 'course' as const, entityId: id }));
    const vec = ['z', 'q'].map((id) => ({ entityType: 'course' as const, entityId: id }));
    const order = reciprocalRankFusion([{ weight: 1, hits: fts }, { weight: 0, hits: vec }]).map((f) => f.entityId);
    expect(order.slice(0, 3)).toEqual(['x', 'y', 'z']);
  });
});

describe('Unconfigured: pure FTS5, nothing written', () => {
  it('/v1/search and read_workspace stay byte-for-byte FTS5', async () => {
    const t = await app();
    expect(t.ctx.hybrid.enabled).toBe(false);
    expect(t.ctx.hybrid.vectors).toBeNull();
    for (const q of ['数据库', '网络', '数据库实验三']) {
      expect(await t.ctx.hybrid.query(OWNER, q, null, 30)).toEqual(t.ctx.search.query(OWNER, q, null, 30));
    }
    const res = await t.get('/v1/search?q=' + encodeURIComponent('数据库'));
    expect(res.status).toBe(200);
    expect(res.body.groups.find((g: any) => g.type === 'assignment').items[0].meta).toBe('11 月 19 日 23:59 · 截止已调整');
    const page = readWorkspace(t.ctx, OWNER, { domain: 'search', query: '数据库', limit: 1 });
    expect((page.data as any).nextCursor).toMatch(/^\d+:\d+$/);
    expect(vectorRows(t.ctx.db)).toEqual([]);
  });
});

describe('Incremental migration and old → new → old compatibility', () => {
  let folder = '';
  afterEach(() => folder && rmSync(folder, { recursive: true, force: true }));

  it('an older release that ignores search_vectors cannot leave stale or orphaned vectors behind', async () => {
    folder = mkdtempSync(join(tmpdir(), 'hybrid-compat-'));
    const path = join(folder, 'main.db');
    const legacy = migrations.filter((m) => m.id !== 'search_vectors');

    // new release
    let db = new Db(path);
    migrate(db, migrations);
    let fts = new SearchIndex(db);
    let vectors = new VectorIndex(db, local());
    fts.observe(vectors);
    fts.upsert('o', 'task', 'gone', '准备组会汇报', '检索实验');
    fts.upsert('o', 'task', 'edited', '修自行车', '刹车片');
    fts.upsert('o', 'collection', 'same', 'Rust 所有权', '借用检查');
    expect((await vectors.drain()).embedded).toBe(3);
    db.close();

    // old release: unknown migration is ignored, writes skip the vector table entirely
    db = new Db(path);
    expect(migrate(db, legacy)).toEqual([]);
    fts = new SearchIndex(db);
    fts.remove('o', 'task', 'gone');
    fts.upsert('o', 'task', 'edited', '修电动车', '换电池');
    fts.upsert('o', 'task', 'added', '订寒假机票', '深圳到成都');
    expect(Object.values(db.get('PRAGMA quick_check')!)[0]).toBe('ok');
    db.close();

    // new release again: one reconcile repairs every difference, unchanged rows are not re-embedded
    db = new Db(path);
    expect(migrate(db, migrations)).toEqual([]);
    fts = new SearchIndex(db);
    const calls: string[] = [];
    const counting: EmbeddingProvider = {
      id: local().id,
      external: false,
      embed: async (texts) => {
        calls.push(...texts);
        return local().embed(texts);
      },
    };
    vectors = new VectorIndex(db, counting);
    fts.observe(vectors);
    const stats = await vectors.drain();
    expect(stats.removed).toBe(1);
    expect(calls.sort()).toEqual(['修电动车 换电池', '订寒假机票 深圳到成都']);
    expect(vectorRows(db).map((r) => r.entity_id).sort()).toEqual(['added', 'edited', 'same']);
    // A second pass has nothing to do.
    calls.length = 0;
    expect(await vectors.drain()).toMatchObject({ embedded: 0, removed: 0 });
    expect(calls).toEqual([]);
    db.close();
  });

  it('the table itself refuses chat messages', () => {
    const db = new Db(':memory:');
    migrate(db, migrations);
    expect(() =>
      db.run(
        `INSERT INTO search_vectors (owner_id, entity_type, entity_id, model, dims, content_sha256, source_rowid, vector, updated_at)
         VALUES ('o', 'message', 'm', 'x', 0, 'x', 1, x'', 1)`,
      ),
    ).toThrow(/CHECK/);
    db.close();
  });
});

describe('Hybrid retrieval through the live resolvers', () => {
  it('finds a rewrite FTS5 misses, and the hit always shows the live deadline', async () => {
    const t = await app(local());
    const vectors = t.ctx.hybrid.vectors!;
    await vectors.drain();
    expect(vectorRows(t.ctx.db).length).toBeGreaterThan(5);

    const q = '数据库 实验 事务';
    expect(t.ctx.search.query(OWNER, q, ['assignment'], 10)).toEqual([]);
    const metaFor = async () =>
      (await t.get('/v1/search?types=assignment&q=' + encodeURIComponent(q))).body.groups[0].items.find((i: any) => i.title === '数据库实验三')
        .meta;
    expect(await metaFor()).toBe('11 月 19 日 23:59 · 截止已调整');
    // 13:50 改期: the vector is unchanged, the hit is re-read from the live assignment.
    const moved = await t.send('PATCH', '/v1/dev/mock/changke/assignments/lms-a-db-lab3', { deadlineAt: '2026-11-19T13:50:00+08:00' });
    expect(moved.status).toBe(200);
    expect(await metaFor()).toBe('11 月 19 日 13:50 · 截止已调整');

    // Exact queries keep their exact hit first.
    const exact = await t.get('/v1/search?types=assignment&q=' + encodeURIComponent('数据库实验三'));
    expect(exact.body.groups[0].items[0].title).toBe('数据库实验三');
  });

  it('read_workspace pages one fused list with an h-cursor and never repeats a hit', async () => {
    const t = await app(local());
    await t.ctx.hybrid.vectors!.drain();
    const semantic = await t.ctx.hybrid.semanticHits(OWNER, '数据库', null, 60);
    expect(semantic).not.toBeNull();
    const first = readWorkspace(t.ctx, OWNER, { domain: 'search', query: '数据库', limit: 2 }, semantic);
    const cursor = (first.data as any).nextCursor as string;
    expect(cursor).toMatch(/^h\d+$/);
    const second = readWorkspace(t.ctx, OWNER, { domain: 'search', query: '数据库', limit: 2, cursor }, semantic);
    const ids = (p: typeof first) => (p.data as any).items.map((i: any) => i.type + ':' + i.id);
    expect(ids(second).filter((id: string) => ids(first).includes(id))).toEqual([]);
  });

  it('a failing provider degrades to the exact FTS5 result', async () => {
    const down: EmbeddingProvider = {
      id: 'down',
      external: true,
      embed: async () => {
        throw new EmbeddingUnavailableError('embedding_timeout');
      },
    };
    const t = await app(down);
    expect((await t.ctx.hybrid.vectors!.drain()).failed).toBe('embedding_timeout');
    expect(await t.ctx.hybrid.query(OWNER, '数据库', null, 20)).toEqual(t.ctx.search.query(OWNER, '数据库', null, 20));
    expect((await t.get('/v1/search?q=' + encodeURIComponent('数据库'))).status).toBe(200);
  });

  it('unchanged content is never re-embedded', async () => {
    let n = 0;
    const counting: EmbeddingProvider = {
      id: 'counting',
      external: false,
      embed: async (texts) => {
        n += texts.length;
        return local().embed(texts);
      },
    };
    const t = await app(counting);
    await t.ctx.hybrid.vectors!.drain();
    const created = await t.send('POST', '/v1/tasks', { title: '整理实习材料', notes: '成绩单 简历' });
    await t.ctx.hybrid.vectors!.drain();
    const baseline = n;
    t.ctx.search.upsert(OWNER, 'task', created.body.id, '整理实习材料', '成绩单 简历');
    await t.ctx.hybrid.vectors!.drain();
    expect(n).toBe(baseline);
    t.ctx.search.upsert(OWNER, 'task', created.body.id, '整理实习材料', '成绩单 简历 推荐信');
    expect(vectorRows(t.ctx.db).some((r) => r.entity_id === created.body.id)).toBe(false); // stale vector dropped at once
    await t.ctx.hybrid.vectors!.drain();
    expect(n).toBe(baseline + 1);
  });
});

describe('Deletion and revocation clear vectors synchronously', () => {
  it('a deleted task loses its vector inside the same write, before any background pass', async () => {
    const t = await app(local());
    const created = await t.send('POST', '/v1/tasks', { title: '归还图书馆的书', notes: '深入理解计算机系统' });
    await t.ctx.hybrid.vectors!.drain();
    expect(vectorRows(t.ctx.db).some((r) => r.entity_id === created.body.id)).toBe(true);
    const del = await t.send('DELETE', `/v1/tasks/${created.body.id}`, undefined, { 'if-match': `"${created.body.version}"` });
    expect(del.status).toBe(200);
    expect(vectorRows(t.ctx.db).some((r) => r.entity_id === created.body.id)).toBe(false);
    const semantic = await t.ctx.hybrid.semanticHits(OWNER, '归还图书馆的书', null, 20);
    expect(semantic?.some((h) => h.entityId === created.body.id)).toBe(false);
  });

  it('a removal during an in-flight embedding wins the race', async () => {
    const db = new Db(':memory:');
    migrate(db, migrations);
    const fts = new SearchIndex(db);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: EmbeddingProvider = {
      id: 'slow',
      external: false,
      embed: async (texts) => {
        await gate;
        return local().embed(texts);
      },
    };
    const vectors = new VectorIndex(db, slow);
    fts.observe(vectors);
    fts.upsert('o', 'collection', 'revoked', '已撤权的收藏', '平台授权已撤回');
    const pass = vectors.reconcile();
    await new Promise((r) => setTimeout(r, 5));
    fts.remove('o', 'collection', 'revoked');
    release();
    await pass;
    expect(vectorRows(db)).toEqual([]);
    db.close();
  });
});

describe('Privacy boundary for an external embedding endpoint', () => {
  it('redacts secrets, sends only mail subjects, withholds private-sourced tasks and never sends chat', async () => {
    const { inputs, provider } = recordingEndpoint();
    const t = await app(provider);
    const secret = await t.send('POST', '/v1/tasks', { title: '轮换部署密钥', notes: 'api_key=sk-live-SyntheticKey0123456789 明早处理' });
    const msgs = (await t.get('/v1/conversations/conv_weekly')).body.messages;
    const priv = await t.send('POST', '/v1/tasks/from-source', { source: { type: 'message', id: msgs[0].id } });
    expect(priv.status).toBe(201);
    t.ctx.search.upsert(OWNER, 'email', 'mail_synthetic', '体检报告已出', '正文：血常规 synthetic-mail-body-7731');
    t.ctx.search.upsert(OWNER, 'journal', 'j_synthetic', '部署笔记', 'token=ghp_SyntheticJournalToken0123456789 已轮换');
    await t.ctx.hybrid.vectors!.drain();

    const sent = inputs.join('\n');
    expect(sent).not.toContain('sk-live-SyntheticKey0123456789');
    expect(sent).not.toContain('轮换部署密钥'); // credential-bearing task text is withheld entirely
    expect(sent).not.toContain('ghp_SyntheticJournalToken0123456789');
    expect(inputs.some((i) => i.startsWith('部署笔记') && i.includes('[REDACTED]'))).toBe(true);
    expect(inputs).toContain('体检报告已出');
    expect(sent).not.toContain('synthetic-mail-body-7731');
    for (const m of msgs) expect(sent).not.toContain(m.text);

    const rows = vectorRows(t.ctx.db);
    expect(rows.find((r) => r.entity_id === priv.body.task.id)).toMatchObject({ dims: 0 });
    expect(rows.find((r) => r.entity_id === secret.body.id)).toMatchObject({ dims: 0 });
    expect(rows.find((r) => r.entity_id === 'j_synthetic')!.dims).toBeGreaterThan(0);
    expect(vectorRows(t.ctx.db, 'message')).toEqual([]);

    // Queries are redacted at the same boundary.
    inputs.length = 0;
    await t.ctx.hybrid.embedQuery('token=ghp_SyntheticQueryToken0123456789 部署');
    expect(inputs.join('\n')).not.toContain('ghp_SyntheticQueryToken0123456789');
  });

  it('a HouseBot query reaches the external embedder only from a clean turn without protected text', async () => {
    const { provider } = recordingEndpoint();
    const ext = await app(provider);
    expect(mayEmbedQuery(ext.ctx, OWNER, '实习准备', false)).toBe(true);
    expect(mayEmbedQuery(ext.ctx, OWNER, '实习准备', true)).toBe(false);
    expect(mayEmbedQuery(ext.ctx, OWNER, 'password=hunter2-synthetic 实习', false)).toBe(false);
    const offline = await app(local());
    expect(mayEmbedQuery(offline.ctx, OWNER, '实习准备', true)).toBe(true);
  });

  it('refuses a plain-HTTP endpoint that is not loopback', () => {
    expect(() => new OpenAICompatibleEmbeddingProvider({ baseUrl: 'http://embed.example/v1', model: 'm' })).toThrow(EmbeddingUnavailableError);
    expect(() => new OpenAICompatibleEmbeddingProvider({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'm' })).not.toThrow();
  });
});

describe('Chat volume not mounted', () => {
  it('message hits still come from FTS5, vectors never index them, and the rest keeps working', async () => {
    const t = await app(local());
    expect(t.ctx.db.chatStorageReady).toBe(false);
    const marker = (await t.get('/v1/conversations/conv_weekly')).body.messages[0].text as string;
    await t.ctx.hybrid.vectors!.drain();
    expect(vectorRows(t.ctx.db, 'message')).toEqual([]);
    const res = await t.get('/v1/search?q=' + encodeURIComponent(marker.slice(0, 6)));
    expect(res.status).toBe(200);
    expect(res.body.groups.some((g: any) => g.type === 'message')).toBe(true);
    const assignments = await t.get('/v1/search?types=assignment&q=' + encodeURIComponent('数据库'));
    expect(assignments.body.total).toBeGreaterThan(0);
  });
});

describe('Configuration', () => {
  it('empty .env.example placeholders keep FTS5 only; base URL + model opts in', () => {
    const blank = loadConfig({ NODE_ENV: 'test', EMBEDDING_BASE_URL: '', EMBEDDING_MODEL: '', EMBEDDING_API_KEY: '' } as NodeJS.ProcessEnv);
    expect(blank.search?.embedding.provider).toBe('none');
    expect(createEmbeddingProvider(blank.search?.embedding)).toBeNull();
    const on = loadConfig({ NODE_ENV: 'test', EMBEDDING_BASE_URL: 'https://embed.test/v1', EMBEDDING_MODEL: 'm' } as NodeJS.ProcessEnv);
    expect(createEmbeddingProvider(on.search?.embedding)).toMatchObject({ id: 'oa:m', external: true });
  });
});

describe('Vector top-k', () => {
  it('filters by owner and entity type and respects the similarity floor', async () => {
    const db = new Db(':memory:');
    migrate(db, migrations);
    const fts = new SearchIndex(db);
    const vectors = new VectorIndex(db, local());
    fts.observe(vectors);
    fts.upsert('a', 'collection', 'rag', '从零实现 RAG 向量检索', 'embedding 与重排序');
    fts.upsert('a', 'task', 'rag-task', '读 RAG 向量检索综述', '');
    fts.upsert('b', 'collection', 'other-owner', '从零实现 RAG 向量检索', 'embedding 与重排序');
    await vectors.drain();
    const hybrid = new HybridSearch(fts, vectors, { minSimilarity: 0.3 });
    const hits = await hybrid.semanticHits('a', 'RAG 向量检索', ['collection'], 10);
    expect(hits!.map((h) => h.entityId)).toEqual(['rag']);
    expect(await hybrid.semanticHits('a', '量子纠缠', null, 10)).toEqual([]);
    db.close();
  });
});

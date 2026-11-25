import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { PublicGithubAdapter } from '../src/connectors/github/public.js';
import { FetchBlockedError, HttpContentFetcher, isForbiddenAddress, StaticContentFetcher } from '../src/connectors/web/fetcher.js';
import { toSummary, type ItemRow } from '../src/modules/collections/service.js';
import { DEMO_IDS } from '../src/scenarios/ids.js';
import { seedCollectionShowcase } from '../src/scenarios/collection-showcase.js';
import { canonicalUrl, stripTrackingParams } from '../src/modules/collections/url.js';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

const para = '从原理出发，一步步实现字节对编码算法，包含数据处理、词表构建、合并策略与编码解码。'.repeat(4);
const ARTICLE = `<html><head><title>Rust 所有权</title><meta name="author" content="王一"><meta property="og:description" content="所有权与借用"></head>
<body><nav>菜单</nav><article><h1>Rust 所有权</h1><h2>移动语义</h2><p>${para}</p><pre><code class="language-rust">fn main() {}\n</code></pre><h2>借用</h2><p>${para}</p><p>${para}</p></article></body></html>`;

describe('收藏库（18–23）', () => {
  it('category filter is an intersection; facets count every item', async () => {
    const both = await t.get(`/v1/collections?categories=${encodeURIComponent('技术,AI')}`);
    expect(both.body.items.map((i: any) => i.title)).toEqual(['从零实现 BPE', '分词器可视化讲解']);
    const tech = await t.get(`/v1/collections?categories=${encodeURIComponent('技术')}`);
    expect(tech.body.items).toHaveLength(3);
    expect(both.body.facets.categories.find((c: any) => c.name === '技术').count).toBe(3);
    const video = both.body.items[1];
    expect(video).toMatchObject({ format: 'video', durationLabel: '18:37', description: '从 08:20 开始讲分词合并。', href: '/collection/video/col_tokenizer_video' });
  });

  it('returns the same ordered showcase summaries and full-library facets for every filter', async () => {
    seedCollectionShowcase(t.ctx, DEMO_IDS.owner);
    const rows = t.ctx.db.all<ItemRow>('SELECT * FROM collection_items WHERE owner_id = ? ORDER BY saved_at DESC', [DEMO_IDS.owner]);
    const expected = rows.map((row) => toSummary(t.ctx, row));
    const all = await t.get('/v1/collections');
    expect(all.status).toBe(200);
    expect(all.body.items).toEqual(expected);

    const query = new URLSearchParams({ categories: '技术,AI', format: 'video', platform: 'bilibili' });
    const matches = expected.filter((item) => item.categories.includes('技术') && item.categories.includes('AI')
      && item.format === 'video' && item.platform === 'bilibili');
    expect(matches.length).toBeGreaterThan(0);
    const filtered = await t.get(`/v1/collections?${query}`);
    expect(filtered.body).toEqual({ items: matches, facets: all.body.facets });
    const empty = await t.get('/v1/collections?categories=missing-category');
    expect(empty.body).toEqual({ items: [], facets: all.body.facets });
  });

  it('uses at most six collection reads for both the five-item demo and the 64-item showcase', async () => {
    async function measure(expectedItems: number) {
      const get = vi.spyOn(t.ctx.db, 'get');
      const all = vi.spyOn(t.ctx.db, 'all');
      try {
        const response = await t.get('/v1/collections');
        expect(response.status).toBe(200);
        expect(response.body.items).toHaveLength(expectedItems);
        const tables = /\b(collection_items|collection_item_categories|collection_categories|reading_positions|saved_managed_items|saved_members)\b/i;
        return [...get.mock.calls, ...all.mock.calls].filter(([sql]) => tables.test(sql)).length;
      } finally {
        get.mockRestore();
        all.mockRestore();
      }
    }
    const demoReads = await measure(5);
    seedCollectionShowcase(t.ctx, DEMO_IDS.owner);
    const showcaseReads = await measure(64);
    expect(showcaseReads).toBe(demoReads);
    expect(demoReads).toBeLessThanOrEqual(6);
  });

  it('distinguishes zero progress from missing positions and respects both kinds of synced ownership', async () => {
    const db = t.ctx.db;
    db.run("UPDATE reading_positions SET progress = 0 WHERE item_id = 'col_bpe'");
    db.run("UPDATE collection_items SET extraction_status = 'failed' WHERE id IN ('col_bpe', 'col_tokenizer_video')");
    db.run("INSERT INTO saved_managed_items(item_id) VALUES ('col_bpe')");
    db.run(`INSERT INTO saved_accounts(owner_id, provider, external_id, account_name, credentials_enc)
            VALUES (?, 'youtube', 'demo', 'demo', '')`, [DEMO_IDS.owner]);
    db.run(`INSERT INTO saved_members(owner_id, provider, target_id, entry_id, item_id)
            VALUES (?, 'youtube', 'demo', 'video', 'col_tokenizer_video')`, [DEMO_IDS.owner]);

    const { items } = (await t.get('/v1/collections')).body;
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'col_bpe', readingProgress: 0, extraction: expect.objectContaining({ canRetry: false }) }),
      expect.objectContaining({ id: 'col_tokenizer_video', readingProgress: null, extraction: expect.objectContaining({ canRetry: false }) }),
      expect.objectContaining({ id: 'col_db_index', extraction: expect.objectContaining({ canRetry: true }) }),
    ]));
  });

  it('article detail has native blocks and a resumable paragraph position; restricted link has no fake text', async () => {
    const a = await t.get('/v1/collections/col_bpe');
    expect(a.body.blocks.find((b: any) => b.type === 'code')).toMatchObject({ lang: 'python' });
    expect(a.body.readingPosition).toMatchObject({ blockIndex: 2, progress: 0.34 });
    const moved = await t.send('PUT', '/v1/collections/col_bpe/reading-position', { blockIndex: 5, blockOffset: 0.4, progress: 0.7, deviceName: 'iPhone' });
    expect(moved.body.readingPosition).toMatchObject({ blockIndex: 5, deviceName: 'iPhone' });
    const bad = await t.send('PUT', '/v1/collections/col_bpe/reading-position', { blockIndex: 99, progress: 1 });
    expect(bad.status).toBe(409);

    const link = await t.get('/v1/collections/col_db_index');
    expect(link.body).toMatchObject({ blocks: [], extraction: { status: 'restricted', label: '仅保存链接', canRetry: true }, href: '/collection/link/col_db_index' });
    expect(link.body.personalNote).toContain('EXPLAIN');
  });

  it('saving the same link again (with share-tracking params) returns the existing item and keeps the note', async () => {
    const r = await t.send('POST', '/v1/collections', { url: '看看 https://example.org/bpe/?utm_source=wechat#top', personalNote: '新的备注' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: 'col_bpe', personalNote: '词表合并的复杂度分析写得很清晰，适合结合 NLP 课程复习。' });
    const p = await t.send('POST', '/v1/collections/preview', { url: 'https://example.org/bpe?utm_medium=x' });
    expect(p.body.existing.id).toBe('col_bpe');
  });

  it('new article: pending → extracted into blocks; owner title wins; searchable by body text', async () => {
    t.fetcher.set('https://blog.example.com/rust-ownership', { html: ARTICLE });
    const r = await t.send('POST', '/v1/collections', { url: 'https://blog.example.com/rust-ownership', categories: ['技术'] });
    expect(r.status).toBe(201);
    expect(r.body.extraction.status).toBe('pending');
    await t.ctx.jobs.drain();
    const d = await t.get(`/v1/collections/${r.body.id}`);
    expect(d.body).toMatchObject({ title: 'Rust 所有权', author: '王一', format: 'blog', extraction: { status: 'ok' } });
    expect(d.body.blocks.map((b: any) => b.type)).toEqual(['heading', 'paragraph', 'code', 'heading', 'paragraph', 'paragraph']);
    expect(d.body.blocks[2]).toMatchObject({ lang: 'rust' });
    const s = await t.get(`/v1/search?q=${encodeURIComponent('字节对编码')}&types=collection`);
    expect(s.body.groups[0].items.map((i: any) => i.id)).toContain(r.body.id);

    const renamed = await t.send('PATCH', `/v1/collections/${r.body.id}`, { title: '我的 Rust 笔记' });
    await t.send('POST', `/v1/collections/${r.body.id}/extract`);
    await t.ctx.jobs.drain();
    expect((await t.get(`/v1/collections/${r.body.id}`)).body.title).toBe('我的 Rust 笔记');
    expect(renamed.body.categories).toEqual(['技术']);
  });

  it('login walls / unreachable pages become「仅保存链接」or「读取失败」with retry, never invented text', async () => {
    t.fetcher.set('https://mp.weixin.qq.com/s/abc', { html: '<html><body>环境异常，完成验证后即可继续访问</body></html>' });
    const a = await t.send('POST', '/v1/collections', { url: 'https://mp.weixin.qq.com/s/abc?scene=21&chksm=x' });
    const b = await t.send('POST', '/v1/collections', { url: 'https://down.example.com/x' }); // not in the offline fetcher
    await t.ctx.jobs.drain();
    expect((await t.get(`/v1/collections/${a.body.id}`)).body).toMatchObject({ canonicalUrl: 'https://mp.weixin.qq.com/s/abc', blocks: [], extraction: { status: 'restricted' } });
    expect((await t.get(`/v1/collections/${b.body.id}`)).body.extraction).toMatchObject({ status: 'failed', canRetry: true });
  });

  it('video platforms keep the original link and metadata; no reader', async () => {
    t.fetcher.set('https://www.bilibili.com/video/BV1abc411xyz', {
      html: '<html><head><meta property="og:title" content="编译原理速成"><meta property="og:type" content="video"><meta name="duration" content="PT9M5S"></head></html>',
    });
    const r = await t.send('POST', '/v1/collections', { url: 'https://www.bilibili.com/video/BV1abc411xyz/?spm_id_from=333&vd_source=zz' });
    await t.ctx.jobs.drain();
    const d = await t.get(`/v1/collections/${r.body.id}`);
    expect(d.body).toMatchObject({ format: 'video', title: '编译原理速成', durationLabel: '9:05', descriptionHint: '添加一句描述', canonicalUrl: 'https://www.bilibili.com/video/BV1abc411xyz' });
  });

  it('starter topics stay renamed or deleted; affected edits conflict and other clients receive change events', async () => {
    const owner = (await t.get('/v1/auth/session')).body.owner.id;
    const cursor = t.ctx.events.latestSeq(owner);
    const topics = (await t.get('/v1/collections/categories')).body.items as Array<{ id: string; name: string }>;
    const tech = topics.find(c => c.name === '技术')!;
    const version = (await t.get('/v1/collections/col_bpe')).body.version;
    await t.send('PATCH', '/v1/collections/categories/' + tech.id, { name: '技术阅读' });
    const afterRename = (await t.get('/v1/collections')).body.facets.categories;
    expect(afterRename.map((c: { name: string }) => c.name)).not.toContain('技术');
    expect(afterRename).toContainEqual(expect.objectContaining({ id: tech.id, name: '技术阅读' }));
    const stale = await t.send('PATCH', '/v1/collections/col_bpe', { categories: ['AI'] }, { 'if-match': String(version) });
    expect(stale.status).toBe(412);
    await t.send('DELETE', '/v1/collections/categories/' + tech.id);
    const afterDelete = (await t.get('/v1/collections/categories')).body.items;
    expect(afterDelete.map((c: { name: string }) => c.name)).not.toContain('技术');
    expect((await t.get('/v1/collections/col_bpe')).body.categories).toEqual(['AI']);
    const created = (await t.send('POST', '/v1/collections/categories', { name: '技术' })).body;
    const events = t.ctx.events.since(owner, cursor);
    expect(events.map(e => [e.type, e.entityId])).toEqual([
      ['collection.category_renamed', tech.id], ['collection.category_deleted', tech.id], ['collection.category_created', created.id],
    ]);
  });

  it('categories: create, rename, deleting moves orphans to 未分类; 未分类 is protected', async () => {
    const c = await t.send('POST', '/v1/collections/categories', { name: '课程' });
    expect(c.status).toBe(201);
    expect((await t.send('POST', '/v1/collections/categories', { name: '课程' })).status).toBe(409);
    await t.send('PATCH', '/v1/collections/col_weekend_film', { categories: ['课程'] });
    await t.send('PATCH', `/v1/collections/categories/${c.body.id}`, { name: '学习' });
    expect((await t.get('/v1/collections/col_weekend_film')).body.categories).toEqual(['学习']);
    await t.send('DELETE', `/v1/collections/categories/${c.body.id}`);
    expect((await t.get('/v1/collections/col_weekend_film')).body.categories).toEqual(['未分类']);
    const cats = (await t.get('/v1/collections/categories')).body.items;
    const un = cats.find((x: any) => x.name === '未分类');
    expect((await t.send('DELETE', `/v1/collections/categories/${un.id}`)).status).toBe(409);
  });
});

describe('URL & SSRF guard', () => {
  it('preserves parentheses in shared article paths through preview, save and deduplication', async () => {
    const url = 'https://en.wikipedia.org/wiki/Python_(programming_language)';
    const shared = '推荐阅读 (' + url + '?utm_source=sample)。';
    const preview = await t.send('POST', '/v1/collections/preview', { url: shared });
    expect(preview.body.canonicalUrl).toBe(url);
    const saved = await t.send('POST', '/v1/collections', { url, personalNote: '阅读笔记' });
    const repeated = await t.send('POST', '/v1/collections', { url: shared });
    expect(repeated.status).toBe(200);
    expect(repeated.body).toMatchObject({ id: saved.body.id, url, personalNote: '阅读笔记' });
  });

  it('canonicalises share links and strips tracking parameters without losing content params', () => {
    expect(canonicalUrl('https://www.bilibili.com/video/BV1xx411c7mD/?p=1&spm_id_from=a')).toBe('https://www.bilibili.com/video/BV1xx411c7mD');
    expect(canonicalUrl('https://youtu.be/abc?si=1')).toBe('https://www.youtube.com/watch?v=abc');
    expect(canonicalUrl('http://www.Example.org/a/?b=2&a=1&utm_x=3')).toBe('https://example.org/a?a=1&b=2');
    expect(canonicalUrl('推荐阅读 https://blog.example.org/post/?utm_source=x&fbclid=1&gclid=2&msclkid=3&mc_eid=4&_ga=5&id=42。')).toBe(
      'https://blog.example.org/post?id=42',
    );
    expect(stripTrackingParams('http://www.onlywww.example.org/post?utm_medium=share&fbclid=abc&page=2#sec')).toBe(
      'http://www.onlywww.example.org/post?page=2',
    );
  });

  it('blocks loopback, private, link-local (cloud metadata), Tailscale CGNAT and expanded IPv6 forms', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.101.102.103',
      '0.0.0.0',
      '::1',
      '0000::1',
      '0:0:0:0:0:0:0:1',
      '0:0:0:0:0:0:0:0',
      'fd00::1',
      'fe80::1',
      'fec0::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '0:0:0:0:0:ffff:7f00:1',
      '::ffff:0:127.0.0.1',
      '64:ff9b::127.0.0.1',
      '64:ff9b::169.254.169.254',
      '64:ff9b:1::1',
      '[::ffff:100.64.0.1]',
    ]) {
      expect(isForbiddenAddress(ip)).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::8.8.8.8']) {
      expect(isForbiddenAddress(ip)).toBe(false);
    }
  });

  it('HttpContentFetcher validates every redirect hop, connect-time DNS, size cap and timeout', async () => {
    // 1. Redirect hop to private/loopback/metadata/disallowed port/scheme is blocked.
    const redirectCases: Array<[string, string]> = [
      ['http://127.0.0.1/admin', 'BLOCKED_ADDRESS'],
      ['http://[::ffff:127.0.0.1]/admin', 'BLOCKED_ADDRESS'],
      ['http://169.254.169.254/latest/meta-data/', 'BLOCKED_ADDRESS'],
      ['http://100.100.100.100/dns', 'BLOCKED_ADDRESS'],
      ['https://example.org:8443/secret', 'BLOCKED_PORT'],
      ['file:///etc/passwd', 'BLOCKED_SCHEME'],
    ];
    for (const [target, expectedCode] of redirectCases) {
      const f = new HttpContentFetcher({
        fetch: (async () =>
          new Response(null, { status: 302, headers: { location: target } }) as unknown as Awaited<ReturnType<typeof import('undici').fetch>>) as any,
      });
      await expect(f.fetchPage('https://public.example.org/start')).rejects.toMatchObject({ code: expectedCode });
      await f.close();
    }

    // 2. Too many redirects is capped.
    const loopFetcher = new HttpContentFetcher({
      maxRedirects: 2,
      fetch: (async () =>
        new Response(null, { status: 302, headers: { location: 'https://public.example.org/loop' } }) as any) as any,
    });
    await expect(loopFetcher.fetchPage('https://public.example.org/start')).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' });
    await loopFetcher.close();

    // 3. Oversized Content-Length and oversized streaming body are rejected with TOO_LARGE.
    const headerLarge = new HttpContentFetcher({
      maxBytes: 100,
      fetch: (async () =>
        new Response('x'.repeat(200), {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': '200' },
        }) as any) as any,
    });
    await expect(headerLarge.fetchPage('https://public.example.org/big')).rejects.toMatchObject({ code: 'TOO_LARGE' });
    await headerLarge.close();

    const streamLarge = new HttpContentFetcher({
      maxBytes: 50,
      fetch: (async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('<html><body>' + 'a'.repeat(60) + '</body></html>'));
            c.close();
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/html' } }) as any;
      }) as any,
    });
    await expect(streamLarge.fetchPage('https://public.example.org/stream-big')).rejects.toMatchObject({ code: 'TOO_LARGE' });
    await streamLarge.close();

    // 4. Timeout during fetch or body streaming classifies as TIMEOUT.
    const timeoutFetcher = new HttpContentFetcher({
      timeoutMs: 50,
      fetch: (async () => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }) as any,
    });
    await expect(timeoutFetcher.fetchPage('https://public.example.org/slow')).rejects.toMatchObject({ code: 'TIMEOUT' });
    await timeoutFetcher.close();
  });

  it('extracts figure code blocks, skips line-number gutters, resolves lazy images, protects canonicalUrl on restricted redirects, and syncs reading position across two clients', async () => {
    const richBlog = `<!doctype html><html><head>
      <title>Go Slices: usage and internals - The Go Blog</title>
      <meta name="author" content="Andrew Gerrand">
      <meta property="article:author" content="https://www.facebook.com/golang">
      <meta property="og:site_name" content="The Go Blog">
      <meta property="og:description" content="Go's slice type provides a convenient and efficient means of working with sequences of typed data.">
    </head><body><article>
      <h1>Go Slices: usage and internals</h1>
      <h2>Introduction</h2>
      <p>${para}</p>
      <figure><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-original="/blog/slices-intro/slice-array.png" alt="slice diagram"><figcaption>Figure 1: Slice header and backing array</figcaption></figure>
      <h2>Arrays and Slices</h2>
      <p>${para}</p>
      <figure class="highlight go"><table><tr>
        <td class="gutter"><pre>1\n2\n3</pre></td>
        <td class="code"><pre><code>var a [4]int<br>a[0] = 1<br>i := a[0]</code></pre></td>
      </tr></table></figure>
      <h3>Growing slices</h3>
      <p>${para}</p>
    </article></body></html>`;

    t.fetcher.set('https://go.dev/blog/slices-intro', { html: richBlog });

    // Preview with malformed % in path does not crash (returns 200)
    const badPct = await t.send('POST', '/v1/collections/preview', { url: 'https://go.dev/blog/slices-intro%2?utm_source=rss' });
    expect(badPct.status).toBe(200);

    // 1. Save with multiple categories & note
    const created = await t.send('POST', '/v1/collections', {
      url: 'https://go.dev/blog/slices-intro',
      categories: ['技术', 'AI'],
      personalNote: '第一次保存的切片底层数组笔记',
    });
    expect(created.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = await t.get(`/v1/collections/${created.body.id}`);
    expect(detail.body).toMatchObject({
      title: 'Go Slices: usage and internals',
      author: 'Andrew Gerrand',
      sourceName: 'The Go Blog',
      format: 'blog',
      categories: ['技术', 'AI'],
      personalNote: '第一次保存的切片底层数组笔记',
      url: 'https://go.dev/blog/slices-intro',
      extraction: { status: 'ok', label: '正文可读', canRetry: false },
    });
    expect(detail.body.blocks.map((b: any) => b.type)).toEqual(['heading', 'paragraph', 'image', 'heading', 'paragraph', 'code', 'heading', 'paragraph']);
    expect(detail.body.blocks[2]).toEqual({
      type: 'image',
      src: 'https://go.dev/blog/slices-intro/slice-array.png',
      alt: 'Figure 1: Slice header and backing array',
    });
    expect(detail.body.blocks[5]).toEqual({
      type: 'code',
      lang: 'go',
      text: 'var a [4]int\na[0] = 1\ni := a[0]',
    });

    // 2. Saving second link with utm_* / fbclid / share-sheet prefix reuses item and keeps original note & multi-select categories
    const dupPreview = await t.send('POST', '/v1/collections/preview', {
      url: '分享好文 https://www.go.dev/blog/slices-intro/?utm_source=wechat&utm_medium=social&fbclid=IwAR123#heading',
    });
    expect(dupPreview.body.existing).toMatchObject({
      id: created.body.id,
      categories: ['技术', 'AI'],
      personalNote: '第一次保存的切片底层数组笔记',
    });
    const dupSave = await t.send('POST', '/v1/collections', {
      url: '分享好文 https://www.go.dev/blog/slices-intro/?utm_source=wechat&utm_medium=social&fbclid=IwAR123#heading',
      categories: ['娱乐'],
      personalNote: '第二次试图覆盖的备注',
    });
    expect(dupSave.status).toBe(200);
    expect(dupSave.body).toMatchObject({
      id: created.body.id,
      categories: ['技术', 'AI'],
      personalNote: '第一次保存的切片底层数组笔记',
    });

    // 3. Two independent clients persist & sync reading position (last write wins + SSE event emitted)
    const owner = (await t.get('/v1/auth/session')).body.owner.id;
    const seqBefore = t.ctx.events.latestSeq(owner);
    const clientA = await t.send('PUT', `/v1/collections/${created.body.id}/reading-position`, {
      blockIndex: 3,
      blockOffset: 0.25,
      progress: 0.41,
      deviceName: '桌面浏览器',
    });
    expect(clientA.status).toBe(200);
    expect(clientA.body.readingPosition).toMatchObject({ blockIndex: 3, blockOffset: 0.25, progress: 0.41, deviceName: '桌面浏览器' });

    // Client B reads Client A's position, then advances to code block 5 on iPhone
    const clientBRead = await t.get(`/v1/collections/${created.body.id}`);
    expect(clientBRead.body.readingPosition).toMatchObject({ blockIndex: 3, deviceName: '桌面浏览器' });
    await t.send('PUT', `/v1/collections/${created.body.id}/reading-position`, {
      blockIndex: 5,
      blockOffset: 0.5,
      progress: 0.69,
      deviceName: 'iPhone',
    });
    const clientAReload = await t.get(`/v1/collections/${created.body.id}`);
    expect(clientAReload.body.readingPosition).toMatchObject({ blockIndex: 5, blockOffset: 0.5, progress: 0.69, deviceName: 'iPhone' });
    expect(clientAReload.body.readingProgress).toBe(0.69);
    const posEvents = t.ctx.events.since(owner, seqBefore).filter((e) => e.type === 'collection.position');
    expect(posEvents).toHaveLength(2);

    // 4. Restricted page that redirected to /login keeps original canonicalUrl so dedup & retry still target the article URL
    t.fetcher.set('https://member.example.org/deep-dive', {
      finalUrl: 'https://member.example.org/login?next=/deep-dive',
      status: 200,
      html: '<html><head><meta property="og:title" content="会员深度长文"></head><body>请登录后阅读全文</body></html>',
    });
    const restricted = await t.send('POST', '/v1/collections', {
      url: 'https://member.example.org/deep-dive?utm_source=newsletter',
      categories: ['技术'],
    });
    await t.ctx.jobs.drain();
    const restrictedDetail = await t.get(`/v1/collections/${restricted.body.id}`);
    expect(restrictedDetail.body).toMatchObject({
      title: '会员深度长文',
      canonicalUrl: 'https://member.example.org/deep-dive',
      blocks: [],
      extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
    });

    // 5. Temporarily unreachable page -> failed -> owner adds note -> upstream recovers -> retry succeeds & keeps note
    const down = await t.send('POST', '/v1/collections', {
      url: 'https://flaky.example.org/post-1',
      categories: ['技术', 'AI'],
    });
    await t.ctx.jobs.drain();
    expect((await t.get(`/v1/collections/${down.body.id}`)).body.extraction).toMatchObject({
      status: 'failed',
      label: '读取失败',
      reason: '暂时无法访问原网页，可稍后重新读取',
      canRetry: true,
    });
    await t.send('PATCH', `/v1/collections/${down.body.id}`, { personalNote: '稍后重试的排障笔记' });
    t.fetcher.set('https://flaky.example.org/post-1', { html: ARTICLE });
    await t.send('POST', `/v1/collections/${down.body.id}/extract`);
    await t.ctx.jobs.drain();
    const recovered = await t.get(`/v1/collections/${down.body.id}`);
    expect(recovered.body).toMatchObject({
      title: 'Rust 所有权',
      personalNote: '稍后重试的排障笔记',
      categories: ['技术', 'AI'],
      extraction: { status: 'ok', label: '正文可读', canRetry: false },
    });
    expect(recovered.body.blocks.length).toBeGreaterThan(0);
  });
});

describe('哔哩哔哩 · 长短链去重、分 P 跳转与元信息保护', () => {
  const BILI_MULTIPART_HTML = (p2Duration = 625, p3Duration = 910) => `<!doctype html><html><head>
    <title>操作系统导论精讲_哔哩哔哩_bilibili</title>
    <meta property="og:title" content="操作系统导论精讲_哔哩哔哩_bilibili">
    <meta name="author" content="清风讲系统">
    <meta name="description" content="从进程调度到虚拟内存，配套实验代码讲解。, 视频播放量 12345、弹幕量 320、点赞数 890、投硬币枚数 410、收藏人数 1200、转发人数 88, 视频作者 清风讲系统, 作者简介 专注计算机基础课程">
  </head><body><script>window.__INITIAL_STATE__={"videoData":{"bvid":"BV1xx411c7mD","duration":1800,"pages":[{"page":1,"part":"课程介绍","duration":265},{"page":2,"part":"页表与地址翻译","duration":${p2Duration}},{"page":3,"part":"缺页中断与置换","duration":${p3Duration}}]}};</script></body></html>`;

  it('normalizes BV case, m.bilibili.com, b23.tv/BV..., ?p=1 vs ?p=2, and strips share-sheet text & tracking params', () => {
    expect(canonicalUrl('https://m.bilibili.com/video/bv1xx411c7mD/?p=1&spm_id_from=333.788&vd_source=abc&share_source=copy_web&timestamp=1730000000&ts=1730000000&bbid=xyz&unique_k=111')).toBe(
      'https://www.bilibili.com/video/BV1xx411c7mD',
    );
    expect(canonicalUrl('【操作系统导论精讲-哔哩哔哩】 https://www.bilibili.com/s/video/BV1xx411c7mD?p=2&share_medium=iphone&share_plat=ios&share_session_id=s1&share_tag=s_i&vd_source=def')).toBe(
      'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
    );
    expect(canonicalUrl('https://b23.tv/BV1xx411c7mD?p=3&ts=1730000000')).toBe(
      'https://www.bilibili.com/video/BV1xx411c7mD?p=3',
    );
  });

  it('dedupes BV long link, m.bilibili.com, and b23.tv 302 short link for the same part (?p=2) while keeping ?p=3 separate with its own watch link', async () => {
    t.fetcher.set('https://www.bilibili.com/video/BV1xx411c7mD?p=2', {
      finalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
      html: BILI_MULTIPART_HTML(625, 910),
    });
    t.fetcher.set('https://b23.tv/shortP2', {
      finalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&vd_source=track123&spm_id_from=333.1007',
      html: BILI_MULTIPART_HTML(625, 910),
    });
    t.fetcher.set('https://b23.tv/shortP3', {
      finalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3&share_source=copy_web',
      html: BILI_MULTIPART_HTML(625, 910),
    });
    t.fetcher.set('https://www.bilibili.com/video/BV1xx411c7mD?p=3', {
      finalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3',
      html: BILI_MULTIPART_HTML(625, 910),
    });

    // 1. Save P2 via standard BV URL with tracking params and owner timecode note
    const p2Save = await t.send('POST', '/v1/collections', {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm_id_from=333.999&vd_source=aaa&timestamp=1732100000',
      categories: ['技术'],
      description: '04:15 多级页表图解',
      personalNote: '结合操作系统实验二复习地址翻译',
    });
    expect(p2Save.status).toBe(201);
    await t.ctx.jobs.drain();

    const p2Detail = await t.get(`/v1/collections/${p2Save.body.id}`);
    expect(p2Detail.body).toMatchObject({
      title: '操作系统导论精讲（P2 · 页表与地址翻译）',
      author: '清风讲系统',
      sourceName: '哔哩哔哩',
      platform: 'bilibili',
      format: 'video',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
      canonicalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
      summary: '从进程调度到虚拟内存，配套实验代码讲解。',
      description: '04:15 多级页表图解',
      personalNote: '结合操作系统实验二复习地址翻译',
      durationLabel: '10:25',
      extraction: { status: 'not_applicable', label: '视频 · 在原平台观看' },
    });

    // 2. Preview & save b23.tv short link pointing to the SAME P2 -> resolves via 302 and reuses existing item untouched
    const shortP2Preview = await t.send('POST', '/v1/collections/preview', {
      url: '【操作系统导论精讲】 https://b23.tv/shortP2?share_plat=ios&ts=1732100099',
    });
    expect(shortP2Preview.status).toBe(200);
    expect(shortP2Preview.body).toMatchObject({
      canonicalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
      platform: 'bilibili',
      suggestedFormat: 'video',
      existing: { id: p2Save.body.id },
    });

    const shortP2Dup = await t.send('POST', '/v1/collections', {
      url: 'https://b23.tv/shortP2',
      description: '试图覆盖的描述',
      personalNote: '试图覆盖的备注',
    });
    expect(shortP2Dup.status).toBe(200);
    expect(shortP2Dup.body).toMatchObject({
      id: p2Save.body.id,
      description: '04:15 多级页表图解',
      personalNote: '结合操作系统实验二复习地址翻译',
    });

    // 3. Preview & save m.bilibili.com pointing to same P2 -> also reuses existing item
    const mobileP2Preview = await t.send('POST', '/v1/collections/preview', {
      url: 'https://m.bilibili.com/video/BV1xx411c7mD?p=2&bbid=mobile1&unique_k=999',
    });
    expect(mobileP2Preview.body.existing?.id).toBe(p2Save.body.id);

    // 4. Short link pointing to a DIFFERENT part (?p=3) -> creates an independent item preserving ?p=3 watch URL and P3 duration
    const p3Save = await t.send('POST', '/v1/collections', {
      url: 'https://b23.tv/shortP3',
      categories: ['技术'],
      description: '06:40 LRU 置换策略',
    });
    expect(p3Save.status).toBe(201);
    expect(p3Save.body.id).not.toBe(p2Save.body.id);
    await t.ctx.jobs.drain();

    const p3Detail = await t.get(`/v1/collections/${p3Save.body.id}`);
    expect(p3Detail.body).toMatchObject({
      title: '操作系统导论精讲（P3 · 缺页中断与置换）',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3',
      canonicalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3',
      durationLabel: '15:10',
      description: '06:40 LRU 置换策略',
    });

    // 5. Re-saving P3 via long BV URL matches the item originally saved via b23.tv/shortP3
    const p3LongPreview = await t.send('POST', '/v1/collections/preview', {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3&vd_source=again',
    });
    expect(p3LongPreview.body.existing?.id).toBe(p3Save.body.id);
  });

  it('handles missing/placeholder summary, missing duration, restricted response, and protects owner edits on re-extract', async () => {
    // 1. Placeholder summary ("-, 视频播放量...") and missing duration -> summary empty, durationLabel null, descriptionHint shown
    t.fetcher.set('https://www.bilibili.com/video/BV1noDesc001', {
      finalUrl: 'https://www.bilibili.com/video/BV1noDesc001/',
      html: `<html><head>
        <meta property="og:title" content="无简介无时长演示视频_哔哩哔哩_bilibili">
        <meta property="og:description" content="-, 视频播放量 500、弹幕量 2、点赞数 10, 视频作者 演示UP主">
      </head><body></body></html>`,
    });
    const noDesc = await t.send('POST', '/v1/collections', {
      url: 'https://www.bilibili.com/video/BV1noDesc001',
      categories: ['技术', 'AI'],
    });
    expect(noDesc.status).toBe(201);
    await t.ctx.jobs.drain();

    const noDescDetail = await t.get(`/v1/collections/${noDesc.body.id}`);
    expect(noDescDetail.body).toMatchObject({
      title: '无简介无时长演示视频',
      author: '演示UP主',
      summary: '',
      durationLabel: null,
      descriptionHint: '添加一句描述',
      extraction: { status: 'not_applicable' },
    });

    // Owner edits title, timecode description, note, and multi-select categories -> re-extract must never overwrite any of them
    await t.send('PATCH', `/v1/collections/${noDesc.body.id}`, {
      title: '我改过的 B 站视频标题',
      description: '01:12 重点公式推导',
      personalNote: '手写备注：不要被重新抓取覆盖',
      categories: ['技术', 'AI'],
    });
    t.fetcher.set('https://www.bilibili.com/video/BV1noDesc001', {
      finalUrl: 'https://www.bilibili.com/video/BV1noDesc001/',
      html: `<html><head>
        <meta property="og:title" content="站点更新后的新标题_哔哩哔哩_bilibili">
        <meta name="author" content="演示UP主">
        <meta property="og:description" content="补充后的公开简介。, 视频播放量 999, 视频作者 演示UP主">
        <meta name="duration" content="PT5M12S">
      </head><body></body></html>`,
    });
    await t.send('POST', `/v1/collections/${noDesc.body.id}/extract`);
    await t.ctx.jobs.drain();

    const afterReExtract = await t.get(`/v1/collections/${noDesc.body.id}`);
    expect(afterReExtract.body).toMatchObject({
      title: '我改过的 B 站视频标题',
      description: '01:12 重点公式推导',
      personalNote: '手写备注：不要被重新抓取覆盖',
      categories: ['技术', 'AI'],
      summary: '补充后的公开简介。',
      durationLabel: '5:12',
      descriptionHint: null,
    });

    // 2. Risk-controlled / 403 Bilibili page -> restricted, no fabricated duration or summary, preserves watch URL
    t.fetcher.set('https://www.bilibili.com/video/BV1block0001', {
      finalUrl: 'https://www.bilibili.com/video/BV1block0001',
      status: 403,
      html: '<html><head><title>403 Forbidden</title></head><body>验证码拦截</body></html>',
    });
    const blocked = await t.send('POST', '/v1/collections', {
      url: 'https://www.bilibili.com/video/BV1block0001',
      description: '手动写的时间点 03:20',
    });
    await t.ctx.jobs.drain();
    const blockedDetail = await t.get(`/v1/collections/${blocked.body.id}`);
    expect(blockedDetail.body).toMatchObject({
      format: 'video',
      url: 'https://www.bilibili.com/video/BV1block0001',
      summary: '',
      durationLabel: null,
      description: '手动写的时间点 03:20',
      extraction: { status: 'restricted', canRetry: true },
    });
  });

  it('first saves a b23.tv short link when offline/unresolved, then adopts canonical BV URL & watch URL once background extraction resolves 302', async () => {
    // At save time, b23.tv/laterP2 fails to resolve (e.g. transient timeout) -> saved with b23.tv canonical
    const saved = await t.send('POST', '/v1/collections', {
      url: 'https://b23.tv/laterP2',
      personalNote: '先存短链再后台解析',
    });
    expect(saved.status).toBe(201);
    expect(saved.body.canonicalUrl).toBe('https://b23.tv/laterP2');

    // Before background extraction runs, upstream becomes reachable and 302s to BV... ?p=2
    t.fetcher.set('https://b23.tv/laterP2', {
      finalUrl: 'https://www.bilibili.com/video/BV1later4112?p=2&vd_source=xyz',
      html: BILI_MULTIPART_HTML(480, 700),
    });
    await t.ctx.jobs.drain();

    const resolved = await t.get(`/v1/collections/${saved.body.id}`);
    expect(resolved.body).toMatchObject({
      url: 'https://www.bilibili.com/video/BV1later4112?p=2',
      canonicalUrl: 'https://www.bilibili.com/video/BV1later4112?p=2',
      durationLabel: '8:00',
      personalNote: '先存短链再后台解析',
    });

    // Subsequent preview with the long BV URL ?p=2 now matches the existing item!
    const longPreview = await t.send('POST', '/v1/collections/preview', {
      url: 'https://www.bilibili.com/video/BV1later4112?p=2&spm_id_from=333.1',
    });
    expect(longPreview.body.existing?.id).toBe(saved.body.id);
  });
});

describe('YouTube · 同视频 ID 去重、公开元信息与不可用/受限状态', () => {
  it('canonicalizes all YouTube video URL variants, preserves 11-char ID case, and strips tracking/playlist params', () => {
    const expected = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
    const variants = [
      'https://youtu.be/jNQXAC9IVRw?si=abc123&t=10',
      'https://youtu.be/jNQXAC9IVRw/',
      'https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PL123&index=2&t=15s&si=xyz&feature=youtu.be&pp=ygU&ab_channel=jawed',
      'https://m.youtube.com/watch?app=mobile&v=jNQXAC9IVRw&feature=shared',
      'https://music.youtube.com/watch?v=jNQXAC9IVRw&si=music123',
      'https://youtube.com/shorts/jNQXAC9IVRw?feature=share&si=short1',
      'https://www.youtube.com/live/jNQXAC9IVRw?si=live1',
      'https://www.youtube.com/embed/jNQXAC9IVRw?start=5&si=embed1',
      'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw',
      '分享视频 https://youtu.be/jNQXAC9IVRw?si=shareSheet#top',
    ];
    for (const v of variants) {
      expect(canonicalUrl(v)).toBe(expected);
    }
    // Preserves case sensitivity of the 11-char video ID
    expect(canonicalUrl('https://youtu.be/AbCdEfGhIjK?si=1')).toBe('https://www.youtube.com/watch?v=AbCdEfGhIjK');
    expect(canonicalUrl('https://youtu.be/abcdefghijk?si=1')).toBe('https://www.youtube.com/watch?v=abcdefghijk');
  });

  it('dedupes short link, watch, mobile, shorts, live, embed, and music URLs to one item with clean watch URL & keeps owner notes', async () => {
    t.fetcher.set('https://www.youtube.com/watch?v=jNQXAC9IVRw', {
      finalUrl: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
      html: `<!doctype html><html><head>
        <title>Me at the zoo - YouTube</title>
        <meta name="description" content="The first video on YouTube.">
        <meta itemprop="duration" content="PT0M19S">
        <span itemprop="author" itemscope itemtype="http://schema.org/Person"><link itemprop="name" content="jawed"></span>
      </head><body><script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},"videoDetails":{"videoId":"jNQXAC9IVRw","title":"Me at the zoo","lengthSeconds":"19","author":"jawed"}};</script></body></html>`,
    });

    const preview = await t.send('POST', '/v1/collections/preview', {
      url: 'https://youtu.be/jNQXAC9IVRw?si=track123&t=4',
    });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
      canonicalUrl: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
      platform: 'youtube',
      sourceName: 'YouTube',
      suggestedFormat: 'video',
      existing: null,
    });

    const saved = await t.send('POST', '/v1/collections', {
      url: 'https://youtu.be/jNQXAC9IVRw?si=track123&t=4',
      categories: ['娱乐'],
      description: '00:05 动物园大象片段',
      personalNote: '历史第一个 YouTube 视频',
    });
    expect(saved.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = await t.get(`/v1/collections/${saved.body.id}`);
    expect(detail.body).toMatchObject({
      title: 'Me at the zoo',
      author: 'jawed',
      sourceName: 'YouTube',
      platform: 'youtube',
      format: 'video',
      url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
      canonicalUrl: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
      summary: 'The first video on YouTube.',
      description: '00:05 动物园大象片段',
      personalNote: '历史第一个 YouTube 视频',
      durationLabel: '0:19',
      descriptionHint: null,
      extraction: { status: 'not_applicable', label: '视频 · 在原平台观看' },
    });

    const dupUrls = [
      'https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PL99&index=1&ab_channel=jawed',
      'https://m.youtube.com/watch?v=jNQXAC9IVRw&feature=shared',
      'https://youtube.com/shorts/jNQXAC9IVRw?si=short9',
      'https://www.youtube.com/live/jNQXAC9IVRw?si=live9',
      'https://www.youtube.com/embed/jNQXAC9IVRw?start=2',
      'https://music.youtube.com/watch?v=jNQXAC9IVRw&si=music9',
    ];
    for (const dupUrl of dupUrls) {
      const p = await t.send('POST', '/v1/collections/preview', { url: dupUrl });
      expect(p.body.existing?.id).toBe(saved.body.id);
      const dupSave = await t.send('POST', '/v1/collections', {
        url: dupUrl,
        description: '试图覆盖手写说明',
        personalNote: '试图覆盖本人笔记',
      });
      expect(dupSave.status).toBe(200);
      expect(dupSave.body).toMatchObject({
        id: saved.body.id,
        url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
        description: '00:05 动物园大象片段',
        personalNote: '历史第一个 YouTube 视频',
      });
    }
  });

  it('filters generic YouTube placeholder descriptions, supports JSON-LD & lengthSeconds, leaves missing duration null, and protects owner edits', async () => {
    // 1. Generic placeholder description + missing duration -> summary empty, durationLabel null, descriptionHint shown
    t.fetcher.set('https://www.youtube.com/watch?v=NoMeta00001', {
      finalUrl: 'https://www.youtube.com/watch?v=NoMeta00001',
      html: `<!doctype html><html><head>
        <title>Systems Talk Live - YouTube</title>
        <meta name="description" content="在 YouTube 上畅享你喜爱的视频和音乐，上传原创内容并与亲朋好友和全世界观众分享你的视频。">
        <meta property="og:description" content="Enjoy the videos and music you love, upload original content, and share it all with friends, family, and the world on YouTube.">
      </head><body><script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},"videoDetails":{"videoId":"NoMeta00001","lengthSeconds":"0","author":"Systems Channel"}};</script></body></html>`,
    });
    const noMeta = await t.send('POST', '/v1/collections', {
      url: 'https://www.youtube.com/watch?v=NoMeta00001',
      categories: ['技术'],
    });
    expect(noMeta.status).toBe(201);
    await t.ctx.jobs.drain();

    const noMetaDetail = await t.get(`/v1/collections/${noMeta.body.id}`);
    expect(noMetaDetail.body).toMatchObject({
      title: 'Systems Talk Live',
      author: 'Systems Channel',
      summary: '',
      durationLabel: null,
      descriptionHint: '添加一句描述',
      extraction: { status: 'not_applicable' },
    });

    // Owner edits title, description, note -> re-extract with JSON-LD & lengthSeconds updates summary/duration without overwriting owner fields
    await t.send('PATCH', `/v1/collections/${noMeta.body.id}`, {
      title: '我改过的 YouTube 标题',
      description: '12:30 并发调度讲解',
      personalNote: '保留我的手写笔记',
    });
    t.fetcher.set('https://www.youtube.com/watch?v=NoMeta00001', {
      finalUrl: 'https://www.youtube.com/watch?v=NoMeta00001',
      html: `<!doctype html><html><head>
        <title>Updated Upstream Title - YouTube</title>
        <meta name="description" content="YouTube">
        <script type="application/ld+json">${JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'VideoObject',
          name: 'Updated Upstream Title',
          description: 'Deep dive into scheduler internals and lock-free queues.',
          author: { '@type': 'Person', name: 'Systems Channel' },
        })}</script>
      </head><body><script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},"videoDetails":{"videoId":"NoMeta00001","lengthSeconds":"3725","author":"Systems Channel"}};</script></body></html>`,
    });
    await t.send('POST', `/v1/collections/${noMeta.body.id}/extract`);
    await t.ctx.jobs.drain();

    const afterReExtract = await t.get(`/v1/collections/${noMeta.body.id}`);
    expect(afterReExtract.body).toMatchObject({
      title: '我改过的 YouTube 标题',
      description: '12:30 并发调度讲解',
      personalNote: '保留我的手写笔记',
      summary: 'Deep dive into scheduler internals and lock-free queues.',
      durationLabel: '1:02:05',
      descriptionHint: null,
    });
  });

  it('marks unavailable, private, login-wall, consent-redirect, and 404/410 YouTube videos as restricted without fabricating content and preserves notes on duplicate save', async () => {
    const cases: Array<{ id: string; page: Partial<import('../src/connectors/web/fetcher.js').FetchedPage>; note: string; desc: string }> = [
      {
        id: 'Unavail0001',
        page: {
          status: 200,
          finalUrl: 'https://www.youtube.com/watch?v=Unavail0001',
          html: `<!doctype html><html><head><title> - YouTube</title><meta name="description" content="在 YouTube 上畅享你喜爱的视频和音乐，上传原创内容并与亲朋好友和全世界观众分享你的视频。"></head><body><script>var ytInitialPlayerResponse={"playabilityStatus":{"status":"ERROR","reason":"Video unavailable"}};</script></body></html>`,
        },
        note: '已下架视频的笔记',
        desc: '原视频已不可用',
      },
      {
        id: 'Private0002',
        page: {
          status: 200,
          finalUrl: 'https://www.youtube.com/watch?v=Private0002',
          html: `<!doctype html><html><head><title> - YouTube</title><meta name="description" content="Enjoy the videos and music you love, upload original content, and share it all with friends, family, and the world on YouTube."></head><body><script>var ytInitialPlayerResponse={"playabilityStatus":{"status":"LOGIN_REQUIRED","reason":"Private video"}};</script></body></html>`,
        },
        note: '私密视频笔记',
        desc: '设为私享的视频',
      },
      {
        id: 'BotWall0003',
        page: {
          status: 200,
          finalUrl: 'https://www.youtube.com/watch?v=BotWall0003',
          html: `<!doctype html><html><head><title> - YouTube</title><meta name="description" content="在 YouTube 上畅享你喜爱的视频和音乐，上传原创内容并与亲朋好友和全世界观众分享你的视频。"></head><body><script>var ytInitialPlayerResponse={"playabilityStatus":{"status":"LOGIN_REQUIRED","reason":"请登录，以便我们确认你不是聊天机器人"}};</script></body></html>`,
        },
        note: '风控登录墙笔记',
        desc: '需在原平台打开',
      },
      {
        id: 'Consent0004',
        page: {
          status: 200,
          finalUrl: 'https://consent.youtube.com/m?continue=https://www.youtube.com/watch?v=Consent0004',
          html: '<!doctype html><html><head><title>Before you continue to YouTube</title></head><body>Before you continue to YouTube</body></html>',
        },
        note: '同意页笔记',
        desc: '保留原视频入口',
      },
      {
        id: 'Gone4040005',
        page: {
          status: 404,
          finalUrl: 'https://www.youtube.com/watch?v=Gone4040005',
          html: '<html><head><title>404 Not Found</title></head><body>Not Found</body></html>',
        },
        note: '404 视频笔记',
        desc: '已移除 404',
      },
      {
        id: 'Gone4100006',
        page: {
          status: 410,
          finalUrl: 'https://www.youtube.com/watch?v=Gone4100006',
          html: '<html><head><title>410 Gone</title></head><body>Gone</body></html>',
        },
        note: '410 视频笔记',
        desc: '已移除 410',
      },
    ];

    for (const c of cases) {
      const watchUrl = `https://www.youtube.com/watch?v=${c.id}`;
      t.fetcher.set(watchUrl, c.page);
      const saved = await t.send('POST', '/v1/collections', {
        url: watchUrl,
        personalNote: c.note,
        description: c.desc,
      });
      expect(saved.status).toBe(201);
      await t.ctx.jobs.drain();

      const detail = await t.get(`/v1/collections/${saved.body.id}`);
      expect(detail.body).toMatchObject({
        platform: 'youtube',
        format: 'video',
        url: watchUrl,
        canonicalUrl: watchUrl,
        summary: '',
        durationLabel: null,
        blocks: [],
        personalNote: c.note,
        description: c.desc,
        extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
      });

      // Duplicate save via youtu.be short link returns 200 and preserves owner note & description
      const dup = await t.send('POST', '/v1/collections', {
        url: `https://youtu.be/${c.id}?si=again`,
        personalNote: '不应覆盖的笔记',
        description: '不应覆盖的说明',
      });
      expect(dup.status).toBe(200);
      expect(dup.body).toMatchObject({
        id: saved.body.id,
        url: watchUrl,
        personalNote: c.note,
        description: c.desc,
      });
    }
  });
});

describe('小红书 · 分享文本、短链去重与受限降级', () => {
  const XHS_NOTE_ID = '66a1b2c3000000001e03abcd';
  const XHS_CANONICAL = `https://www.xiaohongshu.com/explore/${XHS_NOTE_ID}`;
  const XHS_PUBLIC_NOTE_HTML = `<!doctype html><html><head>
    <title>深大南区自习室与咖啡馆实测 - 小红书</title>
    <meta property="og:title" content="深大南区自习室与咖啡馆实测 - 小红书">
    <meta name="author" content="南山学习搭子">
    <meta name="description" content="整理了深大南区五个插座多、安静适合写代码的自习点位。">
  </head><body><article>
    <h1>深大南区自习室与咖啡馆实测</h1>
    <p>${para}</p>
    <p>${para}</p>
  </article></body></html>`;

  it('extracts URL from Xiaohongshu share text, strips Chinese punctuation and tracking params, and normalizes note URL variants to /explore/<noteId>', () => {
    const shareText = '85 深圳周末自习室清单发布了一篇小红书笔记，快来看吧！ 😆 abcDEF12345 😆 http://xhslink.com/a/abc123XYZ，复制本条信息，打开【小红书】App查看精彩内容！';
    expect(canonicalUrl(shareText)).toBe('https://xhslink.com/a/abc123XYZ');
    expect(canonicalUrl('快来看这篇笔记！https://xhslink.com/o/xyz987！打开小红书查看')).toBe('https://xhslink.com/o/xyz987');

    const variants = [
      `https://www.xiaohongshu.com/explore/${XHS_NOTE_ID}?xsec_token=AB123_tok&xsec_source=pc_share&xhsshare=CopyLink&appuid=u100&apptime=1732100000&share_id=sid01&share_from_user_hidden=true&type=normal`,
      `https://www.xiaohongshu.com/discovery/item/${XHS_NOTE_ID}?xsec_token=CD456_tok&xsec_source=app_share&xhsshare=WeixinSession&appuid=u200&apptime=1732100099&share_id=sid02&share_from_user_hidden=false&type=video`,
      `https://m.xiaohongshu.com/discovery/item/${XHS_NOTE_ID}/?utm_source=share&share_id=sid03&type=normal`,
      `https://www.xiaohongshu.com/user/profile/5f1234567890abcdef123456/${XHS_NOTE_ID}?xsec_token=EF789&xsec_source=pc_user`,
      `85 标题文字 https://xiaohongshu.com/explore/${XHS_NOTE_ID}?xsec_token=GH000&share_from_user_hidden=true，复制本条信息`,
    ];
    for (const v of variants) {
      expect(canonicalUrl(v)).toBe(XHS_CANONICAL);
    }
  });

  it('dedupes xhslink.com 302 short link and full note URL variants in both save orders while preserving openable entry, owner title, and personal note', async () => {
    // Order 1: Save via App share text with xhslink.com short link first
    const shareText = '85 深大南区自习室实测发布了一篇小红书笔记，快来看吧！ 😆 demoToken 😆 http://xhslink.com/a/studySpot01，复制本条信息，打开【小红书】App查看精彩内容！';
    t.fetcher.set('https://xhslink.com/a/studySpot01', {
      finalUrl: `https://www.xiaohongshu.com/discovery/item/${XHS_NOTE_ID}?xsec_token=tok_live_1&xsec_source=app_share&xhsshare=CopyLink&share_id=s1&share_from_user_hidden=true&type=normal`,
      html: XHS_PUBLIC_NOTE_HTML,
    });
    t.fetcher.set(XHS_CANONICAL, {
      finalUrl: XHS_CANONICAL,
      html: XHS_PUBLIC_NOTE_HTML,
    });

    const preview = await t.send('POST', '/v1/collections/preview', { url: shareText });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      url: 'http://xhslink.com/a/studySpot01',
      canonicalUrl: XHS_CANONICAL,
      platform: 'xiaohongshu',
      sourceName: '小红书',
      existing: null,
    });

    const saved = await t.send('POST', '/v1/collections', {
      url: shareText,
      categories: ['技术'],
      personalNote: '期末周去三楼靠窗位置',
    });
    expect(saved.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = await t.get(`/v1/collections/${saved.body.id}`);
    expect(detail.body).toMatchObject({
      title: '深大南区自习室与咖啡馆实测',
      author: '南山学习搭子',
      sourceName: '小红书',
      platform: 'xiaohongshu',
      url: 'http://xhslink.com/a/studySpot01',
      canonicalUrl: XHS_CANONICAL,
      summary: '整理了深大南区五个插座多、安静适合写代码的自习点位。',
      personalNote: '期末周去三楼靠窗位置',
      extraction: { status: 'ok', label: '正文可读' },
    });
    expect(detail.body.blocks.length).toBeGreaterThan(0);

    // Re-saving via /explore/, /discovery/item/, /user/profile/<uid>/<noteId> all locate the same item without overwriting note
    const fullVariants = [
      `https://www.xiaohongshu.com/explore/${XHS_NOTE_ID}?xsec_token=tok_2&xsec_source=pc_feed`,
      `https://www.xiaohongshu.com/discovery/item/${XHS_NOTE_ID}?share_id=s9&type=normal`,
      `https://www.xiaohongshu.com/user/profile/5f1234567890abcdef123456/${XHS_NOTE_ID}?xsec_token=tok_3`,
    ];
    for (const fullUrl of fullVariants) {
      const p = await t.send('POST', '/v1/collections/preview', { url: fullUrl });
      expect(p.body.existing?.id).toBe(saved.body.id);
      const dup = await t.send('POST', '/v1/collections', {
        url: fullUrl,
        title: '不应覆盖的新标题',
        personalNote: '不应覆盖的新备注',
      });
      expect(dup.status).toBe(200);
      expect(dup.body).toMatchObject({
        id: saved.body.id,
        title: '深大南区自习室与咖啡馆实测',
        personalNote: '期末周去三楼靠窗位置',
        url: 'http://xhslink.com/a/studySpot01',
      });
    }

    // Order 2: Save via full /user/profile/<uid>/<noteId> URL first (with owner title), then re-save via xhslink.com short link
    const noteId2 = '66b2c3d4000000001e03beef';
    const canonical2 = `https://www.xiaohongshu.com/explore/${noteId2}`;
    const originalFullUrl = `https://www.xiaohongshu.com/user/profile/5f9999999999abcdef123456/${noteId2}?xsec_token=keep_me_openable&xsec_source=pc_user&share_id=s2&share_from_user_hidden=true&type=normal`;
    t.fetcher.set(canonical2, { finalUrl: canonical2, html: XHS_PUBLIC_NOTE_HTML });
    t.fetcher.set('https://xhslink.com/a/reverseOrder02', {
      finalUrl: `https://www.xiaohongshu.com/explore/${noteId2}?xsec_token=another_tok&xhsshare=CopyLink`,
      html: XHS_PUBLIC_NOTE_HTML,
    });

    const savedFull = await t.send('POST', '/v1/collections', {
      url: originalFullUrl,
      title: '本人自填的小红书笔记标题',
      personalNote: '先存原链接再贴短链',
    });
    expect(savedFull.status).toBe(201);
    await t.ctx.jobs.drain();

    const fullDetail = await t.get(`/v1/collections/${savedFull.body.id}`);
    expect(fullDetail.body).toMatchObject({
      title: '本人自填的小红书笔记标题',
      url: originalFullUrl,
      canonicalUrl: canonical2,
      personalNote: '先存原链接再贴短链',
    });

    const reverseShortPreview = await t.send('POST', '/v1/collections/preview', {
      url: '99 分享文本 http://xhslink.com/a/reverseOrder02，打开【小红书】App查看精彩内容！',
    });
    expect(reverseShortPreview.body.canonicalUrl).toBe(canonical2);
    expect(reverseShortPreview.body.existing?.id).toBe(savedFull.body.id);

    const reverseShortDup = await t.send('POST', '/v1/collections', {
      url: 'http://xhslink.com/a/reverseOrder02',
      title: '不应覆盖自填标题',
      personalNote: '不应覆盖自填备注',
    });
    expect(reverseShortDup.status).toBe(200);
    expect(reverseShortDup.body).toMatchObject({
      id: savedFull.body.id,
      title: '本人自填的小红书笔记标题',
      personalNote: '先存原链接再贴短链',
      url: originalFullUrl,
    });
  });

  it('downgrades login walls, captcha/security limits, App-only shells, 403/404 to restricted「仅保存链接」without fabricating text or overwriting owner title/notes', async () => {
    const cases: Array<{
      noteId: string;
      ownerTitle: string;
      note: string;
      page: Partial<import('../src/connectors/web/fetcher.js').FetchedPage>;
    }> = [
      {
        noteId: '66c100000000000000000001',
        ownerTitle: '我的手写咖啡配方标题',
        note: '需登录查看，保留原链接回开',
        page: {
          status: 200,
          finalUrl: 'https://www.xiaohongshu.com/login?redirectPath=https%3A%2F%2Fwww.xiaohongshu.com%2Fexplore%2F66c100000000000000000001',
          html: '<html><head><title>登录 - 小红书</title><meta name="description" content="2亿人的生活经验，都在小红书"></head><body>扫码登录后查看更多精彩内容</body></html>',
        },
      },
      {
        noteId: '66c100000000000000000002',
        ownerTitle: '安全限制下的手写标题',
        note: '触发验证码时的备注',
        page: {
          status: 200,
          finalUrl: 'https://www.xiaohongshu.com/website-login/captcha?verifyType=102',
          html: '<html><head><title>安全限制 - 小红书</title><meta property="og:title" content="小红书 - 你的生活指南"></head><body>访问频次异常，请通过安全验证</body></html>',
        },
      },
      {
        noteId: '66c100000000000000000003',
        ownerTitle: '仅 App 可见的手写标题',
        note: '仅 App 可见笔记备注',
        page: {
          status: 200,
          finalUrl: 'https://www.xiaohongshu.com/explore/66c100000000000000000003',
          html: '<html><head><title>小红书</title><meta property="og:title" content="小红书"><meta name="description" content="小红书，标记我的生活"></head><body><div>打开小红书 App 查看完整笔记</div></body></html>',
        },
      },
      {
        noteId: '66c100000000000000000004',
        ownerTitle: '403 受限手写标题',
        note: '403 备注保留',
        page: {
          status: 403,
          finalUrl: 'https://www.xiaohongshu.com/explore/66c100000000000000000004',
          html: '<html><head><meta property="og:title" content="安全限制"><meta property="og:description" content="小红书，标记我的生活"></head><body>Forbidden</body></html>',
        },
      },
      {
        noteId: '66c100000000000000000005',
        ownerTitle: '已删除笔记手写标题',
        note: '404 笔记备注保留',
        page: {
          status: 404,
          finalUrl: 'https://www.xiaohongshu.com/explore/66c100000000000000000005',
          html: '<html><head><title>页面不见了 - 小红书</title></head><body>当前笔记暂时无法浏览</body></html>',
        },
      },
    ];

    for (const c of cases) {
      const canonical = `https://www.xiaohongshu.com/explore/${c.noteId}`;
      const originalShareUrl = `https://www.xiaohongshu.com/discovery/item/${c.noteId}?xsec_token=open_tok_${c.noteId.slice(-4)}&xsec_source=app_share`;
      t.fetcher.set(canonical, c.page);

      const saved = await t.send('POST', '/v1/collections', {
        url: originalShareUrl,
        title: c.ownerTitle,
        personalNote: c.note,
      });
      expect(saved.status).toBe(201);
      await t.ctx.jobs.drain();

      const detail = await t.get(`/v1/collections/${saved.body.id}`);
      expect(detail.body).toMatchObject({
        title: c.ownerTitle,
        url: originalShareUrl,
        canonicalUrl: canonical,
        platform: 'xiaohongshu',
        sourceName: '小红书',
        summary: '',
        personalNote: c.note,
        blocks: [],
        href: `/collection/link/${saved.body.id}`,
        extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
      });

      // Re-extract must still preserve owner title, personalNote, and openable original link
      await t.send('POST', `/v1/collections/${saved.body.id}/extract`);
      await t.ctx.jobs.drain();
      const afterRetry = await t.get(`/v1/collections/${saved.body.id}`);
      expect(afterRetry.body).toMatchObject({
        title: c.ownerTitle,
        personalNote: c.note,
        url: originalShareUrl,
        canonicalUrl: canonical,
        blocks: [],
        extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
      });
    }

    // Without owner title, placeholder "小红书" / "安全限制" must NOT overwrite title, and offline short link resolving later to a restricted note adopts canonical note ID while keeping original short link
    const offlineShort = await t.send('POST', '/v1/collections', {
      url: 'http://xhslink.com/a/laterRestricted01',
      personalNote: '先离线存短链，后台 302 遇到登录墙',
    });
    expect(offlineShort.status).toBe(201);
    expect(offlineShort.body.canonicalUrl).toBe('https://xhslink.com/a/laterRestricted01');

    const resolvedNoteId = '66d200000000000000000099';
    t.fetcher.set('https://xhslink.com/a/laterRestricted01', {
      finalUrl: `https://www.xiaohongshu.com/discovery/item/${resolvedNoteId}?xsec_token=tok99&xhsshare=CopyLink`,
      status: 200,
      html: '<html><head><title>小红书 - 你的生活兴趣社区</title><meta property="og:title" content="小红书"></head><body>请登录后查看完整笔记</body></html>',
    });
    await t.ctx.jobs.drain();

    const resolvedDetail = await t.get(`/v1/collections/${offlineShort.body.id}`);
    expect(resolvedDetail.body).toMatchObject({
      title: 'xhslink.com',
      url: 'http://xhslink.com/a/laterRestricted01',
      canonicalUrl: `https://www.xiaohongshu.com/explore/${resolvedNoteId}`,
      platform: 'xiaohongshu',
      sourceName: '小红书',
      personalNote: '先离线存短链，后台 302 遇到登录墙',
      blocks: [],
      extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
    });

    // Subsequent preview with full explore URL now dedupes against the short-link item
    const fullMatch = await t.send('POST', '/v1/collections/preview', {
      url: `https://www.xiaohongshu.com/explore/${resolvedNoteId}?xsec_token=fresh`,
    });
    expect(fullMatch.body.existing?.id).toBe(offlineShort.body.id);
  });
});

describe('抖音 · 分享文本、短长链去重与不可见视频降级', () => {
  const DY_VIDEO_ID = '7345678901234567890';
  const DY_CANONICAL = `https://www.douyin.com/video/${DY_VIDEO_ID}`;
  const DY_NOTE_ID = '7345678901234567899';
  const DY_NOTE_CANONICAL = `https://www.douyin.com/note/${DY_NOTE_ID}`;
  const DY_PUBLIC_VIDEO_HTML = `<!doctype html><html><head>
    <title>深大荔园春日散步 Vlog - 抖音</title>
    <meta property="og:title" content="深大荔园春日散步 Vlog - 抖音">
    <meta name="author" content="荔园记录者">
    <meta property="og:description" content="三月南区操场到文山湖的傍晚路线，附拍摄机位。">
    <meta name="duration" content="PT1M28S">
  </head><body><main>深大荔园春日散步 Vlog</main></body></html>`;

  it('extracts URL from Douyin App share text and normalizes video, iesdouyin, mobile, modal_id, and note URLs', () => {
    const shareText = '7.12 复制打开抖音，看看【荔园记录者的作品】深大荔园春日散步 Vlog https://v.douyin.com/iRNBho6u/ 03/24 Vyt:/ o@d.nQ';
    expect(canonicalUrl(shareText)).toBe('https://v.douyin.com/iRNBho6u');
    expect(canonicalUrl('0.58 复制打开抖音 https://v.douyin.com/iRNBho6u/，打开抖音查看')).toBe('https://v.douyin.com/iRNBho6u');

    const videoVariants = [
      `https://www.douyin.com/video/${DY_VIDEO_ID}?previous_page=app_code_link&enter_from=share&utm_source=copy`,
      `https://www.iesdouyin.com/share/video/${DY_VIDEO_ID}/?region=CN&mid=7345678901234560000&u_code=abc123&did=MS4w&iid=MS4w&with_sec_did=1&share_sign=xyz&share_version=170400&ts=1732100000&from_aid=1128&from_ssr=1&tt_from=copy`,
      `https://m.douyin.com/share/video/${DY_VIDEO_ID}?region=CN&utm_campaign=client_share`,
      `https://www.douyin.com/discover?modal_id=${DY_VIDEO_ID}&previous_page=discover`,
      `https://www.douyin.com/?recommend=1&modal_id=${DY_VIDEO_ID}`,
      `https://www.douyin.com/user/MS4wLjABAAAA123456?modal_id=${DY_VIDEO_ID}&vid=${DY_VIDEO_ID}`,
    ];
    for (const v of videoVariants) {
      expect(canonicalUrl(v)).toBe(DY_CANONICAL);
    }

    const noteVariants = [
      `https://www.douyin.com/note/${DY_NOTE_ID}?previous_page=share&utm_source=copy`,
      `https://www.iesdouyin.com/share/note/${DY_NOTE_ID}/?region=CN&u_code=note1`,
      `https://m.douyin.com/share/note/${DY_NOTE_ID}?ts=1732100099`,
    ];
    for (const n of noteVariants) {
      expect(canonicalUrl(n)).toBe(DY_NOTE_CANONICAL);
    }
  });

  it('dedupes v.douyin.com 302 short link and full video/iesdouyin/modal_id/note URLs in both save orders while preserving notes and clean watch URL', async () => {
    // Order 1: Short link via App share text saved first -> 302s to iesdouyin share URL
    const shareText = '7.12 复制打开抖音，看看【荔园记录者的作品】深大荔园春日散步 Vlog https://v.douyin.com/iRNBho6u/ 03/24 Vyt:/';
    t.fetcher.set('https://v.douyin.com/iRNBho6u', {
      finalUrl: `https://www.iesdouyin.com/share/video/${DY_VIDEO_ID}/?region=CN&u_code=abc&share_sign=sig1&ts=1732100000`,
      html: DY_PUBLIC_VIDEO_HTML,
    });
    t.fetcher.set(DY_CANONICAL, {
      finalUrl: DY_CANONICAL,
      html: DY_PUBLIC_VIDEO_HTML,
    });

    const preview = await t.send('POST', '/v1/collections/preview', { url: shareText });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      url: DY_CANONICAL,
      canonicalUrl: DY_CANONICAL,
      platform: 'douyin',
      sourceName: '抖音',
      suggestedFormat: 'video',
      existing: null,
    });

    const saved = await t.send('POST', '/v1/collections', {
      url: shareText,
      categories: ['娱乐'],
      description: '00:35 文山湖日落机位',
      personalNote: '周末去散步顺便拍照',
    });
    expect(saved.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = await t.get(`/v1/collections/${saved.body.id}`);
    expect(detail.body).toMatchObject({
      title: '深大荔园春日散步 Vlog',
      author: '荔园记录者',
      sourceName: '抖音',
      platform: 'douyin',
      format: 'video',
      url: DY_CANONICAL,
      canonicalUrl: DY_CANONICAL,
      summary: '三月南区操场到文山湖的傍晚路线，附拍摄机位。',
      description: '00:35 文山湖日落机位',
      personalNote: '周末去散步顺便拍照',
      durationLabel: '1:28',
      descriptionHint: null,
      href: `/collection/video/${saved.body.id}`,
      extraction: { status: 'not_applicable', label: '视频 · 在原平台观看' },
    });

    // Re-saving via full video URL, iesdouyin share URL, mobile URL, and modal_id discovery URL all locate the same item without overwriting note/description
    const fullVariants = [
      `https://www.douyin.com/video/${DY_VIDEO_ID}?previous_page=app_code_link`,
      `https://www.iesdouyin.com/share/video/${DY_VIDEO_ID}/?region=CN&u_code=def`,
      `https://m.douyin.com/share/video/${DY_VIDEO_ID}?ts=1732100099`,
      `https://www.douyin.com/discover?modal_id=${DY_VIDEO_ID}&enter_from=recommend`,
    ];
    for (const fullUrl of fullVariants) {
      const p = await t.send('POST', '/v1/collections/preview', { url: fullUrl });
      expect(p.body.canonicalUrl).toBe(DY_CANONICAL);
      expect(p.body.existing?.id).toBe(saved.body.id);

      const dup = await t.send('POST', '/v1/collections', {
        url: fullUrl,
        description: '不应覆盖的手写描述',
        personalNote: '不应覆盖的本人备注',
      });
      expect(dup.status).toBe(200);
      expect(dup.body).toMatchObject({
        id: saved.body.id,
        url: DY_CANONICAL,
        canonicalUrl: DY_CANONICAL,
        description: '00:35 文山湖日落机位',
        personalNote: '周末去散步顺便拍照',
      });
    }

    // Order 2: Original modal_id / full video URL saved first (with owner title, description & note), then re-saved via v.douyin.com short link
    const videoId2 = '7345678901234567892';
    const canonical2 = `https://www.douyin.com/video/${videoId2}`;
    t.fetcher.set(canonical2, { finalUrl: canonical2, html: DY_PUBLIC_VIDEO_HTML });
    t.fetcher.set('https://v.douyin.com/reverse02', {
      finalUrl: `https://www.douyin.com/video/${videoId2}?previous_page=share&u_code=rev2`,
      html: DY_PUBLIC_VIDEO_HTML,
    });

    const savedFull = await t.send('POST', '/v1/collections', {
      url: `https://www.douyin.com/discover?modal_id=${videoId2}&previous_page=discover`,
      title: '本人自填的抖音视频标题',
      description: '先存原链接的描述',
      personalNote: '先存原链接的备注',
    });
    expect(savedFull.status).toBe(201);
    await t.ctx.jobs.drain();

    const fullDetail = await t.get(`/v1/collections/${savedFull.body.id}`);
    expect(fullDetail.body).toMatchObject({
      title: '本人自填的抖音视频标题',
      url: canonical2,
      canonicalUrl: canonical2,
      description: '先存原链接的描述',
      personalNote: '先存原链接的备注',
    });

    const reversePreview = await t.send('POST', '/v1/collections/preview', {
      url: '3.21 复制打开抖音，看看【作品】https://v.douyin.com/reverse02/ 05/10',
    });
    expect(reversePreview.body).toMatchObject({
      url: canonical2,
      canonicalUrl: canonical2,
      existing: { id: savedFull.body.id },
    });

    const reverseDup = await t.send('POST', '/v1/collections', {
      url: 'https://v.douyin.com/reverse02/',
      title: '不应覆盖自填标题',
      description: '不应覆盖自填描述',
      personalNote: '不应覆盖自填备注',
    });
    expect(reverseDup.status).toBe(200);
    expect(reverseDup.body).toMatchObject({
      id: savedFull.body.id,
      title: '本人自填的抖音视频标题',
      url: canonical2,
      description: '先存原链接的描述',
      personalNote: '先存原链接的备注',
    });

    // Note (图集) short link -> /note/<id> dedup
    t.fetcher.set('https://v.douyin.com/noteShort01', {
      finalUrl: `https://www.iesdouyin.com/share/note/${DY_NOTE_ID}/?region=CN&u_code=n1`,
      html: '<html><head><title>深圳湾日落图集 - 抖音</title><meta property="og:description" content="抖音-记录美好生活"></head><body>图集</body></html>',
    });
    t.fetcher.set(DY_NOTE_CANONICAL, {
      finalUrl: DY_NOTE_CANONICAL,
      html: '<html><head><title>深圳湾日落图集 - 抖音</title><meta property="og:description" content="抖音-记录美好生活"></head><body>图集</body></html>',
    });
    const savedNote = await t.send('POST', '/v1/collections', {
      url: 'https://v.douyin.com/noteShort01/',
      personalNote: '图集配色参考',
    });
    expect(savedNote.status).toBe(201);
    await t.ctx.jobs.drain();
    const noteDetail = await t.get(`/v1/collections/${savedNote.body.id}`);
    expect(noteDetail.body).toMatchObject({
      title: '深圳湾日落图集',
      url: DY_NOTE_CANONICAL,
      canonicalUrl: DY_NOTE_CANONICAL,
      summary: '',
      descriptionHint: '添加一句描述',
      personalNote: '图集配色参考',
      extraction: { status: 'not_applicable' },
    });
    const noteDup = await t.send('POST', '/v1/collections/preview', {
      url: `https://www.douyin.com/note/${DY_NOTE_ID}?utm_source=copy`,
    });
    expect(noteDup.body.existing?.id).toBe(savedNote.body.id);
  });

  it('downgrades removed, App-only, captcha/verify, login-wall, placeholder-only, and 403/404/410 Douyin videos to restricted without overwriting owner notes/descriptions', async () => {
    const cases: Array<{
      id: string;
      ownerTitle?: string;
      desc: string;
      note: string;
      page: Partial<import('../src/connectors/web/fetcher.js').FetchedPage>;
    }> = [
      {
        id: '7345678900000000001',
        ownerTitle: '已下架视频手写标题',
        desc: '',
        note: '视频下架后保留备注',
        page: {
          status: 200,
          finalUrl: 'https://www.douyin.com/video/7345678900000000001',
          html: '<html><head><title>作品不见了 - 抖音</title><meta name="description" content="抖音让每一个人看见并连接更大的世界，鼓励表达、沟通和记录"></head><body>抱歉，该视频已下架或作品不见了</body></html>',
        },
      },
      {
        id: '7345678900000000002',
        ownerTitle: '仅 App 可见手写标题',
        desc: '',
        note: '需在抖音 App 打开',
        page: {
          status: 200,
          finalUrl: 'https://www.douyin.com/video/7345678900000000002',
          html: '<html><head><title>抖音-记录美好生活</title><meta property="og:title" content="抖音"><meta property="og:description" content="抖音-记录美好生活"></head><body><div>该作品仅在抖音 App 中可见，请打开抖音 App 查看</div></body></html>',
        },
      },
      {
        id: '7345678900000000003',
        ownerTitle: '验证码拦截手写标题',
        desc: '手动写的视频要点',
        note: '触发安全校验时的备注',
        page: {
          status: 200,
          finalUrl: 'https://verify.snssdk.com/captcha/verify?aid=6383',
          html: '<html><head><title>验证码中间页</title></head><body>请完成安全验证，拖动滑块完成拼图</body></html>',
        },
      },
      {
        id: '7345678900000000004',
        ownerTitle: '登录墙手写标题',
        desc: '',
        note: '登录墙保留备注',
        page: {
          status: 200,
          finalUrl: 'https://www.douyin.com/login?next=%2Fvideo%2F7345678900000000004',
          html: '<html><head><title>登录 - 抖音</title><meta name="description" content="在抖音，记录美好生活！"></head><body>扫码登录后查看更多精彩内容</body></html>',
        },
      },
      {
        id: '7345678900000000005',
        ownerTitle: '占位壳子手写标题',
        desc: '',
        note: '无元信息占位页保留备注',
        page: {
          status: 200,
          finalUrl: 'https://www.douyin.com/video/7345678900000000005',
          html: '<html><head><title>抖音-记录美好生活</title><meta name="description" content="抖音为您提供短视频、图文、直播等内容"></head><body><div id="root"></div></body></html>',
        },
      },
      {
        id: '7345678900000000006',
        ownerTitle: '403 受限手写标题',
        desc: '403 手写描述',
        note: '403 备注保留',
        page: {
          status: 403,
          finalUrl: 'https://www.douyin.com/video/7345678900000000006',
          html: '<html><head><meta property="og:title" content="抖音"><meta property="og:description" content="抖音-记录美好生活"></head><body>Forbidden</body></html>',
        },
      },
      {
        id: '7345678900000000007',
        ownerTitle: '404 下架手写标题',
        desc: '',
        note: '404 备注保留',
        page: {
          status: 404,
          finalUrl: 'https://www.douyin.com/video/7345678900000000007',
          html: '<html><head><title>404 Not Found</title></head><body>Not Found</body></html>',
        },
      },
      {
        id: '7345678900000000008',
        ownerTitle: '410 下架手写标题',
        desc: '',
        note: '410 备注保留',
        page: {
          status: 410,
          finalUrl: 'https://www.douyin.com/video/7345678900000000008',
          html: '<html><head><title>410 Gone</title></head><body>Gone</body></html>',
        },
      },
    ];

    for (const c of cases) {
      const watchUrl = `https://www.douyin.com/video/${c.id}`;
      t.fetcher.set(watchUrl, c.page);
      const saved = await t.send('POST', '/v1/collections', {
        url: `https://www.iesdouyin.com/share/video/${c.id}/?region=CN&u_code=test`,
        title: c.ownerTitle,
        description: c.desc,
        personalNote: c.note,
      });
      expect(saved.status).toBe(201);
      await t.ctx.jobs.drain();

      const detail = await t.get(`/v1/collections/${saved.body.id}`);
      expect(detail.body).toMatchObject({
        title: c.ownerTitle,
        url: watchUrl,
        canonicalUrl: watchUrl,
        platform: 'douyin',
        sourceName: '抖音',
        format: 'video',
        summary: '',
        description: c.desc,
        descriptionHint: c.desc ? null : '添加一句描述',
        personalNote: c.note,
        durationLabel: null,
        blocks: [],
        href: `/collection/video/${saved.body.id}`,
        extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
      });

      // Re-extract must preserve owner title, description, personalNote, and clean watch URL
      await t.send('POST', `/v1/collections/${saved.body.id}/extract`);
      await t.ctx.jobs.drain();
      const afterRetry = await t.get(`/v1/collections/${saved.body.id}`);
      expect(afterRetry.body).toMatchObject({
        title: c.ownerTitle,
        description: c.desc,
        personalNote: c.note,
        url: watchUrl,
        canonicalUrl: watchUrl,
        summary: '',
        extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
      });
    }

    // Offline v.douyin.com short link saved first -> later resolves in background extraction to a restricted/App-only video -> adopts clean canonical & watch URL, filters placeholder title
    const offlineShort = await t.send('POST', '/v1/collections', {
      url: 'https://v.douyin.com/laterRestricted01/',
      personalNote: '先离线存短链，后台 302 到仅 App 可见视频',
    });
    expect(offlineShort.status).toBe(201);
    expect(offlineShort.body.canonicalUrl).toBe('https://v.douyin.com/laterRestricted01');

    const resolvedVideoId = '7345678900000000099';
    const resolvedCanonical = `https://www.douyin.com/video/${resolvedVideoId}`;
    t.fetcher.set('https://v.douyin.com/laterRestricted01', {
      finalUrl: `https://www.iesdouyin.com/share/video/${resolvedVideoId}/?region=CN&u_code=off99`,
      status: 200,
      html: '<html><head><title>抖音-记录美好生活</title><meta property="og:title" content="抖音"></head><body>请在抖音 App 中查看该作品</body></html>',
    });
    await t.ctx.jobs.drain();

    const resolvedDetail = await t.get(`/v1/collections/${offlineShort.body.id}`);
    expect(resolvedDetail.body).toMatchObject({
      title: 'v.douyin.com',
      url: resolvedCanonical,
      canonicalUrl: resolvedCanonical,
      platform: 'douyin',
      sourceName: '抖音',
      format: 'video',
      summary: '',
      descriptionHint: '添加一句描述',
      personalNote: '先离线存短链，后台 302 到仅 App 可见视频',
      extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
    });

    // Subsequent preview with full URL now dedupes against the short-link item
    const fullMatch = await t.send('POST', '/v1/collections/preview', {
      url: `https://www.douyin.com/video/${resolvedVideoId}?previous_page=share`,
    });
    expect(fullMatch.body.existing?.id).toBe(offlineShort.body.id);

    // A v.douyin.com short link that redirects to /verify (no video ID) must keep original short link rather than adopting /verify
    t.fetcher.set('https://v.douyin.com/verifyOnly01', {
      finalUrl: 'https://www.douyin.com/verify?next=https%3A%2F%2Fwww.douyin.com',
      status: 200,
      html: '<html><head><title>验证码中间页</title></head><body>请完成安全验证</body></html>',
    });
    const verifyOnly = await t.send('POST', '/v1/collections', {
      url: 'https://v.douyin.com/verifyOnly01/',
      personalNote: '跳转验证页时保留原短链',
    });
    expect(verifyOnly.status).toBe(201);
    await t.ctx.jobs.drain();
    const verifyDetail = await t.get(`/v1/collections/${verifyOnly.body.id}`);
    expect(verifyDetail.body).toMatchObject({
      url: 'https://v.douyin.com/verifyOnly01/',
      canonicalUrl: 'https://v.douyin.com/verifyOnly01',
      platform: 'douyin',
      format: 'video',
      personalNote: '跳转验证页时保留原短链',
      extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
    });
  });
});

describe('X · 公开帖文、跨域名去重与受限降级', () => {
  it('normalizes x.com, twitter.com, mobile.*, i/web/status, /statuses/, media suffixes and tracking params by status ID without stripping s/t on other sites', () => {
    const expected = 'https://x.com/i/status/1850000000000000001';
    for (const variant of [
      'https://x.com/OpenAI/status/1850000000000000001',
      'https://twitter.com/OpenAI/status/1850000000000000001?s=20&t=abc123&ref_src=twsrc%5Etfw&ref_url=https%3A%2F%2Fexample.com',
      'https://www.twitter.com/openai/statuses/1850000000000000001/photo/1?s=46&t=xyz',
      'https://mobile.twitter.com/OpenAI/status/1850000000000000001/video/1?utm_source=share',
      'https://mobile.x.com/OpenAI/statuses/1850000000000000001?cxt=HHwW',
      'https://m.twitter.com/other_handle/status/1850000000000000001',
      'https://x.com/i/web/status/1850000000000000001?s=20',
      'https://twitter.com/i/status/1850000000000000001#reply',
      '看看这条帖子 https://x.com/OpenAI/status/1850000000000000001?s=20&t=share。',
    ]) {
      expect(canonicalUrl(variant)).toBe(expected);
    }
    // Different status ID stays distinct.
    expect(canonicalUrl('https://x.com/OpenAI/status/1850000000000000002')).toBe('https://x.com/i/status/1850000000000000002');
    // Non-X sites must NOT lose content query params like ?s= or ?t=.
    expect(canonicalUrl('https://blog.example.org/?s=rust&t=42&utm_source=x')).toBe('https://blog.example.org/?s=rust&t=42');
    expect(stripTrackingParams('https://x.com/OpenAI/status/1850000000000000001?s=20&t=abc&ref_src=twsrc')).toBe(
      'https://x.com/OpenAI/status/1850000000000000001',
    );
  });

  it('dedupes same status ID across x.com, twitter.com, mobile.twitter.com, and i/web/status while preserving openable URL, categories, and personal note', async () => {
    const statusId = '1850000000000000101';
    const canonical = `https://x.com/i/status/${statusId}`;
    t.fetcher.set(canonical, {
      html: `<!doctype html><html><head>
        <title>OpenAI on X: "Structured outputs make tool calls reliable." / X</title>
        <meta property="og:title" content="OpenAI on X: &quot;Structured outputs make tool calls reliable.&quot; / X">
        <meta property="og:description" content="Structured outputs make tool calls reliable across production workloads.">
        <meta name="twitter:creator" content="@OpenAI">
      </head><body><article><p>Structured outputs make tool calls reliable across production workloads.</p></article></body></html>`,
    });

    const p1 = await t.send('POST', '/v1/collections/preview', {
      url: `https://mobile.twitter.com/OpenAI/statuses/${statusId}/photo/1?s=20&t=xyz&ref_src=twsrc%5Etfw`,
    });
    expect(p1.status).toBe(200);
    expect(p1.body).toMatchObject({
      url: `https://x.com/OpenAI/status/${statusId}`,
      canonicalUrl: canonical,
      platform: 'x',
      sourceName: 'X',
      existing: null,
    });

    const saved = await t.send('POST', '/v1/collections', {
      url: `https://mobile.twitter.com/OpenAI/statuses/${statusId}/photo/1?s=20&t=xyz&ref_src=twsrc%5Etfw`,
      categories: ['AI', '技术'],
      personalNote: '结构化输出参考，准备整理进 Prompt 模板',
    });
    expect(saved.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = await t.get(`/v1/collections/${saved.body.id}`);
    expect(detail.body).toMatchObject({
      id: saved.body.id,
      url: `https://x.com/OpenAI/status/${statusId}`,
      canonicalUrl: canonical,
      platform: 'x',
      sourceName: 'X',
      format: 'article',
      author: 'OpenAI',
      categories: ['技术', 'AI'],
      personalNote: '结构化输出参考，准备整理进 Prompt 模板',
      href: `/collection/article/${saved.body.id}`,
      extraction: { status: 'ok', label: '正文可读' },
    });
    expect(detail.body.blocks).toEqual([
      { type: 'paragraph', text: 'Structured outputs make tool calls reliable across production workloads.' },
    ]);

    // Saving variants on x.com / twitter.com / mobile.x.com / i/web/status must return the same item untouched.
    for (const dupUrl of [
      `https://x.com/OpenAI/status/${statusId}?s=46&t=newtoken`,
      `https://twitter.com/OpenAI/status/${statusId}/video/1?ref_url=https%3A%2F%2Fnews.ycombinator.com`,
      `https://mobile.x.com/openai/status/${statusId}`,
      `https://x.com/i/web/status/${statusId}?s=20`,
    ]) {
      const previewDup = await t.send('POST', '/v1/collections/preview', { url: dupUrl });
      expect(previewDup.status).toBe(200);
      expect(previewDup.body.existing?.id).toBe(saved.body.id);

      const dup = await t.send('POST', '/v1/collections', {
        url: dupUrl,
        categories: ['娱乐'],
        personalNote: '试图覆盖的重复备注',
      });
      expect(dup.status).toBe(200);
      expect(dup.body).toMatchObject({
        id: saved.body.id,
        url: `https://x.com/OpenAI/status/${statusId}`,
        canonicalUrl: canonical,
        categories: ['技术', 'AI'],
        personalNote: '结构化输出参考，准备整理进 Prompt 模板',
      });
    }
  });

  it('extracts public X posts from official oEmbed (sanitizing untrusted HTML to plain text), and clears cached body when re-extracted as protected/deleted', async () => {
    const statusId = '1850000000000000202';
    const canonical = `https://x.com/i/status/${statusId}`;
    const cleanUrl = `https://x.com/AliceDev/status/${statusId}`;
    const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(cleanUrl)}&omit_script=true&dnt=true`;

    // Direct X page returns an empty JS shell, while official oEmbed returns public post HTML with untrusted script/tags.
    t.fetcher.set(canonical, {
      status: 200,
      html: `<!doctype html><html><head><title>X</title></head><body><noscript>JavaScript is not available. We’ve detected that JavaScript is disabled in this browser.</noscript><div id="react-root"></div></body></html>`,
    });
    t.fetcher.set(oembedUrl, {
      status: 200,
      contentType: 'application/json; charset=utf-8',
      html: JSON.stringify({
        url: cleanUrl,
        author_name: 'Alice Chen',
        author_url: 'https://x.com/AliceDev',
        html: `<script>alert("xss")</script><iframe src="https://evil.example/frame"></iframe><blockquote class="twitter-tweet"><p lang="en" dir="ltr">Shipping local-first sync &amp; SQLite WAL today!<br>Zero raw HTML <img src="x" onerror="alert(2)"> allowed. <a href="https://t.co/demo">https://t.co/demo</a></p>&mdash; Alice Chen (@AliceDev) <a href="${cleanUrl}?ref_src=twsrc%5Etfw">November 21, 2026</a></blockquote><script async src="https://platform.twitter.com/widgets.js"></script>`,
        provider_name: 'X',
      }),
    });

    const saved = await t.send('POST', '/v1/collections', {
      url: `https://twitter.com/AliceDev/status/${statusId}?s=20&t=abc`,
      categories: ['技术'],
      personalNote: '本地优先架构案例',
    });
    expect(saved.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = await t.get(`/v1/collections/${saved.body.id}`);
    expect(detail.body).toMatchObject({
      url: cleanUrl,
      canonicalUrl: canonical,
      platform: 'x',
      sourceName: 'X',
      format: 'article',
      author: 'Alice Chen (@AliceDev)',
      personalNote: '本地优先架构案例',
      href: `/collection/article/${saved.body.id}`,
      extraction: { status: 'ok', label: '正文可读' },
    });
    expect(detail.body.title).toContain('Alice Chen');
    expect(detail.body.title).toContain('Shipping local-first sync');
    expect(detail.body.blocks).toEqual([
      { type: 'paragraph', text: 'Shipping local-first sync & SQLite WAL today!' },
      { type: 'paragraph', text: 'Zero raw HTML allowed. https://t.co/demo' },
    ]);
    // Untrusted script/iframe/onerror must never leak into stored text or blocks.
    const serialized = JSON.stringify(detail.body);
    expect(serialized).not.toContain('<script');
    expect(serialized).not.toContain('alert(');
    expect(serialized).not.toContain('onerror');
    expect(serialized).not.toContain('evil.example');

    // Owner edits title, then author deletes/protects the post -> re-extract must respect current public visibility:
    // clear cached blocks & summary, downgrade to restricted, keep owner title, verifiable author, link, and personalNote.
    await t.send('PATCH', `/v1/collections/${saved.body.id}`, { title: '我的 SQLite 同步参考帖' });
    t.fetcher.set(oembedUrl, { status: 404, contentType: 'application/json', html: null });
    await t.send('POST', `/v1/collections/${saved.body.id}/extract`);
    await t.ctx.jobs.drain();

    const afterDelete = await t.get(`/v1/collections/${saved.body.id}`);
    expect(afterDelete.body).toMatchObject({
      title: '我的 SQLite 同步参考帖',
      url: cleanUrl,
      canonicalUrl: canonical,
      author: 'Alice Chen (@AliceDev)',
      summary: '',
      personalNote: '本地优先架构案例',
      blocks: [],
      href: `/collection/link/${saved.body.id}`,
      extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
    });
    expect(afterDelete.body.extraction.reason).toContain('已删除');
  });

  it('downgrades protected, deleted, login-redirect, empty JS shell, and 403/404 X posts to restricted「仅保存链接」without fabricating text or overwriting owner title/notes', async () => {
    const cases: Array<{
      id: string;
      handle: string;
      note: string;
      ownerTitle?: string;
      page: { status?: number; finalUrl?: string; html?: string | null };
      oembed?: { status: number; html?: string | null };
      reasonPattern: RegExp;
    }> = [
      {
        id: '1850000000000000301',
        handle: 'LockedUser',
        note: '受保护账号测试备注',
        ownerTitle: '手动备注的受保护帖',
        page: {
          status: 200,
          html: `<html><head><title>LockedUser / X</title></head><body><main><p>These posts are protected. Only approved followers can see @LockedUser’s posts.</p></main></body></html>`,
        },
        oembed: { status: 403, html: null },
        reasonPattern: /受保护|登录/,
      },
      {
        id: '1850000000000000302',
        handle: 'GoneUser',
        note: '已删除帖文备注',
        page: {
          status: 200,
          html: `<html><head><title>Page not found / X</title></head><body><main><p>Hmm...this page doesn’t exist. Try searching for something else.</p></main></body></html>`,
        },
        oembed: { status: 404, html: null },
        reasonPattern: /已删除|不存在|不可访问/,
      },
      {
        id: '1850000000000000303',
        handle: 'LoginGateUser',
        note: '跳转登录页备注',
        page: {
          status: 200,
          finalUrl: 'https://x.com/i/flow/login?redirect_after_login=%2FLoginGateUser%2Fstatus%2F1850000000000000303',
          html: `<html><head><title>Log in to X / X</title></head><body><div>Sign in to X</div></body></html>`,
        },
        reasonPattern: /登录/,
      },
      {
        id: '1850000000000000304',
        handle: 'JsShellUser',
        note: '空 JS 壳备注',
        page: {
          status: 200,
          html: `<html><head><title>JavaScript is not available.</title><meta name="description" content="Something went wrong, but don’t fret — let’s give it another shot."></head><body><noscript>JavaScript is not available. Please enable JavaScript.</noscript></body></html>`,
        },
        reasonPattern: /脚本|登录|正文/,
      },
      {
        id: '1850000000000000305',
        handle: 'ForbiddenUser',
        note: 'HTTP 403 备注',
        page: { status: 403, html: '<html><head><title>403 Forbidden</title></head><body>Access denied</body></html>' },
        reasonPattern: /受保护|登录/,
      },
      {
        id: '1850000000000000306',
        handle: 'Deleted404User',
        note: 'HTTP 404 备注',
        page: { status: 404, html: '<html><head><title>404 Not Found</title></head><body>Not Found</body></html>' },
        reasonPattern: /已删除|不存在|不可访问/,
      },
    ];

    for (const c of cases) {
      const canonical = `https://x.com/i/status/${c.id}`;
      const cleanUrl = `https://x.com/${c.handle}/status/${c.id}`;
      t.fetcher.set(canonical, c.page);
      if (c.oembed) {
        t.fetcher.set(`https://publish.twitter.com/oembed?url=${encodeURIComponent(cleanUrl)}&omit_script=true&dnt=true`, c.oembed);
      }
      const created = await t.send('POST', '/v1/collections', {
        url: `https://twitter.com/${c.handle}/status/${c.id}?s=20&t=abc`,
        title: c.ownerTitle,
        personalNote: c.note,
      });
      expect(created.status).toBe(201);
      await t.ctx.jobs.drain();

      const d = await t.get(`/v1/collections/${created.body.id}`);
      expect(d.body).toMatchObject({
        url: cleanUrl,
        canonicalUrl: canonical,
        platform: 'x',
        sourceName: 'X',
        author: `@${c.handle}`,
        summary: '',
        personalNote: c.note,
        blocks: [],
        href: `/collection/link/${created.body.id}`,
        extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
      });
      expect(d.body.extraction.reason).toMatch(c.reasonPattern);
      // Never pollute title with JS/error shell strings.
      expect(d.body.title).not.toMatch(/JavaScript is not available|Something went wrong|403 Forbidden|404 Not Found|Log in to X|Page not found/i);
      if (c.ownerTitle) expect(d.body.title).toBe(c.ownerTitle);
    }
  });
});

describe('微信公众号 · 短长链去重、图文序号隔离、正文配图提取与受限降级', () => {
  const WECHAT_ARTICLE_HTML = `<!doctype html><html><head>
    <title>微信公众平台</title>
    <meta property="og:title" content="深入理解分布式共识算法">
    <meta property="og:description" content="从 Raft 到 Paxos 的工程落地与日志复制细节。">
    <meta property="og:site_name" content="微信公众平台">
    <meta name="author" content="陈工">
  </head><body>
    <div id="js_article" class="rich_media">
      <h1 class="rich_media_title" id="activity-name">  深入理解分布式共识算法  </h1>
      <div id="meta_content">
        <a id="js_name" href="javascript:void(0);">系统架构笔记</a>
      </div>
      <div class="rich_media_content" id="js_content" style="visibility: hidden;">
        <section>
          <h2>一、领导者选举</h2>
          <p>${para}</p>
          <p><img src="data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E" data-src="https://mmbiz.qpic.cn/mmbiz_png/raft001/640?wx_fmt=png" alt="Raft 状态机" /></p>
          <section><span>日志复制阶段需要确保多数派节点完成持久化落盘后再提交状态机。</span></section>
          <section><img data-src="//mmbiz.qpic.cn/mmbiz_jpg/raft002/640?wx_fmt=jpeg" alt="日志复制流程图" /></section>
          <blockquote><p>共识算法的核心是把不确定性约束在任期与多数派交集中。</p></blockquote>
          <pre><code class="language-go">func appendEntries(term int) bool { return term > 0 }</code></pre>
        </section>
      </div>
    </div>
  </body></html>`;

  it('normalizes WeChat short & long links, strips all share/tracking params, isolates idx/mid/sn, and avoids collapsing non-article paths', () => {
    const shortExpected = 'https://mp.weixin.qq.com/s/AbC_123-xyz';
    const shortVariants = [
      'https://mp.weixin.qq.com/s/AbC_123-xyz',
      'http://mp.weixin.qq.com/s/AbC_123-xyz/?chksm=9a1b2c&scene=21&subscene=10000&clicktime=1732100000&enterid=1732100001&sessionid=0&ascene=65&from=singlemessage&isappinstalled=0&poc_token=tok_1&mpshare=1&srcid=1122&sharer_sharetime=1732100002&sharer_shareid=sh1&exportkey=ek_secret&pass_ticket=pt_secret&wx_header=3#wechat_redirect',
      '推荐好文 https://mp.weixin.qq.com/s/AbC_123-xyz?scene=126&subscene=0&sessionid=17321&clicktime=17321&enterid=17321&from=timeline#rd',
    ];
    for (const v of shortVariants) {
      expect(canonicalUrl(v)).toBe(shortExpected);
    }
    // Preserves shortId case sensitivity
    expect(canonicalUrl('https://mp.weixin.qq.com/s/abc_123-xyz')).toBe('https://mp.weixin.qq.com/s/abc_123-xyz');

    const longExpected = 'https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA%3D%3D&mid=2650001234&idx=1&sn=a1b2c3d4e5';
    const longVariants = [
      'https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA==&mid=2650001234&idx=1&sn=a1b2c3d4e5&chksm=87123&scene=21&mpshare=1#wechat_redirect',
      'http://mp.weixin.qq.com/s?sn=a1b2c3d4e5&idx=1&mid=2650001234&__biz=MzA3NDM1MjM4MA%3D%3D&from=singlemessage&isappinstalled=0&poc_token=p1&pass_ticket=secret&exportkey=ek',
      'https://mp.weixin.qq.com/s/?__biz=MzA3NDM1MjM4MA==&appmsgid=2650001234&itemidx=1&sn=a1b2c3d4e5&wx_header=3&sharer_shareid=xyz',
    ];
    for (const v of longVariants) {
      expect(canonicalUrl(v)).toBe(longExpected);
    }

    // Same push different idx (idx=1 vs idx=2), different mid, different sn must stay strictly isolated
    expect(canonicalUrl('https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA==&mid=2650001234&idx=2&sn=a1b2c3d4e5')).toBe(
      'https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA%3D%3D&mid=2650001234&idx=2&sn=a1b2c3d4e5',
    );
    expect(canonicalUrl('https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA==&mid=2650009999&idx=1&sn=a1b2c3d4e5')).not.toBe(longExpected);
    expect(canonicalUrl('https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA==&mid=2650001234&idx=1&sn=zzzzzzzzzz')).not.toBe(longExpected);

    // Non-article mp.weixin.qq.com paths must not collapse to /s?
    expect(canonicalUrl('https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha?poc_token=abc&target_url=https%3A%2F%2Fmp.weixin.qq.com%2Fs%2Fabc')).not.toBe(
      'https://mp.weixin.qq.com/s?',
    );
    expect(canonicalUrl('https://mp.weixin.qq.com/mp/homepage?__biz=MzA1&hid=2&sn=xyz')).toBe(
      'https://mp.weixin.qq.com/mp/homepage?__biz=MzA1&hid=2&sn=xyz',
    );

    // stripTrackingParams preserves mid on mp.weixin.qq.com while stripping WeChat tracking params
    expect(
      stripTrackingParams('https://mp.weixin.qq.com/s?__biz=MzA1&mid=2650001234&idx=1&sn=abc&chksm=1&isappinstalled=0&poc_token=t1&pass_ticket=pt#rd'),
    ).toBe('https://mp.weixin.qq.com/s?__biz=MzA1&idx=1&mid=2650001234&sn=abc');
  });

  it('dedupes short and long WeChat article links across share param changes while keeping idx=1 and idx=2 strictly separate', async () => {
    const shortCanon = 'https://mp.weixin.qq.com/s/WxShort001';
    const longIdx1 = 'https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA%3D%3D&mid=2650001234&idx=1&sn=aaaa1111';
    const longIdx2 = 'https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA%3D%3D&mid=2650001234&idx=2&sn=bbbb2222';
    t.fetcher.set(shortCanon, { html: WECHAT_ARTICLE_HTML });
    t.fetcher.set(longIdx1, { html: WECHAT_ARTICLE_HTML });
    t.fetcher.set(longIdx2, {
      html: WECHAT_ARTICLE_HTML.replaceAll('深入理解分布式共识算法', '同推文次条：分布式锁实战'),
    });

    // 1. Short link save with share params, multi-select categories, and personal note
    const s1 = await t.send('POST', '/v1/collections', {
      url: 'https://mp.weixin.qq.com/s/WxShort001?chksm=111&scene=21&subscene=10000&pass_ticket=pt1&exportkey=ek1&isappinstalled=0#wechat_redirect',
      categories: ['技术', 'AI'],
      personalNote: '短链首次保存的手写笔记',
    });
    expect(s1.status).toBe(201);
    expect(s1.body.url).toBe(shortCanon);
    await t.ctx.jobs.drain();

    // Preview & re-save same short link with different share params -> deduped, note & categories intact
    const s1Preview = await t.send('POST', '/v1/collections/preview', {
      url: 'https://mp.weixin.qq.com/s/WxShort001/?from=timeline&sharer_shareid=abc&poc_token=p9&wx_header=3',
    });
    expect(s1Preview.status).toBe(200);
    expect(s1Preview.body).toMatchObject({
      url: shortCanon,
      canonicalUrl: shortCanon,
      platform: 'wechat_mp',
      sourceName: '微信公众号',
      suggestedFormat: 'article',
      existing: { id: s1.body.id, categories: ['技术', 'AI'], personalNote: '短链首次保存的手写笔记' },
    });
    const s1Dup = await t.send('POST', '/v1/collections', {
      url: 'https://mp.weixin.qq.com/s/WxShort001?scene=126&enterid=999',
      categories: ['娱乐'],
      personalNote: '试图覆盖的备注',
    });
    expect(s1Dup.status).toBe(200);
    expect(s1Dup.body).toMatchObject({
      id: s1.body.id,
      url: shortCanon,
      categories: ['技术', 'AI'],
      personalNote: '短链首次保存的手写笔记',
    });

    // 2. Long link idx=1 saved -> re-saving with reordered params & different share params dedupes
    const l1 = await t.send('POST', '/v1/collections', {
      url: 'https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA==&mid=2650001234&idx=1&sn=aaaa1111&chksm=ccc&scene=21',
      categories: ['技术'],
      personalNote: '头条笔记',
    });
    expect(l1.status).toBe(201);
    await t.ctx.jobs.drain();

    const l1Dup = await t.send('POST', '/v1/collections', {
      url: 'https://mp.weixin.qq.com/s?sn=aaaa1111&idx=1&mid=2650001234&__biz=MzA3NDM1MjM4MA%3D%3D&from=singlemessage&mpshare=1',
      personalNote: '覆盖头条',
    });
    expect(l1Dup.status).toBe(200);
    expect(l1Dup.body).toMatchObject({ id: l1.body.id, canonicalUrl: longIdx1, url: longIdx1, personalNote: '头条笔记' });

    // 3. Long link idx=2 from the SAME push (__biz & mid identical) creates an independent item
    const l2Preview = await t.send('POST', '/v1/collections/preview', {
      url: 'https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA==&mid=2650001234&idx=2&sn=bbbb2222&scene=21',
    });
    expect(l2Preview.body.existing).toBeNull();
    const l2 = await t.send('POST', '/v1/collections', {
      url: 'https://mp.weixin.qq.com/s?__biz=MzA3NDM1MjM4MA==&mid=2650001234&idx=2&sn=bbbb2222&scene=21',
      categories: ['技术'],
      personalNote: '次条独立笔记',
    });
    expect(l2.status).toBe(201);
    expect(l2.body.id).not.toBe(l1.body.id);
    await t.ctx.jobs.drain();

    expect((await t.get(`/v1/collections/${l2.body.id}`)).body).toMatchObject({
      title: '同推文次条：分布式锁实战',
      canonicalUrl: longIdx2,
      url: longIdx2,
      personalNote: '次条独立笔记',
      extraction: { status: 'ok' },
    });
  });

  it('extracts WeChat #activity-name, #js_name + author, hidden #js_content paragraphs/sections, and data-src lazy images while preserving owner edits', async () => {
    const url = 'https://mp.weixin.qq.com/s/WxRichArticle01';
    t.fetcher.set(url, { html: WECHAT_ARTICLE_HTML });

    const created = await t.send('POST', '/v1/collections', {
      url,
      categories: ['技术', 'AI'],
      personalNote: '分布式系统课后精读',
    });
    expect(created.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = await t.get(`/v1/collections/${created.body.id}`);
    expect(detail.body).toMatchObject({
      title: '深入理解分布式共识算法',
      author: '陈工 · 系统架构笔记',
      sourceName: '微信公众号',
      platform: 'wechat_mp',
      format: 'article',
      summary: '从 Raft 到 Paxos 的工程落地与日志复制细节。',
      categories: ['技术', 'AI'],
      personalNote: '分布式系统课后精读',
      href: `/collection/article/${created.body.id}`,
      extraction: { status: 'ok', label: '正文可读', canRetry: false },
    });
    expect(detail.body.blocks).toEqual([
      { type: 'heading', level: 2, text: '一、领导者选举' },
      { type: 'paragraph', text: para },
      { type: 'image', src: 'https://mmbiz.qpic.cn/mmbiz_png/raft001/640?wx_fmt=png', alt: 'Raft 状态机' },
      { type: 'paragraph', text: '日志复制阶段需要确保多数派节点完成持久化落盘后再提交状态机。' },
      { type: 'image', src: 'https://mmbiz.qpic.cn/mmbiz_jpg/raft002/640?wx_fmt=jpeg', alt: '日志复制流程图' },
      { type: 'quote', text: '共识算法的核心是把不确定性约束在任期与多数派交集中。' },
      { type: 'code', lang: 'go', text: 'func appendEntries(term int) bool { return term > 0 }' },
    ]);

    // Reading position & owner title edit survive re-extraction
    await t.send('PUT', `/v1/collections/${created.body.id}/reading-position`, {
      blockIndex: 3,
      blockOffset: 0.2,
      progress: 0.5,
      deviceName: 'iPhone',
    });
    await t.send('PATCH', `/v1/collections/${created.body.id}`, { title: '我的共识算法精读' });
    await t.send('POST', `/v1/collections/${created.body.id}/extract`);
    await t.ctx.jobs.drain();
    const afterReExtract = await t.get(`/v1/collections/${created.body.id}`);
    expect(afterReExtract.body).toMatchObject({
      title: '我的共识算法精读',
      personalNote: '分布式系统课后精读',
      readingPosition: { blockIndex: 3, deviceName: 'iPhone' },
      extraction: { status: 'ok' },
    });

    // When meta[name="author"] is absent, #js_name is used as author
    const accountOnlyUrl = 'https://mp.weixin.qq.com/s/WxAccountOnly02';
    t.fetcher.set(accountOnlyUrl, {
      html: `<!doctype html><html><head><title>微信公众平台</title><meta property="og:title" content="公众号署名兜底测试"></head>
      <body><h1 id="activity-name">公众号署名兜底测试</h1><a id="js_name">深大计算机院刊</a>
      <div id="js_content" style="visibility: hidden;"><p>这是一篇仅填写公众号名称、未填写个人作者署名的公开推文正文内容。</p></div></body></html>`,
    });
    const accOnly = await t.send('POST', '/v1/collections', { url: accountOnlyUrl });
    await t.ctx.jobs.drain();
    expect((await t.get(`/v1/collections/${accOnly.body.id}`)).body).toMatchObject({
      title: '公众号署名兜底测试',
      author: '深大计算机院刊',
      sourceName: '微信公众号',
      extraction: { status: 'ok' },
    });
  });

  it('downgrades captcha, follow-to-read, paywall, client-only, deleted/violation, and 403/404 WeChat pages to restricted without writing「微信公众平台」as title or fabricating text, and supports retry', async () => {
    const bigScript = `<script>window.__WX_DATA__="${'x'.repeat(5000)}";</script>`;
    const cases: Array<{
      id: string;
      page: Partial<import('../src/connectors/web/fetcher.js').FetchedPage>;
      note: string;
      expectedTitle?: string;
      reasonPattern: RegExp;
    }> = [
      {
        id: 'WxCaptcha01',
        page: {
          status: 200,
          finalUrl: 'https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha?poc_token=tok1&target_url=https%3A%2F%2Fmp.weixin.qq.com%2Fs%2FWxCaptcha01',
          html: `<!doctype html><html><head><title>微信公众平台</title><meta property="og:title" content="微信公众平台"></head><body>${bigScript}<div class="weui-msg__title">当前环境异常，完成验证后即可继续访问</div><a href="#">去验证</a></body></html>`,
        },
        note: '验证码拦截保留备注',
        reasonPattern: /环境验证|限制公开访问/,
      },
      {
        id: 'WxClientOnly02',
        page: {
          status: 200,
          finalUrl: 'https://mp.weixin.qq.com/s/WxClientOnly02',
          html: `<!doctype html><html><head><title>微信公众平台</title></head><body>${bigScript}<div class="weui-msg__title">请在微信客户端打开链接</div></body></html>`,
        },
        note: '仅微信客户端可看备注',
        reasonPattern: /环境验证|限制公开访问/,
      },
      {
        id: 'WxFollowGate03',
        page: {
          status: 200,
          finalUrl: 'https://mp.weixin.qq.com/s/WxFollowGate03',
          html: `<!doctype html><html><head><title>微信公众平台</title><meta property="og:title" content="关注后可见深度报告"></head><body><h1 id="activity-name">关注后可见深度报告</h1><a id="js_name">行业研报号</a><div id="js_content" style="visibility: hidden;"><p>试读片段</p></div><div id="js_follow_area">关注公众号后可查看完整内容</div></body></html>`,
        },
        note: '关注后可见备注',
        expectedTitle: '关注后可见深度报告',
        reasonPattern: /关注公众号|登录|付费/,
      },
      {
        id: 'WxViolation04',
        page: {
          status: 200,
          finalUrl: 'https://mp.weixin.qq.com/s/WxViolation04',
          html: `<!doctype html><html><head><title>微信公众平台</title></head><body>${bigScript}<div class="weui-msg__title">此内容因违规无法查看</div><div class="weui-msg__desc">由用户投诉并经平台审核，涉嫌违规，相关查看功能已被停止</div></body></html>`,
        },
        note: '违规下架备注',
        reasonPattern: /已删除|违规|已失效/,
      },
      {
        id: 'WxDeleted05',
        page: {
          status: 200,
          finalUrl: 'https://mp.weixin.qq.com/s/WxDeleted05',
          html: `<!doctype html><html><head><title>微信公众平台</title></head><body>${bigScript}<div class="weui-msg__title">该内容已被发布者删除</div></body></html>`,
        },
        note: '发布者删除备注',
        reasonPattern: /已删除|违规|已失效/,
      },
      {
        id: 'WxHttp404',
        page: {
          status: 404,
          finalUrl: 'https://mp.weixin.qq.com/s/WxHttp404',
          html: '<html><head><title>404 Not Found</title></head><body>Not Found</body></html>',
        },
        note: '404 链接保留备注',
        reasonPattern: /已删除|不存在|已失效/,
      },
      {
        id: 'WxHttp403',
        page: {
          status: 403,
          finalUrl: 'https://mp.weixin.qq.com/s/WxHttp403',
          html: '<html><head><title>微信公众平台</title><meta property="og:title" content="微信公众平台"></head><body>403 Forbidden</body></html>',
        },
        note: '403 权限受限备注',
        reasonPattern: /关注|登录|权限验证/,
      },
    ];

    const savedIds: Record<string, string> = {};
    for (const c of cases) {
      const canonical = `https://mp.weixin.qq.com/s/${c.id}`;
      t.fetcher.set(canonical, c.page);
      const created = await t.send('POST', '/v1/collections', {
        url: `${canonical}?scene=21&chksm=abc`,
        categories: ['技术'],
        personalNote: c.note,
      });
      expect(created.status).toBe(201);
      savedIds[c.id] = created.body.id;
      await t.ctx.jobs.drain();

      const d = await t.get(`/v1/collections/${created.body.id}`);
      expect(d.body).toMatchObject({
        url: canonical,
        canonicalUrl: canonical,
        platform: 'wechat_mp',
        sourceName: '微信公众号',
        personalNote: c.note,
        blocks: [],
        href: `/collection/link/${created.body.id}`,
        extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
      });
      expect(d.body.extraction.reason).toMatch(c.reasonPattern);
      expect(d.body.title).not.toBe('微信公众平台');
      if (c.expectedTitle) expect(d.body.title).toBe(c.expectedTitle);
    }

    // Retry recovery: captcha page later becomes publicly readable -> transitions to ok while preserving note & categories
    const captchaUrl = 'https://mp.weixin.qq.com/s/WxCaptcha01';
    t.fetcher.set(captchaUrl, { status: 200, finalUrl: captchaUrl, html: WECHAT_ARTICLE_HTML });
    await t.send('POST', `/v1/collections/${savedIds.WxCaptcha01}/extract`);
    await t.ctx.jobs.drain();
    const recovered = await t.get(`/v1/collections/${savedIds.WxCaptcha01}`);
    expect(recovered.body).toMatchObject({
      title: '深入理解分布式共识算法',
      personalNote: '验证码拦截保留备注',
      categories: ['技术'],
      href: `/collection/article/${savedIds.WxCaptcha01}`,
      extraction: { status: 'ok', label: '正文可读', canRetry: false },
    });
    expect(recovered.body.blocks.length).toBeGreaterThan(0);

    // Reverse transition: readable article later deleted -> re-extract clears blocks & stale summary while keeping personal note
    t.fetcher.set(captchaUrl, {
      status: 200,
      finalUrl: captchaUrl,
      html: `<!doctype html><html><head><title>微信公众平台</title></head><body><div class="weui-msg__title">该内容已被发布者删除</div></body></html>`,
    });
    await t.send('POST', `/v1/collections/${savedIds.WxCaptcha01}/extract`);
    await t.ctx.jobs.drain();
    const afterDelete = await t.get(`/v1/collections/${savedIds.WxCaptcha01}`);
    expect(afterDelete.body).toMatchObject({
      personalNote: '验证码拦截保留备注',
      summary: '',
      blocks: [],
      href: `/collection/link/${savedIds.WxCaptcha01}`,
      extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
    });
  });
});

describe('知乎 · 问答与专栏去重、同问题双回答隔离、正文提取与受限降级', () => {
  const ZHIHU_ANSWER_HTML = (questionTitle: string, authorName: string, bodyPara: string, codeSnippet: string) => `<!doctype html><html><head>
    <title>${questionTitle} - ${authorName}的回答 - 知乎</title>
    <meta property="og:title" content="${questionTitle} - ${authorName}的回答 - 知乎">
    <meta property="og:site_name" content="知乎">
    <meta property="og:description" content="${bodyPara.slice(0, 80)}">
  </head><body>
    <header><a href="/signin">登录/注册</a></header>
    <main>
      <h1 class="QuestionHeader-title">${questionTitle}</h1>
      <div class="QuestionAnswer-content">
        <div class="AnswerItem">
          <div class="AuthorInfo"><meta itemprop="name" content="${authorName}"><a class="AuthorInfo-name"><span class="UserLink-link">${authorName}</span></a></div>
          <div class="RichContent-inner">
            <span class="RichText ztext" itemprop="text">
              <h2>核心思路</h2>
              <p>${bodyPara}</p>
              <div class="highlight"><pre><code class="language-rust">${codeSnippet}</code></pre></div>
              <p>${bodyPara}</p>
            </span>
          </div>
        </div>
      </div>
    </main>
  </body></html>`;

  const ZHIHU_ZHUANLAN_HTML = `<!doctype html><html><head>
    <title>深入理解 B+ 树索引与回表代价 - 知乎专栏</title>
    <meta property="og:title" content="深入理解 B+ 树索引与回表代价 - 知乎">
    <meta property="og:site_name" content="知乎">
    <meta property="og:description" content="从聚簇索引、二级索引到覆盖索引与索引下推，拆解数据库回表代价。">
  </head><body>
    <header><button>登录知乎</button></header>
    <article class="Post-Main">
      <h1 class="Post-Title">深入理解 B+ 树索引与回表代价</h1>
      <div class="Post-Author"><a class="UserLink-link">林深</a></div>
      <div class="Post-RichTextContainer">
        <div class="RichText ztext Post-RichText">
          <h2>聚簇索引与二级索引</h2>
          <p>${para}</p>
          <figure>
            <img src="data:image/svg+xml;utf8,%3Csvg%3E%3C/svg%3E" data-actualsrc="https://pic1.zhimg.com/v2-btree-720w.jpg" data-original="https://pic1.zhimg.com/v2-btree-r.jpg" alt="B+树结构">
            <figcaption>图 1：聚簇索引叶子节点结构</figcaption>
          </figure>
          <figure>
            <img src="data:image/svg+xml;utf8,%3Csvg%3E%3C/svg%3E" data-original="https://pic2.zhimg.com/v2-lookup-r.png" alt="回表示意图">
          </figure>
          <div class="highlight"><pre><code class="language-sql">EXPLAIN SELECT id, title FROM collection_items WHERE platform = 'zhihu';</code></pre></div>
          <p>${para}</p>
        </div>
      </div>
    </article>
  </body></html>`;

  it('normalizes Zhihu answer, column, and question URLs across www/m/zhuanlan, strips tracking params, and keeps different answers strictly isolated', () => {
    const expectedAnswer1 = 'https://www.zhihu.com/question/55001/answer/1001';
    const expectedAnswer2 = 'https://www.zhihu.com/question/55001/answer/1002';
    const expectedQuestion = 'https://www.zhihu.com/question/55001';
    const expectedColumn = 'https://zhuanlan.zhihu.com/p/88001';

    for (const variant of [
      'https://www.zhihu.com/question/55001/answer/1001?utm_psn=1830000&utm_oi=99&utm_id=0&utm_campaign=shareopn&utm_medium=social&utm_source=wechat_session&utm_division=study_hot&share_code=abc123&write&hb_prohibit_jump_to_app=true',
      'https://m.zhihu.com/question/55001/answer/1001/?utm_psn=9999&share_code=xyz#top',
      'http://zhihu.com/question/55001/answer/1001?utm_source=qq&write=1',
      '如何理解 Rust 所有权？ - 王一的回答 - 知乎 https://www.zhihu.com/question/55001/answer/1001?utm_psn=555（分享自知乎）',
    ]) {
      expect(canonicalUrl(variant)).toBe(expectedAnswer1);
    }

    // Same question, different answer -> strictly distinct canonical URL!
    expect(canonicalUrl('https://www.zhihu.com/question/55001/answer/1002?utm_psn=1830000&share_code=abc123')).toBe(expectedAnswer2);
    expect(expectedAnswer1).not.toBe(expectedAnswer2);

    // Pure question URL -> distinct from answers!
    expect(canonicalUrl('https://m.zhihu.com/question/55001/?write&utm_psn=123&hb_prohibit_jump_to_app=true')).toBe(expectedQuestion);
    expect(expectedQuestion).not.toBe(expectedAnswer1);

    // Zhuanlan column URL across zhuanlan.zhihu.com and m.zhihu.com
    expect(canonicalUrl('https://zhuanlan.zhihu.com/p/88001?utm_psn=111&utm_id=0&share_code=zzz')).toBe(expectedColumn);
    expect(canonicalUrl('https://m.zhihu.com/p/88001/?hb_prohibit_jump_to_app=true&utm_source=wechat_timeline')).toBe(expectedColumn);

    // Zhihu-only tracking params (e.g. write) are NOT stripped on non-Zhihu sites
    expect(canonicalUrl('https://example.org/doc?write=1&utm_source=share')).toBe('https://example.org/doc?write=1');
    expect(stripTrackingParams('https://example.org/doc?write=1&utm_source=share')).toBe('https://example.org/doc?write=1');
  });

  it('dedupes same Zhihu answer across tracking params while keeping two different answers to the same question strictly isolated with independent URLs, notes, and reading positions', async () => {
    const ans1Url = 'https://www.zhihu.com/question/55001/answer/1001';
    const ans2Url = 'https://www.zhihu.com/question/55001/answer/1002';
    t.fetcher.set(ans1Url, {
      finalUrl: ans1Url,
      html: ZHIHU_ANSWER_HTML(
        '如何理解 Rust 的所有权机制？',
        '王一',
        '回答一侧重从栈帧与堆内存释放时机出发，解释为什么编译期所有权检查可以避免悬垂指针与二次释放。'.repeat(3),
        'let s1 = String::from("hello");\nlet s2 = s1;',
      ),
    });
    t.fetcher.set(ans2Url, {
      finalUrl: ans2Url,
      html: ZHIHU_ANSWER_HTML(
        '如何理解 Rust 的所有权机制？',
        '陈二',
        '回答二从 C++ RAII 与移动语义对比切入，说明可变借用与不可变借用互斥规则如何在编译期阻止数据竞争。'.repeat(3),
        'let mut v = vec![1, 2, 3];\nv.push(4);',
      ),
    });

    // 1. Save Answer 1 with tracking params, multi-select categories, and personal note
    const save1 = await t.send('POST', '/v1/collections', {
      url: 'https://www.zhihu.com/question/55001/answer/1001?utm_psn=1830000&utm_oi=12&utm_campaign=shareopn&share_code=s1&write&hb_prohibit_jump_to_app=true',
      categories: ['技术', 'AI'],
      personalNote: '回答一笔记：重点看堆内存释放时机',
    });
    expect(save1.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail1 = await t.get(`/v1/collections/${save1.body.id}`);
    expect(detail1.body).toMatchObject({
      title: '如何理解 Rust 的所有权机制？ - 王一的回答',
      author: '王一',
      platform: 'zhihu',
      sourceName: '知乎',
      format: 'article',
      url: ans1Url,
      canonicalUrl: ans1Url,
      categories: ['技术', 'AI'],
      personalNote: '回答一笔记：重点看堆内存释放时机',
      href: `/collection/article/${save1.body.id}`,
      extraction: { status: 'ok', label: '正文可读', canRetry: false },
    });
    expect(detail1.body.blocks.some((b: any) => b.type === 'code' && b.lang === 'rust')).toBe(true);

    // 2. Preview & save SAME Answer 1 via m.zhihu.com with different tracking params -> deduped, original note & categories intact
    const dupPreview = await t.send('POST', '/v1/collections/preview', {
      url: 'https://m.zhihu.com/question/55001/answer/1001?utm_source=wechat_session&utm_division=hot&share_code=s2',
    });
    expect(dupPreview.status).toBe(200);
    expect(dupPreview.body).toMatchObject({
      url: ans1Url,
      canonicalUrl: ans1Url,
      platform: 'zhihu',
      sourceName: '知乎',
      existing: { id: save1.body.id, personalNote: '回答一笔记：重点看堆内存释放时机', categories: ['技术', 'AI'] },
    });

    const dupSave = await t.send('POST', '/v1/collections', {
      url: 'https://m.zhihu.com/question/55001/answer/1001?utm_medium=social&share_code=s3',
      categories: ['娱乐'],
      personalNote: '试图覆盖回答一的备注',
    });
    expect(dupSave.status).toBe(200);
    expect(dupSave.body).toMatchObject({
      id: save1.body.id,
      categories: ['技术', 'AI'],
      personalNote: '回答一笔记：重点看堆内存释放时机',
    });

    // 3. Save Answer 2 under the SAME question 55001 -> must create an independent item!
    const preview2 = await t.send('POST', '/v1/collections/preview', {
      url: 'https://www.zhihu.com/question/55001/answer/1002?utm_psn=2000',
    });
    expect(preview2.status).toBe(200);
    expect(preview2.body.existing).toBeNull();
    expect(preview2.body.canonicalUrl).toBe(ans2Url);

    const save2 = await t.send('POST', '/v1/collections', {
      url: 'https://www.zhihu.com/question/55001/answer/1002?utm_psn=2000&share_code=a2',
      categories: ['技术'],
      personalNote: '回答二笔记：对比 C++ RAII 与借用规则',
    });
    expect(save2.status).toBe(201);
    expect(save2.body.id).not.toBe(save1.body.id);
    await t.ctx.jobs.drain();

    const detail2 = await t.get(`/v1/collections/${save2.body.id}`);
    expect(detail2.body).toMatchObject({
      title: '如何理解 Rust 的所有权机制？ - 陈二的回答',
      author: '陈二',
      url: ans2Url,
      canonicalUrl: ans2Url,
      categories: ['技术'],
      personalNote: '回答二笔记：对比 C++ RAII 与借用规则',
      extraction: { status: 'ok', label: '正文可读' },
    });
    expect(detail2.body.blocks.map((b: any) => b.text).join(' ')).toContain('RAII');
    expect(detail1.body.blocks.map((b: any) => b.text).join(' ')).not.toContain('RAII');

    // 4. Independent reading positions and platform/category filtering
    await t.send('PUT', `/v1/collections/${save1.body.id}/reading-position`, { blockIndex: 2, blockOffset: 0.3, progress: 0.5, deviceName: '桌面浏览器' });
    await t.send('PUT', `/v1/collections/${save2.body.id}/reading-position`, { blockIndex: 1, blockOffset: 0.1, progress: 0.25, deviceName: 'iPhone' });
    expect((await t.get(`/v1/collections/${save1.body.id}`)).body.readingPosition).toMatchObject({ blockIndex: 2, progress: 0.5 });
    expect((await t.get(`/v1/collections/${save2.body.id}`)).body.readingPosition).toMatchObject({ blockIndex: 1, progress: 0.25 });

    const filtered = await t.get(`/v1/collections?platform=zhihu&categories=${encodeURIComponent('技术')}`);
    expect(filtered.body.items.map((i: any) => i.id).sort()).toEqual([save1.body.id, save2.body.id].sort());
  });

  it('extracts public Zhihu zhuanlan article with title suffix cleanup, author, code block, data-actualsrc/data-original lazy images, and preserves owner edits', async () => {
    const colUrl = 'https://zhuanlan.zhihu.com/p/88001';
    t.fetcher.set(colUrl, { finalUrl: colUrl, html: ZHIHU_ZHUANLAN_HTML });

    const saved = await t.send('POST', '/v1/collections', {
      url: 'https://m.zhihu.com/p/88001?utm_psn=777&hb_prohibit_jump_to_app=true&share_code=col1',
      categories: ['技术'],
      personalNote: '数据库课程索引复习资料',
    });
    expect(saved.status).toBe(201);
    await t.ctx.jobs.drain();

    const detail = await t.get(`/v1/collections/${saved.body.id}`);
    expect(detail.body).toMatchObject({
      title: '深入理解 B+ 树索引与回表代价',
      author: '林深',
      platform: 'zhihu',
      sourceName: '知乎',
      format: 'article',
      url: colUrl,
      canonicalUrl: colUrl,
      summary: '从聚簇索引、二级索引到覆盖索引与索引下推，拆解数据库回表代价。',
      personalNote: '数据库课程索引复习资料',
      href: `/collection/article/${saved.body.id}`,
      extraction: { status: 'ok', label: '正文可读', canRetry: false },
    });
    const imageBlocks = detail.body.blocks.filter((b: any) => b.type === 'image');
    expect(imageBlocks).toEqual([
      { type: 'image', src: 'https://pic1.zhimg.com/v2-btree-720w.jpg', alt: '图 1：聚簇索引叶子节点结构' },
      { type: 'image', src: 'https://pic2.zhimg.com/v2-lookup-r.png', alt: '回表示意图' },
    ]);
    expect(detail.body.blocks.find((b: any) => b.type === 'code')).toMatchObject({
      lang: 'sql',
      text: "EXPLAIN SELECT id, title FROM collection_items WHERE platform = 'zhihu';",
    });

    // Dedup across zhuanlan.zhihu.com and m.zhihu.com
    const dupPreview = await t.send('POST', '/v1/collections/preview', {
      url: 'https://zhuanlan.zhihu.com/p/88001?utm_source=wechat_session&utm_id=0',
    });
    expect(dupPreview.body.existing?.id).toBe(saved.body.id);

    // Owner custom title & note survive re-extraction
    await t.send('PATCH', `/v1/collections/${saved.body.id}`, { title: '我的 B+ 树索引精读笔记' });
    await t.send('POST', `/v1/collections/${saved.body.id}/extract`);
    await t.ctx.jobs.drain();
    expect((await t.get(`/v1/collections/${saved.body.id}`)).body).toMatchObject({
      title: '我的 B+ 树索引精读笔记',
      personalNote: '数据库课程索引复习资料',
    });
  });

  it('downgrades Zhihu login wall, Yanxuan paywall/paid preview, security verification (40362), and 403/401/404 to restricted without fabricating text, supports retry, and clears cache when public turns restricted', async () => {
    const restrictedCases: Array<{
      key: string;
      url: string;
      ownerTitle?: string;
      note: string;
      page: Partial<import('../src/connectors/web/fetcher.js').FetchedPage>;
      expectedTitle: string;
    }> = [
      {
        key: 'signinRedirect',
        url: 'https://www.zhihu.com/question/66001/answer/2001',
        ownerTitle: '我自填的登录墙回答标题',
        note: '登录后再回原文看',
        page: {
          status: 200,
          finalUrl: 'https://www.zhihu.com/signin?next=%2Fquestion%2F66001%2Fanswer%2F2001',
          html: '<html><head><title>登录知乎 - 知乎</title></head><body><div>登录知乎，发现更大的世界</div></body></html>',
        },
        expectedTitle: '我自填的登录墙回答标题',
      },
      {
        key: 'loginPrompt',
        url: 'https://www.zhihu.com/question/66001/answer/2002',
        note: '仅见请登录提示',
        page: {
          status: 200,
          finalUrl: 'https://www.zhihu.com/question/66001/answer/2002',
          html: '<html><head><title>登录知乎 - 知乎</title></head><body><div class="SignFlow">请登录后查看全部内容</div></body></html>',
        },
        expectedTitle: 'www.zhihu.com',
      },
      {
        key: 'yanxuanPaywall',
        url: 'https://zhuanlan.zhihu.com/p/99001',
        note: '盐选付费专栏试读备注',
        page: {
          status: 200,
          finalUrl: 'https://zhuanlan.zhihu.com/p/99001',
          html: `<!doctype html><html><head><title>盐选深度专栏：分布式事务实践 - 知乎</title><meta property="og:title" content="盐选深度专栏：分布式事务实践 - 知乎"></head>
            <body><div class="Post-RichText"><p>${para}</p><p>试读结束，开通盐选会员查看完整内容</p></div>
            <div class="KfeCollection-Paywall">开通盐选会员查看完整内容 · 继续阅读剩余 85%</div></body></html>`,
        },
        expectedTitle: '盐选深度专栏：分布式事务实践',
      },
      {
        key: 'paidConsult',
        url: 'https://www.zhihu.com/question/66002/answer/2003',
        note: '付费咨询摘要备注',
        page: {
          status: 200,
          finalUrl: 'https://www.zhihu.com/question/66002/answer/2003',
          html: `<!doctype html><html><head><title>架构师职业规划答疑 - 知乎</title></head>
            <body><div class="RichText"><p>前两段公开摘要展示内容。</p></div><div class="PaywallBanner">付费咨询 · 购买后查看全文</div></body></html>`,
        },
        expectedTitle: '架构师职业规划答疑',
      },
      {
        key: 'security40362',
        url: 'https://www.zhihu.com/question/66003/answer/2004',
        note: '遇到安全验证 40362',
        page: {
          status: 200,
          finalUrl: 'https://www.zhihu.com/account/unhuman?type=unhuman&message=40362',
          html: '<html><head><title>安全验证 - 知乎</title></head><body><p>系统监测到您的网络环境存在异常，错误码 40362，请完成安全验证。</p></body></html>',
        },
        expectedTitle: 'www.zhihu.com',
      },
      {
        key: 'http403',
        url: 'https://www.zhihu.com/question/66004/answer/2005',
        ownerTitle: '手动保存的 403 知乎回答',
        note: '403 拦截保留备注',
        page: {
          status: 403,
          finalUrl: 'https://www.zhihu.com/question/66004/answer/2005',
          html: '<html><head><title>403 Forbidden</title></head><body>{"error":{"code":40362,"message":"请求异常"}}</body></html>',
        },
        expectedTitle: '手动保存的 403 知乎回答',
      },
      {
        key: 'http401',
        url: 'https://zhuanlan.zhihu.com/p/99002',
        note: '401 未登录保留备注',
        page: {
          status: 401,
          finalUrl: 'https://zhuanlan.zhihu.com/p/99002',
          html: '<html><head><title>请登录 - 知乎</title></head><body>请登录</body></html>',
        },
        expectedTitle: 'zhuanlan.zhihu.com',
      },
      {
        key: 'http404',
        url: 'https://www.zhihu.com/question/66005/answer/2006',
        note: '已删除回答保留备注',
        page: {
          status: 404,
          finalUrl: 'https://www.zhihu.com/question/66005/answer/2006',
          html: '<html><head><title>你似乎来到了没有知识存在的荒原 - 知乎</title></head><body>你似乎来到了没有知识存在的荒原</body></html>',
        },
        expectedTitle: 'www.zhihu.com',
      },
    ];

    const savedIds: Record<string, string> = {};
    for (const c of restrictedCases) {
      t.fetcher.set(c.url, c.page);
      const res = await t.send('POST', '/v1/collections', {
        url: `${c.url}?utm_psn=321&share_code=test`,
        ...(c.ownerTitle ? { title: c.ownerTitle } : {}),
        categories: ['技术'],
        personalNote: c.note,
      });
      expect(res.status).toBe(201);
      savedIds[c.key] = res.body.id;
    }
    await t.ctx.jobs.drain();

    for (const c of restrictedCases) {
      const detail = await t.get(`/v1/collections/${savedIds[c.key]}`);
      expect(detail.body).toMatchObject({
        title: c.expectedTitle,
        url: c.url,
        canonicalUrl: c.url,
        platform: 'zhihu',
        sourceName: '知乎',
        personalNote: c.note,
        categories: ['技术'],
        blocks: [],
        href: `/collection/link/${savedIds[c.key]}`,
        extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
      });
      expect(detail.body.title).not.toMatch(/^(?:登录知乎|请登录|安全验证|知乎|403 Forbidden|你似乎来到了没有知识存在的荒原)$/);
    }

    // Retry recovery: 403 item becomes publicly readable -> extracts blocks while preserving owner title & note
    const retryUrl = 'https://www.zhihu.com/question/66004/answer/2005';
    t.fetcher.set(retryUrl, {
      status: 200,
      finalUrl: retryUrl,
      html: ZHIHU_ANSWER_HTML('为什么需要 WAL 日志？', '周三', para, 'fsync(wal_fd);'),
    });
    await t.send('POST', `/v1/collections/${savedIds.http403}/extract`);
    await t.ctx.jobs.drain();
    const recovered = await t.get(`/v1/collections/${savedIds.http403}`);
    expect(recovered.body).toMatchObject({
      title: '手动保存的 403 知乎回答',
      author: '周三',
      personalNote: '403 拦截保留备注',
      categories: ['技术'],
      href: `/collection/article/${savedIds.http403}`,
      extraction: { status: 'ok', label: '正文可读', canRetry: false },
    });
    expect(recovered.body.blocks.length).toBeGreaterThan(0);

    // Reverse transition: previously readable Zhihu answer later turns paywalled/restricted -> re-extract clears cached blocks & stale summary while keeping owner title/note/categories
    t.fetcher.set(retryUrl, {
      status: 200,
      finalUrl: retryUrl,
      html: `<!doctype html><html><head><title>为什么需要 WAL 日志？ - 知乎</title></head>
        <body><div class="RichText"><p>试读内容</p></div><div class="YanxuanPaywall">开通盐选会员查看完整内容</div></body></html>`,
    });
    await t.send('POST', `/v1/collections/${savedIds.http403}/extract`);
    await t.ctx.jobs.drain();
    const afterPaywall = await t.get(`/v1/collections/${savedIds.http403}`);
    expect(afterPaywall.body).toMatchObject({
      title: '手动保存的 403 知乎回答',
      personalNote: '403 拦截保留备注',
      categories: ['技术'],
      summary: '',
      blocks: [],
      readMinutes: null,
      href: `/collection/link/${savedIds.http403}`,
      extraction: { status: 'restricted', label: '仅保存链接', canRetry: true },
    });
  });
});

describe('作品集（24/25）', () => {
  it('starts empty; adding by name only works; optional link validated', async () => {
    expect((await t.get('/v1/portfolio')).body).toEqual({ items: [], groups: [], isEmpty: true });
    const r = await t.send('POST', '/v1/portfolio', { name: '课程设计：校园助手' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: '课程设计：校园助手', link: null, group: 'personal' });
    expect((await t.send('POST', '/v1/portfolio', { name: 'x', link: 'not a url' })).status).toBe(400);
  });

  it('GitHub: connect → candidates → pick (deduped) → edit/order; repo turning private hides public info and asks for review', async () => {
    const c = await t.send('POST', '/v1/portfolio/github/connect', { username: 'demo-student' });
    expect(c.status).toBe(202);
    await t.ctx.jobs.drain();
    const gh = await t.get('/v1/portfolio/github');
    expect(gh.body.profile).toMatchObject({ login: 'demo-student' });
    expect(gh.body.candidates.map((x: any) => x.name)).toEqual(['biotac-tactile-classification', 'transformer-from-scratch', 'dotfiles']);

    const a = await t.send('POST', '/v1/portfolio/from-repo', { repoId: gh.body.candidates[0].id });
    const again = await t.send('POST', '/v1/portfolio/from-repo', { repoId: gh.body.candidates[0].id });
    expect([a.status, again.status]).toEqual([201, 200]);
    const b = await t.send('POST', '/v1/portfolio/from-repo', { repoId: gh.body.candidates[1].id });
    await t.send('PATCH', `/v1/portfolio/${a.body.id}`, { problem: '触觉材质分类', contribution: '特征提取与模型训练', group: 'research' });
    const moved = await t.send('POST', `/v1/portfolio/${b.body.id}/move`, { direction: 'up' });
    expect(moved.body.ids).toEqual([b.body.id, a.body.id]);
    expect((await t.get('/v1/portfolio/github')).body.candidates.map((x: any) => x.name)).toEqual(['dotfiles']);

    // The BioTac repo disappears from the public list (made private).
    const cfg = JSON.parse(t.ctx.db.get<{ config: string }>(`SELECT config FROM connections WHERE id = 'conn_github'`)!.config);
    cfg.repos = cfg.repos.filter((r: any) => r.externalId !== '1001');
    t.ctx.db.run(`UPDATE connections SET config = ? WHERE id = 'conn_github'`, [JSON.stringify(cfg)]);
    await t.send('POST', '/v1/connections/conn_github/sync');
    await t.ctx.jobs.drain();
    const item = await t.get(`/v1/portfolio/${a.body.id}`);
    expect(item.body).toMatchObject({ link: null, needsReview: { reason: 'REPO_REMOVED' }, problem: '触觉材质分类', repo: { available: false, htmlUrl: null } });
    const preview = await t.get('/v1/portfolio?view=preview');
    expect(preview.body.items.map((i: any) => i.id)).toEqual([b.body.id]);
  });

  it('order changes reject a stale list from another device', async () => {
    const a = await t.send('POST', '/v1/portfolio', { name: 'A' });
    await t.send('POST', '/v1/portfolio', { name: 'B' });
    const r = await t.send('PUT', '/v1/portfolio/order', { ids: [a.body.id] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ORDER_STALE');
  });
});

interface FakeGithubRepo {
  id: number;
  name: string;
  full_name: string;
  description: string | null;
  html_url: string;
  language: string | null;
  stargazers_count: number;
  pushed_at: string | null;
  fork: boolean;
  archived: boolean;
  private?: boolean;
}

function ghJson(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

async function makeRealGithubApp(githubFetch: typeof fetch, opts: { perPage?: number; timeoutMs?: number; maxPages?: number } = {}) {
  const config = loadConfig(
    { NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv,
    { databasePath: ':memory:', devAutoLogin: true, devRoutesEnabled: false },
  );
  const github = new PublicGithubAdapter({
    fetch: githubFetch,
    perPage: opts.perPage ?? 2,
    timeoutMs: opts.timeoutMs ?? 2000,
    maxPages: opts.maxPages ?? 10,
  });
  const built = await buildApp(config, { fetcher: new StaticContentFetcher(), github });
  built.ctx.db.run('INSERT INTO owners (id, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)', [
    'own_real',
    '本人',
    'unused',
    Date.now(),
  ]);
  const parse = (payload: string) => {
    try { return JSON.parse(payload); } catch { return payload; }
  };
  return {
    ...built,
    ownerId: 'own_real',
    async get<T = any>(url: string) {
      const r = await built.app.inject({ method: 'GET', url });
      return { status: r.statusCode, body: parse(r.payload) as T };
    },
    async send<T = any>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) {
      const r = await built.app.inject({
        method,
        url,
        payload: body === undefined ? undefined : (body as object),
        headers: { 'idempotency-key': `gh-${randomUUID()}` },
      });
      return { status: r.statusCode, body: parse(r.payload) as T };
    },
  };
}

describe('GitHub 公开仓库真实适配器与隔离回归', () => {
  it('personal deployment selects github-public while local 5173 simulation keeps mock-github', async () => {
    expect(t.ctx.adapters.preferred.get('github')).toBe('mock-github');

    const personal = await makeRealGithubApp(async () => ghJson({ message: 'unused' }, 500));
    try {
      expect(personal.ctx.adapters.preferred.get('github')).toBe('github-public');
      expect((await personal.get('/v1/portfolio')).body).toEqual({ items: [], groups: [], isEmpty: true });
      expect((await personal.get('/v1/portfolio/github')).body).toEqual({
        connection: null,
        profile: null,
        lastSyncLabel: null,
        candidates: [],
      });
    } finally {
      await personal.close();
    }
  });

  it('paginates anonymously, matches by stable repo ID across renames, and preserves owner edits on refresh', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    let renamed = false;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requests.push({ url, headers: new Headers(init?.headers) });

      if (url === 'https://api.github.com/users/alice') {
        return ghJson({
          login: 'Alice',
          name: 'Alice Dev',
          avatar_url: 'https://avatars.githubusercontent.com/u/42?v=4',
          bio: 'Systems & ML',
          html_url: 'https://github.com/Alice',
        });
      }
      if (url.includes('/repos') && url.includes('page=1')) {
        const page1: FakeGithubRepo[] = [
          {
            id: 5001,
            name: renamed ? 'stone-house-v2' : 'stone-house',
            full_name: renamed ? 'Alice/stone-house-v2' : 'Alice/stone-house',
            description: renamed ? '改名后的仓库简介' : '个人工作台',
            html_url: renamed ? 'https://github.com/Alice/stone-house-v2' : 'https://github.com/Alice/stone-house',
            language: 'TypeScript',
            stargazers_count: renamed ? 99 : 42,
            pushed_at: '2026-11-20T10:00:00Z',
            fork: false,
            archived: false,
          },
          {
            id: 5002,
            name: 'mini-os',
            full_name: 'Alice/mini-os',
            description: '操作系统实验',
            html_url: 'https://github.com/Alice/mini-os',
            language: 'C',
            stargazers_count: 7,
            pushed_at: '2026-11-18T08:00:00Z',
            fork: false,
            archived: false,
          },
        ];
        return ghJson(page1, 200, {
          link: '<https://api.github.com/user/42/repos?type=owner&sort=pushed&direction=desc&per_page=2&page=2>; rel="next", <https://api.github.com/user/42/repos?type=owner&sort=pushed&direction=desc&per_page=2&page=2>; rel="last"',
        });
      }
      if (url.includes('/user/42/repos') && url.includes('page=2')) {
        // Includes duplicate ID 5002 across page boundary + a private guard item that must be ignored + 5003.
        const page2: FakeGithubRepo[] = [
          {
            id: 5002,
            name: 'mini-os',
            full_name: 'Alice/mini-os',
            description: '操作系统实验',
            html_url: 'https://github.com/Alice/mini-os',
            language: 'C',
            stargazers_count: 7,
            pushed_at: '2026-11-18T08:00:00Z',
            fork: false,
            archived: false,
          },
          {
            id: 5003,
            name: 'lab-notes',
            full_name: 'Alice/lab-notes',
            description: null,
            html_url: 'https://github.com/Alice/lab-notes',
            language: null,
            stargazers_count: 0,
            pushed_at: '2026-11-10T08:00:00Z',
            fork: true,
            archived: true,
          },
          {
            id: 5999,
            name: 'secret-repo',
            full_name: 'Alice/secret-repo',
            description: 'should never appear',
            html_url: 'https://github.com/Alice/secret-repo',
            language: 'Rust',
            stargazers_count: 1,
            pushed_at: '2026-11-21T00:00:00Z',
            fork: false,
            archived: false,
            private: true,
          },
        ];
        return ghJson(page2, 200);
      }
      return ghJson({ message: 'Not Found' }, 404);
    };

    const app = await makeRealGithubApp(fakeFetch);
    try {
      const conn = await app.send('POST', '/v1/portfolio/github/connect', { username: 'alice' });
      expect(conn.status).toBe(202);
      expect(conn.body.demo).toBe(false);
      await app.ctx.jobs.drain();

      // Verify anonymous public read headers.
      expect(requests.length).toBe(3);
      for (const req of requests) {
        expect(req.headers.get('authorization')).toBeNull();
        expect(req.headers.get('accept')).toBe('application/vnd.github+json');
        expect(req.headers.get('x-github-api-version')).toBe('2022-11-28');
        expect(req.headers.get('user-agent')).toBeTruthy();
      }

      const gh = await app.get('/v1/portfolio/github');
      expect(gh.body.connection).toMatchObject({ status: 'ok', demo: false, accountLabel: 'Alice', readScope: '读取公开仓库（3 个）' });
      expect(gh.body.profile).toMatchObject({ login: 'Alice', name: 'Alice Dev', htmlUrl: 'https://github.com/Alice' });
      expect(gh.body.candidates.map((c: any) => c.name)).toEqual(['stone-house', 'mini-os', 'lab-notes']);

      // Pick two repos, edit handwritten text & reorder.
      const p1 = await app.send('POST', '/v1/portfolio/from-repo', { repoId: gh.body.candidates[0].id });
      const p2 = await app.send('POST', '/v1/portfolio/from-repo', { repoId: gh.body.candidates[1].id });
      expect([p1.status, p2.status]).toEqual([201, 201]);
      await app.send('PATCH', `/v1/portfolio/${p1.body.id}`, {
        name: '我的工作台作品',
        summary: '本人手写的一句话说明',
        problem: '多端信息分散',
        contribution: '独立完成设计与前后端实现',
        outcome: '已稳定运行',
        group: 'personal',
      });
      const moved = await app.send('POST', `/v1/portfolio/${p2.body.id}/move`, { direction: 'up' });
      expect(moved.body.ids).toEqual([p2.body.id, p1.body.id]);

      // Repo 5001 is renamed on GitHub; refresh must match by stable ID 5001 without flagging or overwriting owner edits.
      renamed = true;
      await app.send('POST', `/v1/connections/${conn.body.id}/sync`);
      await app.ctx.jobs.drain();

      const after = await app.get(`/v1/portfolio/${p1.body.id}`);
      expect(after.body).toMatchObject({
        name: '我的工作台作品',
        summary: '本人手写的一句话说明',
        problem: '多端信息分散',
        contribution: '独立完成设计与前后端实现',
        outcome: '已稳定运行',
        needsReview: null,
        repo: {
          available: true,
          fullName: 'Alice/stone-house-v2',
          name: 'stone-house-v2',
          htmlUrl: 'https://github.com/Alice/stone-house-v2',
          stars: 99,
        },
      });
      expect((await app.get('/v1/portfolio')).body.items.map((x: any) => x.id)).toEqual([p2.body.id, p1.body.id]);
    } finally {
      await app.close();
    }
  });

  it('partial page failure never deletes or flags existing repos; disappearance after complete sync hides old public info while keeping owner content', async () => {
    type Page2Mode = 'ok' | 'http500' | 'rate_limit' | 'timeout' | 'http404' | 'evil_link' | 'repo_gone';
    let page2Mode: Page2Mode = 'ok';

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = new URL(url);
      if (parsed.pathname === '/users/bob') {
        return ghJson({ login: 'bob', name: 'Bob', avatar_url: null, bio: null, html_url: 'https://github.com/bob' });
      }
      if (parsed.searchParams.get('page') === '1') {
        const nextUrl =
          page2Mode === 'evil_link'
            ? 'https://evil.example.com/users/bob/repos?page=2'
            : 'https://api.github.com/users/bob/repos?type=owner&sort=pushed&direction=desc&per_page=1&page=2';
        return ghJson(
          [
            {
              id: 7001,
              name: 'page1-repo',
              full_name: 'bob/page1-repo',
              description: '第一页公开仓库',
              html_url: 'https://github.com/bob/page1-repo',
              language: 'Go',
              stargazers_count: 5,
              pushed_at: '2026-11-20T00:00:00Z',
              fork: false,
              archived: false,
            },
          ],
          200,
          page2Mode === 'repo_gone' ? {} : { link: `<${nextUrl}>; rel="next"` },
        );
      }
      if (parsed.searchParams.get('page') === '2') {
        if (page2Mode === 'http500') return ghJson({ message: 'Internal Server Error' }, 500);
        if (page2Mode === 'rate_limit') {
          return ghJson({ message: 'API rate limit exceeded' }, 403, { 'x-ratelimit-remaining': '0' });
        }
        if (page2Mode === 'timeout') {
          const err = new Error('The operation timed out');
          err.name = 'TimeoutError';
          throw err;
        }
        if (page2Mode === 'http404') return ghJson({ message: 'Not Found' }, 404);
        return ghJson(
          [
            {
              id: 7002,
              name: 'page2-repo',
              full_name: 'bob/page2-repo',
              description: '第二页公开仓库',
              html_url: 'https://github.com/bob/page2-repo',
              language: 'Rust',
              stargazers_count: 18,
              pushed_at: '2026-11-19T00:00:00Z',
              fork: false,
              archived: false,
            },
          ],
          200,
        );
      }
      return ghJson({ message: 'Not Found' }, 404);
    };

    const app = await makeRealGithubApp(fakeFetch, { perPage: 1 });
    try {
      const conn = await app.send('POST', '/v1/portfolio/github/connect', { username: 'bob' });
      await app.ctx.jobs.drain();

      const initial = await app.get('/v1/portfolio/github');
      expect(initial.body.candidates.map((c: any) => c.name)).toEqual(['page1-repo', 'page2-repo']);

      const picked = await app.send('POST', '/v1/portfolio/from-repo', { repoId: initial.body.candidates[1].id });
      await app.send('PATCH', `/v1/portfolio/${picked.body.id}`, {
        summary: '本人手写摘要',
        problem: '高并发队列问题',
        contribution: '实现无锁环形缓冲',
        outcome: '吞吐提升 3 倍',
      });

      // Every partial page failure must preserve page 2 repo & picked item without flagging!
      const failureCases: Array<[Page2Mode, string]> = [
        ['http500', 'GITHUB_UPSTREAM_ERROR'],
        ['rate_limit', 'GITHUB_RATE_LIMITED'],
        ['timeout', 'GITHUB_TIMEOUT'],
        ['http404', 'GITHUB_PARTIAL_PAGE_FAILED'],
        ['evil_link', 'GITHUB_INVALID_RESPONSE'],
      ];
      for (const [mode, expectedCode] of failureCases) {
        page2Mode = mode;
        await app.send('POST', `/v1/connections/${conn.body.id}/sync`);
        await app.ctx.jobs.drain();

        const gh = await app.get('/v1/portfolio/github');
        expect(gh.body.connection).toMatchObject({ status: 'ok', lastErrorCode: expectedCode });
        expect(gh.body.candidates.map((c: any) => c.name)).toEqual(['page1-repo']);

        const item = await app.get(`/v1/portfolio/${picked.body.id}`);
        expect(item.body).toMatchObject({
          link: 'https://github.com/bob/page2-repo',
          needsReview: null,
          summary: '本人手写摘要',
          repo: { available: true, htmlUrl: 'https://github.com/bob/page2-repo', language: 'Rust', stars: 18 },
        });
      }

      // Now complete sync succeeds without 7002 (turned private or deleted) -> treated as「已不可公开访问」.
      page2Mode = 'repo_gone';
      await app.send('POST', `/v1/connections/${conn.body.id}/sync`);
      await app.ctx.jobs.drain();

      const unavailable = await app.get(`/v1/portfolio/${picked.body.id}`);
      expect(unavailable.body).toMatchObject({
        link: null,
        summary: '本人手写摘要',
        problem: '高并发队列问题',
        contribution: '实现无锁环形缓冲',
        outcome: '吞吐提升 3 倍',
        needsReview: { reason: 'REPO_REMOVED' },
        repo: {
          available: false,
          htmlUrl: null,
          description: '',
          language: null,
          stars: 0,
          pushedAt: null,
        },
      });
      expect(unavailable.body.needsReview.message).toContain('已不可公开访问');
      expect((await app.get('/v1/portfolio?view=preview')).body.items).toEqual([]);

      // If the repo becomes public again on a subsequent complete sync, review flag clears automatically.
      page2Mode = 'ok';
      await app.send('POST', `/v1/connections/${conn.body.id}/sync`);
      await app.ctx.jobs.drain();
      const restored = await app.get(`/v1/portfolio/${picked.body.id}`);
      expect(restored.body).toMatchObject({
        link: 'https://github.com/bob/page2-repo',
        needsReview: null,
        summary: '本人手写摘要',
        repo: { available: true, htmlUrl: 'https://github.com/bob/page2-repo', stars: 18 },
      });
    } finally {
      await app.close();
    }
  });

  it('handles 404 username, 429 rate limit, existing mock-github upgrade, and username switching attribution', async () => {
    const users: Record<string, { login: string; repos: FakeGithubRepo[] }> = {
      alice: {
        login: 'alice',
        repos: [
          { id: 9001, name: 'alice-core', full_name: 'alice/alice-core', description: 'Alice 核心项目', html_url: 'https://github.com/alice/alice-core', language: 'Python', stargazers_count: 10, pushed_at: '2026-11-20T00:00:00Z', fork: false, archived: false },
          { id: 9002, name: 'alice-extra', full_name: 'alice/alice-extra', description: 'Alice 辅助项目', html_url: 'https://github.com/alice/alice-extra', language: 'Python', stargazers_count: 2, pushed_at: '2026-11-19T00:00:00Z', fork: false, archived: false },
        ],
      },
      bob: {
        login: 'bob',
        repos: [
          { id: 9101, name: 'bob-tool', full_name: 'bob/bob-tool', description: 'Bob 工具', html_url: 'https://github.com/bob/bob-tool', language: 'TypeScript', stargazers_count: 4, pushed_at: '2026-11-21T00:00:00Z', fork: false, archived: false },
        ],
      },
      charlie: {
        login: 'charlie',
        repos: [],
      },
    };
    let force429 = false;

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (force429) return ghJson({ message: 'Too Many Requests' }, 429, { 'retry-after': '60' });
      const userMatch = url.match(/\/users\/([^/?]+)$/);
      if (userMatch) {
        const u = users[userMatch[1]!.toLowerCase()];
        if (!u) return ghJson({ message: 'Not Found' }, 404);
        return ghJson({ login: u.login, name: u.login, avatar_url: null, bio: null, html_url: `https://github.com/${u.login}` });
      }
      const reposMatch = url.match(/\/users\/([^/?]+)\/repos/);
      if (reposMatch) {
        const u = users[reposMatch[1]!.toLowerCase()];
        if (!u) return ghJson({ message: 'Not Found' }, 404);
        return ghJson(u.repos, 200);
      }
      return ghJson({ message: 'Not Found' }, 404);
    };

    const app = await makeRealGithubApp(fakeFetch);
    try {
      // 1. Existing legacy mock-github connection in a personal DB self-heals on direct sync.
      const now = Date.now();
      app.ctx.db.run(
        `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter, status, can_read, can_send_as_self,
           read_scope, reply_scope, note, is_demo, created_at, updated_at)
         VALUES ('conn_legacy_mock', ?, 'github', 'code', 'GitHub', 'alice', 'alice', 'mock-github', 'unverified', 0, 0, '读取公开仓库', '只读来源', '', 0, ?, ?)`,
        [app.ownerId, now, now],
      );
      await app.send('POST', '/v1/connections/conn_legacy_mock/sync');
      await app.ctx.jobs.drain();
      expect(app.ctx.db.get<{ adapter: string }>(`SELECT adapter FROM connections WHERE id = 'conn_legacy_mock'`)!.adapter).toBe('github-public');
      const healed = await app.get('/v1/portfolio/github');
      expect(healed.body.connection).toMatchObject({ id: 'conn_legacy_mock', status: 'ok', demo: false });
      expect(healed.body.candidates.map((c: any) => c.name)).toEqual(['alice-core', 'alice-extra']);

      // Pick alice-core into portfolio.
      const aliceItem = await app.send('POST', '/v1/portfolio/from-repo', { repoId: healed.body.candidates[0].id });
      expect(aliceItem.status).toBe(201);

      // 2. Switch username alice -> bob: immediately isolates candidates/profile & preserves alice-core provenance.
      const bobConn = await app.send('POST', '/v1/portfolio/github/connect', { username: 'bob' });
      expect(bobConn.status).toBe(202);
      expect(bobConn.body.id).not.toBe('conn_legacy_mock');

      // Before bob sync runs, alice's profile & unpicked alice-extra must NOT leak under bob!
      const beforeBobSync = await app.get('/v1/portfolio/github');
      expect(beforeBobSync.body.connection.id).toBe(bobConn.body.id);
      expect(beforeBobSync.body.profile).toBeNull();
      expect(beforeBobSync.body.candidates).toEqual([]);

      await app.ctx.jobs.drain();
      const afterBobSync = await app.get('/v1/portfolio/github');
      expect(afterBobSync.body.profile).toMatchObject({ login: 'bob' });
      expect(afterBobSync.body.candidates.map((c: any) => c.name)).toEqual(['bob-tool']);

      // alice-core was NOT falsely flagged by bob's sync and still retains its alice/alice-core attribution!
      const aliceStillIntact = await app.get(`/v1/portfolio/${aliceItem.body.id}`);
      expect(aliceStillIntact.body).toMatchObject({
        needsReview: null,
        link: 'https://github.com/alice/alice-core',
        repo: { available: true, fullName: 'alice/alice-core' },
      });

      // 3. Switch bob (0 picked items) -> charlie: bob's unused connection is cleanly removed.
      const charlieConn = await app.send('POST', '/v1/portfolio/github/connect', { username: 'charlie' });
      await app.ctx.jobs.drain();
      const allConns = await app.get('/v1/connections?category=code');
      expect(allConns.body.items.map((c: any) => c.id).sort()).toEqual(['conn_legacy_mock', charlieConn.body.id].sort());

      // 4. Switch to nonexistent user (404): error surfaced clearly without touching alice's portfolio item.
      await app.send('POST', '/v1/portfolio/github/connect', { username: 'ghost-404-user' });
      await app.ctx.jobs.drain();
      const ghost = await app.get('/v1/portfolio/github');
      expect(ghost.body.connection).toMatchObject({ status: 'error', canRead: false, lastErrorCode: 'GITHUB_USER_NOT_FOUND' });
      expect(ghost.body.profile).toBeNull();
      expect(ghost.body.candidates).toEqual([]);

      // 5. Switch back to alice while rate-limited (429): records GITHUB_RATE_LIMITED without harming alice-core.
      force429 = true;
      await app.send('POST', '/v1/portfolio/github/connect', { username: 'alice' });
      await app.ctx.jobs.drain();
      const limited = await app.get('/v1/portfolio/github');
      expect(limited.body.connection).toMatchObject({ id: 'conn_legacy_mock', status: 'error', lastErrorCode: 'GITHUB_RATE_LIMITED' });
      expect((await app.get(`/v1/portfolio/${aliceItem.body.id}`)).body.needsReview).toBeNull();

      // Recover after rate limit lifts: alice-core reconciled cleanly by stable ID.
      force429 = false;
      await app.send('POST', '/v1/connections/conn_legacy_mock/sync');
      await app.ctx.jobs.drain();
      const recovered = await app.get('/v1/portfolio/github');
      expect(recovered.body.connection).toMatchObject({ id: 'conn_legacy_mock', status: 'ok', lastErrorCode: null });
      expect(recovered.body.candidates.map((c: any) => c.name)).toEqual(['alice-extra']);
    } finally {
      await app.close();
    }
  });
});

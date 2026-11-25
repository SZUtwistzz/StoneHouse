import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LiveContext } from './api';
import { SessionGate } from './Session';
import {
  LiveCapturePage, LiveCategoriesPage, LiveCollectionDetailPage, LiveCollectionPage,
  LivePortfolioPage, LiveProjectDetailPage, LiveProjectNewPage,
  PENDING_SHARE_STORAGE_KEY, stashWindowShareParams,
} from './Collections';

let backend;
let writes;
function openAt(path, localSimulation = true) {
  return render(<LiveContext value={{ ownerId: 'test-owner', localSimulation }}>
    <MemoryRouter initialEntries={[path]}><main><Routes>
      <Route path="/collection" element={<LiveCollectionPage />} />
      <Route path="/collection/new" element={<LiveCapturePage />} />
      <Route path="/collection/categories" element={<LiveCategoriesPage />} />
      <Route path="/collection/:itemId/edit" element={<LiveCapturePage />} />
      <Route path="/collection/:format/:itemId" element={<LiveCollectionDetailPage />} />
      <Route path="/portfolio" element={<LivePortfolioPage />} />
      <Route path="/portfolio/new" element={<LiveProjectNewPage />} />
      <Route path="/portfolio/:id" element={<LiveProjectDetailPage />} />
    </Routes></main></MemoryRouter>
  </LiveContext>);
}
beforeEach(async () => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  // tsx / esbuild need Node's TextEncoder and Uint8Array to use the same realm in jsdom.
  vi.stubGlobal('Uint8Array', new TextEncoder().encode('').constructor);
  const manifest = resolve('../backend/package.json');
  const { require: loadTS } = createRequire(manifest)('tsx/cjs/api');
  const { makeApp } = loadTS('./test/helpers.ts', manifest);
  backend = await makeApp();
  writes = [];
  vi.stubGlobal('fetch', async (path, init = {}) => {
    if (!path.startsWith('/v1/')) throw new Error('Unexpected destination ' + path);
    const method = init.method || 'GET';
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    if (method !== 'GET') writes.push({ path, method, headers });
    const res = await backend.app.inject({ method, url: path, headers, payload: init.body });
    return new Response(res.payload, { status: res.statusCode });
  });
});
afterEach(async () => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await backend?.close();
});

describe('收藏与作品集 · 本地 SQLite 接口', () => {
  it('从空作品集添加后，另一个页面实例可以按服务器 href 打开和编辑；失效链接没有写入口', async () => {
    const first = openAt('/portfolio');
    fireEvent.click(await screen.findByRole('link', { name: '添加作品集' }));
    const name = screen.getByLabelText('作品名称');
    expect(name).toHaveValue('');
    expect(screen.getByLabelText('作品链接（选填）')).toHaveValue('');
    fireEvent.change(name, { target: { value: '课程实验记录' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    const link = await screen.findByRole('link', { name: '课程实验记录' });
    const { body: list } = await backend.get('/v1/portfolio');
    const { id, href } = list.items[0];
    expect(link).toHaveAttribute('href', href);
    first.unmount();
    const second = openAt(href);
    expect(await screen.findByRole('heading', { name: '课程实验记录' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '编辑作品' }));
    fireEvent.change(screen.getByLabelText('一句话说明'), { target: { value: '独立客户端补充的摘要' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await screen.findByText('独立客户端补充的摘要');
    expect((await backend.get('/v1/portfolio/' + id)).body.summary).toBe('独立客户端补充的摘要');
    second.unmount();
    openAt('/portfolio/gone');
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: '编辑作品' })).toBeNull();
    expect(writes.map(w => w.method)).toEqual(['POST', 'PATCH']);
    expect(writes[1].headers['if-match']).toBe('"1"');
  });

  it('预览重复链接后保留原备注；模拟 GitHub 只把用户选中的仓库加入作品集', async () => {
    const page = openAt('/collection/new');
    fireEvent.change(await screen.findByLabelText('原始链接'), { target: { value: 'https://example.org/bpe?utm_source=test' } });
    fireEvent.change(screen.getByLabelText('个人备注'), { target: { value: '不要覆盖已有备注' } });
    fireEvent.click(screen.getByRole('button', { name: '预览链接' }));
    expect(await screen.findByRole('link', { name: '从零实现 BPE' })).toHaveAttribute('href', '/collection/article/col_bpe');
    expect(screen.getByRole('button', { name: '保存收藏' })).toBeDisabled();
    expect((await backend.get('/v1/collections/col_bpe')).body.personalNote).not.toBe('不要覆盖已有备注');
    page.unmount();
    openAt('/portfolio/new');
    const details = screen.getByText('从 GitHub 模拟仓库挑选').closest('details');
    details.open = true;
    fireEvent(details, new Event('toggle', { bubbles: true }));
    fireEvent.change(await screen.findByLabelText('模拟 GitHub 用户名'), { target: { value: 'demo-student' } });
    fireEvent.click(screen.getByRole('button', { name: '连接模拟仓库' }));
    await waitFor(() => expect(writes.some(w => w.path === '/v1/portfolio/github/connect')).toBe(true));
    await backend.ctx.jobs.drain();
    fireEvent.click(screen.getByRole('button', { name: '刷新候选仓库' }));
    const buttons = await screen.findAllByRole('button', { name: '加入作品集' });
    expect(buttons).toHaveLength(3);
    expect((await backend.get('/v1/portfolio')).body.items).toHaveLength(0);
    fireEvent.click(buttons[0]);
    await screen.findByRole('heading', { name: 'biotac-tactile-classification' });
    expect((await backend.get('/v1/portfolio')).body.items).toHaveLength(1);
  });

  it('从已筛选列表进入原文、保存段落，再返回仍选中相同条目与两个主题', async () => {
    openAt('/collection?topic=技术&topic=AI&selected=col_bpe');
    fireEvent.click(await screen.findByRole('button', { name: '打开阅读器' }));
    expect(await screen.findByRole('heading', { name: '从零实现 BPE' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看原文' })).toHaveAttribute('href', 'https://example.org/bpe');
    fireEvent.click(screen.getByText('阅读设置与目录'));
    fireEvent.click(screen.getByRole('button', { name: '合并最常见的符号对' }));
    await waitFor(async () => {
      expect((await backend.get('/v1/collections/col_bpe')).body.readingPosition?.blockIndex).toBe(5);
    });
    fireEvent.click(screen.getByRole('link', { name: '返回收藏库' }));
    expect(await screen.findByRole('button', { name: '技术' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'AI' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: '从零实现 BPE' })).toBeInTheDocument();
  });

  it('冲突保留编辑内容，受限收藏不生成正文，失效详情和编辑路由不会写入其他收藏', async () => {
    const first = openAt('/collection/col_db_index/edit');
    const note = await screen.findByLabelText('个人备注');
    fireEvent.change(note, { target: { value: '本地未保存的备注' } });
    await backend.send('PATCH', '/v1/collections/col_db_index', { title: '另一端修改的标题', personalNote: '另一端的备注' });
    fireEvent.click(screen.getByRole('button', { name: '保存收藏' }));
    await screen.findByRole('alert');
    expect(note).toHaveValue('本地未保存的备注');
    expect((await backend.get('/v1/collections/col_db_index')).body.personalNote).toBe('另一端的备注');
    fireEvent.click(screen.getByRole('button', { name: '合并更改' }));
    expect(screen.getByLabelText('标题')).toHaveValue('另一端修改的标题');
    expect(note).toHaveValue('本地未保存的备注');
    fireEvent.click(screen.getByRole('button', { name: '保存收藏' }));
    await screen.findByRole('heading', { name: '另一端修改的标题' });
    expect((await backend.get('/v1/collections/col_db_index')).body.personalNote).toBe('本地未保存的备注');
    first.unmount();
    const restricted = openAt('/collection/link/col_db_index');
    expect(await screen.findByText('本地未保存的备注')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '仅保存链接' })).toBeInTheDocument();
    expect(screen.queryByRole('article')).toBeNull();
    restricted.unmount();
    for (const path of ['/collection/article/gone', '/collection/gone/edit']) {
      const page = openAt(path);
      await screen.findByRole('alert');
      expect(screen.queryByRole('button', { name: '保存收藏' })).toBeNull();
      expect(screen.queryByRole('link', { name: '编辑收藏' })).toBeNull();
      page.unmount();
    }
    expect(writes.map(w => w.headers['if-match'])).toEqual(['"1"', '"2"']);
  });

  it('非模拟部署：空作品集仅有标题与添加入口；/portfolio/new 可连接真实公开仓库并由刷新触发来源同步', async () => {
    const manifest = resolve('../backend/package.json');
    const { require: loadTS } = createRequire(manifest)('tsx/cjs/api');
    const { buildApp } = loadTS('./src/app.ts', manifest);
    const { loadConfig } = loadTS('./src/config.ts', manifest);
    const { PublicGithubAdapter } = loadTS('./src/connectors/github/public.ts', manifest);
    const { StaticContentFetcher } = loadTS('./src/connectors/web/fetcher.ts', manifest);

    let repoVisible = true;
    const githubFetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const parsed = new URL(url);
      if (parsed.pathname === '/users/octo-test') {
        return new Response(JSON.stringify({
          login: 'octo-test', name: 'Octo Test', avatar_url: null, bio: 'Public repos', html_url: 'https://github.com/octo-test',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (parsed.pathname === '/users/octo-test/repos') {
        const list = repoVisible ? [
          {
            id: 88001, name: 'stone-demo', full_name: 'octo-test/stone-demo', description: '公开测试仓库',
            html_url: 'https://github.com/octo-test/stone-demo', language: 'TypeScript', stargazers_count: 15,
            pushed_at: '2026-11-20T12:00:00Z', fork: false, archived: false,
          },
          {
            id: 88002, name: 'lab-kit', full_name: 'octo-test/lab-kit', description: '实验工具箱',
            html_url: 'https://github.com/octo-test/lab-kit', language: 'Python', stargazers_count: 3,
            pushed_at: '2026-11-18T12:00:00Z', fork: false, archived: false,
          },
        ] : [
          {
            id: 88002, name: 'lab-kit', full_name: 'octo-test/lab-kit', description: '实验工具箱',
            html_url: 'https://github.com/octo-test/lab-kit', language: 'Python', stargazers_count: 3,
            pushed_at: '2026-11-18T12:00:00Z', fork: false, archived: false,
          },
        ];
        return new Response(JSON.stringify(list), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    };

    const personal = await buildApp(
      loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }, { databasePath: ':memory:', devAutoLogin: true, devRoutesEnabled: false }),
      { fetcher: new StaticContentFetcher(), github: new PublicGithubAdapter({ fetch: githubFetch }) },
    );
    personal.ctx.db.run('INSERT INTO owners (id, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)', ['own_real', '本人', 'x', Date.now()]);

    const personalWrites = [];
    vi.stubGlobal('fetch', async (path, init = {}) => {
      if (!path.startsWith('/v1/')) throw new Error('Unexpected destination ' + path);
      const method = init.method || 'GET';
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      if (method !== 'GET') personalWrites.push({ path, method, headers });
      const res = await personal.app.inject({ method, url: path, headers, payload: init.body });
      return new Response(res.payload, { status: res.statusCode });
    });

    try {
      // 1. Empty portfolio state keeps only heading + 添加作品集 entry.
      const page = openAt('/portfolio', false);
      const addLink = await screen.findByRole('link', { name: '添加作品集' });
      expect(screen.getByRole('heading', { name: '作品集' })).toBeInTheDocument();
      expect(screen.queryByText(/GitHub/)).toBeNull();
      fireEvent.click(addLink);

      // 2. /portfolio/new shows real GitHub public repo form (not hidden by simulation check).
      const details = (await screen.findByText('从 GitHub 公开仓库挑选')).closest('details');
      details.open = true;
      fireEvent(details, new Event('toggle', { bubbles: true }));
      fireEvent.change(await screen.findByLabelText('GitHub 用户名'), { target: { value: 'octo-test' } });
      fireEvent.click(screen.getByRole('button', { name: '连接公开仓库' }));
      await screen.findByText(/已提交同步/);
      await personal.ctx.jobs.drain();

      // 3. Clicking 刷新候选仓库 actually triggers POST /v1/connections/:id/sync.
      await screen.findByText(/GitHub ·/);
      fireEvent.click(screen.getByRole('button', { name: '刷新候选仓库' }));
      await waitFor(() => expect(personalWrites.some(w => /^\/v1\/connections\/[^/]+\/sync$/.test(w.path))).toBe(true));
      await personal.ctx.jobs.drain();

      const pickButtons = await screen.findAllByRole('button', { name: '加入作品集' });
      expect(pickButtons).toHaveLength(2);
      fireEvent.click(pickButtons[0]);

      // 4. Edit handwritten summary on picked item.
      expect(await screen.findByRole('heading', { name: 'stone-demo' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '编辑作品' }));
      fireEvent.change(screen.getByLabelText('一句话说明'), { target: { value: '本人手写作品介绍' } });
      fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
      expect(await screen.findByRole('link', { name: '打开作品链接' })).toHaveAttribute('href', 'https://github.com/octo-test/stone-demo');
      expect(screen.getByText('本人手写作品介绍')).toBeInTheDocument();
      page.unmount();

      // 5. Repo turns private/removed -> complete sync marks 已不可公开访问, hides link, preserves owner intro.
      repoVisible = false;
      const syncPath = personalWrites.find(w => /^\/v1\/connections\/[^/]+\/sync$/.test(w.path)).path;
      await personal.app.inject({ method: 'POST', url: syncPath, headers: { 'idempotency-key': 'sync-after-private' } });
      await personal.ctx.jobs.drain();

      const items = JSON.parse((await personal.app.inject({ method: 'GET', url: '/v1/portfolio' })).payload).items;
      const detail = openAt(items[0].href, false);
      expect(await screen.findByText(/已不可公开访问/)).toBeInTheDocument();
      expect(screen.getByText('本人手写作品介绍')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: '打开作品链接' })).toBeNull();
      detail.unmount();

      // 6. 404 username shows clear error alert on /portfolio/new.
      const newPage = openAt('/portfolio/new', false);
      const details2 = (await screen.findByText('从 GitHub 公开仓库挑选')).closest('details');
      details2.open = true;
      fireEvent(details2, new Event('toggle', { bubbles: true }));
      fireEvent.change(await screen.findByLabelText('GitHub 用户名'), { target: { value: 'no-such-user-404' } });
      fireEvent.click(screen.getByRole('button', { name: '切换用户名并同步' }));
      await screen.findByText(/已提交同步/);
      await personal.ctx.jobs.drain();
      fireEvent.click(screen.getByRole('button', { name: '刷新候选仓库' }));
      expect(await screen.findByText(/未在 GitHub 找到该用户名/)).toBeInTheDocument();
      newPage.unmount();
    } finally {
      await personal.close();
    }
  });

  it('公开长文全链路：/collection/new 预览保存 → 小标题/配图/代码复制 → 两独立客户端阅读位置持久化与恢复 → 受限与失败重试及追踪参数去重', async () => {
    const para = 'Go 切片是对底层数组的轻量视图，由指针、长度与容量三部分组成，支持按需扩容与高效切片操作。'.repeat(4);
    backend.fetcher.set('https://go.dev/blog/slices-intro', {
      html: `<!doctype html><html><head>
        <title>Go Slices: usage and internals</title>
        <meta name="author" content="Andrew Gerrand">
        <meta property="og:site_name" content="The Go Blog">
      </head><body><article>
        <h1>Go Slices: usage and internals</h1>
        <h2>Slice internals</h2>
        <p>${para}</p>
        <figure><img src="/blog/slices-intro/slice-array.png" alt="Slice 内存结构图"><figcaption>图 1：Slice 头部与底层数组</figcaption></figure>
        <h2>Growing slices</h2>
        <p>${para}</p>
        <pre><code class="language-go">s := make([]int, 5)\ns = append(s, 1)</code></pre>
      </article></body></html>`,
    });

    // 1. /collection/new preview -> select 技术 + AI -> add personalNote -> save
    const client1 = openAt('/collection/new', false);
    fireEvent.change(await screen.findByLabelText('原始链接'), {
      target: { value: '推荐长文 https://go.dev/blog/slices-intro?utm_source=rss&fbclid=xyz' },
    });
    fireEvent.click(screen.getByRole('button', { name: '预览链接' }));
    expect(await screen.findByText(/https:\/\/go\.dev\/blog\/slices-intro/)).toBeInTheDocument();

    const techChip = screen.getByRole('button', { name: '技术' });
    if (techChip.getAttribute('aria-pressed') !== 'true') fireEvent.click(techChip);
    const aiChip = screen.getByRole('button', { name: 'AI' });
    if (aiChip.getAttribute('aria-pressed') !== 'true') fireEvent.click(aiChip);

    fireEvent.change(screen.getByLabelText('个人备注'), { target: { value: '结合系统课核对切片扩容策略' } });
    fireEvent.click(screen.getByRole('button', { name: '保存收藏' }));

    await screen.findByRole('button', { name: '刷新读取状态' });
    await backend.ctx.jobs.drain();
    fireEvent.click(screen.getByRole('button', { name: '刷新读取状态' }));

    // 2. Verify author, headings, figure image + 查看原图, original entry, code copy
    expect(await screen.findByRole('heading', { name: 'Go Slices: usage and internals' })).toBeInTheDocument();
    expect(screen.getByText(/Andrew Gerrand/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看原文' })).toHaveAttribute('href', 'https://go.dev/blog/slices-intro?utm_source=rss&fbclid=xyz');
    expect(screen.getByText('图 1：Slice 头部与底层数组')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看原图' })).toHaveAttribute('href', 'https://go.dev/blog/slices-intro/slice-array.png');

    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: clipboardSpy }, configurable: true });
    fireEvent.click(screen.getByRole('button', { name: '复制代码' }));
    expect(await screen.findByText('已复制')).toBeInTheDocument();
    expect(clipboardSpy).toHaveBeenCalledWith('s := make([]int, 5)\ns = append(s, 1)');

    // 3. Client 1 jumps to heading "Growing slices" -> persists reading position
    fireEvent.click(screen.getByText('阅读设置与目录'));
    fireEvent.click(screen.getByRole('button', { name: 'Growing slices' }));
    const listRes = await backend.get('/v1/collections');
    const savedItem = listRes.body.items.find((i) => i.canonicalUrl === 'https://go.dev/blog/slices-intro');
    await waitFor(async () => {
      expect((await backend.get('/v1/collections/' + savedItem.id)).body.readingPosition?.blockIndex).toBe(3);
    });
    client1.unmount();

    // 4. Independent Client 2 opens the article and sees the saved reading position & device label
    const client2 = openAt('/collection/article/' + savedItem.id, false);
    expect(await screen.findByText(/阅读位置 50% · 桌面浏览器/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '回到已存段落' })).toBeInTheDocument();
    client2.unmount();

    // 5. Temporarily unreachable URL -> 读取失败 -> add note -> retry succeeds
    const failClient = openAt('/collection/new', false);
    fireEvent.change(await screen.findByLabelText('原始链接'), { target: { value: 'https://temp-down.example.org/article' } });
    fireEvent.click(screen.getByRole('button', { name: '保存收藏' }));
    await screen.findByRole('button', { name: '刷新读取状态' });
    await backend.ctx.jobs.drain();
    fireEvent.click(screen.getByRole('button', { name: '刷新读取状态' }));
    expect(await screen.findByRole('heading', { name: '读取失败' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: '编辑收藏' }));
    fireEvent.change(await screen.findByLabelText('个人备注'), { target: { value: '断网期间先记下备注' } });
    fireEvent.click(screen.getByRole('button', { name: '保存收藏' }));
    const retryBtn = await screen.findByRole('button', { name: '重新读取正文' });
    expect(screen.getByText('断网期间先记下备注')).toBeInTheDocument();

    backend.fetcher.set('https://temp-down.example.org/article', {
      html: `<html><head><title>恢复后的技术长文</title></head><body><article><h2>恢复章节</h2><p>${para}</p></article></body></html>`,
    });
    fireEvent.click(retryBtn);
    const refreshAfterRetry = await screen.findByRole('button', { name: '刷新读取状态' });
    await backend.ctx.jobs.drain();
    fireEvent.click(refreshAfterRetry);
    expect(await screen.findByRole('heading', { name: '恢复后的技术长文' })).toBeInTheDocument();
    expect(screen.getByText('断网期间先记下备注')).toBeInTheDocument();
    failClient.unmount();
  });

  it('系统分享预填保留文章路径中的括号并去掉包裹链接的右括号', async () => {
    const url = 'https://en.wikipedia.org/wiki/Python_(programming_language)';
    const shared = '推荐阅读 (' + url + ')。';
    openAt('/collection/new?text=' + encodeURIComponent(shared), false);
    expect(await screen.findByLabelText('原始链接')).toHaveValue(url);
    expect(await screen.findByText('en.wikipedia.org · ' + url)).toBeInTheDocument();
  });

  it('快捷指令从片段预填，清除片段后保留普通查询参数，取消无新增', async () => {
    const url = 'https://example.org/guide?part=2&lang=zh#chapter';
    const entry = '/collection/new?topic=guide#share=' + encodeURIComponent(url);
    window.history.replaceState(null, '', entry);
    openAt(entry, false);
    expect(await screen.findByLabelText('原始链接')).toHaveValue(url);
    expect(await screen.findByText(/example\.org · https:\/\/example\.org\/guide/)).toBeInTheDocument();
    expect(window.location.search).toBe('?topic=guide');
    expect(window.location.hash).toBe('');
    fireEvent.click(screen.getByRole('link', { name: '取消' }));
    expect(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY)).toBeNull();
    expect(writes.filter(w => w.path === '/v1/collections')).toHaveLength(0);
  });

  it('打开无效分享片段时清除旧草稿，登录后的空表单提示重新提供链接', async () => {
    sessionStorage.setItem(PENDING_SHARE_STORAGE_KEY, JSON.stringify({ url: 'https://example.org/old', title: '' }));
    window.history.replaceState(null, '', '/collection/new#share=javascript%3Aalert(1)');
    expect(stashWindowShareParams()).toBeNull();
    expect(window.location.hash).toBe('');
    expect(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY)).toBeNull();
    openAt('/collection/new', false);
    expect(await screen.findByRole('alert')).toHaveTextContent('分享内容未包含可收藏的 HTTP(S) 链接');
    expect(writes.filter(w => w.path === '/v1/collections/preview')).toHaveLength(0);
  });

  it('iPhone 系统分享 ①：Safari 纯网页 URL 自动预览、history.replaceState 清理地址栏参数，保留分类与手动保存', async () => {
    const shareUrl = 'https://go.dev/blog/slices-intro?utm_source=safari_share&fbclid=abc';
    window.history.replaceState(null, '', '/collection/new?share=' + encodeURIComponent(shareUrl));
    const replaceSpy = vi.spyOn(window.history, 'replaceState');

    const page = openAt('/collection/new?share=' + encodeURIComponent(shareUrl), false);

    // Immediately scrubbed from browser URL via history.replaceState
    expect(replaceSpy).toHaveBeenCalledWith(window.history.state, '', '/collection/new');
    expect(window.location.pathname).toBe('/collection/new');
    expect(window.location.search).toBe('');

    // Auto-filled & auto-previewed, but NOT auto-saved
    const urlInput = await screen.findByLabelText('原始链接');
    expect(urlInput).toHaveValue(shareUrl);
    expect(await screen.findByText(/go\.dev · https:\/\/go\.dev\/blog\/slices-intro/)).toBeInTheDocument();
    expect(writes.filter(w => w.path === '/v1/collections/preview')).toHaveLength(1);
    expect(writes.filter(w => w.path === '/v1/collections')).toHaveLength(0);

    // Owner selects category, adds note, and manually clicks 保存收藏
    const aiChip = screen.getByRole('button', { name: 'AI' });
    if (aiChip.getAttribute('aria-pressed') !== 'true') fireEvent.click(aiChip);
    fireEvent.change(screen.getByLabelText('个人备注'), { target: { value: 'Safari 系统分享保存' } });
    fireEvent.click(screen.getByRole('button', { name: '保存收藏' }));

    await screen.findByRole('button', { name: '刷新读取状态' });
    expect(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY)).toBeNull();
    expect(writes.filter(w => w.path === '/v1/collections')).toHaveLength(1);
    page.unmount();
  });

  it('iPhone 系统分享 ②：带标题/前后缀 App 分享文字与 Web Share Target 参数安全提取，并拒绝非 HTTP(S) 不可信输入', async () => {
    // 1. App share text with Chinese prefix & glued suffix (no space)
    const appText = '【Go 切片内存结构】https://go.dev/blog/slices-intro?utm_source=ios_app&spm=1001复制这段话打开App';
    const appPage = openAt('/collection/new?share=' + encodeURIComponent(appText), false);
    expect(window.location.search).toBe('');
    expect(await screen.findByLabelText('原始链接')).toHaveValue('https://go.dev/blog/slices-intro?utm_source=ios_app&spm=1001');
    expect(await screen.findByText(/go\.dev · https:\/\/go\.dev\/blog\/slices-intro/)).toBeInTheDocument();
    appPage.unmount();
    sessionStorage.clear();

    // 2. Web Share Target format (?title=...&text=...)
    const wstPath = '/collection/new?title=' + encodeURIComponent('系统分享标题')
      + '&text=' + encodeURIComponent('推荐阅读 https://example.org/notes?fbclid=xyz —— 来自 App');
    const wstPage = openAt(wstPath, false);
    expect(window.location.search).toBe('');
    expect(await screen.findByLabelText('原始链接')).toHaveValue('https://example.org/notes?fbclid=xyz');
    expect(screen.getByLabelText('标题')).toHaveValue('系统分享标题');
    expect(await screen.findByText(/example\.org · https:\/\/example\.org\/notes/)).toBeInTheDocument();
    wstPage.unmount();
    sessionStorage.clear();

    // 3. Reject dangerous non-HTTP(S) schemes and plain text without URL
    const writesBefore = writes.length;
    for (const bad of [
      '?share=' + encodeURIComponent('javascript:alert(1)'),
      '?url=' + encodeURIComponent('data:text/html,<script>alert(1)</script>'),
      '?share=' + encodeURIComponent('file:///etc/passwd'),
      '?share=' + encodeURIComponent('这是一段不含链接的纯文本'),
    ]) {
      window.history.replaceState(null, '', '/collection/new' + bad);
      const badPage = openAt('/collection/new' + bad, false);
      expect(window.location.search).toBe('');
      expect(await screen.findByLabelText('原始链接')).toHaveValue('');
      expect(screen.getByRole('alert')).toHaveTextContent('分享内容未包含可收藏的 HTTP(S) 链接');
      expect(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY)).toBeNull();
      badPage.unmount();
    }
    expect(writes).toHaveLength(writesBefore);
  });

  it('iPhone 系统分享 ③④：用户清空/取消彻底清理暂存，重复分享自动定位既有条目并保护原备注', async () => {
    // 1. Clearing the URL input removes preview and sessionStorage draft
    const clearPage = openAt('/collection/new?share=' + encodeURIComponent('https://example.org/clear-me'), false);
    const urlInput = await screen.findByLabelText('原始链接');
    expect(await screen.findByText(/example\.org · https:\/\/example\.org\/clear-me/)).toBeInTheDocument();
    expect(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY)).not.toBeNull();
    fireEvent.change(urlInput, { target: { value: '' } });
    expect(screen.queryByText(/example\.org · https:\/\/example\.org\/clear-me/)).toBeNull();
    expect(screen.getByRole('button', { name: '保存收藏' })).toBeDisabled();
    expect(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY)).toBeNull();
    clearPage.unmount();

    // 2. Clicking 取消 returns to /collection without saving and clears sessionStorage
    const writesBeforeCancel = writes.length;
    const cancelPage = openAt('/collection/new?share=' + encodeURIComponent('https://example.org/cancel-me'), false);
    expect(await screen.findByText(/example\.org · https:\/\/example\.org\/cancel-me/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: '取消' }));
    expect(await screen.findByRole('heading', { name: '收藏库' })).toBeInTheDocument();
    expect(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY)).toBeNull();
    expect(writes.slice(writesBeforeCancel).some(w => w.path === '/v1/collections')).toBe(false);
    cancelPage.unmount();

    // Re-opening /collection/new starts clean
    const freshPage = openAt('/collection/new', false);
    expect(await screen.findByLabelText('原始链接')).toHaveValue('');
    freshPage.unmount();

    // 3. Duplicate share locates existing item col_bpe, disables save, preserves original note
    const origNote = (await backend.get('/v1/collections/col_bpe')).body.personalNote;
    const dupPage = openAt('/collection/new?share=' + encodeURIComponent('【从零实现 BPE】 https://example.org/bpe?utm_source=ios_share 复制打开App'), false);
    const existingLink = await screen.findByRole('link', { name: '从零实现 BPE' });
    expect(existingLink).toHaveAttribute('href', '/collection/article/col_bpe');
    expect(screen.getByRole('button', { name: '保存收藏' })).toBeDisabled();
    expect((await backend.get('/v1/collections/col_bpe')).body.personalNote).toBe(origNote);
    fireEvent.click(existingLink);
    expect(await screen.findByRole('heading', { name: '从零实现 BPE' })).toBeInTheDocument();
    expect(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY)).toBeNull();
    dupPage.unmount();
  });

  it('iPhone 系统分享 ⑤：未登录/会话失效先暂存 sessionStorage 并清理地址栏，登录后回到 /collection/new 自动恢复预览；manifest 声明 share_target', async () => {
    // Verify manifest.webmanifest PWA Web Share Target declaration
    const manifestJson = JSON.parse(readFileSync(resolve('public/manifest.webmanifest'), 'utf8'));
    expect(manifestJson.share_target).toMatchObject({
      action: '/collection/new',
      method: 'GET',
      params: { title: 'title', text: 'text', url: 'url' },
    });

    let authenticated = false;
    const authWrites = [];
    vi.stubGlobal('fetch', async (path, init = {}) => {
      if (path === '/v1/auth/session') {
        if (!authenticated) return Response.json({ error: { code: 'UNAUTHENTICATED', message: '请登录' } }, { status: 401 });
        return Response.json({ owner: { id: 'test-owner' } });
      }
      if (path === '/v1/auth/login') {
        authenticated = true;
        return Response.json({ ok: true });
      }
      if (!authenticated) {
        return Response.json({ error: { code: 'UNAUTHENTICATED', message: '会话已失效' } }, { status: 401 });
      }
      const method = init.method || 'GET';
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      if (method !== 'GET') authWrites.push({ path, method });
      const res = await backend.app.inject({ method, url: path, headers, payload: init.body });
      return new Response(res.payload, { status: res.statusCode });
    });

    // 1. The shortcut fragment is stashed and scrubbed before login.
    const sharedText = '【未登录分享】 https://go.dev/blog/slices-intro?utm_source=ios_expired 复制打开';
    window.history.replaceState(null, '', '/collection/new#share=' + encodeURIComponent(sharedText));
    const stashed = stashWindowShareParams();
    expect(stashed).toEqual({ url: 'https://go.dev/blog/slices-intro?utm_source=ios_expired', title: '' });
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('');
    expect(JSON.parse(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY))).toEqual(stashed);

    const view = render(
      <MemoryRouter initialEntries={['/collection/new']}>
        <SessionGate>
          <main><Routes>
            <Route path="/collection/new" element={<LiveCapturePage />} />
            <Route path="/collection/:format/:itemId" element={<LiveCollectionDetailPage />} />
          </Routes></main>
        </SessionGate>
      </MemoryRouter>,
    );

    // Login screen appears, no preview called while unauthenticated
    fireEvent.change(await screen.findByLabelText('账户密码'), { target: { value: 'owner-secret' } });
    expect(authWrites).toHaveLength(0);

    // 2. Complete login -> returns to /collection/new (no query params) and auto-recovers preview from sessionStorage
    fireEvent.click(screen.getByRole('button', { name: '登录' }));
    expect(await screen.findByLabelText('原始链接')).toHaveValue('https://go.dev/blog/slices-intro?utm_source=ios_expired');
    expect(await screen.findByText(/go\.dev · https:\/\/go\.dev\/blog\/slices-intro/)).toBeInTheDocument();
    expect(authWrites.filter(w => w.path === '/v1/collections/preview')).toHaveLength(1);
    view.unmount();

    // 3. Mid-session expiry: opening /collection/new?share=... gets 401 on categories -> re-login recovers preview
    sessionStorage.clear();
    authenticated = false;
    const secondShare = 'https://example.org/reauth-article?utm_source=ios';
    const expiredPage = openAt('/collection/new?share=' + encodeURIComponent(secondShare), false);
    await screen.findByRole('alert');
    expect(window.location.search).toBe('');
    expect(JSON.parse(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY))).toEqual({ url: secondShare, title: '' });
    expiredPage.unmount();

    // After re-login, opening clean /collection/new restores and auto-previews from sessionStorage
    authenticated = true;
    const recoveredPage = openAt('/collection/new', false);
    expect(await screen.findByLabelText('原始链接')).toHaveValue(secondShare);
    expect(await screen.findByText(/example\.org · https:\/\/example\.org\/reauth-article/)).toBeInTheDocument();
    recoveredPage.unmount();
  });

  it('列表展示条目简介、右侧预览可快捷调整主题，并支持一键整理未分类', async () => {
    const page = openAt('/collection');
    // Left list shows displayDescription (from summary/description)
    expect((await screen.findAllByText(/一步步实现字节对编码/)).length).toBeGreaterThanOrEqual(1);
    // Click 「整理未分类」 button
    const organizeBtn = await screen.findByRole('button', { name: '整理未分类' });
    fireEvent.click(organizeBtn);
    await waitFor(() => expect(writes.some(w => w.path === '/v1/collections/auto-organize' && w.method === 'POST')).toBe(true));

    // Quick category toggle in right preview pane sends PATCH with If-Match
    const previewGroup = await screen.findByRole('group', { name: '快捷分类' });
    const designChip = previewGroup.querySelector('button[aria-pressed="false"]');
    expect(designChip).toBeTruthy();
    const targetTopic = designChip.textContent;
    fireEvent.click(designChip);
    await waitFor(() => expect(writes.some(w => w.method === 'PATCH' && w.path.startsWith('/v1/collections/'))).toBe(true));
    const patchCall = writes.find(w => w.method === 'PATCH' && w.path.startsWith('/v1/collections/'));
    expect(patchCall.headers['if-match']).toMatch(/^"\d+"$/);
    await waitFor(() => {
      const updated = screen.getByRole('group', { name: '快捷分类' }).querySelectorAll('button[aria-pressed="true"]');
      expect(Array.from(updated).map(b => b.textContent)).toContain(targetTopic);
    });
    page.unmount();
  });

  it('非视频条目在添加/编辑表单也开放「一句话描述」并同步回列表展示', async () => {
    const page = openAt('/collection/col_bpe/edit');
    const descInput = await screen.findByLabelText('一句话描述');
    fireEvent.change(descInput, { target: { value: '手写的一句话核心要点' } });
    fireEvent.click(screen.getByRole('button', { name: '保存收藏' }));
    await waitFor(() => expect(writes.some(w => w.method === 'PATCH' && w.path === '/v1/collections/col_bpe')).toBe(true));
    expect((await backend.get('/v1/collections/col_bpe')).body.displayDescription).toBe('手写的一句话核心要点');
    page.unmount();
  });
});

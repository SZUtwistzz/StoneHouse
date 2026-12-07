// Exercise the shipped browser entry point with independent sessions and real SSE frames.
// HTTP is transported in-process so this check also runs where TCP listeners are unavailable.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { SourceTextModule } from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import { createLocalWorkbench } from './local-workbench.ts';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.ts';

const requireFrontend = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { JSDOM, VirtualConsole } = requireFrontend('jsdom');
const dist = new URL('../../frontend/dist/', import.meta.url);
const index = await readFile(new URL('index.html', dist), 'utf8');
const entry = index.match(/<script\b[^>]*src="\/(assets\/[^"]+\.js)"/)?.[1];
assert.ok(entry, 'Build the frontend before running its integration check');
const bundle = await readFile(new URL(entry, dist), 'utf8');
const directory = await mkdtemp(join(tmpdir(), 'stone-house-integration-'));
const database = join(directory, 'workbench.db');
let service = await createLocalWorkbench(database);
let preview = await createLocalWorkbench(database);
const clients = [];

async function until(test, label) {
  const end = Date.now() + 6000;
  do {
    const value = await test();
    if (value) return value;
    await delay(15);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for ' + label);
}

async function client(width, server) {
  const errors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', error => errors.push(error.message));
  console.on('error', (...args) => errors.push(args.map(String).join(' ')));
  const dom = new JSDOM(index, {
    url: 'http://stone.test/today', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console,
  });
  const w = dom.window;
  const doc = w.document;
  // The browser stream reader uses the Encoding API. jsdom's VM global lacks it.
  w.TextDecoder = TextDecoder;
  const streams = new Set();
  const reads = [];
  let cookie = '';
  w.matchMedia = query => ({
    matches: query.includes('max-width') && width < 900, addEventListener() {}, removeEventListener() {},
  });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  const appendHead = doc.head.appendChild.bind(doc.head);
  doc.head.appendChild = node => {
    const out = appendHead(node);
    if (node?.tagName === 'LINK' && node.rel === 'stylesheet' && typeof node.href === 'string' && new URL(node.href, w.location.href).pathname.startsWith('/assets/')) {
      queueMicrotask(() => node.dispatchEvent(new w.Event('load')));
    }
    return out;
  };
  w.fetch = async (input, init = {}) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? input);
    const resolved = new URL(raw, w.location.href);
    const sameOrigin = resolved.origin === w.location.origin;
    const path = resolved.pathname + resolved.search;
    if (sameOrigin && resolved.pathname.startsWith('/assets/')) {
      const asset = await readFile(new URL(resolved.pathname.slice(1), dist));
      const type = resolved.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
      return new Response(asset, { status: 200, headers: { 'content-type': type } });
    }
    assert.ok(sameOrigin && path.startsWith('/v1/'), 'Only local APIs may be requested: ' + raw);
    const headers = Object.fromEntries(new Headers(init.headers));
    if (cookie) headers.cookie = cookie;
    const reply = await server.app.inject({ method: init.method ?? 'GET', url: path, headers, payload: init.body });
    if ((!init.method || init.method === 'GET') && reply.statusCode === 200) reads.push(resolved.pathname);
    const setCookie = reply.headers['set-cookie'];
    if (setCookie) cookie = [setCookie].flat()[0].split(';')[0];
    return new Response(reply.statusCode === 204 ? null : reply.payload, { status: reply.statusCode, headers: reply.headers });
  };
  w.EventSource = class extends w.EventTarget {
    readyState = 0;
    constructor(url) {
      super();
      streams.add(this);
      this.consume(url).catch(error => { if (this.readyState !== 2) errors.push(String(error)); });
    }
    async consume(url) {
      assert.equal(url, '/v1/stream');
      const reply = await server.app.inject({ method: 'GET', url, headers: { cookie }, payloadAsStream: true });
      assert.equal(reply.statusCode, 200);
      this.response = reply;
      if (this.readyState === 2) { reply.raw.res.end(); return; }
      this.readyState = 1;
      this.dispatchEvent(new w.Event('open'));
      let pending = '';
      for await (const chunk of reply.stream()) {
        const frames = (pending + chunk.toString()).split('\n\n');
        pending = frames.pop();
        for (const frame of frames) {
          const name = /^event: (.+)$/m.exec(frame)?.[1];
          if (name) this.dispatchEvent(new w.Event(name));
        }
      }
    }
    close() { this.readyState = 2; this.response?.raw.res.end(); streams.delete(this); }
  };
  const page = {
    errors, reads, doc, request: w.fetch, cookie: () => cookie,
    ready: () => [...streams].some(stream => stream.readyState === 1),
    button: name => [...doc.querySelectorAll('button')].find(el => el.textContent.includes(name)),
    go(path) { w.history.pushState({}, '', path); w.dispatchEvent(new w.PopStateEvent('popstate')); },
    close() { for (const stream of streams) stream.close(); w.close(); },
  };
  clients.push(page);
  const vmContext = dom.getInternalVMContext();
  const vmModules = new Map();
  async function loadChunkModule(specifier, parentIdentifier) {
    const resolved = new URL(specifier, parentIdentifier);
    if (resolved.origin !== w.location.origin || !resolved.pathname.startsWith('/assets/')) {
      throw new Error('Unexpected external module in the browser bundle: ' + specifier);
    }
    const id = resolved.href;
    let mod = vmModules.get(id);
    if (!mod) {
      const code = id === new URL('/' + entry, w.location.href).href
        ? bundle
        : await readFile(new URL(resolved.pathname.slice(1), dist), 'utf8');
      mod = new SourceTextModule(code, {
        context: vmContext,
        identifier: id,
        initializeImportMeta(meta, module) { meta.url = module.identifier; },
        importModuleDynamically: async (spec, referrer) => {
          const dynamicMod = await loadChunkModule(spec, referrer.identifier);
          if (dynamicMod.status === 'unlinked') await dynamicMod.link((s, r) => loadChunkModule(s, r.identifier));
          if (dynamicMod.status === 'linked') await dynamicMod.evaluate();
          return dynamicMod;
        },
      });
      vmModules.set(id, mod);
    }
    return mod;
  }
  const entryModule = await loadChunkModule('/' + entry, w.location.href);
  await entryModule.link((specifier, referrer) => loadChunkModule(specifier, referrer.identifier));
  await entryModule.evaluate();
  return page;
}

try {
  assert.equal(service.app.hasRoute({ method: 'POST', url: '/v1/dev/scenarios/:name/reset' }), false);
  const desktop = await client(1440, service);
  const mobile = await client(400, preview);
  await Promise.all(clients.map(async page => {
    (await until(() => page.button('进入模拟工作台'), 'login button')).click();
    await until(page.ready, 'authenticated event stream');
    await until(() => page.doc.querySelector('[data-schedule-index="0"]')?.textContent.includes('计算机网络'), 'normal timetable');
  }));
  assert.notEqual(desktop.cookie(), mobile.cookie());
  const session = async p => (await (await p.request('/v1/auth/session')).json()).owner.id;
  assert.equal(await session(desktop), await session(mobile));
  desktop.doc.querySelector('[data-schedule-index="1"] button').click();
  (await until(() => desktop.button('老师改期至 13:50'), 'teacher change action')).click();
  await until(() => mobile.doc.querySelector('[data-mobile-hero-id]')?.textContent.includes('13:50'), 'cross-client deadline');
  assert.match(mobile.doc.querySelector('[data-schedule-index="0"]').textContent, /数据库实验三/);
  assert.match(mobile.doc.querySelector('[data-schedule-index="1"]').textContent, /计算机网络/);
  (await until(() => desktop.button('恢复源截止 23:59'), 'restore deadline action')).click();
  await until(() => mobile.doc.querySelector('[data-mobile-hero-id]')?.textContent.includes('计算机网络'), 'restored deadline');
  // Check the shipped router selects the API-backed implementation for each main workspace.
  const routes = [
    ['/search?q=数据库', '全局搜索', '/v1/search'], ['/inbox', '收件箱', '/v1/inbox'],
    ['/housebot', 'HouseBot', '/v1/assistant/housebot'], ['/tasks', '待办', '/v1/tasks'], ['/messages', '消息', '/v1/conversations'],
    ['/email', '多账号邮箱', '/v1/mail'], ['/calendar/week?date=2026-11-19', '日程 · 11 月 16 日—22 日', '/v1/calendar'],
    ['/assignments', '畅课作业', '/v1/campus/assignments'], ['/campus/import', '导入课表', '/v1/campus/term'],
    ['/collection', '收藏库', '/v1/collections'], ['/collection/categories', '管理分类', '/v1/collections/categories'],
    ['/portfolio', '作品集', '/v1/portfolio'], ['/journal', '日记', '/v1/life/journal'],
    ['/footprints', '足迹', '/v1/life/footprints/day'], ['/health', '健康', '/v1/life/health'],
    ['/ledger', '账本', '/v1/ledger/transactions'], ['/finance', '财务概览', '/v1/ledger/summary'],
    ['/subscriptions', '订阅', '/v1/subscriptions'], ['/devices', '设备概览', '/v1/homelab/devices'],
    ['/apps', '应用', '/v1/homelab/apps'], ['/routes', '路由与代理', '/v1/homelab/network'],
    ['/tailscale', 'Tailscale · DERP', '/v1/homelab/tailnet'], ['/events', '事件与告警', '/v1/homelab/events'],
    ['/connections', '连接管理', '/v1/connections'], ['/messages/alerts', '消息', '/v1/homelab/events'],
  ];
  for (const [path, title, endpoint] of routes) {
    const offset = desktop.reads.length;
    desktop.go(path);
    await until(() => [...desktop.doc.querySelectorAll('main h1')].some(h => h.textContent === title)
      && desktop.reads.slice(offset).includes(endpoint), path + ' → ' + endpoint);
  }
  // Send through the shipped composer. Only the worker's model driver is synthetic in this check.
  desktop.go('/housebot');
  mobile.go('/housebot');
  const textarea = await until(() => desktop.doc.querySelector('[data-assistant-composer]'), 'HouseBot composer');
  const view = desktop.doc.defaultView;
  const setText = Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, 'value').set;
  setText.call(textarea, '委托你整理本周公开阅读材料');
  textarea.dispatchEvent(new view.Event('input', { bubbles: true }));
  (await until(() => desktop.doc.querySelector('button.ai-send:not(:disabled)'), 'enabled send button')).click();
  const board = async page => (await (await page.request('/v1/assistant/housebot')).json());
  const create = await until(() => desktop.doc.querySelector('.ai-home-chat .hb-confirm button.btn-primary, .ai-home-chat .ai-proposal button.btn-primary') || desktop.button('确认执行') || desktop.button('确认修改'), 'assignment preview');
  assert.equal((await board(mobile)).tasks.filter(t => t.title.includes('公开阅读材料')).length,0);
  create.click();
  await until(async () => (await board(mobile)).tasks.some(t => t.title.includes('公开阅读材料')), 'confirmed assignment');
  const original = (await board(mobile)).tasks.find(task => task.title.includes('公开阅读材料'));
  assert.ok(original, 'the phone sees the same assignment immediately');
  const worker = new PersonalAgentRuntime(service.ctx, {
    review: async (_owner, input) => ({ nextReviewAt: input.now + 3600000, actions: [] }),
    execute: async () => ({ kind: 'deliver', body: '本周公开阅读材料已整理。', citations: [], runIds: [] }),
  });
  await worker.tick();
  const delivered = await board(mobile);
  assert.deepEqual(delivered.deliveries.map(item => item.taskId), [original.taskId]);
  assert.equal(delivered.tasks.find(task => task.taskId === original.taskId)?.state, 'done');
  assert.equal(service.ctx.db.get('SELECT COUNT(*) AS n FROM personal_agent_outbox WHERE task_id=?', [original.taskId]).n, 1);
  const receive = await until(() => desktop.doc.querySelector('button[aria-label="查看 1 份成品"]'), 'desktop delivery');
  await until(() => mobile.doc.querySelector('button[aria-label="查看 1 份成品"]'), 'cross-client delivery');
  receive.click();
  await until(() => desktop.doc.querySelector('aside[aria-label="原待办"] .ai-markdown')?.textContent.includes('本周公开阅读材料已整理'), 'original task body beside conversation');
  await until(() => !mobile.doc.querySelector('button[aria-label="查看 1 份成品"]'), 'cross-client receipt');
  assert.equal((await board(mobile)).deliveries.length, 0);
  assert.equal((await board(mobile)).tasks.find(task => task.taskId === original.taskId)?.state, 'done');
  const reviewRequest = await mobile.request('/v1/assistant/tasks', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'integration-review-draft' },
    body: JSON.stringify({ title: '核对本期阅读清单', instruction: '请独立复核这份清单。' }),
  });
  assert.equal(reviewRequest.status, 201);
  const reviewTask = (await reviewRequest.json()).taskId;
  await worker.tick();
  await worker.tick();
  assert.equal((await board(mobile)).deliveries.length, 0);
  assert.equal(service.ctx.db.get('SELECT COUNT(*) AS n FROM personal_agent_outbox WHERE task_id=?', [reviewTask]).n, 1);
  const draftBubble = await until(
    () => [...mobile.doc.querySelectorAll('.ai-msg--assistant')].find(el => el.textContent.includes('草稿')),
    'inline draft decision bubble on phone layout',
  );
  assert.ok(!mobile.doc.body.textContent.includes('等你拍板'), 'decisions stay inline inside chat bubbles without top banner');
  (await until(() => [...draftBubble.querySelectorAll('button')].find(b => b.textContent === '查看委托'), 'inline open-task action on phone layout')).click();
  const candidate = await until(() => mobile.doc.querySelector('[aria-label="候选草稿"]'), 'draft with review findings');
  assert.ok(candidate.textContent.includes('待核对项'));
  (await until(() => [...candidate.querySelectorAll('button')].find(b => b.textContent === '确认按此稿保存'), 'explicit save')).click();
  await until(async () => (await board(desktop)).tasks.find(t => t.taskId === reviewTask)?.state === 'done', 'saved draft on desktop');
  assert.equal(service.ctx.db.get('SELECT COUNT(*) AS n FROM personal_agent_revisions WHERE task_id=?', [reviewTask]).n, 1);
  desktop.go('/settings');
  (await until(() => desktop.doc.querySelector('nav[aria-label="设置分区"] a[href="/settings#appearance"]'), 'appearance section link')).click();
  const dark = await until(() => [...desktop.doc.querySelectorAll('[role="group"][aria-label="主题"] button')]
    .find(button => button.textContent.trim() === '深色'), 'dark theme control');
  dark.click();
  await until(() => mobile.doc.documentElement.dataset.theme === 'dark', 'cross-client preference');
  (await until(() => desktop.doc.querySelector('nav[aria-label="设置分区"] a[href="/settings#account"]'), 'account section link')).click();
  (await until(() => desktop.button('退出登录'), 'account settings')).click();
  await until(() => desktop.button('进入模拟工作台'), 'logged out first client');
  assert.equal((await mobile.request('/v1/auth/session')).status, 200);
  for (const p of clients) assert.deepEqual(p.errors, []);
  const cookie = mobile.cookie();
  clients.splice(0).forEach(page => page.close());
  await preview.close();
  preview = null;
  await service.close();
  service = await createLocalWorkbench(database);
  const restartSettings = await service.app.inject({ method: 'GET', url: '/v1/settings', headers: { cookie } });
  assert.equal(restartSettings.statusCode, 200);
  assert.equal(restartSettings.json().appearance, 'dark');
  process.stdout.write('PASS · 生产前端入口、独立会话、SSE 改期与偏好同步、HouseBot 自动交付、Outbox、跨端接过成品与待核对草稿确认、退出登录、SQLite 重启保留数据\n');
} finally {
  clients.forEach(c => c.close());
  await preview?.close();
  await service.close();
  await rm(directory, { recursive: true, force: true });
}

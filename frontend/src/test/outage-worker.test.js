import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

function loadWorker() {
  const events = new Map();
  const showNotification = vi.fn(async () => {});
  const openWindow = vi.fn(async () => {});
  const matchAll = vi.fn(async () => []);
  const self = {
    addEventListener: (type, listener) => events.set(type, listener),
    location: { origin: 'https://stonehousedesk.cn' },
    clients: { openWindow, matchAll },
    registration: { showNotification },
  };
  runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, URL });
  async function fire(type, event) {
    const waitUntil = vi.fn();
    events.get(type)?.({ ...event, waitUntil });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await waitUntil.mock.calls[0][0];
  }
  return { fire, openWindow, matchAll, showNotification };
}

it.each([
  ['outage', 'Stone House 暂时无法访问'],
  ['recovery', 'Stone House 已恢复访问'],
  ['unknown', 'Stone House 状态有更新'],
])('shows a fixed notification for %s even without a working network', async (type, title) => {
  const worker = loadWorker();
  await worker.fire('push', { data: { json: () => ({ type, title: 'private title', url: 'https://malicious.example' }) } });
  expect(worker.showNotification).toHaveBeenCalledExactlyOnceWith(title);
});

it('never navigates to a notification payload URL and can focus the fixed same-origin page', async () => {
  const worker = loadWorker();
  const close = vi.fn();
  const other = vi.fn();
  const home = vi.fn();
  const notification = { close, data: { url: 'https://malicious.example' } };
  worker.matchAll.mockResolvedValueOnce([{ url: 'https://malicious.example/', focus: other }]);
  await worker.fire('notificationclick', { notification });
  expect(worker.openWindow).toHaveBeenCalledExactlyOnceWith('https://stonehousedesk.cn/');
  worker.matchAll.mockResolvedValueOnce([{ url: 'https://stonehousedesk.cn/', focus: home }]);
  await worker.fire('notificationclick', { notification });
  expect(home).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();
  expect(worker.openWindow).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledTimes(2);
});

it('still shows a generic notification for malformed and missing payloads', async () => {
  const worker = loadWorker();
  await worker.fire('push', { data: { json: () => { throw new SyntaxError('invalid JSON'); } } });
  await worker.fire('push', {});
  expect(worker.showNotification.mock.calls).toEqual([
    ['Stone House 状态有更新'], ['Stone House 状态有更新'],
  ]);
});

it('opens the fixed home page if the matching window closes before it receives focus', async () => {
  const worker = loadWorker();
  const focus = vi.fn().mockRejectedValue(new Error('window closed'));
  worker.matchAll.mockResolvedValueOnce([{ url: 'https://stonehousedesk.cn/', focus }]);
  await worker.fire('notificationclick', { notification: { close() {} } });
  expect(focus).toHaveBeenCalledOnce();
  expect(worker.openWindow).toHaveBeenCalledExactlyOnceWith('https://stonehousedesk.cn/');
});

it('shows one neutral morning notification and opens the authenticated HouseBot board on the same origin', async () => {
  const worker = loadWorker();
  const id = 'ac'.repeat(16);
  const message = '夜间的更新已整理好，打开 HouseBot 查看。';
  const data = { type:'assistant',target:'housebot',id,message,title:'合成私有标题',url:'https://elsewhere.invalid/' };
  await worker.fire('push', { data:{ json:() => data } });
  expect(worker.showNotification).toHaveBeenCalledExactlyOnceWith('Stone House 助手', {
    body:message,tag:'assistant-' + id,data:{type:'assistant',target:'housebot',id},
  });
  await worker.fire('push', { data:{ json:() => ({ ...data,message:'合成私有标题' }) } });
  expect(worker.showNotification.mock.calls[1][1].body).toBe('打开 HouseBot 查看更新。');
  await worker.fire('notificationclick',{notification:{close() {},data}});
  expect(worker.openWindow).toHaveBeenCalledExactlyOnceWith('https://stonehousedesk.cn/housebot?assistantDelivery=' + id);
  await worker.fire('notificationclick',{notification:{close() {},data:{...data,taskId:'arbitrary'}}});
  expect(worker.openWindow).toHaveBeenLastCalledWith('https://stonehousedesk.cn/');
});

it('collapses duplicate deliveries and opens only the original task on the workbench origin', async () => {
  const worker = loadWorker();
  const id = 'ab'.repeat(16);
  const payload = { type: 'assistant', id, taskId: 'tsk_example', message: '原待办的成果已修订。', url: 'https://elsewhere.invalid/' };
  await worker.fire('push', { data: { json: () => payload } });
  await worker.fire('push', { data: { json: () => ({ ...payload, message: 'private content' }) } });
  const [first, duplicate] = worker.showNotification.mock.calls;
  expect(first).toEqual(['Stone House 助手', {
    body: '原待办的成果已修订。', tag: 'assistant-' + id, data: { type: 'assistant', id, taskId: 'tsk_example' },
  }]);
  expect(duplicate[1]).toMatchObject({ tag: first[1].tag, body: '打开待办查看更新。' });
  const target = 'https://stonehousedesk.cn/tasks/tsk_example/edit?assistantDelivery=' + id;
  const other = vi.fn(), original = vi.fn();
  const notification = { close: vi.fn(), data: first[1].data };
  worker.matchAll.mockResolvedValueOnce([{ url: 'https://stonehousedesk.cn/tasks/tsk_other/edit', focus: other }]);
  await worker.fire('notificationclick', { notification });
  expect(worker.openWindow).toHaveBeenCalledExactlyOnceWith(target);
  worker.matchAll.mockResolvedValueOnce([{ url: target, focus: original }]);
  await worker.fire('notificationclick', { notification });
  expect(original).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();
  for (const taskId of ['..', 'one/../../v1', 'https://elsewhere.invalid/', '%2e%2e', 'bad?query']) {
    await worker.fire('notificationclick', { notification: { ...notification, data: { ...payload, taskId } } });
    expect(worker.openWindow).toHaveBeenLastCalledWith('https://stonehousedesk.cn/');
  }
});

function loadCachingWorker(network) {
  const events = new Map();
  const stores = new Map([['stonehouse-static-v0', new Map()], ['unrelated', new Map()]]);
  const store = name => stores.get(name) ?? stores.set(name, new Map()).get(name);
  const caches = {
    keys: async () => [...stores.keys()],
    delete: async name => stores.delete(name),
    open: async name => {
      const entries = store(name);
      return {
        match: async request => entries.get(request.url),
        put: async (request, response) => { entries.set(request.url, response); },
        keys: async () => [...entries.keys()].map(url => ({ url })),
        delete: async request => entries.delete(request.url),
      };
    },
  };
  const fetch = vi.fn(async request => network(request));
  const self = { addEventListener: (type, listener) => events.set(type, listener), location: { origin: 'https://stonehousedesk.cn' } };
  runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, URL, caches, fetch });
  async function request(url, init = {}) {
    const lifetimes = [];
    let reply;
    events.get('fetch')({
      request: { url: new URL(url, 'https://stonehousedesk.cn').href, method: init.method ?? 'GET', headers: new Map(Object.entries(init.headers ?? {})) },
      respondWith: promise => { reply = promise; },
      waitUntil: promise => { lifetimes.push(promise); },
    });
    const response = await reply;
    for (let i = 0; i < lifetimes.length; i++) await lifetimes[i];
    return response;
  }
  async function activate() {
    let done;
    events.get('activate')({ waitUntil: promise => { done = promise; } });
    await done;
  }
  return { request, activate, fetch, stores, cached: () => [...store('stonehouse-static-v1').keys()] };
}

const asset = (body, type = 'text/javascript') => ({
  status: 200, type: 'basic', body, headers: new Headers({ 'content-type': type }), clone() { return this; },
});

it('serves hashed build files from its cache and never stores workbench data, pages or writes', async () => {
  const worker = loadCachingWorker(request => asset('net:' + new URL(request.url).pathname));
  const script = '/assets/vendor-react-DJDFGlTg.js';
  expect((await worker.request(script)).body).toBe('net:' + script);
  expect((await worker.request(script)).body).toBe('net:' + script);
  expect(worker.fetch).toHaveBeenCalledOnce();

  for (const [url, init] of [
    ['/v1/auth/session'], ['/v1/today'], ['/'], ['/housebot'], ['/assets/index.html'],
    ['/assets/index-BtvR1ybu.js?v=1'], ['/assets/no-hash.js'], ['https://elsewhere.invalid/assets/index-BtvR1ybu.js'],
    [script, { method: 'POST' }], [script, { headers: { range: 'bytes=0-1' } }],
  ]) expect(await worker.request(url, init), url).toBeUndefined();
  expect(worker.cached()).toEqual(['https://stonehousedesk.cn' + script]);
});

it('does not keep an HTML fallback or a failed response under an asset name', async () => {
  const replies = [asset('<!doctype html>', 'text/html; charset=utf-8'), { ...asset(''), status: 404 }, asset('real')];
  const worker = loadCachingWorker(() => replies.shift());
  const font = '/assets/source-serif-4-latin-500-normal-CUHe9xxf.woff2';
  expect((await worker.request(font)).body).toBe('<!doctype html>');
  expect((await worker.request(font)).status).toBe(404);
  expect((await worker.request(font)).body).toBe('real');
  expect(worker.cached()).toEqual(['https://stonehousedesk.cn' + font]);
});

it('shows a cached icon at once while refreshing it, and drops caches from older worker versions', async () => {
  let version = 1;
  const worker = loadCachingWorker(() => asset('icon-v' + version, 'image/png'));
  const icon = '/icons/stone-house-192.png';
  expect((await worker.request(icon)).body).toBe('icon-v1');
  version = 2;
  expect((await worker.request(icon)).body).toBe('icon-v1');
  expect((await worker.request(icon)).body).toBe('icon-v2');
  await worker.activate();
  expect([...worker.stores.keys()].sort()).toEqual(['stonehouse-static-v1', 'unrelated']);
});

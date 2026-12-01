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

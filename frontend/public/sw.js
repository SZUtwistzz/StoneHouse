const home = new URL('/', self.location.origin).href;
const assistantNotices = new Set([
  '这项委托已暂停，请打开待办查看。',
  '助手已把成果放回你的待办。', '原待办的成果已修订。', '有一项长期委托建议，等你决定。',
  '待办里有一项操作等你确认。', '助手需要你补充这条待办的信息。', '助手发现了一件值得处理的事。',
  '夜间的更新已整理好，打开 HouseBot 查看。', '打开 HouseBot 查看更新。', '打开待办查看更新。',
]);

// Construct the only permitted deep link locally, never from an incoming href.
function assistantTarget(data) {
  if (data?.type !== 'assistant' || typeof data.id !== 'string' || !/^[a-f0-9]{32}$/.test(data.id)) return null;
  if (data.target === 'housebot' && data.taskId === undefined) return new URL('/housebot?assistantDelivery=' + data.id, home).href;
  if (data.target === undefined && typeof data.taskId === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(data.taskId))
    return new URL('/tasks/' + data.taskId + '/edit?assistantDelivery=' + data.id, home).href;
  return null;
}

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

// Only public build files are ever stored. Hashed /assets/ files never change under one name, so
// they are served from cache first; icons keep their names across releases, so a cached icon is
// shown while a fresh copy is fetched. /v1 responses, pages and non-GET requests never reach this
// cache: the fetch handler leaves them to the network.
const STATIC_CACHE = 'stonehouse-static-v1';
const MAX_STATIC_ENTRIES = 200;
const hashedAsset = /^\/assets\/[A-Za-z0-9_-][A-Za-z0-9._-]*-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;
const publicIcon = /^\/icons\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(png|svg)$/;

function staticKind(request) {
  if (request.method !== 'GET' || request.headers.has('range')) return null;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search) return null;
  if (hashedAsset.test(url.pathname)) return 'hashed';
  if (publicIcon.test(url.pathname)) return 'icon';
  return null;
}

function storable(response) {
  return response.status === 200 && response.type === 'basic'
    && !(response.headers.get('content-type') || '').startsWith('text/html');
}

async function trim(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_STATIC_ENTRIES)).map(key => cache.delete(key)));
}

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(names => Promise.all(names
    .filter(name => name.startsWith('stonehouse-static-') && name !== STATIC_CACHE)
    .map(name => caches.delete(name)))));
});

self.addEventListener('fetch', event => {
  const kind = staticKind(event.request);
  if (!kind) return;
  event.respondWith((async () => {
    const cache = await caches.open(STATIC_CACHE);
    const hit = await cache.match(event.request);
    if (hit && kind === 'hashed') return hit;
    const fresh = fetch(event.request).then(response => {
      if (storable(response)) event.waitUntil(cache.put(event.request, response.clone()).then(() => trim(cache)));
      return response;
    });
    if (!hit) return fresh;
    event.waitUntil(fresh.catch(() => {}));
    return hit;
  })());
});

self.addEventListener('push', event => {
  let data;
  try { data = event.data?.json(); } catch { /* An unreadable push still needs a visible notification. */ }
  if (assistantTarget(data)) {
    const board = data.target === 'housebot';
    event.waitUntil(self.registration.showNotification('Stone House 助手', {
      body: assistantNotices.has(data.message) ? data.message : board ? '打开 HouseBot 查看更新。' : '打开待办查看更新。',
      tag: 'assistant-' + data.id,
      data: { type: 'assistant', id: data.id, ...(board ? {target:'housebot'} : {taskId:data.taskId}) },
    }));
    return;
  }
  const title = data?.type === 'outage' ? 'Stone House 暂时无法访问'
    : data?.type === 'recovery' ? 'Stone House 已恢复访问' : 'Stone House 状态有更新';
  event.waitUntil(self.registration.showNotification(title));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = assistantTarget(event.notification.data) || home;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    let existing = windows.find(client => client.url === target);
    if (!existing && target !== home) {
      const original = new URL(target);
      const previous = windows.find(client => {
        const url = new URL(client.url);
        return url.origin === original.origin && url.pathname === original.pathname;
      });
      if (previous?.navigate) {
        try { existing = await previous.navigate(target); } catch { /* Open a new task window below. */ }
      }
    }
    if (existing) {
      try {
        await existing.focus();
        return;
      } catch {
        // The window may have closed since matchAll resolved.
      }
    }
    await self.clients.openWindow(target);
  })());
});

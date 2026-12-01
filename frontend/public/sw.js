const home = new URL('/', self.location.origin).href;
const assistantNotices = new Set([
  '这项委托已暂停，请打开待办查看。',
  '助手已把成果放回你的待办。', '原待办的成果已修订。', '有一项长期委托建议，等你决定。',
  '待办里有一项操作等你确认。', '助手需要你补充这条待办的信息。', '助手发现了一件值得处理的事。',
]);

// Construct the only permitted deep link locally, never from an incoming href.
function taskTarget(data) {
  return data?.type === 'assistant' && typeof data.taskId === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(data.taskId)
    && typeof data.id === 'string' && /^[a-f0-9]{32}$/.test(data.id)
    ? new URL('/tasks/' + data.taskId + '/edit?assistantDelivery=' + data.id, home).href : null;
}

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('push', event => {
  let data;
  try { data = event.data?.json(); } catch { /* An unreadable push still needs a visible notification. */ }
  if (taskTarget(data)) {
    event.waitUntil(self.registration.showNotification('Stone House 助手', {
      body: assistantNotices.has(data.message) ? data.message : '打开待办查看更新。',
      tag: 'assistant-' + data.id,
      data: { type: 'assistant', id: data.id, taskId: data.taskId },
    }));
    return;
  }
  const title = data?.type === 'outage' ? 'Stone House 暂时无法访问'
    : data?.type === 'recovery' ? 'Stone House 已恢复访问' : 'Stone House 状态有更新';
  event.waitUntil(self.registration.showNotification(title));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = taskTarget(event.notification.data) || home;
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

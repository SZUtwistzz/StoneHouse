const home = new URL('/', self.location.origin).href;

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('push', event => {
  let type;
  try {
    type = event.data?.json()?.type;
  } catch {
    // A visible notification is required even if a push has no parseable payload.
  }
  const title = type === 'outage' ? 'Stone House 暂时无法访问'
    : type === 'recovery' ? 'Stone House 已恢复访问' : 'Stone House 状态有更新';
  event.waitUntil(self.registration.showNotification(title));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => client.url === home);
    if (existing) {
      try {
        await existing.focus();
        return;
      } catch {
        // The window may have closed since matchAll resolved.
      }
    }
    await self.clients.openWindow(home);
  })());
});

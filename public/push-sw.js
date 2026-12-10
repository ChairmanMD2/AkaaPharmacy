/* Push alerts for when the app is closed. Loaded by the app's service worker (see vite.config.ts). */
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { title: 'AKAA PHARMACY', body: event.data ? event.data.text() : '' }; }
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // If the app is open on screen it already shows this alert itself, so do not show it twice.
    if (wins.some((w) => w.visibilityState === 'visible')) return;
    await self.registration.showNotification(d.title || 'AKAA PHARMACY', {
      body: d.body || '',
      tag: d.tag || undefined,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      data: { link: d.link || '/' },
      requireInteraction: d.severity === 'urgent',
      renotify: !!d.tag,
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || '/';
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if ('focus' in w) {
        await w.focus();
        try { if ('navigate' in w) await w.navigate(link); } catch (e) { /* keep the window we have */ }
        return;
      }
    }
    await self.clients.openWindow(link);
  })());
});

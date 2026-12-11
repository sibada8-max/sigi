/* Service worker de SIGI: recibe notificaciones push del servidor y abre la solicitud al tocarlas.
   No guarda datos en caché: la aplicación siempre trabaja con datos en línea. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { titulo: 'SIGI', cuerpo: e.data ? e.data.text() : '' }; }
  const critica = d.prioridad === 'CRITICA';
  e.waitUntil(self.registration.showNotification(d.titulo || 'SIGI', {
    body: d.cuerpo || '',
    icon: '/icono-192.png',
    badge: '/icono-192.png',
    tag: d.id || undefined,
    renotify: true,
    requireInteraction: !!d.requiere || critica,
    vibrate: critica ? [400, 150, 400, 150, 400] : [300, 150, 300],
    data: { url: d.url || '/app/notificaciones' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/app';
  e.waitUntil((async () => {
    const ventanas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const v of ventanas) {
      if ('focus' in v) { await v.focus(); if ('navigate' in v) await v.navigate(url); return; }
    }
    await self.clients.openWindow(url);
  })());
});

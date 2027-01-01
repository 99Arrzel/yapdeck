const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const COMPANION = /^\/alerts\/(?:[0-9a-f]{32}\/)?$/;

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    // A missing or malformed payload must still produce a visible notification.
  }
  const title = typeof payload?.title === 'string' && payload.title ? payload.title : 'YapDeck Alerts';
  const body = typeof payload?.body === 'string' && payload.body ? payload.body : 'Open YapDeck to check your sessions.';
  const id = typeof payload?.id === 'string' && UUID.test(payload.id) ? payload.id : '';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: '/alerts/icon.png',
    data: id,
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const id = event.notification.data;
  const target = new URL('/alerts/', self.location.origin);
  if (typeof id === 'string' && UUID.test(id)) target.hash = id;
  event.waitUntil(openCompanion(target));
});

async function openCompanion(target) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const exact = windows.find((client) => client.url === target.href);
  if (exact) return exact.focus();

  const companion = windows.find((client) => {
    const url = new URL(client.url);
    return url.origin === target.origin && COMPANION.test(url.pathname);
  });
  // Navigation can fail if the user closes or leaves the window after matchAll.
  const window = await companion?.navigate(target.href).catch(() => null);
  return window ? window.focus() : self.clients.openWindow(target.href);
}

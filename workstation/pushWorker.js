// Shared by the app's worker and any additional computer subscriptions.
const sessionId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const pairingTag = /^[0-9a-f]{64}$/;

self.addEventListener('push', event => {
  let payload;
  try { payload = event.data?.json(); } catch { /* A push must still display a notification. */ }
  const data = sessionId.test(payload?.id) && pairingTag.test(payload?.source)
    ? { id: payload.id, source: payload.source } : null;
  event.waitUntil(self.registration.showNotification(payload?.title || 'YapDeck', {
    body: payload?.body || 'Open YapDeck to check your sessions.', icon: '/icon-192.png', data,
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(openApp(event.notification.data));
});

async function openApp(data) {
  const legacy = new URL(self.registration.scope).pathname === '/alerts/';
  const target = new URL(legacy ? '/alerts/' : '/', self.location.origin);
  const hasSession = sessionId.test(data?.id) && pairingTag.test(data?.source);
  if (hasSession) target.hash = `session=${data.id}&source=${data.source}`;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const app = windows.find(client => {
    const url = new URL(client.url);
    return url.origin === target.origin && (url.pathname === '/' || url.pathname === '/alerts/');
  });
  if (app) {
    // Never navigate away from an unsent draft or an active recording.
    const focused = await app.focus().catch(() => null);
    if (focused) {
      if (hasSession) focused.postMessage({ type: 'yapdeck-session', id: data.id, source: data.source });
      return;
    }
  }
  await self.clients.openWindow(target.href);
}

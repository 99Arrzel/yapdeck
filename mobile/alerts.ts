import type { Pairing } from '../shared';
import { post, request } from './api';
import { sha256, type AlertLink } from './computers';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Push subscriptions are tied to a worker registration and its VAPID key.
// Separate scopes let a second workstation use its own key, not the PC's.
async function registration(device: Pairing) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Open YapDeck from your Home Screen on iOS 16.4 or later to enable notifications.');
  }
  const local = device.origin === location.origin;
  const scope = local ? '/' : `/push/${await sha256(device.origin)}/`;
  const worker = await navigator.serviceWorker.register(local ? '/sw.js' : '/push.js', { scope, updateViaCache: 'none' });
  if (worker.active?.state !== 'activated') {
    const pending = worker.installing ?? worker.waiting ?? worker.active;
    if (!pending) throw new Error('Web Push is unavailable. Reopen YapDeck to retry.');
    await new Promise<void>((resolve, reject) => {
      function update() {
        if (pending!.state !== 'activated' && pending!.state !== 'redundant') return;
        pending!.removeEventListener('statechange', update);
        if (pending!.state === 'activated') resolve();
        else reject(new Error('Could not start notifications. Reopen YapDeck to retry.'));
      }
      pending.addEventListener('statechange', update);
      update();
    });
  }
  return worker;
}

export async function prepareAlerts(device: Pairing) {
  const [worker, response] = await Promise.all([registration(device), request(device, '/push-key', {})]);
  const { publicKey } = await response.json() as { publicKey: string };
  const applicationServerKey = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const previous = await worker.pushManager.getSubscription();
  const id = previous && await sha256(previous.endpoint);
  return {
    id,
    async enable() {
      // iOS requires the permission prompt to originate directly from a user tap.
      const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (permission !== 'granted') throw new Error('Allow notifications for YapDeck in Settings, then try again.');
      const sub = previous ?? await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      // The bridge tests this subscription before replacing an existing working destination.
      await post(device, '/alerts', { push: sub.toJSON() });
      return 'Alerts are linked. Look for the test notification.';
    },
  };
}

export function listenForAlerts(open: (link: AlertLink) => void) {
  function read(id: unknown, source: unknown) {
    if (typeof id === 'string' && uuid.test(id) && typeof source === 'string' && /^[0-9a-f]{64}$/.test(source)) {
      open({ id, source });
    }
  }
  function follow() {
    const hash = location.hash.slice(1);
    const query = new URLSearchParams(hash);
    if (location.pathname.startsWith('/alerts/') && uuid.test(hash)) open({ id: hash, origin: location.origin });
    else read(query.get('session'), query.get('source'));
    if (hash || location.pathname.startsWith('/alerts/')) history.replaceState(null, '', '/');
  }
  function message(event: MessageEvent) {
    if (event.data?.type === 'yapdeck-session') read(event.data.id, event.data.source);
  }
  follow();
  window.addEventListener('hashchange', follow);
  navigator.serviceWorker?.addEventListener('message', message);
  return () => {
    window.removeEventListener('hashchange', follow);
    navigator.serviceWorker?.removeEventListener('message', message);
  };
}

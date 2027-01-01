import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateRequestDetails, generateVAPIDKeys, type PushSubscription, type VapidKeys } from 'web-push';
import { type Phone, type Target, setPush } from './auth';
import { stateDir } from './paths';

export type Alert = { title: string; body: string; id?: string; source?: string };
const keyFile = join(stateDir, 'push-keys.json');
let keys: VapidKeys | undefined;

function vapid() {
  if (!keys) {
    if (existsSync(keyFile)) keys = JSON.parse(readFileSync(keyFile, 'utf8')) as VapidKeys;
    else {
      const generated = generateVAPIDKeys();
      writeFileSync(keyFile, JSON.stringify(generated), { mode: 0o600, flag: 'wx' });
      keys = generated;
    }
  }
  return keys;
}

export function applicationServerKey() {
  return vapid().publicKey;
}

// The workstation must never make requests to an arbitrary URL supplied by a browser.
export function webTarget(value: unknown): PushSubscription | undefined {
  if (!value || typeof value !== 'object') return;
  const { endpoint, keys } = value as PushSubscription;
  if (typeof endpoint !== 'string' || endpoint.length > 2048 || !URL.canParse(endpoint)) return;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.pathname === '/') return;
  if (!url.hostname.endsWith('.push.apple.com') && url.hostname !== 'fcm.googleapis.com' &&
      url.hostname !== 'updates.push.services.mozilla.com') return;
  if (typeof keys?.p256dh !== 'string' || !/^[a-zA-Z0-9_-]{87}$/.test(keys.p256dh) ||
      typeof keys.auth !== 'string' || !/^[a-zA-Z0-9_-]{22}$/.test(keys.auth)) return;
  return { endpoint: url.href, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

export function webRequest(subscription: PushSubscription, alert: Alert) {
  return generateRequestDetails(subscription, JSON.stringify(alert), {
    TTL: 300, urgency: 'high',
    vapidDetails: { ...vapid(), subject: 'https://github.com/99Arrzel/yapdeck' },
  });
}

// A provider accepting a push isn't proof that iOS displayed it. Only retire a
// destination when the provider explicitly reports that it is no longer valid.
export async function deliver(target: Target, alert: Alert): Promise<'accepted' | 'expired'> {
  const options = { method: 'POST', signal: AbortSignal.timeout(8500), redirect: 'error' as const };
  if (typeof target !== 'string') {
    const request = webRequest(target, alert);
    const result = await fetch(request.endpoint, {
      ...options, headers: request.headers, body: request.body as Uint8Array<ArrayBuffer>,
    });
    await result.body?.cancel();
    if (result.status === 410 || result.status === 404) return 'expired';
    if (!result.ok) throw new Error(`Web Push refused the notification (${result.status}).`);
  } else {
    const result = await fetch('https://exp.host/--/api/v2/push/send', {
      ...options, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: target, sound: 'default', title: alert.title, body: alert.body, data: { id: alert.id, source: alert.source } }),
    });
    const { data } = await result.json() as { data?: { status: string; details?: { error?: string } } };
    if (data?.details?.error === 'DeviceNotRegistered') return 'expired';
    if (!result.ok || data?.status !== 'ok') throw new Error('Expo refused the notification.');
  }
  return 'accepted';
}

export async function testTarget(device: Phone, target: Target, register: boolean) {
  try {
    const result = await deliver(target, { title: 'YapDeck', body: 'Test alert · Your workstation can reach this device.' });
    if (result === 'expired') {
      if (!register) setPush(device);
      return Response.json({ error: 'This subscription expired. Enable alerts again from the bell in YapDeck.' }, { status: 410 });
    }
  } catch {
    return Response.json({ error: 'The push service did not accept the test. Check your connection and try again.' }, { status: 502 });
  }
  if (register && !setPush(device, target)) {
    return Response.json({ error: 'Pairing or alert settings changed. Reopen setup from YapDeck.' }, { status: 409 });
  }
  return Response.json({ ok: true });
}

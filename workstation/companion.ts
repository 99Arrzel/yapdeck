import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { phone, type Phone } from './auth';
import { applicationServerKey, testTarget, webTarget } from './push';

// The install URL can only enroll a push destination. The paired device's
// bearer token never leaves the app, even when iOS copies the Home Screen URL.
let invite: { code: string; digest: string; expires: number; registering: boolean } | undefined;
export function setupAlerts(device: Phone) {
  if (device.push) return Response.json({ error: 'Turn off existing alerts first.' }, { status: 409 });
  const code = randomBytes(16).toString('hex');
  invite = { code, digest: device.digest, expires: Date.now() + 15 * 60_000, registering: false };
  return Response.json({ path: `/alerts/${code}/` });
}

const assets: Record<string, string> = {
  '/alerts/app.js': 'app.js', '/alerts/sw.js': 'sw.js', '/alerts/style.css': 'style.css',
  '/alerts/icon.png': '../../assets/icon.png',
};

function asset(path: string) {
  const page = /^\/alerts\/(?:[a-f0-9]{32}\/)?(manifest\.webmanifest)?$/.exec(path);
  if (page?.[1]) {
    return Response.json({
      id: '/alerts/', name: 'YapDeck Alerts', short_name: 'YapDeck Alerts', display: 'standalone',
      start_url: './', scope: '/alerts/', background_color: '#101215', theme_color: '#101215',
      icons: [{ src: '/alerts/icon.png', sizes: '1024x1024', type: 'image/png' }],
    }, { headers: { 'Content-Type': 'application/manifest+json' } });
  }
  const file = page ? 'index.html' : assets[path];
  if (!file) return new Response(null, { status: 404 });
  return new Response(Bun.file(join(import.meta.dir, 'alerts', file)), { headers: {
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
  } });
}

function error(status: number, message: string) {
  return Response.json({ error: message }, { status });
}

export async function companion(request: Request, path: string) {
  if (request.method === 'GET') {
    if (path === '/alerts/key') return Response.json({ publicKey: applicationServerKey() });
    return asset(path);
  }
  if (request.method !== 'POST' || !['/alerts/subscribe', '/alerts/status', '/alerts/test'].includes(path)) {
    return error(404, 'Unknown notification request.');
  }
  const origin = request.headers.get('Origin');
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get('Host') ||
      !request.headers.get('Content-Type')?.startsWith('application/json')) return error(403, 'Open the original installation link.');
  const body = await request.text();
  if (body.length > 4096) return error(413, 'Invalid subscription.');
  const { code, subscription } = JSON.parse(body) ?? {};
  const target = webTarget(subscription);
  const device = phone();
  const active = device?.push;
  const enabled = !!(target && active && typeof active !== 'string' && active.endpoint === target.endpoint &&
    active.keys.auth === target.keys.auth && active.keys.p256dh === target.keys.p256dh);
  if (path === '/alerts/status') {
    const route = device?.alerts?.phone;
    return Response.json({ enabled, paused: enabled && !!route && (!route.enabled || !route.events.length) });
  }
  if (!target) return error(400, 'Use Safari on iPhone or a supported browser for push notifications.');
  if (path === '/alerts/test') {
    if (!device || !enabled) return error(403, 'Enable alerts again from the bell in YapDeck.');
    return testTarget(device, target, false);
  }
  const grant = invite;
  if (!device || active || !grant || grant.digest !== device.digest || grant.code !== code || grant.expires <= Date.now()) {
    return error(410, 'Installation link expired or already used. Tap the bell in YapDeck for a new link.');
  }
  if (grant.registering) return error(409, 'A test is already being sent.');
  grant.registering = true;
  try {
    const result = await testTarget(device, target, true);
    if (result.ok && invite === grant) invite = undefined;
    return result;
  } finally {
    grant.registering = false;
  }
}

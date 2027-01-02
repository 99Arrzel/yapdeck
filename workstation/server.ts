import { authorize, cookieKey, cookieName, credential, pushId, redeem, revoke, saveAlerts, setPush, sourceTag } from './auth';
import { activityAvailable, defaults, desktopAvailable, parsePreferences } from './alertRules';
import { webAsset } from './webApp';
import { applicationServerKey, testTarget, webTarget } from './push';
import { serveImage } from './images';
import { monitor, testNotification, watch } from './notifications';
import { createSession, sessionCommands, sessionOutput, sessionPhoto, sessionRequest, sessions } from './sessions';
import { dictationSocket } from './dictationSocket';
import { diagramAsset } from './diagrams';

// Additional workstations must opt in to the exact origin hosting the phone UI.
const otherApps = new Set((process.env.YAPDECK_WEB_ORIGINS ?? '').split(',').map(url => url.trim()).filter(url => {
  if (!url) return false;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.origin !== url) throw new Error('Use HTTPS origins without paths in YAPDECK_WEB_ORIGINS.');
  return true;
}));
const webPushScript = Bun.file(new URL('./pushWorker.js', import.meta.url));
const cookieOptions = 'Path=/; Secure; HttpOnly; SameSite=Strict';

function problem(status: number, error: string) {
  return Response.json({ error }, { status });
}

function snapshot(request: Request, value: object) {
  const json = JSON.stringify(value);
  const etag = `"${Bun.hash(json)}"`;
  if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304 });
  return new Response(json, { headers: { 'Content-Type': 'application/json', ETag: etag } });
}

async function handle(request: Request, local: boolean) {
  const { pathname, searchParams } = new URL(request.url);
  const post = request.method === 'POST';
  const bearer = request.headers.get('Authorization')?.match(/^Bearer ((?:web:)?[0-9a-f]{64})$/)?.[1];
  const token = bearer && credential(bearer, local ? cookieKey(request) : undefined);
  if (!token) return problem(401, 'Pair this device first.');
  if (pathname === '/pair' && post) {
    const key = redeem(token);
    if (!key) return problem(401, 'Pairing code invalid or expired. Generate a new code.');
    if (!local) return Response.json({ token: key });
    return Response.json({ token: `web:${sourceTag(authorize(key)!)}` }, {
      headers: { 'Set-Cookie': `${cookieName}=${key}; ${cookieOptions}; Max-Age=31536000` },
    });
  }
  const device = authorize(token);
  if (!device) return problem(401, 'Access revoked. Pair again.');
  if (pathname === '/state' && request.method === 'GET') {
    const state = await sessions(searchParams.get('session'));
    return snapshot(request, {
      ...state, push: !!device.push, pushId: pushId(device), alerts: device.alerts ?? defaults, desktopAvailable, activityAvailable,
    });
  }
  const image = pathname.match(/^\/sessions\/([0-9a-f-]{36})\/images\/([0-9a-f-]{36})$/);
  if (image && request.method === 'GET') return serveImage(image[1], image[2]);
  const photo = pathname.match(/^\/sessions\/([0-9a-f-]{36})\/photos\/([a-z0-9.-]+)$/);
  if (photo && request.method === 'GET') return sessionPhoto(photo[1], photo[2]);
  const commands = pathname.match(/^\/sessions\/([0-9a-f-]{36})\/commands$/);
  if (commands && request.method === 'GET') return sessionCommands(commands[1]);
  const output = pathname.match(/^\/sessions\/([0-9a-f-]{36})\/output$/);
  if (output && request.method === 'GET') {
    const screen = await sessionOutput(output[1]);
    return screen ? snapshot(request, screen) : problem(409, 'Waiting for the OMP terminal.');
  }
  if (pathname === '/push-key' && !post) return Response.json({ publicKey: applicationServerKey() });
  if (!post) return problem(404, 'Unknown request.');
  if (pathname === '/unpair') {
    revoke();
    return Response.json({ ok: true }, {
      headers: local ? { 'Set-Cookie': `${cookieName}=; ${cookieOptions}; Max-Age=0` } : undefined,
    });
  }
  if (pathname === '/notification-preferences' || pathname === '/test-notification') {
    const body = await request.text();
    if (body.length > 2048) return problem(413, 'Settings request too large.');
    const current = authorize(token);
    if (!current) return problem(401, 'Access revoked. Pair again.');
    const value = JSON.parse(body);
    if (pathname === '/test-notification') return testNotification(current, value?.channel);
    const alerts = parsePreferences(value);
    if (!alerts) return problem(400, 'Check your notification preferences.');
    if (!saveAlerts(current, alerts)) return problem(401, 'Pairing changed.');
    return Response.json(alerts);
  }
  if (pathname === '/alerts') {
    const body = await request.text();
    if (body.length > 4096) return problem(413, 'Invalid subscription.');
    const { push } = JSON.parse(body) ?? {};
    if (push === null) return setPush(device) ? Response.json({ ok: true }) : problem(409, 'Pairing changed.');
    const target = webTarget(push);
    if (!target) return problem(400, 'Invalid Web Push registration.');
    return testTarget(device, target, true);
  }
  if (pathname === '/sessions') {
    const body = await request.text();
    if (body.length > 2048) return problem(413, 'Session request too large.');
    if (!authorize(token)) return problem(401, 'Access revoked.');
    return createSession(body);
  }
  const match = pathname.match(/^\/sessions\/([0-9a-f-]{36})\/(ask|stop|close|command|key)$/);
  if (match) {
    const [, id, action] = match;
    const body = await request.text();
    if (action !== 'ask' && body.length > (action === 'command' ? 8192 : 2048)) return problem(413, 'Session request too large.');
    if (!authorize(token)) return problem(401, 'Access revoked.');
    const response = await sessionRequest(id, action, body);
    if (!response) return problem(503, 'Session unavailable. Check the conversation before retrying.');
    if (response.ok && action === 'ask') watch(id);
    return response;
  }
  return problem(404, 'Unknown request.');
}

Bun.serve({
  hostname: '127.0.0.1', port: 8787, idleTimeout: 100, maxRequestBodySize: 8 * 1024 * 1024,
  development: false,
  websocket: dictationSocket,
  async fetch(request, server) {
    const origin = request.headers.get('Origin');
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (path.startsWith('/diagrams/')) return diagramAsset(path);
      // Existing Home Screen alert subscriptions retain their worker URL and scope.
      if (path === '/push.js' || path === '/alerts/sw.js') {
        return new Response(webPushScript, { headers: {
          'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
        } });
      }
      const oldIcon = /^\/alerts\/(?:[a-f0-9]{32}\/)?$/.test(path);
      const asset = webAsset(oldIcon ? '/' : path);
      if (asset) return asset;
    }
    const host = request.headers.get('Host');
    const local = !origin || origin === `https://${host}` ||
      (origin === `http://${host}` && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host ?? ''));
    if (!local && !otherApps.has(origin!)) return problem(403, 'Origin not allowed.');
    if (path === '/dictation') {
      if (server.upgrade(request, { data: { cookie: local && origin ? cookieKey(request) : undefined } })) return;
      return problem(426, 'Use a WebSocket for dictation.');
    }
    let response: Response;
    try {
      response = request.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await handle(request, local);
    } catch (error) {
      response = error instanceof SyntaxError ? problem(400, 'Invalid request.') : problem(500, 'Workstation request failed.');
    }
    response.headers.set('Cache-Control', 'no-store');
    if (!local && origin) {
      response.headers.set('Access-Control-Allow-Origin', origin);
      response.headers.set('Vary', 'Origin');
      response.headers.set('Access-Control-Allow-Methods', 'GET, POST');
      response.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-None-Match');
      response.headers.set('Access-Control-Expose-Headers', 'ETag');
    }
    return response;
  },
});
console.log('YapDeck listening on 127.0.0.1:8787. Use bun run pair to authorize a phone.');
void monitor();

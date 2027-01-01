import { authorize, redeem, revoke, saveAlerts, setPush } from './auth';
import { activityAvailable, defaults, desktopAvailable, parsePreferences } from './alertRules';
import { companion, setupAlerts } from './companion';
import { testTarget } from './push';
import { terminalOutput } from './herdr';
import { serveImage } from './images';
import { monitor, testNotification, watch } from './notifications';
import { createSession, sessionCommands, sessionPhoto, sessionRequest, sessions } from './sessions';
import { dictationSocket } from './dictationSocket';
import { diagramAsset } from './diagrams';

const preview = 'http://localhost:8081';

function problem(status: number, error: string) {
  return Response.json({ error }, { status });
}

function snapshot(request: Request, value: object) {
  const json = JSON.stringify(value);
  const etag = `"${Bun.hash(json)}"`;
  if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304 });
  return new Response(json, { headers: { 'Content-Type': 'application/json', ETag: etag } });
}

async function handle(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const post = request.method === 'POST';
  const token = request.headers.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  if (!token) return problem(401, 'Pair this device first.');
  if (pathname === '/pair' && post) {
    const key = redeem(token);
    return key ? Response.json({ token: key }) : problem(401, 'Pairing code invalid or expired. Generate a new code.');
  }
  const device = authorize(token);
  if (!device) return problem(401, 'Access revoked. Pair again.');
  if (pathname === '/state' && request.method === 'GET') {
    const state = await sessions(searchParams.get('session'));
    return snapshot(request, {
      ...state, push: !!device.push, alerts: device.alerts ?? defaults, desktopAvailable, activityAvailable,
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
    const screen = await terminalOutput(output[1]);
    return screen ? snapshot(request, screen) : problem(409, 'Waiting for the Herdr terminal.');
  }
  if (!post) return problem(404, 'Unknown request.');
  if (pathname === '/unpair') {
    revoke();
    return Response.json({ ok: true });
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
  if (pathname === '/alerts/setup') return setupAlerts(device);
  if (pathname === '/alerts') {
    const body = await request.json() as { push?: unknown } | null;
    const push = body?.push;
    if (push !== null && (typeof push !== 'string' || !/^(Expo|Exponent)PushToken\[[\w-]+\]$/.test(push))) {
      return problem(400, 'Invalid push registration.');
    }
    if (typeof push === 'string') return testTarget(device, push, true);
    setPush(device);
    return Response.json({ ok: true });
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
    if (request.method === 'GET' && path.startsWith('/diagrams/')) return diagramAsset(path);
    if (path === '/dictation') {
      // React Native's WebSocket can send a matching http(s) origin or no origin.
      if (origin && origin !== preview && origin !== `https://${request.headers.get('host')}` &&
          origin !== `http://${request.headers.get('host')}`) return problem(403, 'Origin not allowed.');
      if (server.upgrade(request, { data: {} })) return;
      return problem(426, 'Use a WebSocket for dictation.');
    }
    const alertsPage = path.startsWith('/alerts/') && path !== '/alerts/setup';
    if (!alertsPage && origin && origin !== preview) return problem(403, 'Origin not allowed.');
    let response: Response;
    try {
      response = alertsPage ? await companion(request, path) :
        request.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await handle(request);
    } catch (error) {
      response = error instanceof SyntaxError ? problem(400, 'Invalid request.') : problem(500, 'Workstation request failed.');
    }
    response.headers.set('Cache-Control', 'no-store');
    if (!alertsPage && origin === preview) {
      response.headers.set('Access-Control-Allow-Origin', preview);
      response.headers.set('Access-Control-Allow-Methods', 'GET, POST');
      response.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-None-Match');
      response.headers.set('Access-Control-Expose-Headers', 'ETag');
    }
    return response;
  },
});
console.log('YapDeck listening on 127.0.0.1:8787. Use bun run pair to authorize a phone.');
void monitor();

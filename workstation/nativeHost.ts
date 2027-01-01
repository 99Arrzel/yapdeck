import { readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { TerminalOutput } from '../shared';
import { validCommandName } from './commandCatalog';
import { socketDir } from './paths';
import { TerminalView } from './screen';

const cols = 100;
const rows = 32;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const controls = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const arrows: Record<string, string> = { up: 'A', down: 'B', right: 'C', left: 'D' };
const keys: Record<string, string> = {
  tab: '\t', space: ' ', pageup: '\x1b[5~', pagedown: '\x1b[6~', enter: '\r', esc: '\x1b',
};
const stopSignals = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const;
const conflict = (error: string) => Response.json({ error }, { status: 409 });
const ok = () => Response.json({ ok: true });

function procInfo(pid: number) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The process name in parentheses can contain spaces and closing parentheses.
    const [state, parent, group, session, , foreground] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (state !== 'Z') return { parent: Number(parent), group: Number(group), session: Number(session), foreground: Number(foreground) };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'ENOENT' && code !== 'ESRCH') throw error;
  }
}

function signalGroup(pid: number, signal: 'SIGTERM' | 'SIGKILL') {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

async function run(cwd: string, profile: string) {
  const hostId = crypto.randomUUID();
  const path = join(socketDir, `${hostId}.pty`);
  const view = new TerminalView(cols, rows);
  const { terminal } = view;
  const ended = Promise.withResolvers<void>();
  const attachedIds = new Set<string>();
  let active: { id: string; pid: number } | undefined;
  let switching: PromiseWithResolvers<void> | undefined;
  let child: Bun.Subprocess | undefined;
  let pty: Bun.Terminal | undefined;
  let attachTimer: Timer | undefined;
  let closing = false;
  let state = 'idle';
  let turn = 0;
  let inTurn = false;
  let activity: string | undefined;
  let writes = 0;
  let screen: TerminalOutput | undefined;
  let paint: PromiseWithResolvers<void> | undefined;

  function stop() {
    closing = true;
    ended.resolve();
  }

  function painted() {
    writes--;
    screen = undefined;
  }

  function waitForPaint() {
    if (!writes || closing) return;
    if (!paint) {
      const fence = paint = Promise.withResolvers<void>();
      terminal.write('', () => {
        paint = undefined;
        fence.resolve();
      });
    }
    return paint.promise;
  }

  function reply(data: string) {
    if (!closing && pty && !pty.closed) pty.write(data);
  }

  async function handle(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (closing) return conflict('OMP terminal is closing.');
    if (pathname === '/attach' && request.method === 'POST') {
      const { id, pid } = await request.json().catch(() => null) ?? {};
      if (closing || !child || typeof id !== 'string' || id.length !== 36 || !uuid.test(id) || !Number.isSafeInteger(pid) || pid <= 0) {
        return conflict('Invalid terminal attachment.');
      }
      const owner = procInfo(pid);
      if (!owner || owner.session !== child.pid || (pid !== child.pid && owner.parent !== child.pid)) {
        return conflict('Attachment does not own this terminal.');
      }
      if (active?.id === id && active.pid === pid) return ok();
      if (attachedIds.has(id)) return conflict('This session is no longer attached.');
      const first = !active;
      active = { id, pid };
      attachedIds.add(id);
      switching?.resolve();
      if (first) {
        clearTimeout(attachTimer);
        process.stdout.write(JSON.stringify({ id }) + '\n');
      }
      return ok();
    }

    const [, id, action, extra] = pathname.split('/');
    if (extra !== undefined || !active || active.id !== id) return conflict('This session is no longer attached.');
    if (request.method === 'GET' && (action === 'output' || action === 'status')) {
      await waitForPaint();
      if (closing || active.id !== id) return conflict('This session is no longer attached.');
      if (action === 'status') return Response.json({ blocked: state === 'blocked', busy: state === 'working', turn });
      screen ??= view.readScreen();
      return Response.json(activity ? { ...screen, activity } : screen);
    }
    if (request.method !== 'POST' || (action !== 'command' && action !== 'key')) return conflict('Unknown terminal action.');
    const body = await request.json().catch(() => null);
    await waitForPaint();
    if (closing || active.id !== id || !pty || pty.closed) return conflict('This session is no longer attached.');
    const owner = procInfo(active.pid);
    if (!owner || owner.group !== owner.foreground) return conflict('OMP no longer has terminal input.');
    if (action === 'key') {
      const { key } = body ?? {};
      if (typeof key !== 'string') return conflict('Unknown terminal key.');
      const data = Object.hasOwn(arrows, key) ? `\x1b${terminal.modes.applicationCursorKeysMode ? 'O' : '['}${arrows[key]}`
        : Object.hasOwn(keys, key) ? keys[key] : undefined;
      if (!data) return conflict('Unknown terminal key.');
      if (state === 'working' || (switching && state !== 'blocked')) return conflict('Wait for OMP to be ready.');
      pty.write(data);
      return ok();
    }

    const { name, args } = body ?? {};
    if (typeof name !== 'string' || controls.test(name) || !validCommandName(name) ||
        typeof args !== 'string' || args.length > 2048 || controls.test(args) || args.trim() !== args) {
      return conflict('Invalid slash command or arguments.');
    }
    if (switching || state === 'blocked' || state === 'working') return conflict('Wait for OMP to be ready.');
    const text = `/${name}${args ? ` ${args}` : ''}`;
    const input = terminal.modes.bracketedPasteMode ? `\x1b[200~${text}\x1b[201~\r` : `${text}\r`;
    if (name !== 'new' && name !== 'restart') {
      pty.write(input);
      return ok();
    }

    // Install the waiter before writing; /new can reattach in the same process.
    switching = Promise.withResolvers<void>();
    const deadline = setTimeout(switching.resolve, 8000);
    try {
      pty.write(input);
      await switching.promise;
      if (!closing && active.id !== id) return Response.json({ ok: true, nextId: active.id });
      return conflict('OMP did not confirm the session switch. Check the live session list.');
    } finally {
      clearTimeout(deadline);
      switching = undefined;
    }
  }

  let server: Bun.Server<undefined> | undefined;
  try {
    terminal.onData(reply);
    for (const [code, rgb] of [[10, 'c5c5/c8c8/c6c6'], [11, '1d1d/1f1f/2121']] as const) {
      terminal.parser.registerOscHandler(code, value => {
        if (value !== '?') return false;
        reply(`\x1b]${code};rgb:${rgb}\x1b\\`);
        return true;
      });
    }
    terminal.parser.registerOscHandler(7501, value => {
      if (value === '?') {
        reply('\x1b]7501;?:states=idle,working,blocked,done,error,clear\x1b\\');
        return true;
      }
      let next: string | undefined, msg: string | undefined;
      for (const field of value.split(':')) {
        if (field.startsWith('id=')) return true; // Background jobs do not own the prompt.
        if (field.startsWith('state=')) next = field.slice(6);
        else if (field.startsWith('msg=')) msg = field.slice(4);
      }
      switch (next) {
        case 'working':
          if (!inTurn) turn++;
          inTurn = true;
          break;
        case 'blocked': break;
        case 'idle': case 'done': case 'error': case 'clear':
          inTurn = false;
          break;
        default: return true;
      }
      state = next;
      activity = undefined;
      if (msg && msg.length <= 2732 && /^[A-Za-z0-9+/]+={0,2}$/.test(msg)) {
        const text = Buffer.from(msg, 'base64').toString('utf8');
        if (text && !controls.test(text)) activity = text;
      }
      return true;
    });
    server = Bun.serve({ unix: path, development: false, maxRequestBodySize: 16 * 1024, fetch: handle,
      error: () => conflict('Terminal request failed.'),
    });
    for (const signal of stopSignals) process.on(signal, stop);
    process.stdout.on('error', stop);
    child = Bun.spawn([
      'omp', `--session-id=${crypto.randomUUID()}`, ...(profile ? [`--profile=${profile}`] : []),
      '-e', join(import.meta.dir, 'extension.ts'),
    ], {
      cwd, env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', YAPDECK_HOST: hostId },
      // Bun installs a controlling terminal with inline options; passing an
      // already constructed Terminal only redirects the standard descriptors.
      terminal: {
        cols, rows, name: 'xterm-256color',
        data(_, bytes) {
          if (closing) return;
          writes++;
          terminal.write(bytes, painted);
        },
        exit: stop,
      },
    });
    pty = child.terminal;
    attachTimer = setTimeout(stop, 7000);
    await Promise.race([child.exited, ended.promise]);
    if (!active) process.exitCode = 1;
  } finally {
    stop();
    clearTimeout(attachTimer);
    switching?.resolve();
    paint?.resolve();
    const stopped = server?.stop();
    // Bun makes the PTY child the session/group leader. Signal the group so an
    // OMP launcher and its supervised interactive process are both reaped.
    try {
      if (child) {
        const pid = child.pid;
        signalGroup(pid, 'SIGTERM');
        const killTimer = setTimeout(() => signalGroup(pid, 'SIGKILL'), 500);
        try {
          await child.exited;
        } finally {
          clearTimeout(killTimer);
          signalGroup(pid, 'SIGKILL');
        }
      }
    } finally {
      pty?.close();
      terminal.dispose();
      for (const signal of stopSignals) process.off(signal, stop);
      process.stdout.off('error', stop);
      if (server) rmSync(path, { force: true });
      for (const id of attachedIds) rmSync(join(socketDir, `${id}.sock`), { force: true });
      await stopped;
    }
  }
}

if (import.meta.main) {
  const [, , cwd, profile = ''] = process.argv;
  if (!cwd || !isAbsolute(cwd)) process.exitCode = 1;
  else await run(cwd, profile).catch(() => { process.exitCode = 1; });
}

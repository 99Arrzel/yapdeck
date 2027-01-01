import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Session, Space, TerminalOutput } from '../shared';
import { socketDir } from './paths';

interface WindowSpace {
  id: string; name: string; folder: string; active: boolean; machine: string | null;
  tabs: { name: string; active: boolean; terminals: { terminal: string; pane: string }[] }[];
}
interface Terminal {
  address: string; name: string | null; agent: string; state: string; cwd: string;
}
interface Detail extends Terminal {
  foreground?: { pid: number; name: string; argv: string[]; cwd: string };
  title: string | null; created_ms: number; labels: Record<string, string>;
  status?: { app?: string; state: string; msg?: string };
}
type Agent = { session: Session; journal?: string; socket?: string; pane?: string; cwd: string; status: string; activity?: string };

async function command<T>(argv: string[], timeout = 2500): Promise<T | undefined> {
  const proc = Bun.spawn(argv, { stdout: 'pipe', stderr: 'ignore', timeout });
  const output = await new Response(proc.stdout).text();
  if (await proc.exited || !output) return;
  return JSON.parse(output);
}

// Only use workstation-owned identifiers as launch arguments, never client paths or commands.
const profilesRoot = join(homedir(), '.omp/profiles');
function profiles() {
  if (!existsSync(profilesRoot)) return [''];
  return ['', ...readdirSync(profilesRoot).filter(name => /^[\w.-]+$/.test(name) &&
    existsSync(join(profilesRoot, name, 'agent'))).sort()];
}

function key(...parts: string[]) {
  const hex = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function flag(argv: string[], name: string) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : argv.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

// Join extension sockets to the exact OMP process, not to a title or a working directory.
function socketOwners() {
  const owners = new Map<string, string>();
  if (!existsSync('/proc/net/unix')) return owners;
  for (const line of readFileSync('/proc/net/unix', 'utf8').split('\n')) {
    if (!line.includes(`${socketDir}/`)) continue;
    const fields = line.split(/\s+/);
    const file = fields.slice(7).join(' ');
    if (file.endsWith('.sock')) owners.set(`socket:[${fields[6]}]`, basename(file, '.sock'));
  }
  return owners;
}

// Some OMP profiles publish no resume label. Their open writer identifies the
// session exactly even with several tabs in the same project. Ignore subagent logs.
function openFiles(pid: number, owners: Map<string, string>) {
  const found: { journal?: string; socket?: string } = {};
  const dir = `/proc/${pid}/fd`;
  try {
    for (const fd of readdirSync(dir)) {
      let path: string;
      try { path = readlinkSync(`${dir}/${fd}`); }
      catch { continue; } // File descriptor closed between enumeration and readlink.
      if (owners.has(path)) found.socket = owners.get(path);
      if (/\/sessions\/[^/]+\/[^/]+_[\da-f-]{36}\.jsonl$/.test(path)) found.journal = path;
    }
  } catch (error) {
    if (!['EACCES', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  return found;
}

// Unsaved tabs only get a journal after the first prompt. Keep their selection
// through that transition, but rotate it when the pane switches conversations.
const identities = new Map<string, { processKey: string; sessionId?: string; id: string }>();

function identity(address: string, processKey: string, sessionId?: string) {
  const current = identities.get(address);
  if (current?.processKey === processKey && (!current.sessionId || current.sessionId === sessionId)) {
    current.sessionId ??= sessionId;
    return current.id;
  }
  const id = key(address, sessionId ?? processKey);
  identities.set(address, { id, sessionId, processKey });
  return id;
}

async function inspect(address: string, owners: Map<string, string>): Promise<Agent | undefined> {
  const detail = await command<Detail>(['hc', 'get', address, '--json']);
  const fg = detail?.foreground;
  if (!detail || detail.state !== 'live' || detail.status?.app !== 'omp' || !fg) return;
  const files = openFiles(fg.pid, owners);
  const label = detail.labels['resume.file'];
  const journal = files.journal ?? (label?.endsWith('.jsonl') && label.startsWith('/') ? label : undefined);
  const profile = flag(fg.argv, '--profile') ?? journal?.match(/\/\.omp\/profiles\/([^/]+)\/agent\//)?.[1] ?? '';
  const sessionId = journal?.match(/_([\da-f-]{36})\.jsonl$/)?.[1] ?? flag(fg.argv, '--session-id');
  const cwd = fg.cwd || detail.cwd;
  const title = detail.title?.replace(/^π\s*[:>]\s*/, '').replace(/^\p{Co}\s*/u, '').trim();
  return {
    cwd, journal, socket: files.socket, status: detail.status.state, activity: detail.status.msg,
    session: {
      id: identity(address, `${detail.created_ms}:${fg.pid}`, sessionId),
      terminal: address, profile, project: basename(cwd), title: title || detail.name || 'Untitled session',
      busy: detail.status.state === 'working', blocked: detail.status.state === 'blocked',
      error: detail.status.state === 'error' ? 'OMP reported an error. Check the session.' : undefined,
    },
  };
}

export async function inventory() {
  const [window, core] = await Promise.all([
    Bun.which('herdr-app') ? command<{ spaces: WindowSpace[] }>(['herdr-app', 'ls']) : undefined,
    Bun.which('hc') ? command<{ terminals: Terminal[] }>(['hc', 'ls', '--json']) : undefined,
  ]);
  const terminals = core?.terminals.filter(t => t.state === 'live' && /^t[\da-z]+$/.test(t.address)) ?? [];
  for (const address of identities.keys()) {
    if (!terminals.some(t => t.address === address && t.agent === 'omp')) identities.delete(address);
  }
  const owners = socketOwners();
  const named = profiles();
  const byAddress = new Map<string, Agent>();
  await Promise.all(terminals.filter(t => t.agent === 'omp').map(async t => {
    const agent = await inspect(t.address, owners);
    if (agent) byAddress.set(t.address, agent);
  }));
  const agents: Agent[] = [];
  const spaces: Space[] = [];
  const paths = new Map<string, string>();
  for (const space of window?.spaces ?? []) {
    if (space.machine) continue;
    const folders = new Map<string, Space['folders'][number]>();
    function addFolder(path: string, profile = '', preferred = false) {
      if (!path || (folders.has(path) && !preferred)) return;
      const id = key(space.id, path);
      paths.set(id, path);
      const label = path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path;
      folders.set(path, { id, label, profile: named.includes(profile) ? profile : '' });
    }
    for (const tab of space.tabs) {
      for (const { terminal, pane } of tab.terminals) {
        const agent = byAddress.get(terminal);
        if (!agent) continue;
        agent.pane = pane;
        Object.assign(agent.session, { spaceId: space.id, tab: tab.name, active: tab.active });
        addFolder(agent.cwd, agent.session.profile, tab.active);
        agents.push(agent);
        byAddress.delete(terminal);
      }
    }
    for (const tab of space.tabs) {
      for (const { terminal } of tab.terminals) {
        const owner = terminals.find(t => t.address === terminal);
        if (owner && owner.agent !== 'omp') addFolder(owner.cwd);
      }
    }
    if (!folders.size) addFolder(space.folder);
    spaces.push({ id: space.id, name: space.name, active: space.active, folders: [...folders.values()] });
  }
  for (const t of terminals) {
    const agent = byAddress.get(t.address);
    if (agent) agents.push(agent);
  }
  return { agents, spaces, profiles: named, paths };
}

export async function launch(spaceId: string, folderId: string, profile: string) {
  const { spaces, paths, profiles } = await inventory();
  const space = spaces.find(s => s.id === spaceId);
  const folder = paths.get(folderId);
  if (!folder || !space?.folders.some(f => f.id === folderId) || !profiles.includes(profile)) return;
  const id = crypto.randomUUID();
  const argv = ['omp', ...(profile ? [`--profile=${profile}`] : []), `--session-id=${id}`, '-e', join(import.meta.dir, 'extension.ts')];
  const result = await command<{ terminal: string }>(['herdr-app', 'do', 'tab.new', JSON.stringify({
    space: space.id, folder, argv, focus: false,
  })], 5000);
  if (!result?.terminal) throw new Error('Herdr could not create a tab.');
  return { id: key(result.terminal, id) };
}

export async function terminalOutput(id: string): Promise<TerminalOutput | undefined> {
  // Only terminals discovered by the bridge are addressable. Recheck after
  // capture so a shell or a different agent taking over a pane isn't exposed.
  for (const [address, identity] of identities) {
    if (identity.id !== id) continue;
    const before = await inspect(address, new Map());
    if (before?.session.id !== id) return;
    const screen = await command<{ text: string }>(['hc', 'read', address, '--json', '--lines', '0']);
    if (!screen) return;
    const after = await inspect(address, new Map());
    if (after?.session.id !== id) return;
    return { text: screen.text, activity: after.activity };
  }
}

export async function closeSession(agent: Agent) {
  const address = agent.session.terminal!;
  const live = await inspect(address, new Map());
  if (!live || live.session.id !== agent.session.id) return false;

  // Never close a tab by number: its other panes may belong to unrelated work.
  if (agent.pane) {
    const closed = await command<{ ok: boolean }>(['herdr-app', 'do', 'pane.close', '--pane', agent.pane]);
    return closed?.ok === true;
  }
  const result = await command<Terminal>(['hc', 'kill', address, '--json'], 6000);
  return result?.state === 'finished';
}

export async function control(agent: Agent, action: 'ask' | 'stop', text: string) {
  const terminal = agent.session.terminal!;
  const live = await inspect(terminal, new Map());
  if (!live || live.session.id !== agent.session.id || live.session.blocked) return false;
  if (action === 'stop') {
    if (!live.session.busy) return false;
    return !!await command(['hc', 'interrupt', terminal, '--timeout', '2', '--json'], 3500);
  }
  // Herdr keeps a completed OMP turn in `done`, not `idle`. Its --if flag
  // only accepts idle/working. Never force input past a blocking dialog.
  if (!['idle', 'working', 'done', 'error'].includes(live.status)) return false;
  const guard = live.status === 'idle' || live.status === 'working' ? ['--if', live.status] : [];
  return !!await command(['hc', 'send', terminal, `[dictated] ${text}`, ...guard, '--json'], 7000);
}

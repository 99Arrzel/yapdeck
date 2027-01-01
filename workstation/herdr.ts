import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { ModelState, Prompt, Session, Space, TerminalOutput } from '../shared';
import { socketDir, stateDir } from './paths';
import { capture } from './screen';
import { registerImages } from './images';

interface WindowSpace {
  id: string; name: string; folder: string; active: boolean; machine: string | null;
  tabs: { name: string; active: boolean; terminals: { terminal: string; pane: string }[] }[];
}
interface Terminal {
  address: string; name: string | null; agent: string; state: string; cwd: string;
}
interface Detail extends Terminal {
  cols: number; rows: number; turn?: number;
  foreground?: { pid: number; name: string; argv: string[]; cwd: string };
  title: string | null; created_ms: number; labels: Record<string, string>;
  status?: { app?: string; state: string; msg?: string };
}
export type Agent = {
  pid: number; untrusted: boolean;
  session: Session; journal?: string; socket?: string; pane?: string;
  cwd: string; status: string; activity?: string; cols: number; rows: number;
};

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
    pid: fg.pid, untrusted: fg.argv.includes('--untrusted-project'),
    cwd, journal, socket: files.socket, status: detail.status.state, activity: detail.status.msg,
    cols: detail.cols, rows: detail.rows,
    session: {
      id: identity(address, `${detail.created_ms}:${fg.pid}`, sessionId),
      terminal: address, turn: detail.turn, profile, project: basename(cwd), title: title || detail.name || 'Untitled session',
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
    let screen = await capture(address, before.cols, before.rows);
    if (!screen) {
      const frame = await command<{ text: string }>(['hc', 'read', address, '--json', '--lines', '0']);
      if (!frame) return;
      const text = frame.text.replace(/(?:\u{10eeee}\p{Mark}*)+/gu, '\ufffc').replace(/\ufffc(?:[ \t]*\n[ \t]*\ufffc)+/g, '\ufffc');
      screen = { text };
    }
    const after = await inspect(address, new Map());
    if (after?.session.id !== id) return;
    const images = await registerImages(id, after.cwd, [screen.text]);
    return { ...screen, activity: after.activity, images };
  }
}

// An empty, unsaved OMP conversation can have no model_change record. Read only
// the compact model segment of OMP's status bar, never a name from the transcript.
const levels = new Map([
  ['○', 'minimal'], ['◔', 'low'], ['◑', 'medium'], ['◒', 'high'], ['◕', 'xhigh'], ['◉', 'max'], ['∞', 'persistent'], ['⟳', 'auto'], ['⦸', 'off'],
  ['󰪞', 'minimal'], ['󰪟', 'low'], ['󰪡', 'medium'], ['󰪣', 'high'], ['󰪥', 'xhigh'], ['', 'max'], ['󰛤', 'persistent'], ['', 'auto'], ['', 'off'],
]);

export async function composerModel(agent: Agent): Promise<ModelState & { contextPercent?: number }> {
  const frame = await command<{ text: string }>(['hc', 'read', agent.session.terminal!, '--json', '--lines', '0']);
  const line = frame?.text.trimEnd().split('\n').slice(-6).findLast(row => row.includes('─') && /(?:| > )/.test(row));
  if (!line) return {};
  const segment = line.split(/|| > |▶/)[1]?.trim();
  if (!segment) return {};
  const [icon, ...words] = segment.split(/\s+/);
  const effort = levels.get(icon);
  if (!effort) return {};
  const effectiveEffort = effort === 'auto' ? levels.get(words[0]) : undefined;
  if (effectiveEffort) words.shift();
  const percent = /(\d{1,3})%/.exec(line.slice(line.indexOf('─')));
  return { model: words.join(' '), effort, effectiveEffort, contextPercent: percent ? Number(percent[1]) : undefined };
}

export async function sendCommand(agent: Agent, text: string) {
  const address = agent.session.terminal!;
  const live = await inspect(address, new Map());
  if (live?.session.id !== agent.session.id || live.pid !== agent.pid ||
      !['idle', 'done', 'error'].includes(live.status)) return;
  // hc decorates agent-to-agent messages with <hc> tags. OMP would then
  // deliver the slash command to the model as an ordinary user prompt.
  const { HC_TERMINAL_ID, HC_TERMINAL_SOCKET, HC_SCOPE, ...env } = process.env;
  const guard = live.status === 'idle' ? ['--if', 'idle'] : [];
  const proc = Bun.spawn(['hc', 'send', '--json', ...guard, '--', address, text], {
    env, timeout: 8000, stdout: 'ignore', stderr: 'ignore',
  });
  if (await proc.exited) return;
  const after = await inspect(address, socketOwners());
  if (!after && (text === '/exit' || text === '/quit')) return 'closed';
  return after;
}

export async function commandKey(agent: Agent, key: string) {
  const address = agent.session.terminal!;
  const live = await inspect(address, new Map());
  if (live?.session.id !== agent.session.id || live.pid !== agent.pid || live.session.busy ||
      live.session.turn !== agent.session.turn) return false;
  return !!await command(['hc', 'keys', '--json', '--', address, key]);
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

const uploadDir = join(stateDir, 'uploads');
const sessionUuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const stagedPhoto = /^[\da-f-]{36}-[\da-f]{32}-\d+\.(jpg|png)$/i;
const uploadLifetime = 7 * 24 * 60 * 60 * 1000;

async function checkUploadDir() {
  const dir = await lstat(uploadDir);
  if (!dir.isDirectory() || dir.uid !== process.getuid!() || (dir.mode & 0o077)) {
    throw new Error('Expected a private YapDeck photo upload directory.');
  }
}

async function expireUploads() {
  const files = await checkUploadDir().then(() => readdir(uploadDir, { withFileTypes: true }))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
  const cutoff = Date.now() - uploadLifetime;
  for (const file of files) {
    if (!file.isFile() || !stagedPhoto.test(file.name)) continue;
    const path = join(uploadDir, file.name);
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info && info.mtimeMs < cutoff) await rm(path, { force: true });
  }
}

function sweepUploads() {
  void expireUploads().catch(() => console.warn('Could not expire YapDeck photo uploads.'));
}

sweepUploads();
setInterval(sweepUploads, 60 * 60 * 1000).unref();

async function photoMentions(id: string, prompt: Prompt) {
  if (!prompt.images?.length) return '';
  if (!sessionUuid.test(id)) throw new Error('Invalid photo upload session.');
  const quote = uploadDir.includes('"') ? "'" : '"';
  if (uploadDir.includes(quote) || /[\x00-\x1f\x7f-\x9f]/.test(uploadDir)) {
    throw new Error('The YapDeck state directory cannot be represented in an OMP file mention.');
  }
  await mkdir(uploadDir, { recursive: true, mode: 0o700 });
  await checkUploadDir();
  const request = key(prompt.id).replaceAll('-', '');
  const mentions = [];
  for (const [index, { data, mimeType }] of prompt.images.entries()) {
    const path = join(uploadDir, `${id}-${request}-${index}.${mimeType === 'image/png' ? 'png' : 'jpg'}`);
    const file = await open(path, 'wx', 0o600).catch(async (error: NodeJS.ErrnoException) => {
      // A retry reuses the same private photo instead of replacing it mid-turn.
      if (error.code !== 'EEXIST') throw error;
      const existing = await lstat(path);
      if (!existing.isFile() || existing.uid !== process.getuid!() || (existing.mode & 0o077)) {
        throw new Error('Expected a private YapDeck photo file.');
      }
    });
    if (file) {
      try {
        await file.writeFile(Buffer.from(data, 'base64'));
      } catch (error) {
        await rm(path, { force: true });
        throw error;
      } finally {
        await file.close();
      }
    }
    mentions.push(`@${quote}${path}${quote}`);
  }
  return `Attachments:\n${mentions.join('\n')}`;
}

export async function control(agent: Agent, action: 'ask' | 'stop', prompt?: Prompt): Promise<boolean> {
  const terminal = agent.session.terminal!;
  const live = await inspect(terminal, new Map());
  if (!live || live.session.id !== agent.session.id || live.session.blocked) return false;
  if (action === 'stop') {
    if (!live.session.busy) return false;
    return !!await command(['hc', 'interrupt', terminal, '--timeout', '2', '--json'], 3500);
  }
  if (!prompt || !['idle', 'working', 'done', 'error'].includes(live.status)) return false;
  const caption = prompt.text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').trim();
  const photos = await photoMentions(live.session.id, prompt);
  if (!caption && !photos) return false;
  // U+2060 is invisible but not whitespace to OMP. A typed caption stays a
  // chat message even if it begins with a shell, slash, queue or address sigil.
  const text = caption ? `${prompt.dictated ? '[dictated] ' : '\u2060'}${caption}${photos ? `\n\n${photos}` : ''}` : photos;
  const current = photos ? await inspect(terminal, new Map()) : live;
  if (!current || current.session.id !== live.session.id || current.session.blocked ||
    !['idle', 'working', 'done', 'error'].includes(current.status)) return false;

  // Herdr keeps a completed OMP turn in `done`, not `idle`. Its --if flag
  // only accepts idle/working. Never force input past a blocking dialog.
  const guard = current.status === 'idle' || current.status === 'working' ? ['--if', current.status] : [];
  return !!await command(['hc', 'send', ...guard, '--json', '--', terminal, text], 7000);
}

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { acceptsArguments, OMP_SPACE, type CommandCatalog, type CommandResult, type ModelState, type Session, type TerminalOutput, type Thread } from '../shared';
import { closeSession, commandKey, composerModel, control, inventory, launch, sendCommand, terminalOutput, type Agent } from './herdr';
import { launchOmp, ompTitle, workspace as ompWorkspace } from './workspaces';
import { terminalHost } from './terminalHost';
import { commandCatalog, contextLimits, validCommandName } from './commandCatalog';
import { registerImages, servePhoto } from './images';
import { photoPath, projectPrompt } from './photos';
import { parsePrompt } from './prompts';
import { readJournal } from './journal';
import { socketDir } from './paths';

async function extension(id: string, path: string, body?: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return;
  try {
    return await fetch(`http://localhost/${path}`, {
      unix: join(socketDir, `${id}.sock`),
      method: body === undefined ? 'GET' : 'POST', body,
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(2500), redirect: 'error',
    });
  } catch {
    // A session can exit between directory enumeration and connect.
    return undefined;
  }
}

type ExtensionInfo = Session & { host?: string; workspace?: string; multimedia?: boolean };

async function directSession(id: string) {
  const response = await extension(id, '');
  if (response?.ok) return await response.json() as ExtensionInfo;
}

async function herdrSession(id: string) {
  return (await inventory()).agents.find(agent => agent.session.id === id);
}

export async function sessionOutput(id: string) {
  const direct = await directSession(id);
  if (!direct) return terminalOutput(id);
  if (!direct.host || !direct.workspace) return;
  const response = await terminalHost(direct.host, `${id}/output`);
  if (!response?.ok) return;
  const screen = await response.json() as TerminalOutput;
  screen.images = await registerImages(id, direct.workspace, [screen.text]);
  return screen;
}

export async function sessionPhoto(id: string, key: string) {
  const path = photoPath(id, key);
  if (path) return servePhoto(path);
  if (uuid.test(key)) {
    const direct = await extension(id, `photos/${key}`);
    if (direct?.ok) return direct;
    const socket = (await herdrSession(id))?.socket;
    const response = socket && await extension(socket, `photos/${key}`);
    if (response && response.ok) return response;
  }
  return Response.json({ error: 'Photo unavailable.' }, { status: 404 });
}

export async function sessions(selected?: string | null) {
  const [{ agents, spaces, profiles }, files] = await Promise.all([inventory(), readdir(socketDir)]);
  const list: Session[] = agents.map(agent => agent.session);
  const active = agents.find(agent => agent.session.id === selected);
  let thread: Thread | undefined;
  let cwd = active?.cwd;
  const standalone: Session[] = [];
  await Promise.all(files.filter(f => f.endsWith('.sock')).map(async file => {
    const id = file.slice(0, -5);
    const match = agents.find(agent => agent.socket === id);
    const open = (match?.session.id ?? id) === selected;
    const response = await extension(id, open ? 'thread' : '');
    if (!response?.ok) return;
    const { messages, workspace, multimedia, host, ...summary } = await response.json() as Thread & ExtensionInfo;
    if (match) {
      match.session.busy ||= summary.busy;
      match.session.error ??= summary.error;
    } else {
      summary.spaceId = OMP_SPACE;
      summary.title = ompTitle(summary.title);
      standalone.push(summary);
    }
    if (open) {
      thread = { ...summary, ...match?.session, messages };
      cwd = workspace ?? cwd;
    }
  }));
  if (active && (!thread?.model || !thread.context || !thread.subagents || thread.compactions === undefined)) {
    const { messages, usedTokens, subagents, ...settings } = active.journal ? await readJournal(active.journal) : { messages: [], compactions: 0 };
    thread = { ...active.session, messages, ...settings, ...thread };
    thread.subagents ??= subagents ?? { running: 0, total: 0 };
    let contextPercent: number | undefined;
    if (!thread.model || (!thread.context && usedTokens === undefined)) {
      const status = await composerModel(active);
      thread.model ??= status.model;
      thread.effort ??= status.effort;
      thread.effectiveEffort ??= status.effectiveEffort;
      contextPercent = status.contextPercent;
    }
    if (!thread.context) {
      const limits = thread.model ? await contextLimits(active.cwd, active.session.profile ?? '', active.untrusted, thread.model)
        .catch(() => undefined) : undefined;
      const estimate = limits?.contextWindow && contextPercent !== undefined
        ? Math.round(limits.contextWindow * contextPercent / 100) : undefined;
      thread.context = { ...limits, usedTokens: usedTokens ?? estimate, estimated: true };
    }
  }
  if (thread) {
    const { id } = thread;
    thread.messages = thread.messages.map(message => projectPrompt(id, message));
    if (cwd) {
      const replies = thread.messages.filter(m => m.role === 'assistant').map(m => m.text);
      thread.images = await registerImages(id, cwd, replies);
    }
  }
  standalone.sort((a, b) => a.project.localeCompare(b.project) || a.id.localeCompare(b.id));
  spaces.unshift(ompWorkspace(agents, profiles).space);
  return { sessions: standalone.concat(list), thread, spaces, profiles };
}

// A lost HTTP response must not turn a retry into a second agent or a second prompt.
const pending = new Map<string, Promise<Response>>();
function once(key: string, run: () => Promise<Response>) {
  let task = pending.get(key);
  if (!task) {
    task = run();
    pending.set(key, task);
    if (pending.size > 256) pending.delete(pending.keys().next().value!);
    void task.catch(() => pending.delete(key));
  }
  return task.then(response => response.clone());
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function createSession(body: string) {
  const { spaceId, folderId, profile, requestId } = JSON.parse(body) ?? {};
  if (typeof requestId !== 'string' || !uuid.test(requestId) || typeof profile !== 'string') {
    return Response.json({ error: 'Invalid session request.' }, { status: 400 });
  }
  return once(`new:${requestId}`, async () => {
    if (spaceId === OMP_SPACE) {
      const { agents, profiles } = await inventory();
      const folder = ompWorkspace(agents, profiles).paths.get(folderId);
      if (!folder || !profiles.includes(profile)) return conflict('Choose an available OMP folder and profile.');
      if (!Bun.which('omp')) return conflict('Install Oh My Pi on this workstation first.');
      const started = await launchOmp(folder, profile);
      if (!started) throw new Error('OMP did not start.');
      return Response.json(started);
    }
    const started = await launch(spaceId, folderId, profile);
    if (!started) return Response.json({ error: 'Choose an available Herdr space, folder and profile.' }, { status: 409 });
    return Response.json(started);
  });
}

async function catalogFor(id: string, agent?: Agent, direct?: ExtensionInfo): Promise<CommandCatalog | undefined> {
  const response = !agent || agent.socket ? await extension(agent?.socket ?? id, 'commands') : undefined;
  const live = response?.ok ? await response.json() as CommandCatalog : undefined;
  if (!agent && !direct?.host) return live && { models: live.models, commands: [
    { name: 'model', description: 'Switch model for this session' },
    { name: 'effort', description: 'Set reasoning effort' },
  ] };
  const cwd = agent?.cwd ?? direct?.workspace;
  if (!cwd) return;
  const catalog = await commandCatalog(cwd, agent?.session.profile ?? direct?.profile ?? '', agent?.untrusted ?? false);
  if (!live) return catalog;
  const known = new Set(catalog.commands.flatMap(c => [c.name, ...c.aliases ?? []]));
  const extra = live.commands.filter(c => validCommandName(c.name) && !known.has(c.name));
  return { models: catalog.models, commands: [...catalog.commands, ...extra] };
}

function conflict(error: string) {
  return Response.json({ error }, { status: 409 });
}

export async function sessionCommands(id: string) {
  const direct = await directSession(id);
  const catalog = await catalogFor(id, direct ? undefined : await herdrSession(id), direct);
  return catalog ? Response.json(catalog) : conflict('Restart this OMP session to enable controls.');
}

const interactions = new Map<string, { token: string; pid?: number; turn?: number; expires: number }>();
function interaction(id: string, turn?: number, pid?: number) {
  const token = crypto.randomUUID();
  for (const [key, item] of interactions) if (item.expires < Date.now()) interactions.delete(key);
  interactions.set(id, { token, pid, turn, expires: Date.now() + 5 * 60_000 });
  return Response.json({ ok: true, interaction: token });
}
const keys = new Set(['up', 'down', 'left', 'right', 'tab', 'space', 'pageup', 'pagedown', 'enter', 'esc']);
const running = new Set<string>();

async function modelState(agent: Agent): Promise<ModelState> {
  if (agent.socket) {
    const response = await extension(agent.socket, 'thread');
    if (response?.ok) {
      const meta = await response.json() as ModelState;
      if (meta.model) return meta;
    }
  }
  const journal = agent.journal && await readJournal(agent.journal);
  return journal && journal.model ? journal : composerModel(agent);
}

async function issueCommand(id: string, body: string, agent?: Agent, direct?: ExtensionInfo) {
  const { name, args } = JSON.parse(body);
  if (typeof name !== 'string' || !validCommandName(name) || typeof args !== 'string' ||
      args.length > 2048 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(args) || args.trim() !== args ||
      (args && !acceptsArguments(name))) {
    return Response.json({ error: 'Invalid command or arguments.' }, { status: 400 });
  }
  const session = agent?.session ?? direct;
  if (!session || running.has(id) || session.busy || session.blocked) return conflict('Wait for OMP to be ready.');
  running.add(id);
  try {
    const catalog = await catalogFor(id, agent, direct);
    if (!catalog?.commands.some(c => c.name === name)) return conflict('Command unavailable in this session.');
    const model = name === 'model' && catalog.models.find(m => m.selector === args);
    if (name === 'model' && !model) return conflict('Select an available model from this profile.');
    if (name === 'effort' && agent) {
      const { model } = await modelState(agent);
      const current = catalog.models.find(m => m.selector === model || m.name === model || m.name.replace(/^Claude /, '') === model);
      if (!current?.efforts.includes(args)) return conflict('Select an effort supported by the current model.');
    }
    interactions.delete(id);
    if (name === 'model' || name === 'effort') {
      if (!agent || agent.socket) {
        const result = await extension(agent?.socket ?? id, 'command', body);
        if (!agent || result?.status !== 404) return result ?? conflict('Could not confirm the change. Check the session.');
      }
    }
    if (direct?.host) {
      const current = await directSession(id);
      if (!current || current.blocked || current.busy || current.turn !== direct.turn) return conflict('OMP is no longer ready.');
      const response = await terminalHost(direct.host, `${id}/command`, { name, args });
      if (!response) return conflict('Could not confirm the command. Check the session.');
      if (!response.ok) return response;
      const result = await response.json() as CommandResult;
      if (result.nextId || name === 'exit' || name === 'quit') return Response.json(result);
      return interaction(id, current.turn);
    }
    if (!agent) return conflict('This command needs an interactive OMP session.');
    const after = await sendCommand(agent, `/${name}${args ? ` ${args}` : ''}`);
    if (!after) return conflict('Delivery not confirmed. Check Herdr before trying again.');
    if (after === 'closed') return Response.json({ ok: true });
    const nextId = after.session.id;
    if (name === 'new' && nextId === id) return conflict('OMP has not switched sessions. Check Herdr.');
    if (nextId !== id) return Response.json({ ok: true, nextId });
    if (name === 'model' || name === 'effort') {
      const now = await modelState(after);
      if (model ? now.model !== args && now.model !== model.name && now.model !== model.name.replace(/^Claude /, '') : now.effort !== args) {
        return conflict('OMP did not confirm the change. Check live output.');
      }
    } else if (name !== 'restart' && !after.session.busy) {
      return interaction(id, after.session.turn, after.pid);
    }
    return Response.json({ ok: true });
  } finally {
    running.delete(id);
  }
}

export async function sessionRequest(id: string, action: string, body: string) {
  const direct = await directSession(id);
  const target = direct ? undefined : await herdrSession(id);
  if (action === 'command') {
    const requestId = JSON.parse(body)?.requestId;
    if (typeof requestId !== 'string' || !uuid.test(requestId)) return Response.json({ error: 'Invalid command request.' }, { status: 400 });
    return once(`command:${id}:${requestId}`, () => issueCommand(id, body, target, direct));
  }
  if (action === 'key') {
    const { interaction, key, turn } = JSON.parse(body) ?? {};
    if (!keys.has(key)) return conflict('Unsupported command key.');
    const entry = interactions.get(id);
    const dialog = direct?.host && direct.blocked && turn !== undefined && direct.turn === turn;
    if (!dialog && (!entry || interaction !== entry.token || entry.pid !== target?.pid ||
        entry.turn !== (direct ?? target?.session)?.turn || entry.expires < Date.now())) {
      return conflict('Command controls expired. Reopen the command.');
    }
    if (direct?.host) return terminalHost(direct.host, `${id}/key`, { key });
    if (!target || !await commandKey(target, key)) return conflict('OMP is no longer accepting command input.');
    return Response.json({ ok: true });
  }
  if (action === 'close') {
    if (target && await closeSession(target)) return Response.json({ ok: true });
    if (!target) {
      const result = await extension(id, 'close', body);
      if (result?.ok) return result;
    }
    return Response.json({ error: 'Could not confirm closure. Check the live session list.' }, { status: 409 });
  }
  if (action !== 'stop' && (target?.session.blocked || direct?.blocked)) return conflict('Answer the open OMP dialog first.');
  if (action === 'stop') {
    if (!target || target.socket) return extension(target?.socket ?? id, action, body);
    return await control(target, 'stop') ? Response.json({ ok: true }) : undefined;
  }
  const prompt = parsePrompt(JSON.parse(body));
  if (!prompt) return Response.json({ error: 'Check your message and photo sizes.' }, { status: 400 });
  if (!target || target.socket) {
    // An already-running, voice-only extension accepts but silently drops images.
    const socket = target?.socket ?? id;
    const info = direct ?? await directSession(socket);
    if (info?.multimedia) return extension(socket, 'ask', body);
    if (!target) return Response.json({ error: 'Restart this OMP session to enable messages and photos.' }, { status: 409 });
  }
  return once(`${id}:${prompt.id}`, async () => {
    if (!await control(target, 'ask', prompt)) {
      return Response.json({ error: 'Delivery not confirmed. Check the session before sending again.' }, { status: 409 });
    }
    return Response.json({ ok: true, queued: target.session.busy });
  });
}

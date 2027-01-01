import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Session, Thread } from '../shared';
import { closeSession, control, inventory, launch } from './herdr';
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

export async function sessionPhoto(id: string, key: string) {
  const path = photoPath(id, key);
  if (path) return servePhoto(path);
  if (uuid.test(key)) {
    const { agents } = await inventory();
    const target = agents.find(a => a.session.id === id);
    const response = await extension(target?.socket ?? id, `photos/${key}`);
    if (response?.ok) return response;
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
    const { messages, workspace, multimedia, ...summary } = await response.json() as Thread & { workspace?: string; multimedia?: boolean };
    if (match) {
      match.session.busy ||= summary.busy;
      match.session.error ??= summary.error;
    } else standalone.push(summary);
    if (open) {
      thread = { ...(match?.session ?? summary), messages };
      cwd = workspace ?? cwd;
    }
  }));
  if (!thread && active) {
    thread = { ...active.session, messages: active.journal ? await readJournal(active.journal) : [] };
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
  return { sessions: list.concat(standalone), thread, spaces, profiles };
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
    const started = await launch(spaceId, folderId, profile);
    if (!started) return Response.json({ error: 'Choose an available Herdr space, folder and profile.' }, { status: 409 });
    return Response.json(started);
  });
}

export async function sessionRequest(id: string, action: string, body: string) {
  const { agents } = await inventory();
  const target = agents.find(agent => agent.session.id === id);
  if (action === 'close') {
    if (target && await closeSession(target)) return Response.json({ ok: true });
    if (!target) {
      const result = await extension(id, 'close', body);
      if (result?.ok) return result;
    }
    return Response.json({ error: 'Could not confirm closure. Check the live session list.' }, { status: 409 });
  }
  if (target?.session.blocked) return Response.json({ error: 'Answer the open dialog in Herdr first.' }, { status: 409 });
  if (action === 'stop') {
    if (!target || target.socket) return extension(target?.socket ?? id, action, body);
    return await control(target, 'stop') ? Response.json({ ok: true }) : undefined;
  }
  const prompt = parsePrompt(JSON.parse(body));
  if (!prompt) return Response.json({ error: 'Check your message and photo sizes.' }, { status: 400 });
  if (!target || target.socket) {
    // An already-running, voice-only extension accepts but silently drops images.
    const socket = target?.socket ?? id;
    const info = await extension(socket, '');
    if (info?.ok && (await info.json() as { multimedia?: boolean }).multimedia) return extension(socket, 'ask', body);
    if (!target) return Response.json({ error: 'Restart this OMP session to enable messages and photos.' }, { status: 409 });
  }
  return once(`${id}:${prompt.id}`, async () => {
    if (!await control(target, 'ask', prompt)) {
      return Response.json({ error: 'Delivery not confirmed. Check the session before sending again.' }, { status: 409 });
    }
    return Response.json({ ok: true });
  });
}

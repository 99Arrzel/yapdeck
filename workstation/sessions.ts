import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Session, Thread } from '../shared';
import { closeSession, control, inventory, launch } from './herdr';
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

export async function sessions(selected?: string | null) {
  const [{ agents, spaces, profiles }, files] = await Promise.all([inventory(), readdir(socketDir)]);
  const list: Session[] = agents.map(agent => agent.session);
  const active = agents.find(agent => agent.session.id === selected);
  let thread: Thread | undefined;
  const standalone: Session[] = [];
  await Promise.all(files.filter(f => f.endsWith('.sock')).map(async file => {
    const id = file.slice(0, -5);
    const match = agents.find(agent => agent.socket === id);
    const open = (match?.session.id ?? id) === selected;
    const response = await extension(id, open ? 'thread' : '');
    if (!response?.ok) return;
    const { messages, ...summary } = await response.json() as Thread;
    if (match) {
      match.session.busy ||= summary.busy;
      match.session.error ??= summary.error;
    } else standalone.push(summary);
    if (open) thread = { ...(match?.session ?? summary), messages };
  }));
  if (!thread && active) {
    thread = { ...active.session, messages: active.journal ? await readJournal(active.journal) : [] };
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
  if (!target || target.socket) return extension(target?.socket ?? id, action, body);
  if (action === 'stop') return await control(target, 'stop', '') ? Response.json({ ok: true }) : undefined;
  const prompt = JSON.parse(body) ?? {};
  if (typeof prompt.id !== 'string' || !uuid.test(prompt.id) || typeof prompt.text !== 'string' || !prompt.text.trim()) {
    return Response.json({ error: 'Invalid prompt.' }, { status: 400 });
  }
  return once(`${id}:${prompt.id}`, async () => {
    if (!await control(target, 'ask', prompt.text.trim())) {
      return Response.json({ error: 'Delivery not confirmed. Check the session before recording again.' }, { status: 409 });
    }
    return Response.json({ ok: true });
  });
}

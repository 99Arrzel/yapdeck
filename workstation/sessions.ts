import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Session, Thread } from '../shared';
import { socketDir } from './paths';

export async function sessionRequest(id: string, path: string, body?: string) {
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
  const files = await readdir(socketDir);
  const list: Session[] = [];
  let thread: Thread | undefined;
  await Promise.all(files.filter(f => f.endsWith('.sock')).map(async file => {
    const id = file.slice(0, -5);
    const response = await sessionRequest(id, id === selected ? 'thread' : '');
    if (!response?.ok) return;
    const result = await response.json() as Thread;
    const { messages, ...summary } = result;
    list.push(summary);
    if (id === selected) thread = result;
  }));
  list.sort((a, b) => a.project.localeCompare(b.project) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return { sessions: list, thread };
}

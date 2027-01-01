import type { Stats } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import type { Message } from '../shared';

type JournalEntry = {
  id?: unknown;
  parentId?: unknown;
  type?: unknown;
  activeLeafId?: unknown;
  message?: {
    role?: unknown;
    content?: unknown;
    timestamp?: unknown;
    synthetic?: unknown;
    attribution?: unknown;
  };
};

type Visible = { message: Message; previous: Visible | undefined };
type Branches = Map<string, Visible | undefined>;
type CachedJournal = {
  stat: Stats;
  offset: number;
  anchor: Buffer;
  branches: Branches;
  leaf: Visible | undefined;
  messages: Message[];
};

const maxCachedJournals = 8;
const cache = new Map<string, CachedJournal>();
const pending = new Map<string, Promise<Message[]>>();

function plainText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const block of content as readonly ({ type?: unknown; text?: unknown } | null)[]) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text) {
      text += text ? `\n${block.text}` : block.text;
    }
  }
  return text;
}

function projectLine(line: Buffer, branches: Branches, leaf: Visible | undefined, complete: boolean) {
  let entry: JournalEntry | null;
  try {
    entry = JSON.parse(line.toString('utf8'));
  } catch {
    return leaf;
  }
  if (typeof entry?.id !== 'string' || typeof entry.type !== 'string' ||
      (entry.parentId !== null && typeof entry.parentId !== 'string')) return leaf;

  // Index the visible history of each entry, including non-message branch points.
  let visible = entry.type !== 'reset_boundary' && entry.parentId !== null
    ? branches.get(entry.parentId) : undefined;
  const message = entry.message;
  if (entry.type === 'message' && message && !message.synthetic && message.attribution !== 'agent') {
    const { role, timestamp } = message;
    if ((role === 'user' || role === 'assistant') && typeof timestamp === 'number') {
      const text = plainText(message.content);
      if (text.trim()) visible = { message: { id: entry.id, role, text, time: timestamp }, previous: visible };
    }
  }
  if (complete) branches.set(entry.id, visible);
  // Detached usage records are attached to an older turn without moving the active leaf.
  if (entry.type === 'model_usage' && typeof entry.activeLeafId === 'string') {
    return branches.get(entry.activeLeafId);
  }
  return visible;
}

async function readAnchor(file: FileHandle, size: number) {
  const length = Math.min(size, 128);
  const buffer = Buffer.allocUnsafe(length);
  if (!length) return buffer;
  const { bytesRead } = await file.read(buffer, 0, length, size - length);
  return buffer.subarray(0, bytesRead);
}

async function scan(file: FileHandle, size: number, prior: CachedJournal | undefined) {
  const branches = prior?.branches ?? new Map<string, Visible | undefined>();
  let leaf = prior?.leaf;
  let offset = prior?.offset ?? 0;
  const fragments: Buffer[] = [];
  for (let position = offset; position < size;) {
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, size - position));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
    if (!bytesRead) break;
    const data = chunk.subarray(0, bytesRead);
    let start = 0;
    for (let newline = data.indexOf(10); newline !== -1; newline = data.indexOf(10, start)) {
      let line = data.subarray(start, newline);
      if (fragments.length) {
        fragments.push(line);
        line = Buffer.concat(fragments);
        fragments.length = 0;
      }
      leaf = projectLine(line, branches, leaf, true);
      start = newline + 1;
      offset = position + start;
    }
    if (start < bytesRead) fragments.push(data.subarray(start));
    position += bytesRead;
  }

  // A final record without a newline may be complete. Show it if valid, but
  // resume from its start on the next append so a split write cannot lose it.
  const tail = fragments.length > 1 ? Buffer.concat(fragments) : fragments[0];
  let visible = tail ? projectLine(tail, branches, leaf, false) : leaf;
  const messages: Message[] = [];
  while (visible && messages.length < 40) {
    messages.push(visible.message);
    visible = visible.previous;
  }
  return { offset, branches, leaf, messages: messages.reverse() };
}

async function loadJournal(path: string): Promise<Message[]> {
  const prior = cache.get(path);
  cache.delete(path);
  let file: FileHandle;
  try {
    file = await open(path, 'r');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
  try {
    const stat = await file.stat();
    let next: CachedJournal;
    if (prior && stat.dev === prior.stat.dev && stat.ino === prior.stat.ino) {
      if (stat.size === prior.stat.size && stat.mtimeMs === prior.stat.mtimeMs && stat.ctimeMs === prior.stat.ctimeMs) {
        next = prior;
      } else {
        // Check the previous end in case the same inode was truncated and regrew between polls.
        const appended = stat.size > prior.stat.size && (await readAnchor(file, prior.stat.size)).equals(prior.anchor);
        next = { stat, ...await scan(file, stat.size, appended ? prior : undefined), anchor: await readAnchor(file, stat.size) };
      }
    } else {
      next = { stat, ...await scan(file, stat.size, undefined), anchor: await readAnchor(file, stat.size) };
    }
    cache.set(path, next);
    if (cache.size > maxCachedJournals) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    return next.messages;
  } finally {
    await file.close();
  }
}

export async function readJournal(path: string): Promise<Message[]> {
  const active = pending.get(path);
  if (active) return active;
  const loading = loadJournal(path);
  pending.set(path, loading);
  try {
    return await loading;
  } finally {
    pending.delete(path);
  }
}

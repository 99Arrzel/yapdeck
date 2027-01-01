import type { Stats } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import type { Message, ModelState, Subagents } from '../shared';
import { subagentCounts, taskBatch, type Batch, type TaskEntry } from './subagents';

type JournalEntry = TaskEntry & {
  tokensAfter?: unknown;
  id?: unknown;
  parentId?: unknown;
  type?: unknown;
  activeLeafId?: unknown;
  model?: unknown;
  thinkingLevel?: unknown;
  configured?: unknown;
  message?: {
    role?: unknown;
    content?: unknown;
    timestamp?: unknown;
    synthetic?: unknown;
    attribution?: unknown;
    provider?: unknown;
    model?: unknown;
    stopReason?: unknown;
    contextSnapshot?: { promptTokens?: unknown; historyRewriteTokensRemoved?: unknown };
    usage?: { contextTokens?: unknown; totalTokens?: unknown; output?: unknown };
  };
};

type Visible = { message: Message; previous: Visible | undefined };
type Tasks = { batch: Batch; previous?: Tasks };
type Head = { visible?: Visible; settings: ModelState; usedTokens?: number; compactions: number; tasks?: Tasks };
type Branches = Map<string, Head>;
type Journal = ModelState & { messages: Message[]; usedTokens?: number; compactions: number; subagents?: Subagents };
const empty: Head = { settings: {}, compactions: 0 };
type CachedJournal = {
  stat: Stats;
  offset: number;
  anchor: Buffer;
  branches: Branches;
  leaf: Head;
  snapshot: Journal;
};

const maxCachedJournals = 8;
const cache = new Map<string, CachedJournal>();
const pending = new Map<string, Promise<Journal>>();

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

function* batches(tasks?: Tasks) {
  while (tasks) {
    yield tasks.batch;
    tasks = tasks.previous;
  }
}

function tokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

// A provider measurement is one turn's occupancy, not cumulative spend. The
// plain Herdr path can't tokenize any new tool results since that measurement.
function recordedUsage(message: NonNullable<JournalEntry['message']>) {
  const { contextSnapshot, usage } = message;
  const reported = tokens(usage?.contextTokens);
  if (reported) return reported;
  const prompt = tokens(contextSnapshot?.promptTokens);
  if (prompt === undefined) return tokens(usage?.totalTokens) || undefined;
  const removed = tokens(contextSnapshot?.historyRewriteTokensRemoved) ?? 0;
  return Math.max(0, prompt - removed) + (tokens(usage?.output) ?? 0);
}

function projectLine(line: Buffer, branches: Branches, leaf: Head, complete: boolean): Head {
  let entry: JournalEntry | null;
  try {
    entry = JSON.parse(line.toString('utf8'));
  } catch {
    return leaf;
  }
  if (typeof entry?.id !== 'string' || typeof entry.type !== 'string' ||
      (entry.parentId !== null && typeof entry.parentId !== 'string')) return leaf;

  // A branch restores its own model/effort. A reset clears messages, not settings.
  let head = entry.parentId === null ? empty : branches.get(entry.parentId) ?? empty;
  const { settings } = head;
  // OMP counts compactions on the entire active branch, including before /clear.
  if (entry.type === 'reset_boundary') head = { settings, compactions: head.compactions };
  if (entry.type === 'compaction') head = { ...head, usedTokens: tokens(entry.tokensAfter), compactions: head.compactions + 1 };
  const batch = taskBatch(entry);
  if (batch) head = { ...head, tasks: { batch, previous: head.tasks } };
  if (entry.type === 'model_change' && typeof entry.model === 'string') {
    head = { ...head, settings: { ...settings, model: entry.model } };
  }
  if (entry.type === 'thinking_level_change') {
    const level = typeof entry.thinkingLevel === 'string' ? entry.thinkingLevel : undefined;
    const auto = entry.configured === 'auto';
    head = { ...head, settings: { model: settings.model, effort: auto ? 'auto' : level, effectiveEffort: auto ? level : undefined } };
  }
  const message = entry.message;
  if (entry.type === 'message' && message && !message.synthetic && message.attribution !== 'agent') {
    const { role, timestamp } = message;
    if ((role === 'user' || role === 'assistant') && typeof timestamp === 'number') {
      const text = plainText(message.content);
      // Some inherited sessions have no explicit model_change until the next switch.
      if (role === 'assistant' && !head.settings.model && typeof message.provider === 'string' && typeof message.model === 'string') {
        head = { ...head, settings: { ...head.settings, model: `${message.provider}/${message.model}` } };
      }
      if (role === 'assistant' && message.stopReason !== 'aborted' && message.stopReason !== 'error') {
        const usedTokens = recordedUsage(message);
        if (usedTokens !== undefined) head = { ...head, usedTokens };
      }
      if (text.trim()) head = { ...head, visible: { message: { id: entry.id, role, text, time: timestamp }, previous: head.visible } };
    }
  }
  if (complete) branches.set(entry.id, head);
  // Detached usage records are attached to an older turn without moving the active leaf.
  if (entry.type === 'model_usage' && typeof entry.activeLeafId === 'string') {
    return branches.get(entry.activeLeafId) ?? leaf;
  }
  return head;
}

async function readAnchor(file: FileHandle, size: number) {
  const length = Math.min(size, 128);
  const buffer = Buffer.allocUnsafe(length);
  if (!length) return buffer;
  const { bytesRead } = await file.read(buffer, 0, length, size - length);
  return buffer.subarray(0, bytesRead);
}

async function scan(file: FileHandle, size: number, prior: CachedJournal | undefined) {
  const branches = prior?.branches ?? new Map<string, Head>();
  let leaf = prior?.leaf ?? empty;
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
  const head = tail ? projectLine(tail, branches, leaf, false) : leaf;
  let visible = head.visible;
  const messages: Message[] = [];
  while (visible && messages.length < 40) {
    messages.push(visible.message);
    visible = visible.previous;
  }
  return { offset, branches, leaf, snapshot: {
    ...head.settings, messages: messages.reverse(), usedTokens: head.usedTokens,
    compactions: head.compactions, subagents: subagentCounts(batches(head.tasks)),
  } };
}

async function loadJournal(path: string): Promise<Journal> {
  const prior = cache.get(path);
  cache.delete(path);
  let file: FileHandle;
  try {
    file = await open(path, 'r');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { messages: [], compactions: 0 };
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
    return next.snapshot;
  } finally {
    await file.close();
  }
}

export async function readJournal(path: string): Promise<Journal> {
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

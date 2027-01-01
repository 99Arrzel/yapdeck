import { rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Message, ModelChoice, ModelState, Session, Upload } from '../shared';
import { socketDir } from './paths';
import { terminalHost } from './terminalHost';
import { parsePrompt } from './prompts';
import { subagentCounts, taskBatch, type TaskEntry } from './subagents';

// The extension is loaded by OMP, not by the bridge. Keep its SDK boundary structural.
interface OmpMessage {
  role: string;
  content?: unknown;
  timestamp: number;
  synthetic?: boolean;
  attribution?: string;
  stopReason?: string;
  errorMessage?: string;
}

interface JournalEntry extends TaskEntry {
  id: string;
  parentId: string | null;
  type: string;
  message?: OmpMessage & TaskEntry['message'];
  configured?: string | null;
}

interface OmpModel {
  id: string;
  provider: string;
  name: string;
  reasoning?: boolean;
  thinking?: { efforts?: string[]; requiresEffort?: boolean; suppressWhenOff?: boolean };
}

interface Context {
  agent: { kind: 'main' | 'sub' };
  models: { current(): OmpModel | undefined; list(): OmpModel[] };
  sessionManager: {
    getCwd(): string;
    getSessionId(): string;
    getSessionName(): string | undefined;
    getLeafId(): string | null;
    getEntry(id: string): JournalEntry | undefined;
  };
  getContextBreakdown(): Promise<{ usedTokens: number; contextWindow: number; thresholdTokens?: number } | undefined>;
  getAsyncJobSnapshot(): { running: { type: string; id: string; agentId?: string }[] } | null;
  isIdle(): boolean;
  hasPendingMessages(): boolean;
  abort(): void;
  shutdown(): void;
}

type Handler = (event: unknown, ctx: Context) => void | Promise<void>;

interface ExtensionAPI {
  getCommands(): { name: string; description?: string }[];
  getThinkingLevel(): string | undefined;
  setModel(model: OmpModel): Promise<boolean>;
  setThinkingLevel(level: string): void;
  on(event: 'session_start', handler: Handler): void;
  on(event: 'session_switch', handler: Handler): void;
  on(event: 'session_branch', handler: Handler): void;
  on(event: 'session_clear', handler: Handler): void;
  on(event: 'session_shutdown', handler: Handler): void;
  on(event: 'agent_start', handler: Handler): void;
  on(event: 'agent_end', handler: (event: {
    messages: readonly OmpMessage[];
    willContinue?: boolean;
  }, ctx: Context) => void): void;
  sendUserMessage(content: string | ({ type: 'text'; text: string } | ({ type: 'image' } & Upload))[]): Promise<void>;
}

interface LiveSession {
  id: string;
  ompId: string;
  ctx: Context;
  requests: Map<string, boolean>;
  photos: Map<string, { token: string; image: Upload }>;
  pending: number;
  turn: number;
  host?: string;
  error?: string;
}

function plainText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const block of content as readonly { type: string; text?: string }[]) {
    if (block.type === 'text' && block.text) text += text ? `\n${block.text}` : block.text;
  }
  return text;
}

function choice(model: OmpModel): ModelChoice {
  const levels = model.thinking?.efforts ?? [];
  const allowOff = !model.thinking?.requiresEffort || model.thinking.suppressWhenOff;
  return {
    selector: `${model.provider}/${model.id}`, name: model.name,
    efforts: model.reasoning ? [...(allowOff ? ['off'] : []), 'auto', ...levels] : [],
  };
}

function currentModel(pi: ExtensionAPI, ctx: Context): ModelState {
  const model = ctx.models.current();
  const level = pi.getThinkingLevel();
  const manager = ctx.sessionManager;
  let id = manager.getLeafId();
  while (id !== null) {
    const entry = manager.getEntry(id);
    if (!entry) break;
    if (entry.type === 'thinking_level_change') {
      if (entry.configured === 'auto') return { model: model && `${model.provider}/${model.id}`, effort: 'auto', effectiveEffort: level };
      break;
    }
    id = entry.parentId;
  }
  return { model: model && `${model.provider}/${model.id}`, effort: level };
}

function branchActivity(ctx: Context) {
  const manager = ctx.sessionManager;
  let compactions = 0;
  function* batches() {
    let id = manager.getLeafId();
    let beforeClear = false;
    while (id !== null) {
      const entry = manager.getEntry(id);
      if (!entry) break;
      id = entry.parentId;
      // The status line counts the full branch, but /clear retires old jobs.
      if (entry.type === 'compaction') compactions++;
      if (entry.type === 'reset_boundary') beforeClear = true;
      if (beforeClear) continue;
      const batch = taskBatch(entry);
      if (batch) yield batch;
    }
  }

  const jobs = ctx.getAsyncJobSnapshot()?.running;
  const live = jobs && new Set<string>();
  if (jobs && live) for (const job of jobs) {
    if (job.type === 'task' || job.agentId) live.add(job.agentId ?? job.id);
  }
  const subagents = subagentCounts(batches(), live);
  return { subagents, compactions };
}

function threadMessages(session: LiveSession): Message[] {
  const manager = session.ctx.sessionManager;
  const messages: Message[] = [];
  const photos: LiveSession['photos'] = new Map();
  let id = manager.getLeafId();
  while (id !== null && messages.length < 40) {
    const entry = manager.getEntry(id);
    // The journal retains older branches and pre-/clear history; neither is live.
    if (!entry || entry.type === 'reset_boundary') break;
    id = entry.parentId;
    const message = entry.message;
    if (entry.type !== 'message' || !message) continue;
    const { role, timestamp } = message;
    if (role !== 'user' && role !== 'assistant') continue;
    if (role === 'user' && (message.synthetic || message.attribution === 'agent')) continue;
    const text = plainText(message.content);
    const tokens: string[] = [];
    if (role === 'user' && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type !== 'image' || !['image/png', 'image/jpeg'].includes(block.mimeType) ||
            typeof block.data !== 'string' || block.data.startsWith('blob:')) continue;
        const key = `${entry.id}:${tokens.length}`;
        const token = session.photos.get(key)?.token ?? crypto.randomUUID();
        photos.set(key, { token, image: block });
        tokens.push(token);
      }
    }
    if (text.trim() || tokens.length) messages.push({ id: entry.id, role, text, time: timestamp, photos: tokens.length ? tokens : undefined });
  }
  session.photos = photos;
  return messages.reverse();
}

const profileFlag = process.argv.indexOf('--profile');
const profile = (profileFlag >= 0 ? process.argv[profileFlag + 1] : process.argv.find(arg => arg.startsWith('--profile='))?.slice(10))
  ?? process.env.OMP_PROFILE ?? '';

function snapshot({ id, ctx, pending, error, turn, host }: LiveSession): Session {
  return {
    id,
    project: basename(ctx.sessionManager.getCwd()) || 'Workspace',
    title: ctx.sessionManager.getSessionName() || (host ? `New session · ${id.slice(0, 6)}` : 'Untitled session'),
    profile, turn, managed: !!host,
    busy: pending > 0 || !ctx.isIdle() || ctx.hasPendingMessages(),
    error,
  };
}

function failure(status: number, error: string, allow?: string): Response {
  return Response.json({ error }, { status, headers: allow ? { Allow: allow } : undefined });
}

export default function yapDeck(pi: ExtensionAPI): void {
  let active: { session: LiveSession; close: () => Promise<void> } | undefined;

  function isLive(session: LiveSession): boolean {
    // OMP mutates the manager before broadcasting a completed switch.
    return active?.session === session && session.ompId === session.ctx.sessionManager.getSessionId();
  }

  async function handle(request: Request, session: LiveSession): Promise<Response> {
    try {
      if (!isLive(session)) return failure(410, 'This session is no longer active');
      const { pathname } = new URL(request.url);
      if (request.method === 'GET' && pathname.startsWith('/photos/')) {
        const key = pathname.slice('/photos/'.length);
        for (const { token, image } of session.photos.values()) {
          if (key === token) return new Response(Buffer.from(image.data, 'base64'), {
            headers: { 'Content-Type': image.mimeType, 'X-Content-Type-Options': 'nosniff' },
          });
        }
        return failure(404, 'Photo unavailable.');
      }
      switch (pathname) {
        case '/':
        case '/thread': {
          if (request.method !== 'GET') return failure(405, 'Method not allowed', 'GET');
          const { host } = session;
          const info = { ...snapshot(session), multimedia: true, workspace: session.ctx.sessionManager.getCwd(), host };
          if (host) {
            const response = await terminalHost(host, `${session.id}/status`);
            if (response?.ok) {
              const status = await response.json() as { busy: boolean; blocked: boolean };
              info.busy ||= status.busy;
              info.blocked = status.blocked;
            }
          }
          if (pathname === '/') return Response.json(info);
          const { ctx } = session;
          const breakdown = await ctx.getContextBreakdown();
          if (!isLive(session)) return failure(410, 'This session is no longer active');
          const context = breakdown && {
            usedTokens: breakdown.usedTokens, contextWindow: breakdown.contextWindow,
            thresholdTokens: breakdown.thresholdTokens ?? null,
          };
          return Response.json({
            ...info, ...currentModel(pi, ctx),
            messages: threadMessages(session), context, ...branchActivity(ctx),
          });
        }
        case '/commands': {
          if (request.method !== 'GET') return failure(405, 'Method not allowed', 'GET');
          return Response.json({
            models: session.ctx.models.list().map(choice),
            commands: pi.getCommands().map(({ name, description }) => ({ name, description: description ?? '' })),
          });
        }
        case '/command': {
          if (request.method !== 'POST') return failure(405, 'Method not allowed', 'POST');
          const { name, args } = await request.json() as { name: string; args: string };
          if (!isLive(session) || snapshot(session).busy) return failure(409, 'Wait for this session to be ready.');
          if (name === 'model') {
            const model = session.ctx.models.list().find(m => `${m.provider}/${m.id}` === args);
            if (!model || !await pi.setModel(model)) return failure(409, 'Model unavailable in this profile.');
          } else if (name === 'effort') {
            const model = session.ctx.models.current();
            if (!model || !choice(model).efforts.includes(args)) return failure(400, 'Unsupported effort for this model.');
            pi.setThinkingLevel(args);
          } else return failure(400, 'This command needs an interactive session.');
          return Response.json({ ok: true });
        }
        case '/ask': {
          if (request.method !== 'POST') return failure(405, 'Method not allowed', 'POST');
          const prompt = parsePrompt(await request.json().catch(() => undefined));
          if (!prompt) return failure(400, 'Invalid message or photos.');
          if (!isLive(session)) return failure(410, 'This session is no longer active');
          const { id, images } = prompt;
          const text = prompt.dictated ? `[dictated] ${prompt.text}` : prompt.text;
          if (!session.requests.has(id)) {
            const queued = snapshot(session).busy;
            // OMP starts an idle turn or steers a busy one when deliverAs is omitted.
            const delivery = pi.sendUserMessage(images ? [
              { type: 'text', text }, ...images.map(({ mimeType, data }) => ({ type: 'image' as const, mimeType, data })),
            ] : text);
            session.requests.set(id, queued);
            session.pending++;
            session.error = undefined;
            void delivery.catch(error => {
              session.error = error instanceof Error ? error.message : String(error);
            }).finally(() => {
              session.pending--;
            });
          }
          return Response.json({ ok: true, queued: session.requests.get(id) });
        }
        case '/close':
          if (request.method !== 'POST') return failure(405, 'Method not allowed', 'POST');
          // OMP owns shutdown. In RPC mode it drains work at the next host
          // command boundary, so acknowledge the request, not process exit.
          setImmediate(() => {
            if (!isLive(session)) return;
            if (!session.ctx.isIdle()) session.ctx.abort();
            session.ctx.shutdown();
          });
          return Response.json({ ok: true, pending: true }, { status: 202 });
        case '/stop':
          if (request.method !== 'POST') return failure(405, 'Method not allowed', 'POST');
          session.ctx.abort();
          return Response.json({ ok: true });
        default:
          return failure(404, 'Not found');
      }
    } catch (error) {
      return failure(500, error instanceof Error ? error.message : String(error));
    }
  }

  async function stop(): Promise<void> {
    const previous = active;
    active = undefined;
    await previous?.close();
  }

  async function start(_event: unknown, ctx: Context): Promise<void> {
    if (ctx.agent.kind !== 'main') return;
    const closing = stop();
    try {
      const id = crypto.randomUUID();
      const path = join(socketDir, `${id}.sock`);
      const session: LiveSession = {
        id, ompId: ctx.sessionManager.getSessionId(), ctx, requests: new Map(), photos: new Map(),
        pending: 0, turn: 0, host: process.env.YAPDECK_HOST,
      };
      const server = Bun.serve({ unix: path, fetch: request => handle(request, session) });
      active = {
        session,
        async close() {
          try {
            await server.stop(true);
          } finally {
            rmSync(path, { force: true });
          }
        },
      };
      if (session.host) {
        const attached = await terminalHost(session.host, 'attach', { id, pid: process.pid });
        if (!attached?.ok) session.host = undefined;
      }
    } finally {
      await closing;
    }
  }

  function clearError(_event: unknown, ctx: Context): void {
    const session = active?.session;
    if (ctx.agent.kind === 'main' && session && isLive(session)) session.error = undefined;
  }

  pi.on('session_start', start);
  pi.on('session_switch', start);
  pi.on('session_branch', start);
  pi.on('session_clear', clearError);
  pi.on('session_shutdown', stop);
  pi.on('agent_start', (event, ctx) => {
    clearError(event, ctx);
    const session = active?.session;
    if (ctx.agent.kind === 'main' && session && isLive(session)) session.turn++;
  });
  pi.on('agent_end', ({ messages, willContinue }, ctx) => {
    const session = active?.session;
    if (willContinue || ctx.agent.kind !== 'main' || !session || !isLive(session)) return;
    const last = messages.findLast(message => message.role === 'assistant' || message.role === 'user');
    if (last?.role === 'assistant' && last.stopReason === 'error') {
      session.error = last.errorMessage || 'OMP could not complete the turn';
    }
  });
}

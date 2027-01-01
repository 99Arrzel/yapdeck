// Dictation streams mono, signed 16-bit little-endian PCM.
export const SAMPLE_RATE = 16_000;
export type DictationEvent =
  | { type: 'ready' | 'done' }
  | { type: 'received'; bytes: number }
  | { type: 'text'; committed: string; partial: string }
  | { type: 'error'; message: string };
export const MAX_IMAGES = 4;
export const MAX_IMAGE_CHARS = 7_000_000;

export type Upload = { mimeType: 'image/jpeg' | 'image/png'; data: string };
export type Prompt = { id: string; text: string; dictated?: boolean; images?: Upload[] };

export type Message = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  time: number;
  photos?: string[];
};

export type ModelState = {
  model?: string;
  effort?: string;
  effectiveEffort?: string;
};
export type ModelChoice = { selector: string; name: string; efforts: string[]; roles?: string[] };
export type SlashCommand = { name: string; description: string; aliases?: string[]; hint?: string; subcommands?: string[] };
export type CommandCatalog = { models: ModelChoice[]; commands: SlashCommand[] };
export type CommandResult = { ok: true; interaction?: string; nextId?: string };

// Giving these TUI commands arguments makes OMP treat them as chat prompts.
const bareCommands = new Set([
  'hotkeys', 'tools', 'context', 'extensions', 'agents', 'hub', 'branch', 'tree', 'temperature',
  'top_k', 'settings', 'plan-review', 'new', 'fresh', 'clear', 'delete', 'retry', 'dirs', 'exit',
  'restart', 'live', 'record', 'pause', 'forget-approvals', 'quit', 'trace', 'share', 'leave',
]);
export const acceptsArguments = (name: string) => !bareCommands.has(name);

export const OMP_SPACE = 'omp';
export type Session = ModelState & {
  id: string;
  project: string;
  title: string;
  busy: boolean;
  error?: string;
  spaceId?: string;
  tab?: string;
  profile?: string;
  terminal?: string;
  managed?: boolean;
  turn?: number;
  blocked?: boolean;
  active?: boolean;
};

export type Space = {
  id: string;
  name: string;
  active: boolean;
  folders: { id: string; label: string; profile: string }[];
};

export type ContextUsage = {
  usedTokens?: number;
  contextWindow?: number;
  thresholdTokens?: number | null; // null means off, undefined means not reported.
  estimated?: boolean;
};
export type Subagents = { running: number; total: number };
export type Thread = Session & {
  messages: Message[];
  images?: Record<string, string>;
  context?: ContextUsage;
  compactions?: number;
  subagents?: Subagents;
};
export type TerminalSpan = {
  start: number; end: number;
  fg?: string; bg?: string; bold?: boolean; italic?: boolean; underline?: boolean;
};
export type TerminalScreen = { text: string; spans?: TerminalSpan[] };
export type TerminalOutput = TerminalScreen & { activity?: string; images?: Record<string, string> };
export type Pairing = { origin: string; token: string };

export const alertEvents = ['started', 'completed', 'failed', 'blocked', 'stopped'] as const;
export type Activity = typeof alertEvents[number];
export type AlertChannel = 'phone' | 'desktop';
export type AlertPreferences = Record<AlertChannel, { enabled: boolean; events: readonly Activity[] }> & {
  quietAtDesk: boolean;
};

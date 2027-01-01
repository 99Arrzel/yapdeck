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

export type Session = {
  id: string;
  project: string;
  title: string;
  busy: boolean;
  error?: string;
  spaceId?: string;
  tab?: string;
  profile?: string;
  terminal?: string;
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

export type Thread = Session & { messages: Message[]; images?: Record<string, string> };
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

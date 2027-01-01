export const MAX_SECONDS = 120;

export type Message = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  time: number;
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
  blocked?: boolean;
  active?: boolean;
};

export type Space = {
  id: string;
  name: string;
  active: boolean;
  folders: { id: string; label: string; profile: string }[];
};

export type Thread = Session & { messages: Message[] };
export type TerminalOutput = { text: string; activity?: string };
export type Pairing = { origin: string; token: string };

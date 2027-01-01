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
};

export type Thread = Session & { messages: Message[] };
export type Pairing = { origin: string; token: string };

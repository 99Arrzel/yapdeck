import type { Message, Prompt, Thread } from '../shared';

export type Outgoing = {
  prompt: Prompt;
  time: number;
  status: 'sending' | 'queued' | 'sent';
};

type Queue = { items: Outgoing[]; seen: Set<string> };
const normalize = (text: string) => text.replace(/\r\n?/g, '\n').trim();

function matches(message: Message, prompt: Prompt) {
  if ((message.photos?.length ?? 0) !== (prompt.images?.length ?? 0)) return false;
  const text = normalize(prompt.text);
  return normalize(message.text) === (prompt.dictated && text ? `[dictated] ${text}` : text);
}

// OMP assigns its own entry IDs. Only a new user entry can settle a local
// send, and it can settle just one, even when two queued prompts are identical.
export class Outbox {
  private readonly queues = new Map<string, Queue>();

  items(session: string) {
    return this.queues.get(session)?.items;
  }

  send(thread: Thread, prompt: Prompt) {
    let queue = this.queues.get(thread.id);
    if (!queue) {
      const seen = new Set<string>();
      for (const message of thread.messages) if (message.role === 'user') seen.add(message.id);
      queue = { items: [], seen };
      this.queues.set(thread.id, queue);
    }
    queue.items = [...queue.items, { prompt, time: Date.now(), status: 'sending' }];
  }

  settle(session: string, id: string, status: 'sent' | 'queued' | 'failed') {
    const queue = this.queues.get(session);
    if (!queue) return false;
    const index = queue.items.findIndex(item => item.prompt.id === id);
    if (index === -1) return false; // The journal beat the HTTP response.
    if (status === 'failed') queue.items = queue.items.filter((_, i) => i !== index);
    else queue.items = queue.items.map((item, i) => i === index ? { ...item, status } : item);
    if (!queue.items.length) this.queues.delete(session);
    return true;
  }

  sync(thread: Thread) {
    const queue = this.queues.get(thread.id);
    if (!queue) return;
    for (const message of thread.messages) {
      if (message.role !== 'user' || queue.seen.has(message.id)) continue;
      queue.seen.add(message.id);
      const match = queue.items.findIndex(item => matches(message, item.prompt));
      if (match >= 0) queue.items = queue.items.filter((_, i) => i !== match);
      if (!queue.items.length) {
        this.queues.delete(thread.id);
        break;
      }
    }
  }

  prune(live: readonly { id: string }[]) {
    for (const [id, queue] of this.queues) {
      if (!live.some(session => session.id === id) && !queue.items.some(item => item.status === 'sending')) this.queues.delete(id);
    }
  }
}

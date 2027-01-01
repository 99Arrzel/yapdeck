import { basename, dirname, join } from 'node:path';
import type { Message } from '../shared';
import { stateDir } from './paths';

const uploads = join(stateDir, 'uploads');
const photoKey = /^[a-f0-9]{32}-[0-3]\.(?:jpg|png)$/;

export function photoPath(id: string, key: string) {
  if (photoKey.test(key)) return join(uploads, `${id}-${key}`);
}

// Only turn this session's own generated file mentions into sent-photo bubbles.
// Don't mutate cached journal messages or expose the workstation's staging paths.
export function projectPrompt(id: string, message: Message): Message {
  if (message.role !== 'user') return message;
  const text = message.text.replace(/^<hc from="[^"]+">([\s\S]*)<\/hc>$/, '$1').replace(/^\u2060/, '');
  const marker = text.lastIndexOf('Attachments:\n@');
  if (marker !== -1 && (!marker || text[marker - 1] === '\n')) {
    const photos: string[] = [];
    const lines = text.slice(marker + 'Attachments:\n'.length).split('\n');
    for (const line of lines) {
      const file = /^@(["'])(.*)\1$/.exec(line)?.[2];
      if (!file || dirname(file) !== uploads) break;
      const key = basename(file).slice(id.length + 1);
      if (photoPath(id, key) !== file) break;
      photos.push(key);
    }
    if (photos.length && photos.length === lines.length) return { ...message, text: text.slice(0, marker).trimEnd(), photos };
  }
  return text === message.text ? message : { ...message, text };
}

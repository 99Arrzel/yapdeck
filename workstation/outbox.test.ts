import { expect, test } from 'bun:test';
import { Outbox } from '../mobile/outbox';
import type { Message, Thread } from '../shared';

const user = (id: string, text: string, photos?: string[]): Message => ({ id, role: 'user', time: 1, text, photos });
const chat = (id: string, ...messages: Message[]): Thread => ({ id, messages, busy: true, project: 'demo', title: 'Demo' });

test('old history and repeat polls cannot absorb a second identical queued prompt', () => {
  const box = new Outbox();
  const old = user('before', 'Again');
  const busy = chat('work', old);
  for (const id of ['first', 'second']) {
    box.send(busy, { id, text: 'Again' });
    box.settle('work', id, 'queued');
  }
  box.sync(chat('work', old, { ...user('reply', 'Again'), role: 'assistant' }));
  expect(box.items('work')?.map(row => row.status)).toEqual(['queued', 'queued']);
  const next = chat('work', old, user('a', 'Again'));
  box.sync(next);
  box.sync(next);
  expect(box.items('work')?.map(row => row.prompt.id)).toEqual(['second']);
  box.sync(chat('work', ...next.messages, user('b', 'Again')));
  expect(box.items('work')).toBeUndefined();
});

test('journal confirmation beats a lost HTTP response, including dictation with photos', () => {
  const box = new Outbox();
  const image = { mimeType: 'image/jpeg' as const, data: 'photo' };
  box.send(chat('one'), { id: 'voice', text: '  Look\r\nhere ', dictated: true, images: [image] });
  box.sync(chat('one', user('unrelated', '[dictated] Look\nhere')));
  expect(box.items('one')?.[0].status).toBe('sending');
  box.sync(chat('one', user('delivered', '[dictated] Look\nhere', ['uploaded'])));
  expect(box.settle('one', 'voice', 'failed')).toBe(false);
  expect(box.items('one')).toBeUndefined();
  box.send(chat('one'), { id: 'photo', text: '', images: [image] });
  box.settle('one', 'photo', 'sent');
  box.sync(chat('one', user('e', '', ['upload'])));
  expect(box.items('one')).toBeUndefined();
});

test('send errors and tab changes affect only the intended prompt', () => {
  const box = new Outbox();
  for (const id of ['first', 'other']) {
    box.send(chat(id), { id: 'a', text: 'Same text' });
    box.settle(id, 'a', 'queued');
  }
  box.send(chat('first'), { id: 'b', text: 'Next' });
  expect(box.settle('first', 'b', 'failed')).toBe(true);
  box.sync(chat('other', user('echo', 'Same text')));
  expect(box.items('first')?.map(row => row.prompt.text)).toEqual(['Same text']);
  expect(box.items('other')).toBeUndefined();
  box.prune([chat('other')]);
  expect(box.items('first')).toBeUndefined();
});

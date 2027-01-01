import { expect, test } from 'bun:test';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJournal } from './journal';

test('tracks branch-specific model and auto effort through appends, reset, and detached usage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yapdeck-journal-'));
  const path = join(dir, 'session.jsonl');
  const append = (...rows: object[]) => appendFile(path, rows.map(row => JSON.stringify(row) + '\n').join(''));
  try {
    await append(
      { type: 'thinking_level_change', id: 'a', parentId: null, configured: 'auto', thinkingLevel: 'high' },
      { type: 'message', id: 'b', parentId: 'a', message: { role: 'assistant', timestamp: 1, model: 'large', provider: 'local', content: 'First' } },
    );
    expect(await readJournal(path)).toMatchObject({ model: 'local/large', effort: 'auto', effectiveEffort: 'high' });
    await append(
      { type: 'model_change', id: 'c', parentId: 'b', model: 'local/small' },
      { type: 'thinking_level_change', id: 'd', parentId: 'c', configured: null, thinkingLevel: 'low' },
      { type: 'reset_boundary', id: 'e', parentId: 'd' },
      { type: 'model_usage', id: 'f', parentId: 'a', activeLeafId: 'e' },
    );
    const reset = await readJournal(path);
    expect(reset).toMatchObject({ model: 'local/small', effort: 'low', messages: [] });
    expect(reset.effectiveEffort).toBeUndefined();
    await append({ type: 'thinking_level_change', id: 'g', parentId: 'b', configured: 'medium', thinkingLevel: 'medium' });
    expect(await readJournal(path)).toMatchObject({ model: 'local/large', effort: 'medium', messages: [{ text: 'First' }] });
  } finally {
    await rm(dir, { recursive: true });
  }
});

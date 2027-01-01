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

test('context is the latest valid turn, drops after compaction, and follows the active branch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yapdeck-context-'));
  const path = join(dir, 'session.jsonl');
  const append = (...rows: object[]) => appendFile(path, rows.map(row => JSON.stringify(row) + '\n').join(''));
  const assistant = (id: string, parentId: string | null, fields: object) =>
    ({ type: 'message', id, parentId, message: { role: 'assistant', timestamp: 1, ...fields } });
  try {
    await append(
      assistant('a', null, { usage: { totalTokens: 900 } }),
      assistant('b', 'a', { contextSnapshot: { promptTokens: 1500, historyRewriteTokensRemoved: 100 }, usage: { output: 40 } }),
      assistant('c', 'b', { stopReason: 'aborted', usage: { totalTokens: 1 } }),
    );
    expect((await readJournal(path)).usedTokens).toBe(1440);
    await append(
      { type: 'compaction', id: 'd', parentId: 'c', tokensBefore: 1440, tokensAfter: 350 },
      { type: 'model_usage', id: 'e', parentId: 'a', activeLeafId: 'd', usage: { totalTokens: 20000 } },
    );
    expect(await readJournal(path)).toMatchObject({ usedTokens: 350, compactions: 1 });
    await append(assistant('f', 'd', { usage: { contextTokens: 528, totalTokens: 800 } }));
    expect((await readJournal(path)).usedTokens).toBe(528);
    await append(
      { type: 'compaction', id: 'f2', parentId: 'f', tokensAfter: 180 },
      { type: 'reset_boundary', id: 'g', parentId: 'f2' },
    );
    const cleared = await readJournal(path);
    expect(cleared.usedTokens).toBeUndefined();
    expect(cleared.compactions).toBe(2);
    await append({ type: 'thinking_level_change', id: 'h', parentId: 'a', thinkingLevel: 'low' });
    expect(await readJournal(path)).toMatchObject({ usedTokens: 900, compactions: 0 });
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('subagent counts reconcile repeated batch results, failures, unrelated jobs and branching', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yapdeck-tasks-'));
  const path = join(dir, 'session.jsonl');
  const append = (...rows: object[]) => appendFile(path, rows.map(row => JSON.stringify(row) + '\n').join(''));
  const batch = (one: string, two: string) => ({ progress: [{ id: 'A', status: one }, { id: 'B', status: two }] });
  const result = (id: string, parentId: string, toolName: string, details: object) =>
    ({ type: 'custom', customType: 'job_result', id, parentId, data: { toolName, result: { details } } });
  try {
    await append({ type: 'message', id: 'a', parentId: null, message: { role: 'toolResult', toolName: 'task', details: batch('pending', 'running') } });
    expect((await readJournal(path)).subagents).toEqual({ running: 2, total: 2 });
    await append(result('b', 'a', 'task', batch('completed', 'running')), result('c', 'b', 'bash', batch('failed', 'failed')));
    expect((await readJournal(path)).subagents).toEqual({ running: 1, total: 2 });
    await append(result('d', 'c', 'task', batch('completed', 'failed')), { type: 'compaction', id: 'e', parentId: 'd' });
    expect((await readJournal(path)).subagents).toEqual({ running: 0, total: 2 });
    await append({ type: 'reset_boundary', id: 'f', parentId: 'e' });
    expect((await readJournal(path)).subagents).toEqual({ running: 0, total: 0 });
    await append({ type: 'message', id: 'g', parentId: 'b', message: { role: 'user', timestamp: 2, content: 'Continue' } });
    expect((await readJournal(path)).subagents).toEqual({ running: 1, total: 2 });
  } finally {
    await rm(dir, { recursive: true });
  }
});

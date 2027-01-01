import type { Subagents } from '../shared';

type TaskResult = { toolName?: unknown; details?: { progress?: unknown } };
export type TaskEntry = {
  type?: unknown;
  customType?: unknown;
  message?: TaskResult;
  data?: { toolName?: unknown; result?: TaskResult };
};

// The spawn receipt and subsequent job_result records can each contain the
// entire batch. Keep only identity and activity, never the task payload.
export type Batch = { id: string; running: boolean }[];
export function taskBatch(entry: TaskEntry): Batch | undefined {
  const result = entry.type === 'custom' && entry.customType === 'job_result' && entry.data?.toolName === 'task'
    ? entry.data.result : entry.type === 'message' && entry.message?.toolName === 'task' ? entry.message : undefined;
  const progress = result?.details?.progress;
  if (!Array.isArray(progress) || !progress.length) return;
  const batch: Batch = [];
  for (const row of progress) {
    if (typeof row?.id === 'string' && row.id && typeof row.status === 'string') {
      batch.push({ id: row.id, running: row.status === 'pending' || row.status === 'running' });
    }
  }
  return batch;
}

// Newest record wins. Live job IDs, when available, also cover a spawn
// before its receipt is committed and agents that have been revived.
export function subagentCounts(newestFirst: Iterable<Batch>, live?: Set<string>): Subagents {
  const seen = live ?? new Set<string>();
  let running = seen.size;
  for (const batch of newestFirst) {
    for (const agent of batch) {
      if (seen.has(agent.id)) continue;
      seen.add(agent.id);
      if (!live && agent.running) running++;
    }
  }
  return { running, total: seen.size };
}

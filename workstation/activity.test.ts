import { expect, test } from 'bun:test';
import type { Session } from '../shared';
import { ActivityTracker } from './activity';

function session(fields: Partial<Session> = {}): Session {
  return { id: 'first', project: 'Workspace', title: 'OMP', busy: false, ...fields };
}

test('does not replay idle completions or stale errors, but reports work already running', () => {
  const tracker = new ActivityTracker();
  const idle = session({ turn: 7 });
  const stale = session({ id: 'stale', error: 'Old failure' });
  const running = session({ id: 'running', busy: true });
  expect(tracker.update([idle, stale, running])).toEqual([{ session: running, event: 'started' }]);
  expect(tracker.update([idle, stale, running])).toEqual([]);

  const newlyBusy = session({ id: 'new', busy: true });
  expect(tracker.update([idle, stale, running, newlyBusy])).toEqual([{ session: newlyBusy, event: 'started' }]);
});

test('reports blocking, resumed work, and subsequent completion once each', () => {
  const tracker = new ActivityTracker();
  const idle = session();
  const running = session({ busy: true });
  const blocked = session({ blocked: true });
  tracker.update([idle]);
  expect(tracker.update([running])).toEqual([{ session: running, event: 'started' }]);
  expect(tracker.update([blocked])).toEqual([{ session: blocked, event: 'blocked' }]);
  expect(tracker.update([{ ...blocked, busy: true }])).toEqual([]);
  expect(tracker.update([running])).toEqual([{ session: running, event: 'started' }]);
  expect(tracker.update([idle])).toEqual([{ session: idle, event: 'completed' }]);
  expect(tracker.update([idle])).toEqual([]);
});

test('reports a failure instead of completion and does not replay it on watch or recovery', () => {
  const tracker = new ActivityTracker();
  const running = session({ busy: true, turn: 1 });
  const failed = session({ error: 'Could not finish', turn: 1 });
  tracker.update([running]);
  expect(tracker.update([failed])).toEqual([{ session: failed, event: 'failed' }]);
  tracker.watch(failed.id);
  expect(tracker.update([failed])).toEqual([]);
  const failedAgain = { ...failed, turn: 2 };
  expect(tracker.update([failedAgain])).toEqual([{ session: failedAgain, event: 'failed' }]);
  expect(tracker.update([session({ turn: 2 })])).toEqual([]);
});

test('watch does not mistake an idle poll for accepted work, even before the first observation', () => {
  const tracker = new ActivityTracker();
  const idle = session({ turn: 12 });
  tracker.watch(idle.id);
  expect(tracker.update([idle])).toEqual([]);
  tracker.watch(idle.id);
  expect(tracker.update([idle])).toEqual([]);
  expect(tracker.update([idle])).toEqual([]);

  const running = session({ busy: true, turn: 13 });
  expect(tracker.update([running])).toEqual([{ session: running, event: 'started' }]);
  const done = session({ turn: 13 });
  expect(tracker.update([done])).toEqual([{ session: done, event: 'completed' }]);
});

test('reports a first-observed failure for a watched request', () => {
  const tracker = new ActivityTracker();
  const failed = session({ error: 'Could not deliver' });
  tracker.watch(failed.id);
  expect(tracker.update([failed])).toEqual([{ session: failed, event: 'failed' }]);
  expect(tracker.update([failed])).toEqual([]);
});

test('reports an idle-to-idle turn advance, but not a reset or newly available counter', () => {
  const tracker = new ActivityTracker();
  const first = session({ turn: 8 });
  const done = session({ turn: 10 });
  tracker.update([first]);
  expect(tracker.update([done])).toEqual([{ session: done, event: 'completed' }]);
  expect(tracker.update([done])).toEqual([]);
  expect(tracker.update([session({ turn: 0 })])).toEqual([]);
  expect(tracker.update([session()])).toEqual([]);
  const newBaseline = session({ turn: 2 });
  expect(tracker.update([newBaseline])).toEqual([]);
  tracker.watch(newBaseline.id);
  const watchedDone = session({ turn: 3 });
  expect(tracker.update([watchedDone])).toEqual([{ session: watchedDone, event: 'completed' }]);
});

test('a missing poll is transient, and only an active session missing twice is reported stopped', () => {
  const tracker = new ActivityTracker();
  const idle = session({ id: 'idle' });
  const running = session({ busy: true });
  tracker.update([running, idle]);
  expect(tracker.update([])).toEqual([]);
  const refreshed = { ...running, title: 'Renamed OMP session' };
  expect(tracker.update([refreshed, idle])).toEqual([]);
  expect(tracker.update([])).toEqual([]);
  expect(tracker.update([])).toEqual([{ session: refreshed, event: 'stopped' }]);
  expect(tracker.update([])).toEqual([]);
  expect(tracker.update([running, idle])).toEqual([{ session: running, event: 'started' }]);
});

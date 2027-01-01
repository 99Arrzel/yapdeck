import type { Session } from '../shared';

export type Activity = 'started' | 'completed' | 'failed' | 'blocked' | 'stopped';

type Phase = 'idle' | 'working' | 'blocked' | 'failed';
type Observation = {
  seen: number;
  phase?: Phase;
  turn?: number;
  activeSession?: Session;
};

function phaseOf(session: Session): Phase {
  if (session.blocked) return 'blocked';
  if (session.busy) return 'working';
  return session.error ? 'failed' : 'idle';
}

function transition(previous: Observation | undefined, phase: Phase, turn: Session['turn']): Activity | undefined {
  const from = previous?.phase;
  const before = previous?.turn;
  const advanced = before !== undefined && turn !== undefined && turn > before;
  switch (phase) {
    case 'working': return from !== 'working' ? 'started' : undefined;
    case 'blocked': return from !== 'blocked' ? 'blocked' : undefined;
    case 'failed': return (previous !== undefined && from !== 'failed') || advanced ? 'failed' : undefined;
    // A phone request alone isn't evidence of work. A newer Herdr turn can
    // prove that work started and finished entirely between two observations.
    case 'idle': return previous?.activeSession !== undefined || advanced ? 'completed' : undefined;
  }
}

export class ActivityTracker {
  private readonly observations = new Map<string, Observation>();
  private poll = 0;

  watch(id: string): void {
    // Keep any observed baseline. If there isn't one yet, an initial error can
    // be reported for this request without replaying errors from other sessions.
    if (!this.observations.has(id)) this.observations.set(id, { seen: this.poll });
  }

  update(sessions: readonly Session[]): { session: Session; event: Activity }[] {
    const poll = ++this.poll;
    const events: { session: Session; event: Activity }[] = [];
    for (const session of sessions) {
      const previous = this.observations.get(session.id);
      const phase = phaseOf(session);
      const event = transition(previous, phase, session.turn);
      if (event) events.push({ session, event });

      const observation: Observation = previous ?? { seen: poll };
      observation.seen = poll;
      observation.phase = phase;
      observation.turn = session.turn;
      observation.activeSession = phase === 'working' || phase === 'blocked' ? session : undefined;
      if (!previous) this.observations.set(session.id, observation);
    }

    for (const [id, observation] of this.observations) {
      if (poll - observation.seen < 2) continue;
      if (observation.activeSession) events.push({ session: observation.activeSession, event: 'stopped' });
      this.observations.delete(id);
    }
    return events;
  }
}

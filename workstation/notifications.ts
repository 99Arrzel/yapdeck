import { ActivityTracker, type Activity } from './activity';
import { destination, phone, setPush, type Phone } from './auth';
import { deliver } from './push';
import { sessions } from './sessions';
import type { Session } from '../shared';

const messages: Record<Activity, string> = {
  started: 'Started working.', completed: 'Finished. Ready for review.', failed: 'Reported an error.',
  blocked: 'Waiting for your input.', stopped: 'Session disappeared while working.',
};

// No prompts, replies, filenames or error details on the lock screen.
function notification(session: Session, event: Activity) {
  const label = [session.profile || 'Personal', session.terminal].filter(Boolean).join(' · ');
  return { title: `YapDeck · ${label}`, body: messages[event], id: event === 'stopped' ? undefined : session.id };
}

let previous: Phone | undefined;
let activity = new ActivityTracker();
function tracker(device?: Phone) {
  if (previous?.digest !== device?.digest || destination(previous?.push) !== destination(device?.push)) {
    activity = new ActivityTracker();
    previous = device;
  }
  return activity;
}

export function watch(id: string) {
  const device = phone();
  if (device?.push) tracker(device).watch(id);
}

// Continue on Linux when iOS suspends the UI. A missed scan is not a session exit.
export async function monitor() {
  try {
    const device = phone();
    const current = tracker(device);
    if (!device?.push) return;
    const snapshot = await sessions();
    const active = phone();
    if (device.digest !== active?.digest || destination(device.push) !== destination(active.push)) return;
    for (const { session, event } of current.update(snapshot.sessions)) {
      void deliver(device.push, notification(session, event)).then(result => {
        if (result === 'expired') setPush(device);
      }).catch(() => console.warn('Could not deliver an agent alert.'));
    }
  } catch {
    console.warn('Could not check agent status for notifications.');
  } finally {
    setTimeout(monitor, 2500);
  }
}

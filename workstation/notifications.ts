import { createHash } from 'node:crypto';
import type { Activity, Session } from '../shared';
import { ActivityTracker } from './activity';
import { accepts, atDesk, defaults, desktopAvailable, notifyDesktop } from './alertRules';
import { phone, setPush, type Phone } from './auth';
import { deliver, testTarget } from './push';
import { sessions } from './sessions';

const messages: Record<Activity, string> = {
  started: 'Started working.', completed: 'Finished. Ready for review.', failed: 'Reported an error.',
  blocked: 'Waiting for your input.', stopped: 'Session disappeared while working.',
};

// No prompts, replies, filenames or error details on the lock screen.
function notification(session: Session, event: Activity) {
  const label = [session.profile || 'Personal', session.terminal].filter(Boolean).join(' · ');
  return { title: `YapDeck · ${label}`, body: messages[event], id: event === 'stopped' ? undefined : session.id };
}

export async function testNotification(device: Phone, channel: unknown) {
  if (channel === 'phone' && device.push) return testTarget(device, device.push, false);
  if (channel === 'desktop') {
    const ok = await notifyDesktop({ title: 'YapDeck', body: 'Test alert · Your PC can receive agent notifications.' });
    return ok ? Response.json({ ok }) : Response.json({ error: 'Linux notifications are unavailable. Check your desktop session.' }, { status: 503 });
  }
  return Response.json({ error: 'Choose a connected device.' }, { status: 400 });
}

async function dispatch(device: Phone, session: Session, event: Activity, isActive: () => Promise<boolean>) {
  const prefs = device.alerts ?? defaults;
  const desktop = desktopAvailable && accepts(prefs, 'desktop', event);
  const mobile = device.push && accepts(prefs, 'phone', event);
  if (!mobile && !desktop) return;
  const alert = notification(session, event);
  if (desktop) {
    const sent = await notifyDesktop(alert).catch(() => false);
    if (!sent) console.warn('Could not deliver a desktop alert.');
    else if (mobile && prefs.quietAtDesk && await isActive()) return;
  }
  if (mobile && device.push) {
    // The opaque routing tag identifies this pairing without sending a host,
    // the credential or the stored verifier through the notification service.
    const source = createHash('sha256').update(device.digest).digest('hex');
    if (await deliver(device.push, { ...alert, source }) === 'expired') setPush(device);
  }
}

let pairing: string | undefined;
let activity = new ActivityTracker();
function tracker(device?: Phone) {
  if (pairing !== device?.digest) {
    activity = new ActivityTracker();
    pairing = device?.digest;
  }
  return activity;
}

export function watch(id: string) {
  const device = phone();
  if (device) tracker(device).watch(id);
}

// Continue on Linux when iOS suspends the UI. A missed scan is not a session exit.
export async function monitor() {
  try {
    const device = phone();
    const current = tracker(device);
    const prefs = device?.alerts ?? defaults;
    const listening = (device?.push && prefs.phone.enabled) || (desktopAvailable && prefs.desktop.enabled);
    if (!device || !listening) {
      pairing = undefined;
      return;
    }
    const snapshot = await sessions();
    const active = phone();
    if (device.digest !== active?.digest) return;
    let desk: Promise<boolean> | undefined;
    const isActive = () => desk ??= atDesk().catch(() => false);
    for (const { session, event } of current.update(snapshot.sessions)) {
      void dispatch(active, session, event, isActive).catch(() => console.warn('Could not deliver an agent alert.'));
    }
  } catch {
    console.warn('Could not check agent status for notifications.');
  } finally {
    setTimeout(monitor, 2500);
  }
}

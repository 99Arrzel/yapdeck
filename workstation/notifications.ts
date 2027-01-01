import { phone, setPush } from './auth';
import { sessions } from './sessions';

async function notify(id: string, failed: boolean) {
  const device = phone();
  if (!device?.push) return;
  const response = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: device.push, title: 'YapDeck', sound: 'default', data: { id },
      body: failed ? 'Check your agent session.' : 'Your agent is ready for review.',
    }), signal: AbortSignal.timeout(10_000),
  });
  const { data } = await response.json() as { data?: { status: string; details?: { error?: string } } };
  if (data?.details?.error === 'DeviceNotRegistered') setPush(device);
  if (data?.status !== 'ok') throw new Error('Push was not accepted by Expo.');
}

// Runs independently of phone polling, including while iOS suspends the UI.
const working = new Set<string>();
export function watch(id: string) {
  if (phone()?.push) working.add(id);
}

export async function monitor() {
  try {
    if (!phone()?.push) {
      working.clear();
      return;
    }
    const snapshot = await sessions();
    for (const session of snapshot.sessions) {
      if (session.busy) working.add(session.id);
      else if (working.delete(session.id)) {
        void notify(session.id, !!session.error).catch(() => console.warn('Could not send completion notification.'));
      }
    }
    for (const id of working) if (!snapshot.sessions.some(s => s.id === id)) working.delete(id);
  } finally {
    setTimeout(monitor, 3000);
  }
}

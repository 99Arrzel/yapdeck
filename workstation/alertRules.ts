import { join } from 'node:path';
import { alertEvents, type Activity, type AlertChannel, type AlertPreferences } from '../shared';
import type { Alert } from './push';

const notify = Bun.which('notify-send');
const dbus = Bun.which('gdbus');
export const desktopAvailable = !!notify && !!(process.env.DBUS_SESSION_BUS_ADDRESS || process.env.XDG_RUNTIME_DIR);
export const activityAvailable = desktopAvailable && !!dbus && /gnome/i.test(process.env.XDG_CURRENT_DESKTOP ?? '');
export const defaults: AlertPreferences = {
  phone: { enabled: true, events: alertEvents },
  desktop: { enabled: false, events: alertEvents },
  quietAtDesk: false,
};

export function parsePreferences(value: unknown): AlertPreferences | undefined {
  if (!value || typeof value !== 'object') return;
  const { phone, desktop, quietAtDesk } = value as AlertPreferences;
  if (typeof quietAtDesk !== 'boolean') return;
  for (const channel of [phone, desktop]) {
    if (typeof channel?.enabled !== 'boolean' || !Array.isArray(channel.events) ||
        channel.events.length > alertEvents.length || (channel.enabled && !channel.events.length) ||
        channel.events.some(event => !alertEvents.includes(event)) || new Set(channel.events).size !== channel.events.length) return;
  }
  return {
    phone: { enabled: phone.enabled, events: phone.events },
    desktop: { enabled: desktop.enabled, events: desktop.events },
    quietAtDesk,
  };
}

export function accepts(preferences: AlertPreferences, channel: AlertChannel, event: Activity) {
  const settings = preferences[channel];
  return settings.enabled && settings.events.includes(event);
}

export async function notifyDesktop(alert: Alert) {
  if (!notify || !desktopAvailable) return false;
  const process = Bun.spawn([notify, '--app-name=YapDeck', '--icon', join(import.meta.dir, '../assets/icon.png'),
    '--', alert.title, alert.body], { timeout: 2500, stdout: 'ignore', stderr: 'ignore' });
  return await process.exited === 0;
}

async function query(service: string, path: string, method: string) {
  const child = Bun.spawn([dbus!, 'call', '--session', '--dest', service, '--object-path', path, '--method', `${service}.${method}`],
    { timeout: 1200, stderr: 'ignore', stdout: 'pipe' });
  const result = await new Response(child.stdout).text();
  return await child.exited === 0 ? result.trim() : '';
}

// Never silence the phone when the screen is locked or activity is unknown.
export function desktopActive(lock: string, idle: string) {
  const ms = /^\(uint64 (\d+),\)$/.exec(idle)?.[1];
  return lock === '(false,)' && ms !== undefined && Number(ms) < 120_000;
}

export async function atDesk() {
  if (!activityAvailable) return false;
  const [lock, idle] = await Promise.all([
    query('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver', 'GetActive'),
    query('org.gnome.Mutter.IdleMonitor', '/org/gnome/Mutter/IdleMonitor/Core', 'GetIdletime'),
  ]);
  return desktopActive(lock, idle);
}

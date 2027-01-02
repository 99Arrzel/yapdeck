import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PushSubscription } from 'web-push';
import type { AlertPreferences } from '../shared';
import { stateDir } from './paths';

const codePath = join(stateDir, 'pairing.json');
const phonePath = join(stateDir, 'phone.json');
const secret = () => randomBytes(32).toString('hex');
const hash = (key: string) => createHash('sha256').update(key).digest('hex');

export type Phone = { digest: string; push?: PushSubscription; alerts?: AlertPreferences };

function save(path: string, value: object) {
  const temp = `${path}.${process.pid}`;
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  renameSync(temp, path);
}

export function invite(keepAlerts = false) {
  const token = secret();
  save(codePath, { digest: hash(token), expires: Date.now() + 300_000, keepFor: keepAlerts ? phone()?.digest : undefined });
  return token;
}

export function redeem(token: string) {
  if (!existsSync(codePath)) return;
  const code = JSON.parse(readFileSync(codePath, 'utf8'));
  if (code.expires <= Date.now() || code.digest !== hash(token)) return;
  rmSync(codePath);
  const key = secret();
  const old = code.keepFor && phone();
  const keep = old && old.digest === code.keepFor;
  save(phonePath, { digest: hash(key), push: keep ? old.push : undefined, alerts: keep ? old.alerts : undefined });
  return key;
}

export function phone(): Phone | undefined {
  if (!existsSync(phonePath)) return;
  const saved: Phone = JSON.parse(readFileSync(phonePath, 'utf8'));
  if (!saved.push?.endpoint) delete saved.push;
  return saved;
}

export function authorize(token: string) {
  const device = phone();
  if (device && device.digest === hash(token)) return device;
}

// Keep the primary workstation credential out of JavaScript and browser storage.
// The visible tag only identifies the pairing. Requests need both it and the cookie.
export const cookieName = '__Host-yapdeck';
export const sourceTag = (device: Phone) => hash(device.digest);
export const pushId = (device: Phone) => device.push && hash(device.push.endpoint);

export function cookieKey(request: Request) {
  return request.headers.get('cookie')?.match(/(?:^|;\s*)__Host-yapdeck=([a-f0-9]{64})(?:;|$)/)?.[1];
}

export function credential(header: string, cookie?: string) {
  if (/^[a-f0-9]{64}$/.test(header)) return header;
  if (cookie && header === `web:${hash(hash(cookie))}`) return cookie;
}

export function setPush(device: Phone, push?: PushSubscription) {
  const current = phone();
  if (current?.digest !== device.digest || current.push?.endpoint !== device.push?.endpoint) return false;
  save(phonePath, { ...current, push });
  return true;
}

export function saveAlerts(device: Phone, alerts: AlertPreferences) {
  const current = phone();
  if (current?.digest !== device.digest) return false;
  save(phonePath, { ...current, alerts });
  return true;
}

export function revoke() {
  rmSync(codePath, { force: true });
  rmSync(phonePath, { force: true });
}

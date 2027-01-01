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

export type Target = string | PushSubscription;
export type Phone = { digest: string; push?: Target; alerts?: AlertPreferences };

function save(path: string, value: object) {
  const temp = `${path}.${process.pid}`;
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  renameSync(temp, path);
}

export function invite() {
  const token = secret();
  save(codePath, { digest: hash(token), expires: Date.now() + 300_000 });
  return token;
}

export function redeem(token: string) {
  if (!existsSync(codePath)) return;
  const code = JSON.parse(readFileSync(codePath, 'utf8'));
  if (code.expires <= Date.now() || code.digest !== hash(token)) return;
  rmSync(codePath);
  const key = secret();
  save(phonePath, { digest: hash(key) });
  return key;
}

export function phone(): Phone | undefined {
  if (existsSync(phonePath)) return JSON.parse(readFileSync(phonePath, 'utf8'));
}

export function authorize(token: string) {
  const device = phone();
  if (device && device.digest === hash(token)) return device;
}

export function destination(target?: Target) {
  return typeof target === 'string' ? target : target?.endpoint;
}

export function setPush(device: Phone, push?: Target) {
  const current = phone();
  if (current?.digest !== device.digest || destination(current.push) !== destination(device.push)) return false;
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

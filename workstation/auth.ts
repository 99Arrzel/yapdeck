import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from './paths';

const codePath = join(stateDir, 'pairing.json');
const phonePath = join(stateDir, 'phone.json');
const secret = () => randomBytes(32).toString('hex');
const hash = (key: string) => createHash('sha256').update(key).digest('hex');

type Phone = { digest: string; push?: string };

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

export function setPush(device: Phone, push?: string) {
  if (phone()?.digest === device.digest) save(phonePath, { ...device, push });
}

export function revoke() {
  rmSync(codePath, { force: true });
  rmSync(phonePath, { force: true });
}

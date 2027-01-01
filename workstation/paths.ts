import { mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const { uid, mode } = statSync(path);
  if (uid !== process.getuid!() || (mode & 0o077)) {
    throw new Error(`Expected a private directory owned by you (chmod 700): ${path}`);
  }
  return path;
}

export const stateDir = privateDirectory(join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'yapdeck'));
export const socketDir = privateDirectory(join(process.env.XDG_RUNTIME_DIR || stateDir, 'yapdeck-sessions'));

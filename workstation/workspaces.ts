import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { OMP_SPACE, type Space } from '../shared';
import { ompEnvironment } from './ompEnvironment';

export function key(...parts: string[]) {
  const hex = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// OMP prefixes generated titles with a terminal-only Nerd Font icon.
export function ompTitle(title: string) {
  return title.trim().replace(/^\p{Co}\s*/u, '');
}

export function profiles() {
  const root = join(homedir(), '.omp/profiles');
  if (!existsSync(root)) return [''];
  return ['', ...readdirSync(root).filter(name => /^[\w.-]+$/.test(name) && name !== '.' && name !== '..' &&
    existsSync(join(root, name, 'agent'))).sort()];
}

export function workspace(agents: { cwd: string; untrusted: boolean; session: { profile?: string } }[], named: string[]) {
  const space: Space = { id: OMP_SPACE, name: 'Oh My Pi', active: false, folders: [] };
  const paths = new Map<string, string>();
  function add(path: string, profile = '') {
    if (!isAbsolute(path)) return;
    const folder = resolve(path);
    const id = key(OMP_SPACE, folder);
    if (paths.has(id) || !statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
    paths.set(id, folder);
    space.folders.push({ id, label: folder.startsWith(`${homedir()}/`) ? `~${folder.slice(homedir().length)}` : folder,
      profile: named.includes(profile) ? profile : '' });
  }
  // A phone selects an opaque ID, never an arbitrary launch path or command.
  add(process.cwd());
  for (const path of process.env.YAPDECK_WORKSPACES?.split(delimiter) ?? []) add(path);
  for (const agent of agents) if (!agent.untrusted) add(agent.cwd, agent.session.profile);
  return { space, paths };
}

export async function launchOmp(folder: string, profile: string) {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'nativeHost.ts'), folder, profile], {
    env: ompEnvironment(profile), detached: true, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore',
  });
  // The PTY owner announces the extension only once it can accept requests.
  // Its lifetime is independent of both the phone and the HTTP bridge.
  const reader = proc.stdout.getReader();
  const deadline = setTimeout(() => proc.kill(), 8000);
  try {
    let line = '';
    while (!line.includes('\n') && line.length < 256) {
      const result = await reader.read();
      if (result.done) break;
      line += Buffer.from(result.value).toString();
    }
    if (!line.trim()) return;
    const { id } = JSON.parse(line);
    if (typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)) return { id };
  } finally {
    clearTimeout(deadline);
    await reader.cancel();
    proc.unref();
  }
}

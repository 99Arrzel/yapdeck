import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

if (process.platform !== 'linux' || process.getuid?.() === 0) throw new Error('Run as your normal Linux desktop user.');
if (process.argv.length !== 2) throw new Error('Usage: bun run autostart');

function run(...argv: string[]) {
  const result = Bun.spawnSync(argv, { stderr: 'inherit' });
  if (result.exitCode !== 0) throw new Error(`${argv.join(' ')} failed`);
  return result.stdout.toString().trim();
}

const root = dirname(import.meta.dir);
const directory = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd/user');
const name = 'yapdeck-bridge.service';
const file = join(directory, name);
const marker = '# Managed by YapDeck. Use systemctl --user edit for overrides.\n';
if (existsSync(file) && !readFileSync(file, 'utf8').startsWith(marker)) {
  throw new Error(`Refusing to overwrite an existing unit: ${file}`);
}

// Capture installed tool directories, not the interactive shell's environment or secrets.
const omp = Bun.which('omp');
if (!omp) throw new Error('Install omp first.');
const paths = new Set([dirname(process.execPath), dirname(omp)]);
for (const tool of ['hc', 'herdr-app', 'node']) {
  const binary = Bun.which(tool);
  if (binary) paths.add(dirname(binary));
}
for (const dir of ['.local/bin', '.cargo/bin']) paths.add(join(homedir(), dir));
const path = [...paths, '/usr/local/bin', '/usr/bin', '/bin'].join(':');

function value(text: string) {
  if (/[\r\n\0]/.test(text)) throw new Error('Unit paths must fit on a single line.');
  return text.replaceAll('%', '%%');
}

// Kill only the bridge on restart, not the detached OMP terminals it launched.
mkdirSync(directory, { recursive: true });
writeFileSync(file, marker + `[Unit]
Description=YapDeck web app and workstation bridge

[Service]
Type=exec
WorkingDirectory=${value(root)}
Environment=${JSON.stringify('PATH=' + value(path))}
EnvironmentFile=-%E/yapdeck/bridge.env
ExecStart=:${JSON.stringify(value(process.execPath))} workstation/server.ts
KillMode=process
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`);
run('systemctl', '--user', 'daemon-reload');
run('systemctl', '--user', 'enable', name);
run('systemctl', '--user', 'restart', name);
console.log(`Enabled and started: ${name}`);
if (run('loginctl', 'show-user', String(process.getuid!()), '-p', 'Linger', '--value') !== 'yes') {
  console.warn('Starts at login. For startup before login, run: loginctl enable-linger "$USER"');
}

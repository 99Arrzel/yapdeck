import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import QRCode from 'qrcode';

const withExpo = process.argv[2] === '--expo-go';
if (process.platform !== 'linux' || process.getuid?.() === 0) throw new Error('Run as your normal Linux desktop user.');
if (process.argv.length > (withExpo ? 3 : 2)) throw new Error('Usage: bun run autostart [--expo-go]');

function run(...argv: string[]) {
  const result = Bun.spawnSync(argv, { stderr: 'inherit' });
  if (result.exitCode !== 0) throw new Error(`${argv.join(' ')} failed`);
  return result.stdout.toString().trim();
}

function executable(name: string) {
  const path = Bun.which(name);
  if (!path) throw new Error(`Install ${name} first.`);
  return path;
}

const root = dirname(import.meta.dir);
const directory = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd/user');
const marker = '# Managed by YapDeck. Use systemctl --user edit for overrides.\n';
const units = new Map<string, string>();
const systemctl = (...args: string[]) => run('systemctl', '--user', ...args);
// Capture installed tool directories, not the interactive shell's environment or secrets.
const paths = new Set([dirname(process.execPath), dirname(executable('omp'))]);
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

function service(description: string, command: string, options: string) {
  return `[Unit]
Description=YapDeck ${description}

[Service]
Type=exec
WorkingDirectory=${value(root)}
Environment=${JSON.stringify('PATH=' + value(path))}
${options}
ExecStart=${command}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
}

// The bridge itself must be the main PID. A detached OMP terminal should not be
// sent SIGTERM when its HTTP bridge is restarted for an update.
units.set('yapdeck-bridge.service', service('workstation bridge',
  `:${JSON.stringify(value(process.execPath))} workstation/server.ts`, 'KillMode=process\nEnvironmentFile=-%E/yapdeck/bridge.env'));
const enabled = ['yapdeck-bridge.service'];
let address: string | undefined;
if (withExpo) {
  address = run('tailscale', 'ip', '-4');
  if (!isIPv4(address)) throw new Error('Connect to Tailscale first.');
  const proxy = join(run('systemd-path', 'systemd-util'), 'systemd-socket-proxyd');
  if (!existsSync(proxy)) throw new Error('Install systemd-socket-proxyd first.');
  if (!existsSync(join(root, 'node_modules/.bin/expo'))) throw new Error('Run bun install first.');
  units.set('yapdeck-expo.service', service('Expo Go server',
    `:${JSON.stringify(value(executable('node')))} node_modules/.bin/expo start --go --localhost --port 8081`,
    `Environment=REACT_NATIVE_PACKAGER_HOSTNAME=${address} EXPO_NO_TELEMETRY=1`));
  // Metro has no flag for binding only to the tailnet. FreeBind allows the
  // socket to start before tailscaled has configured the network interface.
  units.set('yapdeck-tailnet.socket', `[Unit]
Description=YapDeck Expo Go on Tailscale

[Socket]
ListenStream=${address}:8081
FreeBind=yes

[Install]
WantedBy=sockets.target
`);
  units.set('yapdeck-tailnet.service', `[Unit]
Description=YapDeck private Expo Go forwarder
After=yapdeck-expo.service
Requires=yapdeck-expo.service
PartOf=yapdeck-tailnet.socket

[Service]
ExecStart=${proxy} 127.0.0.1:8081
`);
  enabled.push('yapdeck-expo.service', 'yapdeck-tailnet.socket');
}

for (const name of units.keys()) {
  const file = join(directory, name);
  if (existsSync(file) && !readFileSync(file, 'utf8').startsWith(marker)) {
    throw new Error(`Refusing to overwrite an existing unit: ${file}`);
  }
}
mkdirSync(directory, { recursive: true });
for (const [name, content] of units) writeFileSync(join(directory, name), marker + content);
systemctl('daemon-reload');
systemctl('enable', ...enabled);
systemctl('restart', ...enabled);
console.log(`Enabled and started: ${enabled.join(', ')}`);
if (run('loginctl', 'show-user', String(process.getuid!()), '-p', 'Linger', '--value') !== 'yes') {
  console.warn('Starts at login. For startup before login, run: loginctl enable-linger "$USER"');
}
if (address) {
  const url = `exp://${address}:8081`;
  console.log(`Open in Expo Go over Tailscale: ${url}`);
  console.log(await QRCode.toString(url, { type: 'terminal', small: true }));
}

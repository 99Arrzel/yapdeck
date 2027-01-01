import { isAbsolute } from 'node:path';
import type { CommandCatalog, ContextUsage, ModelChoice, SlashCommand } from '../shared';

// RPC omits commands needing the interactive host. These are from OMP's
// builtin slash registry, not canned replacements for the discoverable catalog.
const interactive: SlashCommand[] = [
  { name: 'agents', description: 'Open the agents dashboard' },
  { name: 'branch', description: 'Rewind to a previous message', aliases: ['rewind'] },
  { name: 'btw', description: 'Ask a side question or browse its history', hint: '[question]' },
  { name: 'cleanse', description: 'Find and fix project diagnostics', hint: '[request] [--all]' },
  { name: 'clear', description: 'Clear the conversation context but keep the session' },
  { name: 'collab', description: 'Share this session live via a relay', hint: '[start|view|list|stop|status] [relay URL]', subcommands: ['start', 'view', 'list', 'stop', 'status'] },
  { name: 'copy', description: 'Pick conversation text or code to copy', hint: '[code|cmd|link|local]', subcommands: ['code', 'cmd', 'link', 'local'] },
  {
    name: 'debug', description: 'Open the debug tools selector', hint: '[tool]',
    subcommands: ['open-artifacts', 'performance', 'work', 'dump', 'memory', 'logs', 'system',
      'terminal', 'protocols', 'request', 'raw-sse', 'remote-debugger', 'transcript', 'clear-cache'],
  },
  { name: 'delete', description: 'Delete the current session and start a new one' },
  { name: 'exit', description: 'Exit OMP' },
  { name: 'extensions', description: 'Open the Extension Control Center', aliases: ['status'] },
  { name: 'fork', description: 'Fork this session', hint: '[pane|window|tab]', subcommands: ['pane', 'window', 'tab'] },
  { name: 'git', description: 'Open the git diff, staging, and commit UI', hint: '[revision]' },
  { name: 'hotkeys', description: 'Show keyboard shortcuts' },
  { name: 'hub', description: 'Open the live Agent Hub', aliases: ['subagents'] },
  { name: 'join', description: 'Join a shared collab session', hint: '<link>' },
  { name: 'leave', description: 'Leave the collab session' },
  { name: 'live', description: 'Start realtime voice mode' },
  { name: 'local', description: 'Open a session-local file in the editor', hint: '[name]' },
  { name: 'login', description: 'Log in with an OAuth provider', hint: '[provider|redirect URL]' },
  { name: 'logout', description: 'Log out from an OAuth provider', hint: '[provider]' },
  { name: 'new', description: 'Start a new session' },
  { name: 'omfg', description: 'Turn a complaint into a rule', hint: '<complaint>' },
  { name: 'open', description: 'Open the last link in the browser', hint: '[link]' },
  { name: 'pause', description: 'Pause all agents until resumed' },
  { name: 'plan', description: 'Toggle plan mode', hint: '[prompt]' },
  { name: 'plan-review', description: 'Reopen the latest plan review' },
  { name: 'precise', description: 'Toggle precise mode', hint: '[prompt]' },
  { name: 'queue', description: 'Queue a message for after the agent yields', hint: '<message>' },
  { name: 'quit', description: 'Quit OMP', aliases: ['q'] },
  { name: 'record', description: 'Start or stop recording the terminal screen' },
  { name: 'restart', description: 'Restart OMP and resume this session' },
  { name: 'resume', description: 'Resume a different session', hint: '[session ID|@claude|@codex|@agy]' },
  { name: 'schedule', description: 'Schedule a prompt for later', hint: '[list | cancel <id|all> | <2h30m|14:05|reset> <prompt>]', subcommands: ['list', 'cancel'] },
  { name: 'secrets', description: 'Manage saved and session secrets', hint: '[list|add|rm]', subcommands: ['list', 'add', 'rm'] },
  { name: 'settings', description: 'Open OMP settings' },
  { name: 'setup', description: 'Open provider setup', aliases: ['providers'], hint: '[providers]', subcommands: ['providers'] },
  { name: 'skills', description: 'Find, install, update, or review skills', hint: '<subcommand>', subcommands: ['search', 'install', 'installed', 'update', 'learned', 'forget'] },
  { name: 'tree', description: 'Navigate the session tree' },
  { name: 'vibe', description: 'Toggle vibe mode', hint: '[prompt]' },
];

// OMP bundles these outside its builtin slash registry. --no-tools disables
// their loaders along with third-party executable commands.
const bundled: SlashCommand[] = [
  { name: 'annotate', description: 'Annotate a diff, file, reply, or other text', hint: '[last|session|code-review [focus]|file path|"prompt text"]', subcommands: ['last', 'session', 'code-review'] },
  { name: 'autoresearch', description: 'Toggle autonomous benchmark iteration', hint: '[goal|off|clear]', subcommands: ['off', 'clear'] },
  { name: 'green', description: 'Generate a prompt to fix CI failures' },
  { name: 'review', description: 'Launch interactive code review', hint: '[directory] [ref|#PR|!MR] [instructions]' },
];

export function validCommandName(name: string): boolean {
  // One slash token, optionally namespaced (e.g. skill:my-skill).
  return /^[a-z\d_][\w.-]*(?::[a-z\d_][\w.-]*)*$/i.test(name);
}

const lifetime = 15_000;
const capacity = 24;
const timeout = 6500;
const requests = [
  { id: 'a', type: 'get_available_commands' },
  { id: 'b', type: 'get_model_picker', limit: 10_000 },
];
const stdin = new Blob([requests.map(item => JSON.stringify(item)).join('\n') + '\n']);
const stateRequest = new Blob(['{"id":"state","type":"get_state"}\n']);
const sessionEnv = /^(?:OMPCODE$|(?:OMP|PI)_(?:PROFILE$|SESSION(?:_|$)|CODING_AGENT_SESSION_DIR$|CONFIG_FILES$|TOOL_CALL_|TOUCH_|TERMINAL_|PARENT_|SUBAGENT_|BASH_SESSION$)|HERDR_|TERN_|OSC7577_|TMUX(?:_|$)|CMUX_|KITTY_WINDOW_ID$|TERM_SESSION_ID$|WT_SESSION$|PWD$|OLDPWD$)/;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function names(values: unknown, property?: 'name' | 'role'): string[] {
  if (!Array.isArray(values)) return [];
  const result: string[] = [];
  for (const entry of values) {
    const name: unknown = property ? record(entry)?.[property] : entry;
    if (typeof name === 'string' && validCommandName(name)) result.push(name);
  }
  return result;
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function command(row: Record<string, unknown>): SlashCommand | undefined {
  const { name } = row;
  if (typeof name !== 'string' || !validCommandName(name)) return;
  const hint = string(record(row.input)?.hint);
  const aliases = names(row.aliases);
  const subcommands = names(row.subcommands, 'name');
  return {
    name, description: string(row.description) ?? '',
    ...(hint ? { hint } : {}),
    ...(aliases.length ? { aliases } : {}),
    ...(subcommands.length ? { subcommands } : {}),
  };
}

function model(value: unknown): ModelChoice | undefined {
  const row = record(value);
  if (!row) return;
  const { provider, id } = row;
  if (typeof provider !== 'string' || !validCommandName(provider) ||
      typeof id !== 'string' || !id || /[\s\p{C}]/u.test(id)) return;
  const roles = names(row.roles, 'role');
  return {
    selector: `${provider}/${id}`, name: string(row.name) ?? id, efforts: names(row.thinking),
    ...(roles.length ? { roles } : {}),
  };
}

function parse(output: string, untrusted: boolean): CommandCatalog {
  let commandRows: unknown[] | undefined;
  let modelRows: unknown[] | undefined;
  for (const line of output.split('\n')) {
    if (!line.startsWith('{')) continue;
    let decoded: unknown;
    try { decoded = JSON.parse(line); } catch { continue; }
    const response = record(decoded);
    if (response?.type !== 'response' || response.success !== true) continue;
    const data = record(response.data);
    if (response.id === 'a' && response.command === 'get_available_commands' && Array.isArray(data?.commands)) {
      commandRows = data.commands;
    } else if (response.id === 'b' && response.command === 'get_model_picker' && Array.isArray(data?.rows)) {
      modelRows = data.rows;
    }
  }
  if (!commandRows || !modelRows) throw new Error('OMP did not return the command and model catalog.');

  const commands = new Map<string, SlashCommand>();
  const reserved = new Set<string>();
  for (const item of interactive) {
    commands.set(item.name, item);
    reserved.add(item.name);
    for (const alias of item.aliases ?? []) reserved.add(alias);
  }
  if (!untrusted) for (const item of bundled) {
    commands.set(item.name, item);
    reserved.add(item.name);
  }
  for (const value of commandRows) {
    const row = record(value);
    if (!row) continue;
    const item = command(row);
    if (item && (row.source === 'builtin' || !reserved.has(item.name))) commands.set(item.name, item);
  }
  const models: ModelChoice[] = [];
  for (const value of modelRows) {
    const item = model(value);
    if (item) models.push(item);
  }
  // The text-mode descriptions describe the RPC response, not these phone pickers.
  const modelCommand = commands.get('model');
  if (modelCommand) modelCommand.description = 'Switch model for this session';
  const effortCommand = commands.get('effort');
  if (effortCommand) effortCommand.description = 'Change reasoning effort';
  return { models, commands: [...commands.values()] };
}

async function rpc(cwd: string, profile: string, untrusted: boolean, input: Blob, model?: string) {
  if (!isAbsolute(cwd)) throw new Error('Expected an absolute OMP working directory.');
  const omp = Bun.which('omp');
  if (!omp) throw new Error('OMP is not installed.');
  const env: Record<string, string> = { OMP_PROFILE: profile };
  for (const name in process.env) {
    const value = process.env[name];
    if (value !== undefined && !sessionEnv.test(name)) env[name] = value;
  }
  // --no-tools prevents MCP processes, custom command modules and extension
  // factories, but still lets OMP discover declarative commands and skills.
  const args = [
    omp, '--mode', 'rpc', '--no-session', '--no-ui', '--no-title', '--no-lsp',
    '--no-tools', '--no-extensions', '--allow-home',
  ];
  if (model) args.push(`--model=${model}`);
  if (untrusted) args.push('--untrusted-project', '--cwd', cwd);
  const proc = Bun.spawn(args, {
    // Starting outside the untrusted project prevents loading its launch .env.
    cwd: untrusted ? '/' : cwd, env, stdin: input, stdout: 'pipe', stderr: 'ignore',
    timeout, killSignal: 'SIGKILL',
  });
  const [code, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
  if (code !== 0) throw new Error('OMP could not load the session configuration.');
  return output;
}

function cachedLookup<T>(ttl: number) {
  const cache = new Map<string, { value: T; expiry: number }>();
  const pending = new Map<string, Promise<T>>();
  return async (key: string, load: () => Promise<T>) => {
    const cached = cache.get(key);
    if (cached && cached.expiry > performance.now()) return cached.value;
    if (cached) cache.delete(key);
    const existing = pending.get(key);
    if (existing) return existing;
    if (pending.size >= 4) throw new Error('Too many simultaneous OMP configuration requests.');
    const request = load().then(value => {
      cache.set(key, { value, expiry: performance.now() + ttl });
      if (cache.size > capacity) cache.delete(cache.keys().next().value!);
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}

const catalogs = cachedLookup<CommandCatalog>(lifetime);
export function commandCatalog(cwd: string, profile: string, untrusted: boolean): Promise<CommandCatalog> {
  return catalogs(JSON.stringify([cwd, profile, untrusted]), async () =>
    parse(await rpc(cwd, profile, untrusted, stdin), untrusted));
}

// Unextended Herdr tabs have no live SDK socket. Ask a stateless OMP for
// model policy only, never for the usage of its own empty conversation.
const limits = cachedLookup<ContextUsage | undefined>(5 * 60_000);
export function contextLimits(cwd: string, profile: string, untrusted: boolean, model: string) {
  return limits(JSON.stringify([cwd, profile, untrusted, model]), async () => {
    let selector = model;
    if (!model.includes('/')) {
      const { models } = await commandCatalog(cwd, profile, untrusted);
      const match = models.find(m => m.name === model || m.name.replace(/^Claude /, '') === model);
      if (!match) return;
      selector = match.selector;
    }
    if (!/^[\w.-]+\/[^\s\p{C}]+$/u.test(selector)) return;
    const output = await rpc(cwd, profile, untrusted, stateRequest, selector);
    for (const line of output.split('\n')) {
      if (!line.startsWith('{')) continue;
      let response;
      try { response = JSON.parse(line); } catch { continue; }
      if (response?.id !== 'state' || !response.success || response.command !== 'get_state') continue;
      const state = response.data;
      const current = state?.model;
      if (!current || `${current.provider}/${current.id}` !== selector || !(current.contextWindow > 0)) return;
      const { contextWindow } = current;
      const trigger = state.compactionBoundaries?.thresholdPercent;
      const thresholdTokens = state.autoCompactionEnabled === false ? null :
        typeof trigger === 'number' && trigger > 0 && trigger <= 100 ? Math.round(contextWindow * trigger / 100) : undefined;
      return { contextWindow, thresholdTokens };
    }
  });
}

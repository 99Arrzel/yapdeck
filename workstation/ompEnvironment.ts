// The bridge can itself have been started by an OMP tool. Its session,
// terminal control channels and profile must not leak into another agent.
const inheritedSession = /^(?:OMPCODE$|(?:OMP|PI)_(?:PROFILE$|SESSION(?:_|$)|CODING_AGENT_SESSION_DIR$|CONFIG_FILES$|TOOL_CALL_|TOUCH_|TERMINAL_|PARENT_|SUBAGENT_|BASH_SESSION$)|YAPDECK_HOST$|HC_|HERDR_|TERN_|OSC7577_|TMUX(?:_|$)|CMUX_|KITTY_WINDOW_ID$|TERM_(?:SESSION_ID|PROGRAM|PROGRAM_VERSION)$|WT_SESSION$|NODE_CHANNEL_|PWD$|OLDPWD$)/;

export function ompEnvironment(profile: string) {
  const env: Record<string, string> = { OMP_PROFILE: profile };
  for (const name in process.env) {
    const value = process.env[name];
    if (value !== undefined && !inheritedSession.test(name)) env[name] = value;
  }
  return env;
}

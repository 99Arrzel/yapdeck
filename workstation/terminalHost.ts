import { join } from 'node:path';
import { socketDir } from './paths';

// The host rejects IDs from an earlier conversation, including after /new.
export async function terminalHost(host: string, path: string, input?: object) {
  if (!/^[a-f0-9-]{36}$/.test(host)) return;
  try {
    return await fetch(`http://localhost/${path}`, {
      unix: join(socketDir, `${host}.pty`), redirect: 'error',
      method: input ? 'POST' : 'GET', body: input && JSON.stringify(input),
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(path.endsWith('/command') ? 11_000 : 1500),
    });
  } catch {
    // The OMP process or its PTY may have exited during a request.
    return undefined;
  }
}

import { join } from 'node:path';
import { output, shellPolicy, staticFiles, versionHeader, versions } from './pwa/layout';

const scriptType = 'text/javascript; charset=utf-8';

export function webAsset(path: string): Response | undefined {
  const shell = path === '/';
  const worker = path === '/sw.js';
  const bundle = /^\/app-([a-f0-9]{64})\.js$/.exec(path)?.[1];
  const type = shell ? 'text/html; charset=utf-8' : worker || bundle ? scriptType : staticFiles[path]?.[1];
  if (!type) return;

  const releases = versions();
  const version = bundle ? releases.find(id => id === bundle) : releases[0];
  if (!version) return;
  const filename = shell ? 'index.html' : bundle ? 'app.js' : path.slice(1);

  const headers = new Headers({
    'Content-Type': type,
    'Cache-Control': bundle ? 'public, max-age=31536000, immutable' : 'no-store',
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    [versionHeader]: version,
  });
  if (shell || worker) headers.set('Content-Security-Policy', shellPolicy);
  return new Response(Bun.file(join(output, version, filename)), { headers });
}

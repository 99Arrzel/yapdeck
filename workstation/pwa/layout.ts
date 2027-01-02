import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const project = resolve(import.meta.dir, '../..');
export const output = join(project, 'dist/pwa');
export const versionHeader = 'X-YapDeck-Web-Version';
export const shellPolicy = [
  "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
  "script-src 'self' blob:", "worker-src 'self'", "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' https: wss:", "img-src 'self' https: blob: data:", "media-src 'self' blob:",
  "font-src 'self'", "frame-src 'self'", "manifest-src 'self'",
].join('; ');

export const staticFiles: Record<string, readonly [source: string, type: string]> = {
  '/manifest.webmanifest': ['workstation/pwa/manifest.webmanifest', 'application/manifest+json'],
  '/shell.css': ['workstation/pwa/shell.css', 'text/css; charset=utf-8'],
  '/icon-180.png': ['workstation/pwa/icon-180.png', 'image/png'],
  '/icon-192.png': ['workstation/pwa/icon-192.png', 'image/png'],
  '/icon-512.png': ['workstation/pwa/icon-512.png', 'image/png'],
  '/regular.ttf': ['assets/fonts/JetBrainsMonoNerdFontMono-Regular.ttf', 'font/ttf'],
  '/bold.ttf': ['assets/fonts/JetBrainsMonoNerdFontMono-Bold.ttf', 'font/ttf'],
};

export function versions(): string[] {
  try {
    return readFileSync(join(output, 'current'), 'utf8').trimEnd().split('\n').filter(id => /^[a-f0-9]{64}$/.test(id));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

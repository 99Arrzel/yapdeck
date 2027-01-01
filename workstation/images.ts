import { constants, type Stats } from 'node:fs';
import { lstat, open, readlink, realpath, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { iterateImageRefs } from '../media';

const maxBytes = 8 * 1024 * 1024;
const maxSources = 256;
const maxResults = 128;
const maxSessions = 32;
const maxStreams = maxSources;
const maxPath = 4096;
const chunkSize = 64 * 1024;

interface ImagePath {
  path: string;
  real: string;
  stat: Stats;
}
interface RegisteredImage extends ImagePath {
  token: string;
}
interface SessionImages {
  cwd: string;
  root: string;
  paths: Map<string, RegisteredImage>;
  tokens: Map<string, RegisteredImage>;
}
interface OpenImage {
  file: FileHandle;
  header: Buffer;
  mime: string;
}

const sessions = new Map<string, SessionImages>();
let streams = 0;

function inWorkspace(root: string, path: string) {
  const child = relative(root, path);
  return child !== '' && !isAbsolute(child) && !child.split(sep).some(part => part.startsWith('.'));
}

function localSource(src: string) {
  return src.length > 0 && src.length <= maxPath && !src.startsWith('//') &&
    !/^[a-z][a-z\d+.-]*:/i.test(src) && !/[\x00-\x1f\x7f]/.test(src) &&
    !/(?:^|\/)\.\.(?:\/|$)/.test(src);
}

function unavailable(error: unknown) {
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'ENOENT': case 'ENOTDIR': case 'ELOOP': case 'EACCES':
    case 'EPERM': case 'ENAMETOOLONG': case 'ENXIO': return true;
    default: return false;
  }
}

function usable(stat: Stats) {
  // A hard link could alias a hidden or out-of-workspace file without a symlink.
  return stat.isFile() && stat.nlink === 1 && stat.size >= 6 && stat.size <= maxBytes;
}

function sameFile(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

async function inspectPath(root: string, path: string): Promise<ImagePath | undefined> {
  try {
    const real = await realpath(path);
    if (!inWorkspace(root, real)) return;
    const stat = await lstat(real);
    if (usable(stat)) return { path, real, stat };
  } catch (error) {
    if (!unavailable(error)) throw error;
  }
}

function imageMime(header: Buffer) {
  if (header.length >= 16 && header.readBigUInt64BE(0) === 0x89504e470d0a1a0an &&
    header.readUInt32BE(8) === 13 && header.toString('latin1', 12, 16) === 'IHDR') return 'image/png';
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return 'image/jpeg';
  const gif = header.toString('latin1', 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  if (header.length >= 16 && header.toString('latin1', 0, 4) === 'RIFF' &&
    /^WEBPVP8[ LX]$/.test(header.toString('latin1', 8, 16))) return 'image/webp';
}

async function openImage(image: ImagePath): Promise<OpenImage | undefined> {
  let file: FileHandle | undefined;
  try {
    file = await open(image.real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    // Check the opened descriptor, not just the path: a parent could have been swapped after realpath().
    if (await readlink(`/proc/self/fd/${file.fd}`) !== image.real) return;
    const stat = await file.stat();
    if (!usable(stat) || !sameFile(stat, image.stat)) return;
    const header = Buffer.allocUnsafe(Math.min(16, stat.size));
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (bytesRead !== header.length) return;
    const mime = imageMime(header);
    if (!mime) return;
    const result = { file, header, mime };
    file = undefined;
    return result;
  } catch (error) {
    if (!unavailable(error)) throw error;
  } finally {
    await file?.close();
  }
}

async function workspace(id: string, cwd: string): Promise<SessionImages | undefined> {
  if (!isAbsolute(cwd)) return;
  cwd = resolve(cwd);
  let root: string;
  try { root = await realpath(cwd); }
  catch (error) {
    if (!unavailable(error)) throw error;
    return;
  }
  const previous = sessions.get(id);
  const images = previous?.root === root && previous.cwd === cwd ? previous : {
    cwd, root, paths: new Map(), tokens: new Map(),
  };
  sessions.delete(id);
  sessions.set(id, images);
  if (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value!);
  return images;
}

function remember(images: SessionImages, image: ImagePath) {
  const previous = images.paths.get(image.path);
  const entry = previous?.real === image.real && sameFile(previous.stat, image.stat) ? previous : {
    ...image, token: crypto.randomUUID(),
  };
  if (previous && previous !== entry) images.tokens.delete(previous.token);
  images.paths.delete(image.path);
  images.paths.set(image.path, entry);
  images.tokens.set(entry.token, entry);
  if (images.paths.size > maxSources) {
    const oldest = images.paths.values().next().value!;
    images.paths.delete(oldest.path);
    images.tokens.delete(oldest.token);
  }
  return entry.token;
}

async function registerPath(images: SessionImages, src: string) {
  const path = resolve(images.cwd, src);
  if (!inWorkspace(images.cwd, path) && !inWorkspace(images.root, path)) return;
  const image = await inspectPath(images.root, path);
  if (!image) return;
  const cached = images.paths.get(path);
  if (cached?.real !== image.real || !sameFile(cached.stat, image.stat)) {
    const opened = await openImage(image);
    if (!opened) return;
    await opened.file.close();
  }
  return remember(images, image);
}

function decodedPath(src: string) {
  if (!src.includes('%')) return;
  try {
    const decoded = decodeURIComponent(src);
    if (decoded !== src) return decoded;
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
  }
}

export async function registerImages(id: string, cwd: string, texts: string[]): Promise<Record<string, string>> {
  const result: Record<string, string> = Object.create(null);
  const seen = new Set<string>();
  let images: SessionImages | undefined;
  let count = 0;
  for (let i = texts.length - 1; i >= 0; i--) {
    for (const { src } of iterateImageRefs(texts[i])) {
      if (!localSource(src) || seen.has(src)) continue;
      seen.add(src);
      images ??= await workspace(id, cwd);
      if (!images) return result;
      let token = await registerPath(images, src);
      if (!token) {
        const decoded = decodedPath(src);
        if (decoded && localSource(decoded)) token = await registerPath(images, decoded);
      }
      if (token) {
        result[src] = token;
        count++;
      }
      if (count >= maxResults || seen.size >= maxSources) return result;
    }
  }
  return result;
}

function missing() {
  return Response.json({ error: 'Image unavailable.' }, { status: 404 });
}

function streamImage({ file, header, mime }: OpenImage, size: number) {
  let offset = 0;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= file.close().finally(() => { streams--; });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!offset) {
          controller.enqueue(header);
          offset = header.length;
        } else {
          const bytes = Buffer.allocUnsafe(Math.min(chunkSize, size - offset));
          const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
          if (closing) return;
          if (!bytesRead) throw new Error('Image changed while reading.');
          controller.enqueue(bytesRead === bytes.length ? bytes : bytes.subarray(0, bytesRead));
          offset += bytesRead;
        }
        if (offset === size) {
          controller.close();
          await close();
        }
      } catch (error) {
        await close();
        throw error;
      }
    },
    cancel: close,
  });
  return new Response(body, { headers: {
    'Content-Type': mime, 'Content-Length': String(size), 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'no-store',
  } });
}

export async function serveImage(id: string, token: string): Promise<Response> {
  const images = sessions.get(id);
  const entry = images?.tokens.get(token);
  if (!images || !entry) return missing();
  const image = await inspectPath(images.root, entry.path);
  if (image?.real !== entry.real || !sameFile(image.stat, entry.stat)) return missing();
  return sendFile(image);
}

export async function servePhoto(path: string) {
  const image = await inspectPath(dirname(path), path);
  return image?.real === path ? sendFile(image) : missing();
}

async function sendFile(image: ImagePath) {
  if (streams >= maxStreams) return Response.json({ error: 'Too many active image requests.' }, { status: 503 });
  streams++;
  let opened: OpenImage | undefined;
  try {
    opened = await openImage(image);
    return opened ? streamImage(opened, image.stat.size) : missing();
  } finally {
    if (!opened) streams--;
  }
}

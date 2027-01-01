import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_SECONDS } from '../shared';

// iOS may finalize the MP4 header at the end. FFmpeg needs seekable input.
async function decode(clip: ArrayBuffer) {
  const directory = await mkdtemp(join(tmpdir(), 'yapdeck-'));
  try {
    const input = join(directory, 'clip');
    await Bun.write(input, clip);
    const proc = Bun.spawn([
      'ffmpeg', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
      '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,wav',
      '-i', input, '-map', '0:a:0', '-t', String(MAX_SECONDS + 1),
      '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
    ], { stdout: 'pipe', stderr: 'ignore', timeout: 15_000 });
    const wav = await new Response(proc.stdout).arrayBuffer();
    if (await proc.exited || wav.byteLength < 100) return null;
    return wav;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function problem(error: string, status: number) {
  return Response.json({ error }, { status });
}

export async function transcribe(clip: ArrayBuffer) {
  if (!clip.byteLength) return problem('Empty recording. Try again.', 400);
  if (!Bun.which('ffmpeg')) return problem('Install ffmpeg on the workstation.', 503);
  const wav = await decode(clip);
  if (!wav) return problem('Could not read this recording. Try again.', 422);
  if (wav.byteLength > (MAX_SECONDS + 0.5) * 32000) return problem('Recording exceeded two minutes.', 413);

  const config = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'voice-dictate/config.toml');
  try {
    const { server } = Bun.TOML.parse(await Bun.file(config).text()) as {
      server?: { port?: number; token?: string };
    };
    if (!server?.token) return problem('Configure the voice-dictate server token on Linux.', 503);
    const result = await fetch(`http://127.0.0.1:${Number(server.port ?? 8765)}/transcribe`, {
      method: 'POST', body: wav, redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'audio/wav' },
    });
    if (!result.ok) return problem(`voice-dictate returned ${result.status}. Check the workstation.`, 502);
    const { text } = await result.json() as { text: string };
    if (!text?.trim()) return problem('Nothing heard. Move closer and try again.', 422);
    return Response.json({ text: text.trim() });
  } catch {
    return problem('Check voice-dictate and its config on the workstation.', 503);
  }
}

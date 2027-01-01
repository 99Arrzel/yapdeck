import { homedir } from 'node:os';
import { join } from 'node:path';
import { SAMPLE_RATE } from '../shared';

type Recognize = (audio: Blob, signal: AbortSignal) => Promise<string>;
export type Transcriber = { preview?: Recognize; finalize: Recognize };

export function pcmWave(pcm: Uint8Array<ArrayBuffer>): Blob {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  view.setUint32(0, 0x52494646); // RIFF
  view.setUint32(4, 36 + pcm.byteLength, true);
  view.setUint32(8, 0x57415645); // WAVE
  view.setUint32(12, 0x666d7420); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461); // data
  view.setUint32(40, pcm.byteLength, true);
  return new Blob([header, pcm], { type: 'audio/wav' });
}

async function recognize(
  url: string, body: Blob | FormData, signal: AbortSignal, timeout: number, headers?: HeadersInit,
) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST', body, headers, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
  } catch {
    throw new Error('Check that voice-dictate is running on the workstation.');
  }
  if (!response.ok) {
    throw new Error(`voice-dictate returned ${response.status}. Check the workstation.`);
  }
  const result = await response.json().catch(() => null) as { text?: unknown } | null;
  if (typeof result?.text !== 'string') {
    throw new Error('voice-dictate did not return a transcript.');
  }
  return result.text.trim();
}

export async function openTranscriber(): Promise<Transcriber> {
  const path = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'voice-dictate/config.toml');
  let config: {
    server?: { port?: number; token?: string };
    opensky?: { enabled?: boolean; port?: number };
  };
  try {
    config = Bun.TOML.parse(await Bun.file(path).text()) as typeof config;
  } catch {
    throw new Error('Check the voice-dictate config on the workstation.');
  }

  const token = config.server?.token;
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('Configure the voice-dictate server token on the workstation.');
  }
  const remote = `http://127.0.0.1:${Number(config.server?.port ?? 8765)}/transcribe`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'audio/wav' };
  const finalize: Recognize = (audio, signal) => recognize(remote, audio, signal, 60_000, headers);
  if (!config.opensky?.enabled) return { finalize };

  // /transcribe saves dictation history and applies cleanup/vocabulary. Only send
  // speculative audio to the loopback Opensky endpoint, which does neither.
  const opensky = `http://127.0.0.1:${Number(config.opensky.port ?? 8178)}/inference`;
  return {
    finalize,
    preview(audio, signal) {
      const form = new FormData();
      form.set('file', audio, 'speech.wav');
      return recognize(opensky, form, signal, 15_000);
    },
  };
}

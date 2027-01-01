import { AudioModule, requestRecordingPermissionsAsync, setAudioModeAsync, type AudioStream } from 'expo-audio';
import { AppState } from 'react-native';
import { SAMPLE_RATE } from '../shared';

const INTERRUPTED = 'Microphone recording was interrupted.';
const STALL_MS = 1500;
const MIN_BATCH_BYTES = SAMPLE_RATE * 2 * 0.06;
// Expo deactivates the session 100 ms after stop without checking for another AudioStream.
const RESTART_DELAY_MS = 125;
let inUse = false;
let restartAt = 0;
let restorePlayback: Promise<void> | undefined;

export async function openMicrophone(
  samples: (pcm: ArrayBuffer) => void,
  interrupted: (reason: string) => void,
  signal: AbortSignal,
): Promise<() => void> {
  signal.throwIfAborted();
  if (inUse) throw new Error('The microphone is already in use.');
  if (!AudioModule.AudioStream) throw new Error('Live microphone capture requires an up-to-date SDK 58 app.');
  inUse = true;

  return new Promise<() => void>((resolve, reject) => {
    let stream: AudioStream | undefined;
    let starting = true;
    let closed = false;
    let lastSamplesAt = 0;
    let watchdog: number | undefined;
    let shortBlocks: ArrayBuffer[] | undefined;
    let pendingBytes = 0;
    const subscriptions: { remove(): void }[] = [];

    function flush() {
      const blocks = shortBlocks;
      if (!blocks) return;
      const size = pendingBytes;
      shortBlocks = undefined;
      pendingBytes = 0;
      if (blocks.length === 1) return samples(blocks[0]);
      const pcm = new Uint8Array(size);
      let offset = 0;
      for (const block of blocks) {
        pcm.set(new Uint8Array(block), offset);
        offset += block.byteLength;
      }
      samples(pcm.buffer);
    }

    function release() {
      try {
        if (!stream) return;
        try {
          stream.stop();
        } finally {
          restartAt = performance.now() + RESTART_DELAY_MS;
          stream.release();
          stream = undefined;
          // AudioStream switches AVAudioSession to record-only; restore reply playback.
          restorePlayback = setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true })
            .catch(error => console.warn('Could not restore audio playback.', error));
        }
      } finally {
        inUse = false;
      }
    }

    function close(keepTail: boolean) {
      if (closed) return;
      closed = true;
      signal.removeEventListener('abort', abort);
      clearInterval(watchdog);
      for (const subscription of subscriptions) subscription.remove();
      // Calling native stop/release during async start can race the engine's creation.
      if (!starting) release();
      if (keepTail) flush();
      else shortBlocks = undefined;
    }

    function abort() {
      close(false);
      reject(signal.reason);
    }

    function interrupt(reason = INTERRUPTED) {
      if (closed) return;
      close(!starting);
      if (starting) reject(new Error(reason));
      else interrupted(reason);
    }

    async function start() {
      try {
        const permission = await requestRecordingPermissionsAsync();
        if (closed) return;
        if (!permission.granted) throw new Error('Microphone access was denied.');
        if (restorePlayback) await restorePlayback;
        const wait = restartAt - performance.now();
        if (wait > 0 && !closed) await new Promise<void>(ready => setTimeout(ready, wait));
        if (closed) return;
        // The system permission sheet itself can temporarily make the app inactive.
        if (AppState.currentState === 'background') throw new Error(INTERRUPTED);

        const native = new AudioModule.AudioStream({ sampleRate: SAMPLE_RATE, channels: 1, encoding: 'int16' });
        stream = native;
        subscriptions.push(native.addListener('audioStreamBuffer', ({ data, sampleRate, channels }) => {
          if (closed) return;
          if (sampleRate !== SAMPLE_RATE || channels !== 1) {
            interrupt('The microphone did not provide 16 kHz mono audio.');
            return;
          }
          lastSamplesAt = performance.now();
          // Most native taps already deliver ~100 ms. Only combine shorter hardware blocks.
          if (!shortBlocks && data.byteLength >= MIN_BATCH_BYTES) return samples(data);
          (shortBlocks ??= []).push(data);
          pendingBytes += data.byteLength;
          if (pendingBytes >= MIN_BATCH_BYTES) flush();
        }));
        subscriptions.push(native.addListener('audioStreamStatus', ({ isStreaming }) => {
          if (!isStreaming) interrupt();
        }));
        subscriptions.push(AppState.addEventListener('change', state => {
          if (state !== 'active') interrupt();
        }));
        await native.start();
        if (closed) return;
        if (!native.isStreaming) throw new Error(INTERRUPTED);
        lastSamplesAt = performance.now();
        // Expo does not emit an AudioStream status event for every OS/route interruption.
        watchdog = setInterval(() => {
          if (performance.now() - lastSamplesAt > STALL_MS) interrupt();
        }, STALL_MS / 3);
        resolve(() => close(true));
      } catch (error) {
        close(false);
        reject(error);
      } finally {
        starting = false;
        if (closed) release();
      }
    }

    signal.addEventListener('abort', abort);
    void start();
  });
}

import { SAMPLE_RATE } from '../shared';

const INTERRUPTED = 'Microphone recording was interrupted.';
const STALL_MS = 1500;
const BLOCK_FRAMES = SAMPLE_RATE / 100;
const BATCH_BYTES = BLOCK_FRAMES * 2 * 8;
let inUse = false;

const PROCESSOR = `
class MicrophonePcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.remaining = sampleRate;
    this.sum = 0;
    this.block = new DataView(new ArrayBuffer(${BLOCK_FRAMES * 2}));
    this.offset = 0;
  }

  process(inputs) {
    const mono = inputs[0][0];
    if (!mono) return true;
    for (let i = 0; i < mono.length; i++) {
      // Weight by the time each input sample covers, preserving phase across renders.
      // Integer rate units keep 44.1 kHz -> 16 kHz exact across any number of quanta.
      const value = mono[i];
      let time = ${SAMPLE_RATE};
      while (time >= this.remaining) {
        this.sum += value * this.remaining;
        const pcm = Math.max(-1, Math.min(1, this.sum / sampleRate));
        this.block.setInt16(this.offset, Math.round(pcm * (pcm < 0 ? 32768 : 32767)), true);
        this.offset += 2;
        if (this.offset === this.block.byteLength) {
          const buffer = this.block.buffer;
          this.port.postMessage(buffer, [buffer]);
          this.block = new DataView(new ArrayBuffer(${BLOCK_FRAMES * 2}));
          this.offset = 0;
        }
        time -= this.remaining;
        this.remaining = sampleRate;
        this.sum = 0;
      }
      this.sum += value * time;
      this.remaining -= time;
    }
    return true;
  }
}
registerProcessor('yapdeck-microphone-pcm', MicrophonePcm);
`;

export async function openMicrophone(
  samples: (pcm: ArrayBuffer) => void,
  interrupted: (reason: string) => void,
  signal: AbortSignal,
): Promise<() => void> {
  signal.throwIfAborted();
  if (inUse) throw new Error('The microphone is already in use.');
  if (!window.isSecureContext) throw new Error('Microphone access requires HTTPS or localhost.');
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined' || typeof AudioWorkletNode === 'undefined') {
    throw new Error('This browser does not support live microphone capture.');
  }
  const context = new AudioContext();
  inUse = true;

  // Use the constructor so browsers with AudioWorklet but without Promise.withResolvers can record.
  return new Promise<() => void>((resolve, reject) => {
    let closed = false;
    let requestingPermission = false;
    let source: MediaStreamAudioSourceNode | undefined;
    let filter: BiquadFilterNode | undefined;
    let worklet: AudioWorkletNode | undefined;
    let moduleUrl: string | undefined;
    let track: MediaStreamTrack | undefined;
    let watchdog: number | undefined;
    let lastBlockAt = 0;
    let mutedAt: number | undefined;
    // Aggregate on the caller's thread so stopping can flush its partial batch synchronously.
    let batch = new Uint8Array(BATCH_BYTES);
    let filled = 0;

    function revokeModuleUrl() {
      if (moduleUrl === undefined) return;
      URL.revokeObjectURL(moduleUrl);
      moduleUrl = undefined;
    }

    function close(flush: boolean) {
      if (closed) return;
      closed = true;
      signal.removeEventListener('abort', abort);
      document.removeEventListener('visibilitychange', visibilityChanged);
      clearInterval(watchdog);
      context.onstatechange = null;
      if (worklet) {
        worklet.port.onmessage = null;
        worklet.port.close();
        worklet.onprocessorerror = null;
        worklet.disconnect();
      }
      source?.disconnect();
      filter?.disconnect();
      if (track) {
        track.onended = track.onmute = track.onunmute = null;
        track.stop();
      }
      revokeModuleUrl();
      if (context.state !== 'closed') {
        void context.close().catch(error => console.warn('Could not close the microphone audio context.', error));
      }
      if (!requestingPermission) inUse = false;
      if (flush && filled) samples(batch.buffer.slice(0, filled));
    }

    function abort() {
      close(false);
      reject(signal.reason);
    }

    function interrupt() {
      if (closed) return;
      close(true);
      interrupted(INTERRUPTED);
    }

    function visibilityChanged() {
      if (document.visibilityState === 'hidden') interrupt();
    }

    async function getMedia() {
      requestingPermission = true;
      try {
        const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: { ideal: 1 } } });
        if (closed) {
          for (const input of media.getTracks()) input.stop();
        } else {
          [track] = media.getAudioTracks();
        }
        return media;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          throw new Error('Microphone access was denied.');
        }
        throw error;
      } finally {
        requestingPermission = false;
        if (closed) inUse = false;
      }
    }

    async function loadWorklet() {
      moduleUrl = URL.createObjectURL(new Blob([PROCESSOR], { type: 'text/javascript' }));
      try {
        await context.audioWorklet.addModule(moduleUrl);
      } finally {
        revokeModuleUrl();
      }
    }

    async function start() {
      try {
        // Resume before any await, while the record button's user activation is still in effect.
        const [, media] = await Promise.all([context.resume(), getMedia(), loadWorklet()]);
        if (closed) return;
        if (document.visibilityState === 'hidden' || track?.readyState !== 'live' || context.state !== 'running') {
          throw new Error(INTERRUPTED);
        }
        worklet = new AudioWorkletNode(context, 'yapdeck-microphone-pcm', {
          channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
        });
        worklet.onprocessorerror = interrupt;
        worklet.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
          if (closed) return;
          lastBlockAt = performance.now();
          batch.set(new Uint8Array(data), filled);
          filled += data.byteLength;
          if (filled === batch.byteLength) {
            const pcm = batch.buffer;
            batch = new Uint8Array(BATCH_BYTES);
            filled = 0;
            samples(pcm);
          }
        };
        source = context.createMediaStreamSource(media);
        if (context.sampleRate > SAMPLE_RATE) {
          filter = context.createBiquadFilter();
          filter.type = 'lowpass';
          filter.frequency.value = 0.45 * SAMPLE_RATE;
          filter.Q.value = -3;
          source.connect(filter).connect(worklet);
        } else {
          source.connect(worklet);
        }
        // Keep the worklet clocked without playing the mic: the processor's output is silence.
        worklet.connect(context.destination);
        context.onstatechange = () => { if (context.state !== 'running') interrupt(); };
        document.addEventListener('visibilitychange', visibilityChanged);
        track.onended = interrupt;
        track.onmute = () => { mutedAt = performance.now(); };
        track.onunmute = () => { mutedAt = undefined; };
        lastBlockAt = performance.now();
        if (track.muted) mutedAt = lastBlockAt;
        watchdog = window.setInterval(() => {
          const now = performance.now();
          if (now - lastBlockAt > STALL_MS || (mutedAt !== undefined && now - mutedAt > STALL_MS)) interrupt();
        }, STALL_MS / 3);
        resolve(() => close(true));
      } catch (error) {
        close(false);
        reject(error);
      }
    }

    signal.addEventListener('abort', abort);
    void start();
  });
}

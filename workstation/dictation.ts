import { SAMPLE_RATE } from '../shared';
import { openTranscriber, pcmWave, type Transcriber } from './transcribe';

const SECOND = SAMPLE_RATE * 2;
const FRAME = SECOND / 20;
const PREROLL = 4 * FRAME;
const VOICE_START = 2 * FRAME;
const PAUSE = 13 * FRAME;
const PREVIEW_STEP = 12 * FRAME;
const WITH_PREVIEWS = 16 * SECOND;
const WITHOUT_PREVIEWS = 4 * SECOND;
const QUEUE_LIMIT = 45 * SECOND;
const VOICE_POWER = 180 ** 2;

type Update = { committed: string; partial: string };

export class Dictation {
  private readonly audio = new Uint8Array(WITH_PREVIEWS);
  private readonly samples = new DataView(this.audio.buffer);
  private readonly abort = new AbortController();
  private readonly finals: Blob[] = [];
  private used = 0;
  private voiceRun = 0;
  private speechStart: number | undefined;
  private voiceEnd = 0;
  private previewedThrough = 0;
  private segment = 0;
  private partial = '';
  private queuedBytes = 0;
  private finishing = false;
  private worker?: Promise<void>;
  private transcriber?: Transcriber;

  constructor(
    private readonly change: (update: Update) => void,
    private readonly fail: (error: string) => void,
  ) {}

  append(pcm: Uint8Array): void {
    if (this.finishing) return;
    for (let offset = 0; offset < pcm.byteLength && !this.abort.signal.aborted;) {
      const count = Math.min(FRAME - this.used % FRAME, pcm.byteLength - offset);
      this.audio.set(pcm.subarray(offset, offset + count), this.used);
      offset += count;
      this.used += count;
      if (this.used % FRAME === 0) this.acceptFrame(FRAME);
    }
    this.wake();
  }

  async finish(): Promise<void> {
    if (!this.finishing && !this.abort.signal.aborted) {
      this.finishing = true;
      if (this.used % 2 !== 0) {
        this.stopWithError('The recording ended with an incomplete audio sample.');
      } else {
        const tail = this.used % FRAME;
        if (tail) this.acceptFrame(tail);
        if (!this.abort.signal.aborted && this.speechStart !== undefined) this.seal(this.used);
        this.wake();
      }
    }
    await this.worker;
  }

  cancel(): void {
    this.abort.abort();
    this.finals.length = 0;
    this.queuedBytes = 0;
    this.used = 0;
  }

  private stopWithError(error: string) {
    if (this.abort.signal.aborted) return;
    this.cancel();
    this.fail(error);
  }

  // Measure AC power so a mic's DC bias doesn't count as speech.
  private power(from: number, to: number) {
    let sum = 0;
    let squares = 0;
    for (let i = from; i < to; i += 2) {
      const sample = this.samples.getInt16(i, true);
      sum += sample;
      squares += sample * sample;
    }
    const count = (to - from) / 2;
    return squares / count - (sum / count) ** 2;
  }

  private discardPrefix(bytes: number) {
    const end = this.used;
    this.used -= bytes;
    if (bytes && this.used) this.audio.copyWithin(0, bytes, end);
  }

  private acceptFrame(bytes: number) {
    const voiced = this.power(this.used - bytes, this.used) >= VOICE_POWER;
    if (this.speechStart === undefined) {
      this.voiceRun = voiced ? this.voiceRun + bytes : 0;
      const lead = this.used - this.voiceRun;
      if (this.voiceRun < VOICE_START) {
        // Compact occasionally rather than shifting the pre-roll on every frame.
        if (lead >= SECOND) this.discardPrefix(lead - PREROLL);
        return;
      }
      this.discardPrefix(Math.max(0, lead - PREROLL));
      this.speechStart = this.used - this.voiceRun;
    }

    if (voiced) this.voiceEnd = this.used;
    if (this.used - this.voiceEnd >= PAUSE) {
      this.seal(this.used);
    } else {
      const limit = this.transcriber?.preview ? WITH_PREVIEWS : WITHOUT_PREVIEWS;
      if (this.used >= limit) this.cutAtQuietestFrame(limit);
    }
  }

  private cutAtQuietestFrame(limit: number) {
    // Search near the end like voice-dictate's split_at_pauses. Cut on a
    // sample boundary through the quietest window, keeping its right side
    // for the next segment. Leave room for speech after the cut.
    let cut = Math.max(limit / 2, limit - 6 * SECOND);
    let quietest = Infinity;
    const last = Math.min(limit - PREROLL, this.voiceEnd - FRAME);
    for (let at = cut; at <= last; at += FRAME) {
      const power = this.power(at - FRAME / 2, at + FRAME / 2);
      if (power <= quietest) {
        cut = at;
        quietest = power;
      }
    }
    this.seal(cut);
  }

  private seal(bytes: number) {
    if (this.queuedBytes + bytes + 44 > QUEUE_LIMIT) {
      this.stopWithError('Transcription could not keep up with recording. Check the workstation.');
      return;
    }
    const wav = pcmWave(this.audio.subarray(0, bytes));
    this.finals.push(wav);
    this.queuedBytes += wav.size;
    this.discardPrefix(bytes);
    this.voiceEnd = Math.max(0, this.voiceEnd - bytes);
    this.speechStart = this.voiceEnd ? 0 : undefined;
    this.voiceRun = 0;
    this.previewedThrough = 0;
    this.segment++;
  }

  private previewDue() {
    return !this.finishing && this.speechStart !== undefined
      && this.voiceEnd - this.speechStart >= PREVIEW_STEP
      && this.voiceEnd - this.previewedThrough >= PREVIEW_STEP;
  }

  private wake() {
    if (this.worker || this.abort.signal.aborted) return;
    if (this.finals.length || (!this.transcriber && this.speechStart !== undefined)
      || (this.transcriber?.preview && this.previewDue())) {
      this.worker = Promise.resolve().then(() => this.drain());
    }
  }

  private async drain() {
    const { signal } = this.abort;
    try {
      if (signal.aborted) return;
      const { finalize, preview } = this.transcriber ??= await openTranscriber();
      while (!signal.aborted) {
        const next = this.finals.shift();
        if (next) {
          this.queuedBytes -= next.size;
          const text = await finalize(next, signal);
          if (!signal.aborted) this.emit(text, '');
        } else if (preview && this.previewDue()) {
          // Snapshot only the latest active segment. Frames arriving during
          // inference don't enqueue requests, and a sealed segment supersedes
          // its speculative result.
          const segment = this.segment;
          this.previewedThrough = this.voiceEnd;
          const text = await preview(pcmWave(this.audio.subarray(0, this.voiceEnd)), signal);
          if (!signal.aborted && !this.finishing && this.segment === segment) this.emit('', text);
        } else {
          return;
        }
      }
    } catch (error) {
      this.stopWithError(error instanceof Error ? error.message : 'Transcription failed.');
    } finally {
      this.worker = undefined;
    }
  }

  private emit(committed: string, partial: string) {
    if (!committed && partial === this.partial) return;
    this.partial = partial;
    this.change({ committed, partial });
  }
}

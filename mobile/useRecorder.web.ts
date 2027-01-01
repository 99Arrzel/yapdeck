import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { MAX_SECONDS } from '../shared';

type Phase = 'idle' | 'starting' | 'recording' | 'stopping';
type Capture = { finish: () => void; cancel: () => void };
const idle = { phase: 'idle' as Phase, seconds: 0 };
const NO_AUDIO = 'No audio was recorded.';
const INTERRUPTED = 'Microphone recording was interrupted.';
const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];

export function useRecorder(onClip: (audio: Uint8Array) => void, onError: (message: string) => void) {
  const [view, setView] = useState(idle);
  const current = useRef<Capture | null>(null);
  const callbacks = useRef({ onClip, onError });
  useLayoutEffect(() => {
    callbacks.current = { onClip, onError };
  }, [onClip, onError]);
  useLayoutEffect(() => () => {
    const capture = current.current;
    current.current = null;
    capture?.cancel();
  }, []);

  const start = useCallback(() => {
    if (current.current) return;

    let stream: MediaStream | undefined;
    let recorder: MediaRecorder | undefined;
    let timeout: number | undefined;
    let interval: number | undefined;
    let beganAt: number | undefined;
    let finishing = false;
    const chunks: Blob[] = [];
    const capture: Capture = { finish, cancel: () => complete() };
    current.current = capture;
    setView({ phase: 'starting', seconds: 0 });

    function clearTimers() {
      clearTimeout(timeout);
      clearInterval(interval);
    }

    function release() {
      clearTimers();
      if (recorder) {
        recorder.onstart = null;
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        if (recorder.state !== 'inactive') recorder.stop();
        recorder = undefined;
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          track.onended = null;
          track.stop();
        }
        stream = undefined;
      }
    }

    function complete(error?: string, audio?: Uint8Array) {
      release();
      if (current.current !== capture) return;
      current.current = null;
      setView(idle);
      if (error) callbacks.current.onError(error);
      else if (audio) callbacks.current.onClip(audio);
    }

    function finish() {
      if (finishing) return;
      if (beganAt === undefined) {
        complete(NO_AUDIO);
        return;
      }
      if (!recorder || recorder.state === 'inactive') {
        complete(INTERRUPTED);
        return;
      }
      finishing = true;
      clearTimers();
      setView(view => ({ ...view, phase: 'stopping' }));
      recorder.stop();
    }

    async function begin() {
      try {
        if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
          throw new Error('Microphone recording requires a supported browser and HTTPS or localhost.');
        }
        const input = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (current.current !== capture) {
          for (const track of input.getTracks()) track.stop();
          return;
        }
        stream = input;
        const tracks = input.getAudioTracks();
        if (!tracks.some(track => track.readyState === 'live')) throw new Error(NO_AUDIO);
        const mimeType = MIME_TYPES.find(type => MediaRecorder.isTypeSupported(type));
        // Own the stream so every failure and cancellation path can stop the microphone.
        recorder = mimeType ? new MediaRecorder(input, { mimeType }) : new MediaRecorder(input);
        for (const track of tracks) {
          track.onended = () => {
            if (!finishing) complete(INTERRUPTED);
          };
        }
        recorder.onerror = () => complete(INTERRUPTED);
        recorder.onstart = () => {
          const startTime = (beganAt = performance.now());
          setView({ phase: 'recording', seconds: 0 });
          timeout = setTimeout(finish, MAX_SECONDS * 1000);
          interval = setInterval(() => {
            const seconds = Math.min(MAX_SECONDS, Math.floor((performance.now() - startTime) / 1000));
            setView(view => view.seconds === seconds ? view : { ...view, seconds });
          }, 250);
        };
        recorder.ondataavailable = event => {
          if (event.data.size) chunks.push(event.data);
        };
        recorder.onstop = async () => {
          release();
          if (!finishing) {
            complete(INTERRUPTED);
            return;
          }
          const blob = chunks.length === 1 ? chunks[0] : new Blob(chunks);
          if (!blob?.size) {
            complete(NO_AUDIO);
            return;
          }
          let audio: Uint8Array;
          try {
            audio = new Uint8Array(await blob.arrayBuffer());
          } catch {
            complete('Could not read the audio recording.');
            return;
          }
          complete(undefined, audio);
        };
        recorder.start();
      } catch (error) {
        if (error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
          complete('Microphone access was denied.');
        } else if (error instanceof Error && error.name === 'NotFoundError') {
          complete('No microphone was found.');
        } else {
          complete(error instanceof Error ? error.message : 'Could not record audio.');
        }
      }
    }

    void begin();
  }, []);

  const finish = useCallback(() => current.current?.finish(), []);
  const cancel = useCallback(() => current.current?.cancel(), []);
  return { ...view, level: 0, start, finish, cancel };
}

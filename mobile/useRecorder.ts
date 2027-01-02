import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { SAMPLE_RATE, type DictationEvent, type Pairing } from '../shared';
import { openMicrophone } from './microphone';

type Phase = 'idle' | 'starting' | 'connecting' | 'recording' | 'stopping';
type Capture = { finish: () => void; cancel: () => void };
const idle = { phase: 'idle' as Phase, seconds: 0, level: 0, committed: '', partial: '' };
const bytesPerSecond = SAMPLE_RATE * 2;
const connectionError = 'Dictation connection lost. Check Tailscale and the workstation.';

function volume(pcm: ArrayBuffer) {
  const samples = new Int16Array(pcm);
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const rms = Math.sqrt(sum / samples.length) / 32768;
  return Math.min(1, Math.max(0, (20 * Math.log10(rms) + 60) / 60));
}

export function useRecorder(device: Pairing, onTranscript: (text: string) => void, onError: (message: string) => void) {
  const [view, setView] = useState(idle);
  const current = useRef<Capture | null>(null);
  const callbacks = useRef({ onTranscript, onError });
  useLayoutEffect(() => { callbacks.current = { onTranscript, onError }; }, [onTranscript, onError]);
  useLayoutEffect(() => () => {
    const capture = current.current;
    current.current = null;
    capture?.cancel();
  }, []);

  const start = useCallback(() => {
    if (current.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    let socket: WebSocket | undefined;
    let stopMic: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let connected = false;
    let finishing = false;
    let interruption = '';
    let committed = '';
    let partial = '';
    let bytes = 0;
    let acknowledged = 0;
    let lastMeter = 0;
    const pending: ArrayBuffer[] = [];
    const capture = { finish: () => finish(), cancel: () => end(true) };
    current.current = capture;
    setView({ ...idle, phase: 'starting' });

    function end(discard: boolean, failure = '') {
      if (signal.aborted) return;
      clearTimeout(timer);
      controller.abort();
      stopMic?.();
      stopMic = undefined;
      if (socket) {
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
        socket.close();
      }
      if (current.current !== capture) return;
      current.current = null;
      setView(idle);
      if (discard) return;
      const text = `${committed} ${partial}`.trim();
      if (text) callbacks.current.onTranscript(text);
      const problem = failure || interruption;
      if (problem) callbacks.current.onError(text ? `${problem} Check the partial draft before sending.` : problem);
      else if (!text) callbacks.current.onError('No speech was recognized. Try again.');
    }

    function send(frame: ArrayBuffer | string) {
      if (signal.aborted) return;
      if (!socket || socket.readyState !== WebSocket.OPEN) return end(false, connectionError);
      try { socket.send(frame); } catch { end(false, connectionError); }
    }

    function finish(reason = '') {
      if (signal.aborted || finishing) return;
      finishing = true;
      interruption = reason;
      // Stop may synchronously flush a last short PCM frame before the finish marker.
      const release = stopMic;
      stopMic = undefined;
      release?.();
      if (signal.aborted) return;
      if (!connected) return end(false, reason || connectionError);
      clearTimeout(timer);
      timer = setTimeout(() => end(false, 'The workstation did not finish transcribing.'), 90_000);
      setView(state => ({ ...state, phase: 'stopping', level: 0 }));
      send('finish');
    }

    function samples(pcm: ArrayBuffer) {
      if (signal.aborted || !pcm.byteLength) return;
      bytes += pcm.byteLength;
      // Include both buffered frames and audio the bridge hasn't acknowledged.
      if (bytes - acknowledged > 10 * bytesPerSecond) return end(false, connectionError);
      if (connected) send(pcm);
      else pending.push(pcm);
      if (!signal.aborted && bytes - lastMeter >= bytesPerSecond / 12) {
        lastMeter = bytes;
        const seconds = Math.floor(bytes / bytesPerSecond);
        const level = volume(pcm);
        setView(state => ({ ...state, seconds, level }));
      }
    }

    function receive(event: DictationEvent) {
      if (signal.aborted) return;
      switch (event.type) {
        case 'ready':
          clearTimeout(timer);
          connected = true;
          setView(state => ({ ...state, phase: 'recording' }));
          for (const frame of pending) send(frame);
          pending.length = 0;
          break;
        case 'received': acknowledged = event.bytes; break;
        case 'text': {
          if (event.committed) committed = committed ? `${committed} ${event.committed}` : event.committed;
          partial = event.partial;
          const text = committed;
          const preview = partial;
          setView(state => ({ ...state, committed: text, partial: preview }));
          break;
        }
        case 'done': end(false); break;
        case 'error': end(false, event.message); break;
      }
    }

    async function begin() {
      try {
        const release = await openMicrophone(samples, finish, signal);
        if (signal.aborted) return release();
        stopMic = release;
        setView(state => ({ ...state, phase: 'connecting' }));
        timer = setTimeout(() => end(false, connectionError), 10_000);
        socket = new WebSocket(device.origin.replace(/^http/, 'ws') + '/dictation');
        socket.onopen = () => send(device.token);
        socket.onmessage = message => {
          let event: DictationEvent;
          try { event = JSON.parse(message.data); } catch { return end(false, 'Invalid dictation response.'); }
          receive(event);
        };
        socket.onclose = socket.onerror = () => end(false, connectionError);
      } catch (error) {
        end(false, error instanceof Error ? error.message : 'Could not open the microphone.');
      }
    }
    void begin();
  }, [device]);

  const finish = useCallback(() => current.current?.finish(), []);
  const cancel = useCallback(() => current.current?.cancel(), []);
  return { ...view, start, finish, cancel };
}

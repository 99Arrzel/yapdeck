import {
  AudioModule,
  type AudioRecorder,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from 'expo-audio';
import { File } from 'expo-file-system';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { MAX_SECONDS } from '../shared';

const preset = RecordingPresets.HIGH_QUALITY;
// The native AudioRecorder constructor takes platform-specific settings at the top level.
const options = {
  ...preset,
  ...(Platform.OS === 'ios' ? preset.ios : preset.android),
  numberOfChannels: 1,
  bitRate: 64000,
  isMeteringEnabled: true,
};
const POLL_MS = 100;
const LIMIT_MS = MAX_SECONDS * 1000;
const NO_AUDIO = 'No audio was recorded.';
const INTERRUPTED = 'Microphone recording was interrupted.';

type Phase = 'idle' | 'starting' | 'recording' | 'stopping';
type Capture = { finish: () => void; cancel: () => void };
type End = 'finish' | 'limit' | 'discard';
const idle = { phase: 'idle' as Phase, seconds: 0, level: 0 };

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Could not record audio.';
}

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

    let recorder: AudioRecorder | undefined;
    let statusSubscription: { remove(): void } | undefined;
    let appSubscription: { remove(): void } | undefined;
    let interval: number | undefined;
    let outputUri: string | null | undefined;
    let modeChanged = false;
    let starting = true;
    let cancelled = false;
    let startedAt: number | undefined;
    let hadAudio = false;
    let requested: End | undefined;
    let failure: string | undefined;
    const capture: Capture = {
      finish: () => stop('finish'),
      cancel: () => {
        cancelled = true;
        stop('discard');
      },
    };
    current.current = capture;
    setView({ ...idle, phase: 'starting' });

    function stop(end: End, error?: string) {
      failure ??= error;
      if (requested) return;
      requested = end;
      if (current.current === capture) setView(view => ({ ...view, phase: 'stopping', level: 0 }));
      if (!starting) void complete(end);
    }

    async function complete(end: End) {
      clearInterval(interval);
      appSubscription?.remove();
      let audio: Uint8Array | undefined;
      try {
        const eligible = end === 'limit' || hadAudio || (recorder?.currentTime ?? 0) > 0;
        if (recorder && startedAt !== undefined && end !== 'limit') await recorder.stop();
        if (end !== 'discard' && !cancelled && !failure) {
          if (!outputUri || !eligible || startedAt === undefined) throw new Error(NO_AUDIO);
          audio = await new File(outputUri).bytes();
          if (!audio.byteLength) throw new Error(NO_AUDIO);
        }
      } catch (cause) {
        failure ??= message(cause);
      }
      statusSubscription?.remove();
      const uri = recorder?.uri;
      recorder?.release();
      removeFile(uri);
      if (uri !== outputUri) removeFile(outputUri);
      if (modeChanged) {
        try {
          await setAudioModeAsync({ allowsRecording: false });
        } catch (cause) {
          failure ??= message(cause);
        }
      }
      if (current.current !== capture) return;
      current.current = null;
      setView(idle);
      if (cancelled) return;
      if (failure) callbacks.current.onError(failure);
      else if (audio) callbacks.current.onClip(audio);
    }

    function removeFile(uri: string | null | undefined) {
      if (!uri) return;
      try {
        const file = new File(uri);
        if (file.exists) file.delete();
      } catch (cause) {
        failure ??= message(cause);
      }
    }

    async function begin() {
      try {
        const permission = await requestRecordingPermissionsAsync();
        if (requested) return;
        if (!permission.granted) throw new Error('Microphone access was denied.');
        modeChanged = true;
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        if (requested) return;

        const native = new AudioModule.AudioRecorder(options);
        recorder = native;
        await native.prepareToRecordAsync();
        outputUri = native.uri;
        if (requested) return;

        if (AppState.currentState === 'background') throw new Error(INTERRUPTED);
        const reachedLimit = () => startedAt !== undefined && performance.now() - startedAt >= LIMIT_MS - POLL_MS;
        statusSubscription = native.addListener('recordingStatusUpdate', status => {
          if (status.mediaServicesDidReset || status.hasError) {
            stop('discard', status.error || INTERRUPTED);
          } else if (status.isFinished && !requested) {
            if (reachedLimit()) stop('limit');
            else stop('discard', INTERRUPTED);
          }
        });
        appSubscription = AppState.addEventListener('change', state => {
          if (state !== 'active') stop('discard', INTERRUPTED);
        });
        startedAt = performance.now();
        native.record({ forDuration: MAX_SECONDS });
        if (!native.isRecording) throw new Error('Could not start recording.');
        setView({ ...idle, phase: 'recording' });

        interval = setInterval(() => {
          if (requested) return;
          const status = native.getStatus();
          if (status.mediaServicesDidReset || !native.isRecording) {
            if (!status.canRecord && !status.mediaServicesDidReset && reachedLimit()) stop('limit');
            else stop('discard', INTERRUPTED);
            return;
          }
          hadAudio ||= status.durationMillis > 0;
          if (status.durationMillis >= LIMIT_MS) {
            stop('finish');
            return;
          }
          const seconds = Math.floor(status.durationMillis / 1000);
          const db = status.metering ?? -60;
          const level = Number.isFinite(db) ? Math.min(1, Math.max(0, (db + 60) / 60)) : 0;
          setView({ phase: 'recording', seconds, level });
        }, POLL_MS);
      } catch (cause) {
        stop('discard', message(cause));
      } finally {
        starting = false;
        if (requested) void complete(requested);
      }
    }

    void begin();
  }, []);

  const finish = useCallback(() => current.current?.finish(), []);
  const cancel = useCallback(() => current.current?.cancel(), []);
  return { ...view, start, finish, cancel };
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Check, Mic, Send, Square, Volume2, VolumeX, X } from 'lucide-react-native';
import * as Speech from 'expo-speech';
import { randomUUID } from 'expo-crypto';
import type { Pairing, Thread } from '../shared';
import { post } from './api';
import { useRecorder } from './useRecorder';
import { Action, Signal, color, s } from './ui';

type Props = {
  device: Pairing; thread: Thread; offline: boolean; blocked: boolean; refresh: () => void; lock: (locked: boolean) => void;
};

export function Voice({ device, thread, offline, blocked, refresh, lock }: Props) {
  const [draft, setDraft] = useState<{ text: string; id: string }>();
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const sending = useRef(false);
  const reply = thread.messages.findLast(m => m.role === 'assistant');
  const path = `/sessions/${thread.id}`;

  async function transcribe(audio: Uint8Array) {
    setPending('Transcribing…');
    try {
      const { text } = await post<{ text: string }>(device, '/transcribe', audio);
      setDraft({ text, id: randomUUID() });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending('');
    }
  }

  const recorder = useRecorder(transcribe, setError);
  const active = recorder.phase !== 'idle';
  const locked = active || !!pending || !!draft;
  const unavailable = offline || blocked;
  useLayoutEffect(() => { lock(locked); });
  useEffect(() => () => { void Speech.stop(); }, []);

  async function deliver(action: 'ask' | 'stop') {
    if (unavailable || sending.current || (action === 'ask' && !draft)) return;
    sending.current = true;
    lock(true);
    setPending(action === 'ask' ? 'Sending…' : 'Stopping…');
    setError('');
    try {
      await post(device, `${path}/${action}`, draft);
      setDraft(undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      sending.current = false;
      setPending('');
      refresh();
    }
  }

  function read() {
    if (reading) {
      void Speech.stop();
      setReading(false);
    } else if (reply) {
      setReading(true);
      Speech.speak(reply.text, {
        onDone: () => setReading(false), onStopped: () => setReading(false),
        onError: () => { setReading(false); setError('Could not play this reply.'); },
      });
    }
  }

  return <View style={s.footer}>
    {blocked && <Text accessibilityLiveRegion="polite" style={s.error}>
      This session is waiting on a dialog. Resolve it in Herdr on your workstation before sending.
    </Text>}
    {!!error && <Text style={s.error}>{error}</Text>}
    {draft && <View style={s.card}>
      <Text style={s.label}>YOUR TRANSCRIPT</Text>
      <ScrollView style={{ maxHeight: 164 }}><Text style={s.body}>{draft.text}</Text></ScrollView>
    </View>}
    {active && <View style={s.card}>
      <View style={s.between}>
        <Text style={s.label}>LISTENING</Text>
        <Text style={s.muted}>{Math.floor(recorder.seconds / 60)}:{String(recorder.seconds % 60).padStart(2, '0')} / 2:00</Text>
      </View>
      <Signal level={recorder.level} />
    </View>}
    <View style={s.row}>
      {pending ? <Action busy label={pending} /> : active ? <>
        <Action compact label="Discard recording" onPress={recorder.cancel} icon={<X color={color.white} />} />
        <Action label="Review" disabled={recorder.phase !== 'recording'} onPress={recorder.finish} icon={<Check color={color.ink} />} />
      </> : draft ? <>
        <Action compact label="Discard transcript" onPress={() => { setDraft(undefined); setError(''); }} icon={<X color={color.white} />} />
        <Action label={thread.busy && !blocked ? 'Steer agent' : 'Send to agent'} disabled={unavailable}
          onPress={() => deliver('ask')} icon={<Send size={21} color={color.ink} />} />
      </> : <>
        <Action label={thread.busy && !blocked ? 'Steer agent' : 'Ask agent'} disabled={unavailable} icon={<Mic color={color.ink} />}
          onPress={() => {
            if (unavailable) return;
            lock(true);
            setError('');
            if (reading) read();
            recorder.start();
          }} />
        {thread.busy && !blocked && !reading ? <Action compact label="Stop agent" icon={<Square size={21} fill={color.red} color={color.red} />}
          disabled={offline} onPress={() => deliver('stop')} />
          : <Action compact label={reading ? 'Stop reading' : 'Read latest reply aloud'} disabled={!reply}
            icon={reading ? <VolumeX color={color.lime} /> : <Volume2 color={color.white} />} onPress={read} />}
      </>}
    </View>
  </View>;
}

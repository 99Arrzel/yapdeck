import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { Bell, BellRing, Check, ChevronDown, ChevronRight, Link2Off, Radio, X } from 'lucide-react-native';
import type { Pairing, Thread } from '../shared';
import { post, saveDevice } from './api';
import { changeAlerts, listenForAlerts } from './alerts';
import { useSessions } from './useSessions';
import { Voice } from './Voice';
import { Brand, color, s } from './ui';

function Chat({ thread, composing }: { thread: Thread; composing: boolean }) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const pinned = useRef(true);
  return <ScrollView ref={scroll} style={{ flex: 1 }} showsVerticalScrollIndicator={false}
    contentContainerStyle={{ flexGrow: 1, paddingVertical: 20, gap: 22 }}
    onContentSizeChange={() => { if (pinned.current) scroll.current?.scrollToEnd({ animated: false }); }}
    onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
      pinned.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 80;
    }} scrollEventThrottle={100}>
    {!thread.messages.length && !thread.busy && !composing && <View style={s.center}>
      <Radio size={40} color={color.lime} />
      <Text style={s.title}>What should we work on?</Text>
      <Text style={s.note}>Tap Ask agent, speak, then review your words before sending.</Text>
    </View>}
    {thread.messages.map(message => {
      const user = message.role === 'user';
      return <View key={message.id} style={user ? [s.card, { maxWidth: '91%', alignSelf: 'flex-end', borderBottomRightRadius: 5 }] : { gap: 9 }}>
        <View style={s.row}>
          <Text style={[s.label, user && { color: color.muted }]}>{user ? 'YOU' : 'OMP'}</Text>
          <Text style={s.caption}>{new Date(message.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
        </View>
        <Text selectable style={s.body}>{user ? message.text.replace(/^\[dictated\]\s*/, '') : message.text}</Text>
      </View>;
    })}
    {thread.busy && <View style={s.row}><ActivityIndicator color={color.lime} /><Text style={s.muted}>Agent working…</Text></View>}
    {!!thread.error && <Text style={s.error}>{thread.error}</Text>}
  </ScrollView>;
}

export function Deck({ device, disconnect }: { device: Pairing; disconnect: () => void }) {
  const [selected, select] = useState<string | null>(null);
  const [picker, showPicker] = useState(false);
  const [locked, lock] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState('');
  const [alertsBusy, setAlertsBusy] = useState(false);
  const { state, offline, refresh } = useSessions(device, selected);
  const [requested, setRequested] = useState<string>();
  const [last, setLast] = useState<Thread>();
  const current = state?.thread?.id === selected ? state.thread : undefined;
  const thread = current || (last?.id === selected ? last : undefined);
  useEffect(() => { if (current) setLast(current); }, [current]);
  useEffect(() => {
    const subscription = listenForAlerts(setRequested);
    return () => { void subscription.then(listener => listener?.remove()); };
  }, []);
  useEffect(() => {
    if (!state || locked) return;
    if (requested) {
      if (state.sessions.some(session => session.id === requested)) {
        select(requested);
        showPicker(false);
      } else setNotice('The session for this alert has closed.');
      setRequested(undefined);
    } else if (!selected && state.sessions.length === 1) select(state.sessions[0].id);
  }, [state, locked, requested, selected]);

  async function toggleAlerts() {
    setAlertsBusy(true);
    setNotice('');
    try {
      await changeAlerts(device, !state?.push);
      setNotice(state?.push ? 'Reply alerts off.' : 'Reply alerts on.');
      refresh();
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setAlertsBusy(false);
    }
  }

  async function unpair() {
    if (!confirm) { setConfirm(true); return; }
    if (!offline) {
      try { await post(device, '/unpair'); }
      catch (e) { setNotice((e as Error).message); return; }
    }
    await saveDevice(null);
    disconnect();
  }

  const choose = picker || !thread;
  return <View style={s.frame}>
    <View style={s.header}>
      <Brand />
      <Pressable accessibilityRole="button" accessibilityLabel={state?.push ? 'Disable reply alerts' : 'Enable reply alerts'}
        style={s.iconButton} disabled={alertsBusy || !!offline || !state} onPress={toggleAlerts}>
        {alertsBusy ? <ActivityIndicator color={color.lime} /> : state?.push ? <BellRing size={20} color={color.lime} /> : <Bell size={20} color={color.white} />}
      </Pressable>
    </View>
    {!!offline && <Text style={s.error}>{offline}</Text>}
    {!!notice && <Pressable style={[s.card, s.between, { marginBottom: 12 }]} onPress={() => setNotice('')}>
      <Text style={[s.muted, { flex: 1 }]}>{notice}</Text><X color={color.muted} size={18} />
    </Pressable>}
    {choose ? <>
      <View style={[s.between, { paddingVertical: 16 }]}>
        <Text style={s.title}>Live sessions</Text>
        {thread && <Pressable hitSlop={12} accessibilityLabel="Close sessions" onPress={() => showPicker(false)}><X color={color.white} /></Pressable>}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, gap: 12 }}>
        {!state && !offline && <ActivityIndicator color={color.lime} />}
        {state?.sessions.length === 0 && <View style={s.center}>
          <Radio size={40} color={color.lime} />
          <Text style={s.title}>Waiting for OMP</Text>
          <Text style={s.note}>Start OMP with the YapDeck extension in a Herdr pane. It will appear here.</Text>
        </View>}
        {state?.sessions.map(session => <Pressable key={session.id} accessibilityRole="button"
          style={({ pressed }) => [s.card, s.between, pressed && s.pressed]}
          onPress={() => { select(session.id); showPicker(false); setConfirm(false); setNotice(''); }}>
          <View style={{ flex: 1, gap: 6 }}>
            <Text style={s.label}>{session.project} · {session.busy ? 'WORKING' : 'READY'}</Text>
            <Text numberOfLines={2} style={s.body}>{session.title}</Text>
            <Text style={s.caption}>Session {session.id.slice(0, 6)}</Text>
          </View>
          {session.id === selected ? <Check color={color.lime} /> : <ChevronRight color={color.muted} />}
        </Pressable>)}
      </ScrollView>
      <View style={s.footer}>
        <Text numberOfLines={1} style={s.caption}>{device.origin}</Text>
        <View style={s.between}>
          <Pressable onPress={unpair} style={[s.row, { minHeight: 44 }]}>
            <Link2Off size={17} color={color.red} /><Text style={{ color: color.red }}>{confirm ? (offline ? 'Forget on this phone' : 'Confirm unpair') : 'Unpair device'}</Text>
          </Pressable>
          {confirm && <Pressable onPress={() => setConfirm(false)} hitSlop={10}><Text style={s.muted}>Cancel</Text></Pressable>}
        </View>
        {confirm && !!offline && <Text style={s.muted}>Revoke access on Linux with bun run pair --revoke.</Text>}
      </View>
    </> : <>
      <Pressable accessibilityRole="button" accessibilityLabel="Switch session" disabled={locked}
        style={[s.card, s.between]} onPress={() => showPicker(true)}>
        <View style={{ flex: 1, gap: 5 }}>
          <Text numberOfLines={1} style={s.label}>{thread.project} · {offline || !current ? 'OFFLINE' : thread.busy ? 'WORKING' : 'READY'}</Text>
          <Text style={s.title} numberOfLines={1}>{thread.title}</Text>
        </View>
        {!locked && <ChevronDown color={color.muted} size={20} />}
      </Pressable>
      {!current && !offline && <Text style={s.error}>Session unavailable. Choose another session above.</Text>}
      <Chat key={thread.id} thread={thread} composing={locked} />
      <Voice key={`voice-${thread.id}`} device={device} thread={thread} offline={!!offline || !current} refresh={refresh} lock={lock} />
    </>}
  </View>;
}

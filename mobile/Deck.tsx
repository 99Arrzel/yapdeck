import { type ComponentRef, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bell, BellRing, Check, ChevronDown, Clock3, Ellipsis, Link2Off, Radio, Settings, X } from 'lucide-react-native';
import type { Pairing, Prompt, Session, Space, Thread } from '../shared';
import { post, saveDevice } from './api';
import { listenForAlerts } from './alerts';
import { AlertSettings } from './AlertSettings';
import { CommandOutput } from './CommandOutput';
import type { Invocation } from './CommandPreview';
import { OmpCommands } from './OmpCommands';
import { Outbox, type Outgoing } from './outbox';
import { DisplaySettings, loadDisplay } from './DisplaySettings';
import { DiagramProvider } from './Diagrams';
import { LiveOutput } from './LiveOutput';
import { InlineImage, MessageBody } from './MessageBody';
import { NewSession } from './NewSession';
import { SessionBrowser, SessionStatus, sessionTab, sessionTitle } from './SessionBrowser';
import { SessionOptions } from './SessionOptions';
import { useSessions } from './useSessions';
import { Voice } from './Voice';
import { Brand, color, CopyButton, s } from './ui';

const noSpaces: Space[] = [];
const noSessions: Session[] = [];
const noProfiles: string[] = [];

type Screen = { kind: 'browser' } | { kind: 'new'; spaceId: string; spaceLabel: string } | { kind: 'session' };

function PendingMessages({ device, session, items }: { device: Pairing; session: string; items: Outgoing[] }) {
  return items.map(({ prompt, status, time }) => <View key={prompt.id}
    style={[s.card, styles.bubble, styles.pending, !!prompt.images?.length && styles.photoBubble]}>
    <View style={s.row}>
      <Text style={[s.label, { color: color.muted }]}>YOU</Text>
      <Text style={s.caption}>{new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
      <View style={styles.receipt}>
        {status === 'sending' ? <ActivityIndicator size="small" color={color.muted} /> : status === 'queued'
          ? <Clock3 size={14} color={color.lime} /> : <Check size={14} color={color.muted} />}
        <Text accessibilityLiveRegion="polite" style={[s.caption, status === 'queued' && styles.queued]}>
          {status === 'sending' ? 'Sending…' : status === 'queued' ? 'Queued' : 'Sent'}
        </Text>
      </View>
    </View>
    {prompt.images?.map((image, i) => <InlineImage key={i} device={device} session={session}
      src={`data:${image.mimeType};base64,${image.data}`} alt={`Outgoing photo ${i + 1}`} />)}
    {!!prompt.text && <Text selectable style={s.body}>{prompt.text}</Text>}
  </View>);
}

function Chat({ device, thread, composing, blocked, offline, outgoing }: {
  device: Pairing; thread: Thread; composing: boolean; blocked: boolean; offline: boolean; outgoing?: Outgoing[];
}) {
  const canAsk = !blocked && !offline;
  const working = canAsk && thread.busy;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const pinned = useRef(true);
  const latest = outgoing?.at(-1);
  useLayoutEffect(() => {
    if (latest?.status !== 'sending') return;
    pinned.current = true;
    scroll.current?.scrollToEnd({ animated: false });
  }, [latest]);
  return <DiagramProvider device={device}><ScrollView ref={scroll} style={{ flex: 1 }} showsVerticalScrollIndicator={false}
    keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled"
    onLayout={() => { if (pinned.current) scroll.current?.scrollToEnd({ animated: false }); }}
    contentContainerStyle={{ flexGrow: 1, paddingVertical: 20, gap: 22 }}
    onContentSizeChange={() => { if (pinned.current) scroll.current?.scrollToEnd({ animated: false }); }}
    onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
      pinned.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 80;
    }} scrollEventThrottle={100}>
    {!thread.messages.length && !outgoing && !working && !composing && <View style={s.center}>
      <Radio size={40} color={color.lime} />
      <Text style={s.title}>{canAsk ? 'What should we work on?' : 'No messages yet'}</Text>
      {canAsk && <Text style={s.note}>Type, speak or share a photo with your agent.</Text>}
    </View>}
    {thread.messages.map(message => {
      const user = message.role === 'user';
      const text = user ? message.text.replace(/^\[dictated\]\s*/, '') : message.text;
      return <View key={message.id} style={user ? [s.card, styles.bubble, !!message.photos?.length && styles.photoBubble] : { gap: 9 }}>
        <View style={s.row}>
          <Text style={[s.label, user && { color: color.muted }]}>{user ? 'YOU' : 'OMP'}</Text>
          <Text style={s.caption}>{new Date(message.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
          {!!text && <CopyButton label="Copy message" text={text} />}
        </View>
        {user ? <>
          {message.photos?.map((photo, i) => <InlineImage key={photo} device={device} session={thread.id}
            src="" alt={`Sent photo ${i + 1}`} photo={photo} />)}
          {!!text && <Text selectable style={s.body}>{text}</Text>}
        </> : <MessageBody device={device} session={thread.id} images={thread.images} text={message.text} />}
      </View>;
    })}
    {outgoing && <PendingMessages device={device} session={thread.id} items={outgoing} />}
    {working && <View style={s.row}><ActivityIndicator color={color.lime} /><Text style={s.muted}>Agent working…</Text></View>}
    {!!thread.error && <Text style={s.error}>{thread.error}</Text>}
  </ScrollView></DiagramProvider>;
}

export function Deck({ device, disconnect }: { device: Pairing; disconnect: () => void }) {
  const insets = useSafeAreaInsets();
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const show = Keyboard.addListener('keyboardWillShow', () => setKeyboardOpen(true));
    const hide = Keyboard.addListener('keyboardWillHide', () => setKeyboardOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const [selection, select] = useState<{ id: string; fresh: boolean }>();
  const [options, setOptions] = useState<Session>();
  const [commands, setCommands] = useState<{ initial?: Invocation; complete?: () => void }>();
  const [output, setOutput] = useState<{ name: string; interaction: string }>();
  const [settings, setSettings] = useState(false);
  const [display, setDisplay] = useState(loadDisplay);
  const [screen, setScreen] = useState<Screen>({ kind: 'browser' });
  const [locked, setLocked] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [unpairing, setUnpairing] = useState(false);
  const [notice, setNotice] = useState('');
  const [alertsOpen, setAlertsOpen] = useState(false);
  const composing = useRef(false);
  const revoking = useRef(false);
  const lock = useCallback((value: boolean) => {
    composing.current = value;
    setLocked(value);
  }, []);
  const selected = selection?.id ?? null;
  const compact = keyboardOpen && screen.kind === 'session';
  const { state, offline, refresh } = useSessions(device, selected);
  const alertsOn = state?.alerts && ((state.push && state.alerts.phone.enabled) || (state.desktopAvailable && state.alerts.desktop.enabled));
  const [requested, setRequested] = useState<string>();
  const [last, setLast] = useState<Thread>();
  const [delayed, setDelayed] = useState<string>();
  const current = state?.thread?.id === selected ? state.thread : undefined;
  const [outbox] = useState(() => new Outbox());
  const [outgoing, setOutgoing] = useState<Outgoing[]>();
  useLayoutEffect(() => {
    if (state) outbox.prune(state.sessions);
    if (current) outbox.sync(current);
    setOutgoing(selected ? outbox.items(selected) : undefined);
  }, [state, current, selected, outbox]);

  async function send(prompt: Prompt) {
    if (!current) throw new Error('Session unavailable.');
    const id = current.id;
    outbox.send(current, prompt);
    setOutgoing(outbox.items(id));
    try {
      const { queued = current.busy } = await post<{ queued?: boolean }>(device, `/sessions/${id}/ask`, prompt);
      outbox.settle(id, prompt.id, queued ? 'queued' : 'sent');
    } catch (error) {
      // A receipt in the journal is definitive, even if the HTTP reply was lost.
      if (outbox.settle(id, prompt.id, 'failed')) throw error;
    } finally {
      setOutgoing(outbox.items(id));
    }
  }
  const thread = current ?? (last?.id === selected ? last : undefined);
  const summary = state?.sessions.find(session => session.id === selected);
  const session = summary ?? thread;
  const heading = session ? sessionTitle(session) : 'Session';
  const context = session && (sessionTab(session) || session.project);
  const blocked = !!(summary?.blocked ?? thread?.blocked);
  const unavailable = !!offline || !current;
  const spaces = state?.spaces ?? noSpaces;
  const openingNew = !thread && !!selection?.fresh;
  const launchDelayed = openingNew && delayed === selected;
  useEffect(() => { if (current) setLast(current); }, [current]);
  useEffect(() => {
    // A pane can also be closed from the desktop. Don't discard an in-flight recording.
    if (!state || offline || locked || options || commands || !selected || last?.id !== selected || summary) return;
    setOutput(undefined);
    select(undefined);
    setLast(undefined);
    if (screen.kind === 'session') setScreen({ kind: 'browser' });
    setNotice('Session no longer live.');
  }, [state, offline, locked, options, commands, selected, last, summary, screen.kind]);
  useEffect(() => {
    if (!openingNew || !selected) return;
    const timer = setTimeout(() => setDelayed(selected), 15_000);
    return () => clearTimeout(timer);
  }, [openingNew, selected]);
  useEffect(() => {
    const subscription = listenForAlerts(setRequested);
    return () => { void subscription.then(listener => listener?.remove()); };
  }, []);
  useEffect(() => {
    if (!requested || !state || offline || locked || options || commands || output || settings || alertsOpen || composing.current || unpairing || revoking.current || screen.kind === 'new') return;
    if (state.sessions.some(session => session.id === requested)) {
      select({ id: requested, fresh: false });
      setScreen({ kind: 'session' });
      setConfirm(false);
      setNotice('');
    } else setNotice('The session for this alert has closed.');
    setRequested(undefined);
  }, [state, offline, locked, options, commands, output, settings, alertsOpen, requested, unpairing, screen.kind]);

  function open(id: string, fresh: boolean) {
    if (composing.current || revoking.current) return;
    setOptions(undefined);
    select({ id, fresh });
    setScreen({ kind: 'session' });
    setConfirm(false);
    setNotice('');
    setRequested(undefined);
    if (fresh || id === selected) refresh();
  }

  function showOptions(target: Session) {
    if (composing.current || revoking.current) return;
    setConfirm(false);
    setOptions(target);
  }

  function closed(id: string, pending: boolean) {
    setOptions(undefined);
    if (!pending && selected === id) {
      select(undefined);
      setLast(undefined);
      setScreen({ kind: 'browser' });
    }
    setNotice(pending ? 'Shutdown requested. Waiting for OMP to exit.' : 'Session closed.');
    refresh();
  }

  function browse() {
    if (composing.current) {
      setNotice('Send or clear your draft before switching sessions.');
      return;
    }
    setScreen({ kind: 'browser' });
    setNotice('');
  }

  async function unpair() {
    if (composing.current || revoking.current) return;
    if (!confirm) { setConfirm(true); return; }
    revoking.current = true;
    setUnpairing(true);
    try {
      if (!offline) await post(device, '/unpair');
      await saveDevice(null);
      disconnect();
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      revoking.current = false;
      setUnpairing(false);
    }
  }

  return <KeyboardAvoidingView style={s.frame} behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    keyboardVerticalOffset={insets.top}>
    {!compact && <View style={s.header}>
      <Brand />
      <View style={s.row}>
        <Pressable accessibilityRole="button" accessibilityLabel="Settings" style={s.iconButton} onPress={() => setSettings(true)}>
          <Settings color={color.white} size={21} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Notification settings"
          accessibilityHint="Choose alerts for iPhone and PC."
          style={s.iconButton} disabled={unpairing || !state?.alerts} onPress={() => setAlertsOpen(true)}>
          {alertsOn ? <BellRing size={20} color={color.lime} /> : <Bell size={20} color={color.white} />}
        </Pressable>
        {screen.kind === 'session' && summary && <Pressable accessibilityRole="button" accessibilityLabel="Session options"
          style={[s.iconButton, locked && s.disabled]} disabled={locked} onPress={() => showOptions(summary)}>
          <Ellipsis color={color.white} size={22} />
        </Pressable>}
      </View>
    </View>}
    {settings && <DisplaySettings display={display} change={setDisplay} dismiss={() => setSettings(false)} />}
    {alertsOpen && state && <AlertSettings device={device} state={state} offline={!!offline} refresh={refresh} dismiss={() => setAlertsOpen(false)} />}
    {commands && thread && <OmpCommands device={device} thread={thread} offline={unavailable} initial={commands.initial}
      dismiss={() => setCommands(undefined)} sent={(name, result) => {
        commands.complete?.();
        setCommands(undefined);
        if (result.nextId) {
          select({ id: result.nextId, fresh: true });
          setLast(undefined);
        } else if (result.interaction) {
          setOutput({ name, interaction: result.interaction });
        }
        refresh();
      }} />}
    {output && thread && <CommandOutput device={device} thread={thread} {...output}
      dismiss={() => { setOutput(undefined); refresh(); }} />}
    {options && <SessionOptions device={device} session={options} offline={!!offline}
      space={spaces.find(space => space.id === options.spaceId)?.name}
      dismiss={() => setOptions(undefined)} closed={pending => closed(options.id, pending)}
      commands={screen.kind === 'session' && current ? () => { setOptions(undefined); setCommands({}); } : undefined}
      open={screen.kind === 'browser' ? () => open(options.id, false) : undefined} />}
    {!!offline && <Text accessibilityLiveRegion="polite" style={s.error}>{offline}</Text>}
    {!!notice && <Pressable accessibilityRole="button" accessibilityHint="Dismisses this message"
      style={[s.card, s.between, styles.notice]} onPress={() => setNotice('')}>
      <Text accessibilityLiveRegion="polite" style={[s.muted, styles.details]}>{notice}</Text><X color={color.muted} size={18} />
    </Pressable>}
    {screen.kind === 'new' ? <NewSession device={device}
      space={spaces.find(space => space.id === screen.spaceId)} spaceLabel={screen.spaceLabel}
      profiles={state?.profiles ?? noProfiles} offline={!!offline} onClose={browse} onCreated={id => open(id, true)} />
    : screen.kind === 'browser' ? <>
      <View style={[s.between, styles.browserHeader]}>
        <Text accessibilityRole="header" style={styles.heading}>Live sessions</Text>
        {selected && <Pressable accessibilityRole="button" accessibilityLabel="Return to selected session" disabled={unpairing}
          hitSlop={{ left: 8, right: 8 }} style={styles.textButton} onPress={() => {
            if (revoking.current) return;
            setScreen({ kind: 'session' });
            setConfirm(false);
          }}>
          <Text style={styles.link}>Done</Text>
        </Pressable>}
      </View>
      <SessionBrowser spaces={spaces} sessions={state?.sessions ?? noSessions} selected={selected} offline={!!offline}
        loading={!state && !offline} disabled={unpairing} onSelect={id => open(id, false)} onOptions={showOptions} onNew={(space, number) => {
          if (revoking.current) return;
          setConfirm(false);
          setNotice('');
          setScreen({ kind: 'new', spaceId: space.id, spaceLabel: `Space ${number} · ${space.name}` });
        }} />
      <View style={s.footer}>
        <Text numberOfLines={1} style={s.caption}>{device.origin}</Text>
        <View style={s.between}>
          <Pressable accessibilityRole="button" disabled={unpairing} onPress={unpair} style={[s.row, styles.textButton]}>
            {unpairing ? <ActivityIndicator color={color.red} /> : <Link2Off size={17} color={color.red} />}
            <Text style={styles.unpair}>{unpairing ? 'Unpairing…' : confirm ? (offline ? 'Forget on this phone' : 'Confirm unpair') : 'Unpair device'}</Text>
          </Pressable>
          {confirm && !unpairing && <Pressable accessibilityRole="button" onPress={() => setConfirm(false)} hitSlop={10}>
            <Text style={s.muted}>Cancel</Text>
          </Pressable>}
        </View>
        {confirm && !!offline && <Text style={s.muted}>Revoke access on Linux with bun run pair --revoke.</Text>}
      </View>
    </> : <>
      <Pressable accessibilityRole="button" accessibilityLabel={compact ? 'Dismiss keyboard' : session ? `Switch session, current session ${heading}` : 'Switch session'}
        accessibilityHint={compact ? undefined : locked ? 'Finish your draft or current action before switching.' : 'Opens live sessions'}
        style={({ pressed }) => [s.card, s.between, compact && styles.compact, pressed && s.pressed]} onPress={compact ? Keyboard.dismiss : browse}>
        <View style={styles.details}>
          <Text style={s.title} numberOfLines={1}>{heading}</Text>
          {!compact && session && <View style={styles.sessionMeta}>
            <SessionStatus session={session} offline={unavailable} />
            <Text style={s.caption} numberOfLines={1}>{context ? `${context} · ` : ''}{session.profile || 'Personal'}</Text>
          </View>}
        </View>
        <View style={s.row}>
          <Text style={[styles.link, locked && !compact && s.muted]}>{compact ? 'Done' : 'Sessions'}</Text>
          <ChevronDown color={locked && !compact ? color.muted : color.lime} size={17} />
        </View>
      </Pressable>
      {thread ? <>
        {!current && !offline && <Text style={s.error}>Session unavailable. Open Sessions to choose another.</Text>}
        <Conversation key={thread.id} device={device} thread={thread} composing={locked} blocked={blocked} outgoing={outgoing}
          offline={unavailable} live={display.live && !!thread.terminal} wrap={display.wrap} />
        <Voice key={`voice-${thread.id}`} device={device} thread={thread} offline={unavailable} blocked={blocked} refresh={refresh} lock={lock} send={send}
          commands={(initial, complete) => { Keyboard.dismiss(); setCommands({ initial, complete }); }} />
      </> : <View style={s.center}>
        {!offline && !launchDelayed && (openingNew || !!summary) && <ActivityIndicator color={color.lime} />}
        <Text accessibilityRole="header" style={s.title}>{offline ? 'Workstation offline' :
          launchDelayed ? 'OMP hasn’t appeared yet' : openingNew ? 'Starting OMP…' : summary ? 'Opening session…' : 'Session unavailable'}</Text>
        <Text accessibilityLiveRegion="polite" style={s.note}>{offline ? 'Waiting for the workstation to reconnect.' :
          launchDelayed ? 'Check the new tab in Herdr, or return to Sessions. The conversation will still open here if it becomes available.' :
          openingNew ? 'The new session will open here when it’s ready.' :
          summary ? 'Loading the conversation from your workstation.' : 'Open Sessions to choose another.'}</Text>
      </View>}
    </>}
  </KeyboardAvoidingView>;
}

function Conversation({ live, wrap, ...props }: Parameters<typeof Chat>[0] & { live: boolean; wrap: boolean }) {
  const [showChat, setShowChat] = useState(false);
  if (!live) return <Chat {...props} />;
  if (!showChat) return <>
    <LiveOutput device={props.device} thread={props.thread} wrap={wrap} openChat={() => setShowChat(true)} />
    {props.outgoing && <ScrollView style={styles.liveQueue} contentContainerStyle={{ gap: 8 }}>
      <PendingMessages device={props.device} session={props.thread.id} items={props.outgoing} />
    </ScrollView>}
  </>;
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="Back to live output" style={[styles.textButton, s.between]} onPress={() => setShowChat(false)}>
      <Text style={s.label}>CHAT</Text><Text style={styles.link}>Back to live output</Text>
    </Pressable>
    <Chat {...props} />
  </>;
}

const styles = StyleSheet.create({
  compact: { paddingVertical: 8, minHeight: 44 },
  bubble: { maxWidth: '91%', alignSelf: 'flex-end', borderBottomRightRadius: 5 },
  pending: { borderWidth: 1, borderColor: color.line },
  receipt: { flexDirection: 'row', gap: 5, marginLeft: 'auto', alignItems: 'center' },
  queued: { color: color.lime },
  liveQueue: { flexGrow: 0, maxHeight: '30%', marginTop: 8 },
  photoBubble: { width: '91%' },
  details: { flex: 1, gap: 3 },
  browserHeader: { minHeight: 56, marginBottom: 12 },
  heading: { color: color.white, fontSize: 30, fontWeight: '700', letterSpacing: -0.9 },
  textButton: { minHeight: 44, justifyContent: 'center' },
  link: { color: color.lime, fontSize: 14, fontWeight: '600' },
  notice: { marginBottom: 12 },
  unpair: { color: color.red },
  sessionMeta: { gap: 1 },
});

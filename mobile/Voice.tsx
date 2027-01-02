import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native-web';
import { Camera, Check, ClipboardPaste, Images, Mic, Paperclip, Send, Square, Terminal, Volume2, VolumeX, X } from 'lucide-react';
import { spokenText } from './reply';
import { CommandPreview, type Invocation } from './CommandPreview';
import { ContextMeter } from './ContextMeter';
import { MAX_IMAGES, type Pairing, type Prompt, type Thread, type Upload } from '../shared';
import { post } from './api';
import { pasteImage, pickImages, prepareImages } from './composerImages';
import { useRecorder } from './useRecorder';
import { Signal, color, s } from './ui';

type Props = {
  device: Pairing; thread: Thread; offline: boolean; blocked: boolean; refresh: () => void; lock: (locked: boolean) => void;
  commands: (initial?: Invocation, complete?: () => void) => void;
  send: (prompt: Prompt) => Promise<void>;
};

const emptyImages: Upload[] = [];
const inputMin = 44;
const inputMax = 112;

function Button({ label, onPress, children, disabled, filled, expanded }: {
  label: string; onPress: () => void; children: ReactNode; disabled?: boolean; filled?: boolean; expanded?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ disabled, expanded }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, filled && styles.filled, disabled && s.disabled, pressed && s.pressed]}>
    {children}
  </Pressable>;
}

const Transcript = memo(function Transcript({ committed, partial }: { committed: string; partial: string }) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const follow = useRef(true);
  return <ScrollView ref={scroll} style={styles.transcript}
    onScroll={({ nativeEvent: { contentSize, contentOffset, layoutMeasurement } }) => {
      follow.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 36;
    }} scrollEventThrottle={100}
    onContentSizeChange={() => { if (follow.current) scroll.current?.scrollToEnd({ animated: false }); }}>
    <Text selectable accessibilityLabel="Live transcript" style={s.body}>
      {committed}{committed && partial ? ' ' : ''}
      <Text style={styles.provisional}>{partial || (!committed ? 'Your words will appear here…' : '')}</Text>
    </Text>
  </ScrollView>;
});

export function Voice({ device, thread, offline, blocked, refresh, lock, commands, send }: Props) {
  const [literal, setLiteral] = useState(false);
  const [draft, setDraft] = useState<Prompt>();
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [attachments, setAttachments] = useState(false);
  const speech = useRef<SpeechSynthesisUtterance>(null);
  const currentDraft = useRef<Prompt | undefined>(undefined);
  const inFlight = useRef(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const reply = thread.messages.findLast(message => message.role === 'assistant')?.text ?? '';
  const path = `/sessions/${thread.id}`;

  const updateDraft = useCallback((change: Partial<Omit<Prompt, 'id'>> | null) => {
    const previous = currentDraft.current;
    let next: Prompt | undefined;
    if (change) {
      const text = change.text ?? previous?.text ?? '';
      const images = change.images ?? previous?.images ?? emptyImages;
      const dictated = !!text.trim() && (change.dictated ?? previous?.dictated ?? false);
      if (previous && text === previous.text && images === (previous.images ?? emptyImages) && dictated === previous.dictated) return;
      if (text || images.length) next = { id: crypto.randomUUID(), text, dictated, images: images.length ? images : undefined };
    }
    currentDraft.current = next;
    if (!!next !== !!previous) lock(!!next || inFlight.current);
    setDraft(next);
  }, [lock]);

  const run = useCallback(async (status: string, operation: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    lock(true);
    setPending(status);
    setError('');
    try {
      await operation();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not complete this action.');
    } finally {
      inFlight.current = false;
      setPending('');
      lock(!!currentDraft.current);
    }
  }, [lock]);

  const recorder = useRecorder(device, text => {
    const before = currentDraft.current?.text;
    updateDraft({ text: before?.trim() ? `${before}\n${text}` : text, dictated: true });
  }, setError);
  const active = recorder.phase !== 'idle';
  const locked = active || !!pending || !!draft;
  const unavailable = offline || blocked;
  const busy = active || !!pending;
  const images = draft?.images ?? emptyImages;
  const previews = useMemo(() => images.map(image => ({ uri: `data:${image.mimeType};base64,${image.data}` })), [images]);
  const canSend = !!draft?.text.trim() || images.length > 0;
  const slash = !literal && !busy && !draft?.dictated && !images.length && draft?.text.match(/^\/[\w.:-]*(?: +[^\r\n]*)?$/)?.[0];
  const model = thread.model?.replace(/^[^/]+\//, '') || 'Model';
  const effort = thread.effort === 'auto' && thread.effectiveEffort ? `auto · ${thread.effectiveEffort}` : thread.effort || 'Effort';
  const tight = !!draft || thread.busy;
  const preview = (initial?: Invocation) => commands(initial, () => updateDraft(null));
  useEffect(() => { if (!draft?.text.startsWith('/')) setLiteral(false); }, [draft?.text]);
  const canAttach = !busy && images.length < MAX_IMAGES;
  useLayoutEffect(() => { lock(locked); }, [locked, lock]);
  const cancelSpeech = useCallback(() => {
    if (!speech.current) return;
    speech.current = null;
    window.speechSynthesis.cancel();
  }, []);
  useEffect(() => cancelSpeech, [cancelSpeech]);

  const addImages = useCallback((load: (limit: number) => Promise<Blob[]>) => {
    const previous = currentDraft.current?.images ?? emptyImages;
    const limit = MAX_IMAGES - previous.length;
    if (active || inFlight.current) return;
    if (limit <= 0) {
      setError(`You can attach up to ${MAX_IMAGES} images.`);
      return;
    }
    setAttachments(false);
    void run('Adding images…', async () => {
      const sources = await load(limit);
      if (!sources.length) return;
      const added = await prepareImages(sources, limit);
      if (added.images.length) updateDraft({ images: [...previous, ...added.images] });
      if (added.failed) setError('Some images couldn’t be added. Try a JPEG, PNG, or a photo your device can open.');
      else if (added.overflow) setError(`Only ${MAX_IMAGES} images can be attached to one message.`);
    });
  }, [active, run, updateDraft]);

  useEffect(() => {
    const field = input.current as unknown as HTMLTextAreaElement;
    function onPaste(event: ClipboardEvent) {
      const images = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
      if (!images.length) return; // Let the textarea handle ordinary text paste.
      event.preventDefault();
      addImages(async () => images);
    }
    field.addEventListener('paste', onPaste);
    return () => field.removeEventListener('paste', onPaste);
  }, [addImages]);

  useLayoutEffect(() => {
    if (active) return;
    const field = input.current as unknown as HTMLTextAreaElement;
    field.style.height = '0px';
    field.style.height = `${Math.min(inputMax, Math.max(inputMin, field.scrollHeight))}px`;
  }, [active, draft?.text]);

  function deliver(action: 'ask' | 'stop') {
    if (unavailable || active || inFlight.current) return;
    const prompt = action === 'ask' ? currentDraft.current : undefined;
    const hasText = !!prompt?.text.trim();
    if (action === 'ask' && !hasText && !prompt?.images?.length) return;
    setAttachments(false);
    void run(prompt ? 'Sending…' : 'Stopping…', async () => {
      try {
        if (!prompt) {
          await post(device, `${path}/stop`);
          return;
        }
        updateDraft(null);
        try {
          await send(hasText ? prompt : { ...prompt, text: '' });
        } catch (cause) {
          // Keep the original request ID, so a retry cannot submit the same turn twice.
          currentDraft.current = prompt;
          setDraft(prompt);
          throw cause;
        }
      } finally {
        refresh();
      }
    });
  }

  function stopReading() {
    cancelSpeech();
    setReading(false);
  }

  function read() {
    if (speech.current) {
      stopReading();
      return;
    }
    const spoken = spokenText(reply);
    if (!spoken) return;
    const synthesis = window.speechSynthesis;
    if (!synthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      setError('Read aloud is not available in this browser.');
      return;
    }
    // Some browser voices cut off long utterances. Feed short chunks one at a time.
    const chunks = spoken.matchAll(/\S.{0,199}(?:\s|$)|\S{1,200}/gsu);
    function next() {
      const chunk = chunks.next().value;
      if (!chunk) {
        speech.current = null;
        setReading(false);
        return;
      }
      const utterance = new SpeechSynthesisUtterance(chunk[0]);
      function failed(showError: boolean) {
        if (speech.current !== utterance) return;
        speech.current = null;
        setReading(false);
        if (showError) setError('Could not play this reply.');
      }
      utterance.onend = () => { if (speech.current === utterance) next(); };
      utterance.onerror = event => failed(event.error !== 'canceled' && event.error !== 'interrupted');
      speech.current = utterance;
      try {
        synthesis.speak(utterance);
      } catch {
        failed(true);
      }
    }
    setError('');
    setReading(true);
    next();
  }

  return <View style={[s.footer, styles.footer]}>
    {blocked && !thread.managed && <Text accessibilityLiveRegion="polite" style={s.error}>
      This session is waiting on a dialog. Resolve it in OMP on your workstation before sending.
    </Text>}
    {!!error && <Text accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
    {active && <View style={[s.card, styles.recording]}>
      <View style={s.between}>
        <Text accessibilityLiveRegion="polite" style={s.label}>
          {recorder.phase === 'starting' ? 'OPENING MICROPHONE' : recorder.phase === 'connecting' ? 'CONNECTING…' :
            recorder.phase === 'stopping' ? 'FINISHING TRANSCRIPT…' : 'LISTENING'}
        </Text>
        <Text style={s.muted}>{Math.floor(recorder.seconds / 60)}:{String(recorder.seconds % 60).padStart(2, '0')}</Text>
      </View>
      <Transcript committed={recorder.committed} partial={recorder.partial} />
      <View style={styles.meter}><Signal level={recorder.level} /></View>
      <View style={styles.recordingActions}>
        <Pressable accessibilityRole="button" accessibilityLabel="Discard recording" onPress={recorder.cancel}
          style={({ pressed }) => [styles.tool, pressed && s.pressed]}>
          <X size={17} color={color.muted} /><Text style={s.caption}>Discard</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Review recording" disabled={recorder.phase !== 'recording'}
          onPress={recorder.finish} style={({ pressed }) => [styles.tool, styles.filled, recorder.phase !== 'recording' && s.disabled, pressed && s.pressed]}>
          <Check size={17} color={color.ink} /><Text style={[s.caption, styles.ink]}>Review</Text>
        </Pressable>
      </View>
    </View>}
    {!!pending && pending !== 'Sending…' && <View style={styles.status}>
      <ActivityIndicator size="small" color={color.lime} />
      <Text accessibilityLiveRegion="polite" style={s.caption}>{pending}</Text>
    </View>}
    {!active && (!slash || reading) && <View style={styles.tools}>
      {thread.busy && !blocked && <Pressable accessibilityRole="button" accessibilityLabel="Stop agent"
        disabled={offline || busy} onPress={() => deliver('stop')}
        style={({ pressed }) => [styles.tool, (offline || busy) && s.disabled, pressed && s.pressed]}>
        <Square size={13} fill={color.red} color={color.red} /><Text style={[s.caption, styles.danger]}>Stop</Text>
      </Pressable>}
      {(reply || reading) ? <Pressable accessibilityRole="button" accessibilityLabel={reading ? 'Stop reading' : 'Read latest reply aloud'}
        disabled={busy && !reading} onPress={read}
        style={({ pressed }) => [styles.tool, busy && !reading && s.disabled, pressed && s.pressed]}>
        {reading ? <VolumeX size={17} color={color.lime} /> : <Volume2 size={17} color={color.muted} />}
        {!tight && <Text style={s.caption}>{reading ? 'Stop reading' : 'Read aloud'}</Text>}
      </Pressable> : null}
      <View style={styles.pills}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Change model, ${thread.model || 'not reported'}`}
          disabled={busy} onPress={() => commands({ name: 'model', args: '' })}
          style={({ pressed }) => [styles.tool, styles.model, pressed && s.pressed]}>
          <Text style={[s.caption, styles.modelText]} numberOfLines={1} ellipsizeMode="middle">{model}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`Change effort, ${effort}`}
          disabled={busy} onPress={() => commands({ name: 'effort', args: '' })}
          style={({ pressed }) => [styles.tool, pressed && s.pressed]}>
          <Text style={[s.caption, styles.effort]} numberOfLines={1}>{effort}</Text>
        </Pressable>
      </View>
      {draft && <Pressable accessibilityRole="button" accessibilityLabel="Clear draft" disabled={busy}
        onPress={() => { if (!inFlight.current) { updateDraft(null); setError(''); setAttachments(false); } }}
        style={({ pressed }) => [styles.tool, busy && s.disabled, pressed && s.pressed]}>
        <X size={16} color={color.muted} />
      </Pressable>}
    </View>}
    {!active && !!images.length && <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
      style={styles.previews} contentContainerStyle={styles.previewContent}>
      {previews.map((preview, index) => <View key={index} style={styles.thumbnail}>
        <Image source={preview} accessibilityLabel={`Attached image ${index + 1}`} resizeMode="cover" style={styles.photo} />
        <Pressable accessibilityRole="button" accessibilityLabel={`Remove image ${index + 1}`} disabled={busy}
          onPress={() => {
            if (!inFlight.current) updateDraft({ images: images.filter((_, i) => i !== index) });
            setError('');
          }} style={({ pressed }) => [styles.remove, busy && s.disabled, pressed && s.pressed]}>
          <X color={color.white} size={15} />
        </Pressable>
      </View>)}
    </ScrollView>}
    {attachments && <View style={styles.attachmentMenu}>
      <Pressable accessibilityRole="button" accessibilityLabel="Photo library" onPress={() => addImages(limit => pickImages('library', limit))}
        style={({ pressed }) => [styles.tool, styles.attachment, pressed && s.pressed]}>
        <Images size={19} color={color.lime} /><Text style={s.body}>Photo library</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Paste image" onPress={() => addImages(pasteImage)}
        style={({ pressed }) => [styles.tool, styles.attachment, pressed && s.pressed]}>
        <ClipboardPaste size={19} color={color.lime} /><Text style={s.body}>Paste image</Text>
      </Pressable>
    </View>}
    {!!slash && !attachments && <CommandPreview device={device} session={thread.id} text={slash}
      select={preview} literal={() => setLiteral(true)} />}
    {!active && <ContextMeter context={thread.context} compactions={thread.compactions} subagents={thread.subagents} />}
    <View style={[styles.compose, active && styles.hidden]}>
      <View style={styles.bubble}>
        <Button label="Add photos" expanded={attachments} disabled={!canAttach} onPress={() => setAttachments(open => !open)}>
          {attachments ? <X size={21} color={color.lime} /> : <Paperclip size={21} color={color.muted} />}
        </Button>
        <TextInput ref={input} multiline placeholder="Message" accessibilityLabel="Message"
          placeholderTextColor={color.muted} selectionColor={color.lime} editable={!busy} value={draft?.text ?? ''}
          style={styles.input}
          onChangeText={text => {
            if (inFlight.current || active) return;
            updateDraft({ text });
            setError('');
          }} />
        <Button label="Take photo" disabled={!canAttach} onPress={() => addImages(limit => pickImages('camera', limit))}>
          <Camera size={21} color={color.muted} />
        </Button>
      </View>
      <Button label="Record voice" disabled={unavailable || busy} filled={!canSend} onPress={() => {
        if (unavailable || busy || inFlight.current) return;
        lock(true);
        setAttachments(false);
        setError('');
        input.current?.blur();
        stopReading();
        recorder.start();
      }}>
        <Mic size={21} color={canSend ? color.lime : color.ink} />
      </Button>
      {slash ? <Button label="Browse commands" disabled={offline} filled onPress={() => preview()}>
        <Terminal size={20} color={color.ink} />
      </Button> : draft && <Button label="Send message" disabled={unavailable || busy || !canSend} filled onPress={() => deliver('ask')}>
        <Send size={20} color={color.ink} />
      </Button>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  footer: { gap: 7 },
  compose: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  bubble: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-end', borderRadius: 24,
    borderWidth: 1, borderColor: color.line, backgroundColor: color.panel },
  input: { flex: 1, minWidth: 0, minHeight: inputMin, maxHeight: inputMax, color: color.white,
    fontSize: 16, lineHeight: 21, paddingVertical: 11, paddingHorizontal: 0, textAlignVertical: 'top' },
  button: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: color.panel },
  filled: { backgroundColor: color.lime },
  ink: { color: color.ink },
  danger: { color: color.red },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tool: { minHeight: 38, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 5,
    borderRadius: 19, paddingHorizontal: 10, backgroundColor: color.panel },
  pills: { marginLeft: 'auto', minWidth: 0, flexShrink: 1, flexDirection: 'row', gap: 6 },
  model: { minWidth: 0, flexShrink: 1 },
  modelText: { color: color.white, flexShrink: 1 },
  effort: { color: color.lime, fontWeight: '600' },
  status: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 9 },
  recording: { paddingVertical: 10, gap: 4 },
  transcript: { minHeight: 56, maxHeight: 174, marginTop: 6, flexGrow: 0 },
  provisional: { color: color.lime },
  meter: { height: 42, justifyContent: 'center', overflow: 'hidden' },
  hidden: { display: 'none' },
  recordingActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 6 },
  previews: { flexGrow: 0, borderRadius: 16, backgroundColor: color.panel },
  previewContent: { gap: 8, padding: 8 },
  thumbnail: { width: 62, height: 62 },
  photo: { width: '100%', height: '100%', borderRadius: 10, backgroundColor: color.raised },
  remove: { position: 'absolute', top: 2, right: 2, width: 30, height: 30, borderRadius: 15,
    alignItems: 'center', justifyContent: 'center', backgroundColor: '#101215d9' },
  attachmentMenu: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  attachment: { minHeight: 44, borderRadius: 22, gap: 8, paddingHorizontal: 12 },
});

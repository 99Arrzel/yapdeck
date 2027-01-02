import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native-web';
import { Camera, Check, Mic, Paperclip, Send, Square, Terminal, Volume2, VolumeX, X } from 'lucide-react';
import { spokenText } from './reply';
import { CommandPreview, type Invocation } from './CommandPreview';
import { ContextMeter } from './ContextMeter';
import { MAX_IMAGES, type Pairing, type Prompt, type Thread, type Upload } from '../shared';
import { post } from './api';
import { prepareImages } from './composerImages';
import { ImageModal } from './MessageBody';
import { useRecorder } from './useRecorder';
import { Signal, color, s } from './ui';

type Props = {
  device: Pairing; thread: Thread; offline: boolean; blocked: boolean; refresh: () => void; lock: (locked: boolean) => void;
  commands: (initial?: Invocation, complete?: () => void) => void;
  send: (prompt: Prompt) => Promise<void>;
};

const emptyImages: Upload[] = [];

function Button({ label, onPress, children, disabled, filled }: {
  label: string; onPress: () => void; children: ReactNode; disabled?: boolean; filled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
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
  const [previewIndex, setPreviewIndex] = useState<number>();
  const row = useRef<HTMLDivElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const [pickerAnchor, setPickerAnchor] = useState<{ left: number; top: number; width: number; marginBottom: string }>();
  const speech = useRef<SpeechSynthesisUtterance>(null);
  const currentDraft = useRef<Prompt | undefined>(undefined);
  const inFlight = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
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
  const previews = useMemo(() => images.map(image => `data:${image.mimeType};base64,${image.data}`), [images]);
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

  function addImages(sources: File[]) {
    if (!sources.length || active || inFlight.current) return;
    const previous = currentDraft.current?.images ?? emptyImages;
    const limit = MAX_IMAGES - previous.length;
    if (limit <= 0) {
      setError(`You can attach up to ${MAX_IMAGES} images.`);
      return;
    }
    void run('Adding images…', async () => {
      const added = await prepareImages(sources, limit);
      if (added.images.length) updateDraft({ images: [...previous, ...added.images] });
      if (added.failed) setError('Some images couldn’t be added. Try a JPEG, PNG, or a photo your device can open.');
      else if (added.overflow) setError(`Only ${MAX_IMAGES} images can be attached to one message.`);
    });
  }

  // Some iPhones dismiss the keyboard *after* positioning the native menu
  // at the tap. Keep the row at that point if the chat expands underneath it.
  function anchorPicker() {
    if (!document.documentElement.hasAttribute('data-keyboard')) return;
    const { left, top, width } = row.current!.getBoundingClientRect();
    const chat = document.getElementById('root')!.getBoundingClientRect();
    setPickerAnchor({
      left, top: top - chat.top, width,
      // Some keyboards report several intermediate heights before closing.
      marginBottom: `max(0px, var(--keyboard-height-available, 0px) - ${chat.height}px)`,
    });
  }

  useLayoutEffect(() => {
    if (!pickerAnchor) return;
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    const release = () => setPickerAnchor(undefined);
    library.current!.addEventListener('cancel', release, options);
    // Older pickers can return without a cancel event. Never block the next interaction.
    window.addEventListener('pointerdown', release, options);
    window.addEventListener('keydown', release, options);
    window.addEventListener('pagehide', release, options);
    screen.orientation?.addEventListener('change', release, options);
    return () => controller.abort();
  }, [pickerAnchor]);

  function choose(event: ChangeEvent<HTMLInputElement>) {
    setPickerAnchor(undefined);
    const picker = event.currentTarget;
    const files = Array.from(picker.files ?? []);
    picker.value = '';
    addImages(files);
  }

  useLayoutEffect(() => {
    if (active || CSS.supports('field-sizing', 'content')) return;
    const field = input.current!;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
    if (field.selectionEnd === field.value.length) field.scrollTop = field.scrollHeight;
  }, [active, draft?.text]);

  function deliver(action: 'ask' | 'stop') {
    if (unavailable || active || inFlight.current) return;
    const prompt = action === 'ask' ? currentDraft.current : undefined;
    const hasText = !!prompt?.text.trim();
    if (action === 'ask' && !hasText && !prompt?.images?.length) return;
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
        onPress={() => { if (!inFlight.current) { updateDraft(null); setError(''); } }}
        style={({ pressed }) => [styles.tool, busy && s.disabled, pressed && s.pressed]}>
        <X size={16} color={color.muted} />
      </Pressable>}
    </View>}
    {!active && !!images.length && <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
      style={styles.previews} contentContainerStyle={styles.previewContent}>
      {previews.map((uri, index) => <View key={index} style={styles.thumbnail}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Preview image ${index + 1}`} disabled={busy}
          onPress={() => setPreviewIndex(index)}>
          <img src={uri} alt={`Attached image ${index + 1}`} draggable={false}
            style={{ width: 74, height: 74, objectFit: 'cover', borderRadius: 13 }} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`Remove image ${index + 1}`} disabled={busy}
          onPress={() => {
            if (!inFlight.current) updateDraft({ images: images.filter((_, i) => i !== index) });
            setError('');
          }} style={({ pressed }) => [styles.remove, busy && s.disabled, pressed && s.pressed]}>
          <View style={styles.removeBadge}><X color={color.white} size={16} /></View>
        </Pressable>
      </View>)}
    </ScrollView>}
    {previewIndex !== undefined && <ImageModal uri={previews[previewIndex]} label={`Attached image ${previewIndex + 1}`}
      close={() => setPreviewIndex(undefined)} />}
    {!!slash && <CommandPreview device={device} session={thread.id} text={slash}
      select={preview} literal={() => setLiteral(true)} />}
    {!active && <ContextMeter context={thread.context} compactions={thread.compactions} subagents={thread.subagents} />}
    <div className={pickerAnchor ? 'compose-row picking' : 'compose-row'} style={pickerAnchor} hidden={active} ref={row}>
      <div className="message-field">
        <span className="photo-picker">
          <Paperclip size={21} color={color.muted} />
          <input ref={library} type="file" accept="image/*" aria-label="Add photos" disabled={!canAttach}
            multiple={images.length < MAX_IMAGES - 1} onChange={choose} onClick={anchorPicker}
            onPointerDown={event => { if (document.activeElement === input.current) event.preventDefault(); }} />
        </span>
        <label className="message-entry">
          <textarea ref={input} rows={1} placeholder="Message" aria-label="Message" autoComplete="off" autoCapitalize="sentences"
            readOnly={busy} value={draft?.text ?? ''}
            onPaste={event => {
              const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
              if (!files.length) return;
              event.preventDefault();
              addImages(files);
            }}
            onChange={event => {
              if (inFlight.current || active) return;
              updateDraft({ text: event.target.value });
              setError('');
            }} />
        </label>
        <span className="photo-picker">
          <Camera size={21} color={color.muted} />
          <input type="file" accept="image/*" aria-label="Take photo" capture="environment" disabled={!canAttach} onChange={choose} />
        </span>
      </div>
      <Button label="Record voice" disabled={unavailable || busy} filled={!canSend} onPress={() => {
        if (unavailable || busy || inFlight.current) return;
        lock(true);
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
    </div>
  </View>;
}

const styles = StyleSheet.create({
  footer: { gap: 7 },
  button: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: color.panel },
  filled: { backgroundColor: color.lime },
  ink: { color: color.ink },
  danger: { color: color.red },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tool: { minHeight: 44, minWidth: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    borderRadius: 22, paddingHorizontal: 10, backgroundColor: color.panel },
  pills: { marginLeft: 'auto', minWidth: 0, flexShrink: 1, flexDirection: 'row', gap: 6 },
  model: { minWidth: 0, flexShrink: 1 },
  modelText: { color: color.white, flexShrink: 1 },
  effort: { color: color.lime, fontWeight: '600' },
  status: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 9 },
  recording: { paddingVertical: 10, gap: 4 },
  transcript: { minHeight: 56, maxHeight: 174, marginTop: 6, flexGrow: 0 },
  provisional: { color: color.lime },
  meter: { height: 42, justifyContent: 'center', overflow: 'hidden' },
  recordingActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 6 },
  previews: { flexGrow: 0, borderRadius: 16, backgroundColor: color.panel },
  previewContent: { gap: 8, padding: 8 },
  thumbnail: { width: 74, height: 74 },
  remove: { position: 'absolute', top: -8, right: -8, width: 44, height: 44, borderRadius: 22,
    alignItems: 'center', justifyContent: 'center' },
  removeBadge: { width: 27, height: 27, borderRadius: 14, backgroundColor: '#101215df', borderWidth: 1,
    borderColor: '#ffffff40', alignItems: 'center', justifyContent: 'center' },
});

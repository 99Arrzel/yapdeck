import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native-web';
import { ScanLine, X } from 'lucide-react';
import type { Pairing } from './shared';
import { pair, post } from './mobile/api';
import { addComputer, alertComputer, removeComputer, renameComputer, sha256, type AlertLink, type Library } from './mobile/computers';
import { loadLibrary, saveLibrary } from './mobile/computerStorage';
import { Computers } from './mobile/ComputerPicker';
import { listenForAlerts } from './mobile/alerts';
import { Deck } from './mobile/Deck';
import PairingCamera from './mobile/PairingCamera';
import { BrowserInstall, PhoneInstall, showPhoneInstall } from './mobile/PwaInstall';
import { Action, Brand, color, s } from './mobile/ui';

function Connect({ connected, cancel }: {
  connected: (device: Pairing, name: string) => Promise<void>; cancel?: () => void;
}) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [mode, setMode] = useState<'ready' | 'scan' | 'paste'>('ready');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = useRef(false);
  const scan = mode === 'scan';
  const paste = mode === 'paste';

  function openScanner() {
    setError('');
    setMode('scan');
  }

  function openPaste(message = '') {
    setError(message);
    setMode('paste');
  }

  async function redeem(data: string) {
    if (locked.current) return;
    locked.current = true;
    if (scan) setMode('ready');
    setBusy(true);
    setError('');
    try {
      await connected(await pair(data.trim()), name.trim());
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      locked.current = false;
    }
  }

  return <View style={s.frame}>
    <View style={s.header}><Brand /></View>
    <ScrollView contentContainerStyle={s.center} keyboardShouldPersistTaps="handled">
      {scan ? <>
        <View style={connectStyles.camera}><PairingCamera onCode={data => void redeem(data)} onError={openPaste} /></View>
        <Text style={s.note}>Center the QR code from your computer in the camera preview.</Text>
      </> : <>
        <Text accessibilityRole="header" style={s.hero}>{cancel ? 'Add computer' : 'Pair your computer'}</Text>
        <Text style={s.note}>Generate a pairing code on your computer, then scan it or paste it here.</Text>
        <View style={[s.card, connectStyles.form]}>
          <Text style={s.label}>ON YOUR COMPUTER</Text>
          <Text style={s.muted}>New setup: <Text selectable style={connectStyles.command}>bun run pair</Text></Text>
          <Text style={s.muted}>Moving an existing setup? Keep your alerts with{' '}
            <Text selectable style={connectStyles.command}>bun run pair --keep-alerts</Text>.
          </Text>
        </View>
        <TextInput accessibilityLabel="Computer name" placeholder="Computer name (optional)" placeholderTextColor={color.muted}
          autoComplete="off" autoCorrect={false} returnKeyType="done"
          style={[s.card, s.body, connectStyles.form]} maxLength={48} value={name} editable={!busy} onChangeText={setName} />
        {paste && <Text style={s.note}>Run <Text style={connectStyles.command}>bun run pair --text</Text> to copy a private code instead of scanning.</Text>}
        {paste && <TextInput accessibilityLabel="Pairing code" placeholder="Paste pairing code"
          placeholderTextColor={color.muted} style={[s.card, s.body, connectStyles.form]} secureTextEntry autoCapitalize="none"
          autoCorrect={false} autoComplete="off" value={code} editable={!busy} onChangeText={setCode}
          returnKeyType="go" onSubmitEditing={() => { if (code.trim()) void redeem(code); }} />}
        {!cancel && <BrowserInstall />}
      </>}
    </ScrollView>
    <View style={s.footer}>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      <View style={s.row}>
        {scan ? <Action label="Cancel scan" icon={<X color={color.ink} />} onPress={() => setMode('ready')} />
          : paste ? <Action label={busy ? 'Pairing…' : 'Pair computer'} busy={busy}
            disabled={!code.trim() || busy} onPress={() => void redeem(code)} />
          : <Action label={busy ? 'Pairing…' : 'Scan pairing code'} busy={busy}
            icon={<ScanLine color={color.ink} />} onPress={openScanner} />}
      </View>
      <Pressable accessibilityRole="button" disabled={busy} onPress={paste ? openScanner : () => openPaste()}
        style={({ pressed }) => [connectStyles.secondary, pressed && s.pressed, busy && s.disabled]}>
        <Text style={s.body}>{paste ? 'Scan pairing code instead' : scan ? 'Paste pairing code instead' : 'Paste pairing code'}</Text>
      </Pressable>
      {cancel && !scan && <Pressable accessibilityRole="button" disabled={busy} onPress={cancel} style={connectStyles.secondary}>
        <Text style={s.body}>Cancel</Text>
      </Pressable>}
    </View>
  </View>;
}

const connectStyles = StyleSheet.create({
  form: { width: '100%', maxWidth: 390 },
  camera: { width: '96%', maxWidth: 390, aspectRatio: 1, overflow: 'hidden', borderRadius: 24 },
  command: { color: color.white, fontWeight: '700' },
  secondary: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});

function useKeyboardViewport() {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    let width = root.clientWidth;
    let restingHeight = 0;
    let frame = 0;
    function reset() {
      root.removeAttribute('data-keyboard');
      root.style.removeProperty('--keyboard-height-available');
      root.style.removeProperty('--keyboard-top');
    }
    const measure = () => {
      frame = 0;
      const field = document.activeElement;
      const editing = field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && field.type !== 'file');
      // Installed WebKit can shrink innerHeight along with the visual viewport.
      // Compare with the layout viewport and the unfocused height at this width.
      const height = Math.max(root.clientHeight, window.innerHeight);
      if (width !== root.clientWidth || (!editing && viewport.scale === 1)) {
        width = root.clientWidth;
        restingHeight = height;
      }
      const visible = editing && viewport.scale === 1 && Math.max(height, restingHeight) - viewport.height > 100;
      if (visible) {
        // iOS can pan the document as well as the visual viewport. Use document
        // coordinates for the whole chat, including the native text selection.
        root.style.setProperty('--keyboard-top', `${Math.max(0, viewport.pageTop, window.scrollY)}px`);
        root.style.setProperty('--keyboard-height-available', `${viewport.height}px`);
        root.setAttribute('data-keyboard', '');
      } else {
        if (root.hasAttribute('data-keyboard')) reset();
        if (!editing && viewport.scale === 1 && window.scrollY) window.scrollTo(0, 0);
      }
      setOpen(visible);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const controller = new AbortController();
    const options = { signal: controller.signal };
    viewport.addEventListener('resize', schedule, options);
    viewport.addEventListener('scroll', schedule, options);
    window.addEventListener('resize', schedule, options);
    window.addEventListener('scroll', schedule, options);
    document.addEventListener('focusin', schedule, options);
    document.addEventListener('focusout', schedule, options);
    measure();
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
      reset();
    };
  }, []);
  return open;
}

export default function App() {
  const keyboardOpen = useKeyboardViewport();
  const [library, setLibrary] = useState<Library>();
  const [picker, setPicker] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [link, setLink] = useState<AlertLink>();
  const [request, setRequest] = useState<{ origin: string; id: string }>();
  const switching = useRef(false);
  const device = library?.computers.find(c => c.origin === library.active);

  async function save(next: Library) {
    await saveLibrary(next);
    setLibrary(next);
  }

  useEffect(() => {
    if (showPhoneInstall) return;
    void loadLibrary().then(setLibrary).catch(e => setError(e.message));
    if (history.state?.resume) {
      setRequest(history.state.resume);
      history.replaceState(null, '');
    }
    return listenForAlerts(setLink);
  }, []);

  useEffect(() => {
    if (!link || !library) return;
    let current = true;
    void alertComputer(link, library.computers, sha256).then(origin => {
      if (!current) return;
      setLink(undefined);
      if (origin) setRequest({ origin, id: link.id });
    });
    return () => { current = false; };
  }, [link, library]);

  async function select(origin: string) {
    if (switching.current || !library?.computers.some(c => c.origin === origin)) return;
    switching.current = true;
    try {
      await save({ ...library, active: origin });
      setPicker(false);
    } finally {
      switching.current = false;
    }
  }
  return <View style={s.screen}>
    {showPhoneInstall ? <PhoneInstall />
      : !library ? <View style={s.center}>{error ? <Text style={s.error}>{error}</Text> : <ActivityIndicator color={color.lime} />}</View>
        : !device || adding ? <Connect cancel={device ? () => setAdding(false) : undefined}
          connected={async (pairing, name) => {
            const next = addComputer(library, pairing);
            await save(name ? renameComputer(next, pairing.origin, name) : next);
            setAdding(false);
            setRequest(undefined);
          }} />
          : <Deck key={device.origin} device={device} keyboardOpen={keyboardOpen} computers={() => setPicker(true)}
            requested={picker ? undefined : request} handled={() => setRequest(undefined)} selectComputer={select} />}
    {picker && library && <Computers library={library} dismiss={() => setPicker(false)}
      add={() => { setPicker(false); setAdding(true); }}
      select={async origin => { await select(origin); setRequest(undefined); }}
      rename={(origin, name) => save(renameComputer(library, origin, name))}
      remove={async (origin, forget) => {
        const target = library.computers.find(c => c.origin === origin);
        if (!target) return;
        if (!forget) await post(target, '/unpair');
        await save(removeComputer(library, origin));
        setRequest(undefined);
        setPicker(false);
      }} />}
  </View>;
}

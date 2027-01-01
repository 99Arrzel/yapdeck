import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ScanLine, X } from 'lucide-react-native';
import type { Pairing } from './shared';
import { pair, post } from './mobile/api';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { addComputer, alertComputer, removeComputer, renameComputer, type AlertLink, type Library } from './mobile/computers';
import { loadLibrary, saveLibrary } from './mobile/computerStorage';
import { Computers } from './mobile/ComputerPicker';
import { listenForAlerts } from './mobile/alerts';
import { Deck } from './mobile/Deck';
import { Action, Brand, Signal, color, s } from './mobile/ui';

function Connect({ connected, initialError, cancel }: {
  connected: (device: Pairing, name: string) => Promise<void>; initialError: string; cancel?: () => void;
}) {
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const [permission, ask] = useCameraPermissions();
  const [scan, setScan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const locked = useRef(false);
  const settings = permission && !permission.granted && !permission.canAskAgain;

  async function open() {
    setError('');
    if (settings) return Linking.openSettings();
    try {
      if (permission?.granted || (await ask()).granted) setScan(true);
      else setError('Camera access is needed to scan your code.');
    } catch {
      setError('Could not open the camera. Check camera permissions.');
    }
  }

  async function redeem(data: string) {
    if (locked.current) return;
    locked.current = true;
    setScan(false);
    setBusy(true);
    try {
      const value = data.trim();
      await connected(await pair(value.startsWith('http') ? decodeURIComponent(new URL(value).hash.slice(1)) : value), name.trim());
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      locked.current = false;
    }
  }

  return <View style={s.frame}>
    <View style={s.header}><Brand /></View>
    <ScrollView contentContainerStyle={s.center}>
      {scan ? <>
        <View style={{ width: '96%', aspectRatio: 1, overflow: 'hidden', borderRadius: 24 }}>
          <CameraView style={s.screen} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => void redeem(data)}
            onMountError={() => { setError('Could not start the camera.'); setScan(false); }} />
        </View>
        <Text style={s.note}>Scan the code from bun run pair on your own workstation.</Text>
      </> : <>
        <Signal />
        <Text style={s.hero}>{cancel ? 'Add computer' : 'Talk to your\nworkstation.'}</Text>
        <Text style={s.note}>{cancel ? 'Run bun run pair on the new computer. Each computer keeps its own sessions and settings.' :
          'Send a message, photo or voice prompt. Your computer handles transcription.'}</Text>
        <TextInput accessibilityLabel="Computer name" placeholder="Computer name (optional)" placeholderTextColor={color.muted}
          style={[s.card, s.body, { width: '100%' }]} maxLength={48} value={name} editable={!busy} onChangeText={setName} />
        {Platform.OS === 'web' && <TextInput accessibilityLabel="Pairing link" placeholder="Paste pairing link"
          placeholderTextColor={color.muted} style={[s.card, s.body, { width: '100%' }]}
          secureTextEntry autoCapitalize="none" value={link} editable={!busy} onChangeText={setLink} />}
      </>}
    </ScrollView>
    <View style={s.footer}>
      {!!error && <Text style={s.error}>{error}</Text>}
      {scan ? <View style={s.row}><Action label="Cancel" icon={<X color={color.ink} />} onPress={() => setScan(false)} /></View>
        : Platform.OS === 'web' ? <View style={s.row}><Action label={busy ? 'Pairing…' : 'Pair computer'} busy={busy}
            disabled={!link.trim() || busy} onPress={() => void redeem(link)} /></View>
          : <View style={s.row}><Action label={busy ? 'Pairing…' : settings ? 'Open Settings' : 'Scan pairing code'} busy={busy}
            icon={<ScanLine color={color.ink} />} onPress={open} /></View>}
      {cancel && !scan && <Pressable accessibilityRole="button" disabled={busy} onPress={cancel} style={{ padding: 12 }}>
        <Text style={[s.body, { textAlign: 'center' }]}>Cancel</Text>
      </Pressable>}
      {Platform.OS !== 'web' && !scan && <Pressable onPress={() => setError('Start the bridge, then run bun run pair on your computer.')}>
        <Text style={[s.caption, { textAlign: 'center', padding: 8 }]}>Where do I find the code?</Text>
      </Pressable>}
    </View>
  </View>;
}

export default function App() {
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
    void loadLibrary().then(async saved => {
      if (Platform.OS === 'web' && location.hash) {
        const hash = location.hash.slice(1);
        history.replaceState(null, '', location.pathname);
        try {
          await save(addComputer(saved, await pair(decodeURIComponent(hash))));
          return;
        } catch (e) {
          setError((e as Error).message);
          setAdding(true);
        }
      }
      setLibrary(saved);
    }).catch(e => setError(e.message));
    const subscription = listenForAlerts(setLink);
    return () => { void subscription.then(listener => listener?.remove()); };
  }, []);

  useEffect(() => {
    if (!link || !library) return;
    let current = true;
    void alertComputer(link, library.computers, text => digestStringAsync(CryptoDigestAlgorithm.SHA256, text)).then(origin => {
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
  return <SafeAreaProvider>
    <SafeAreaView style={s.screen}>
      <StatusBar style="light" />
      {!library ? <View style={s.center}>{error ? <Text style={s.error}>{error}</Text> : <ActivityIndicator color={color.lime} />}</View>
        : !device || adding ? <Connect initialError={error} cancel={device ? () => { setError(''); setAdding(false); } : undefined}
            connected={async (pairing, name) => {
              const next = addComputer(library, pairing);
              await save(name ? renameComputer(next, pairing.origin, name) : next);
              setError('');
              setAdding(false);
              setRequest(undefined);
            }} />
          : <Deck key={device.origin} device={device} computers={() => setPicker(true)}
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
    </SafeAreaView>
  </SafeAreaProvider>;
}

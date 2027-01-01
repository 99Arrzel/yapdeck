import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ScanLine, X } from 'lucide-react-native';
import type { Pairing } from './shared';
import { loadDevice, pair } from './mobile/api';
import { Deck } from './mobile/Deck';
import { Action, Brand, Signal, color, s } from './mobile/ui';

function Connect({ connected, initialError }: { connected: (device: Pairing) => void; initialError: string }) {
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
      connected(await pair(data));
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
        <Text style={s.hero}>Talk to your{'\n'}workstation.</Text>
        <Text style={s.note}>Send a message, photo or voice prompt.{`\n`}Your computer handles transcription.</Text>
      </>}
    </ScrollView>
    <View style={s.footer}>
      {!!error && <Text style={s.error}>{error}</Text>}
      {scan ? <View style={s.row}><Action label="Cancel" icon={<X color={color.ink} />} onPress={() => setScan(false)} /></View>
        : Platform.OS === 'web' ? <Text style={[s.note, { alignSelf: 'center' }]}>Open the local link from{`\n`}bun run pair --web</Text>
          : <View style={s.row}><Action label={busy ? 'Pairing…' : settings ? 'Open Settings' : 'Scan pairing code'} busy={busy}
            icon={<ScanLine color={color.ink} />} onPress={open} /></View>}
      {Platform.OS !== 'web' && !scan && <Pressable onPress={() => setError('Start the bridge, then run bun run pair on your computer.')}>
        <Text style={[s.caption, { textAlign: 'center', padding: 8 }]}>Where do I find the code?</Text>
      </Pressable>}
    </View>
  </View>;
}

export default function App() {
  const [device, setDevice] = useState<Pairing | null>();
  const [error, setError] = useState('');
  useEffect(() => {
    loadDevice().then(setDevice).catch(e => { setError(e.message); setDevice(null); });
  }, []);
  return <SafeAreaProvider>
    <SafeAreaView style={s.screen}>
      <StatusBar style="light" />
      {device === undefined ? <View style={s.center}><ActivityIndicator color={color.lime} /></View>
        : device ? <Deck device={device} disconnect={() => { setError(''); setDevice(null); }} />
          : <Connect connected={setDevice} initialError={error} />}
    </SafeAreaView>
  </SafeAreaProvider>;
}

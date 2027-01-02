import { useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native-web';
import { Download, Smartphone } from 'lucide-react';
import { Brand, color, s } from './ui';

const browser = typeof window !== 'undefined';
const appleMobile = browser && (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const standalone = browser && (window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true);
export const showPhoneInstall = appleMobile && !standalone;

const steps = [
  ['Tap', 'Share', ' in Safari.'],
  ['Choose', 'Add to Home Screen', '.'],
  ['Turn on', 'Open as Web App', ' if shown.'],
  ['Tap', 'Add', '.'],
];

export function PhoneInstall() {
  return <View style={s.frame}>
    <View style={s.header}><Brand /></View>
    <ScrollView contentContainerStyle={s.center}>
      <View style={styles.badge}><Smartphone color={color.lime} size={24} aria-hidden /></View>
      <Text style={s.label}>HOME SCREEN SETUP</Text>
      <Text accessibilityRole="header" style={s.hero}>Install YapDeck</Text>
      <Text style={s.note}>Add YapDeck to your Home Screen to use it as an app and receive alerts.</Text>
      <View style={[s.card, styles.card]}>
        {steps.map(([verb, action, rest], index) => <View key={action} style={s.row}>
          <View style={styles.number}><Text style={s.label}>{index + 1}</Text></View>
          <Text style={[s.body, styles.step]}>{verb} <Text style={styles.strong}>{action}</Text>{rest}</Text>
        </View>)}
      </View>
      <Text style={s.note}>Open the new <Text style={styles.strong}>YapDeck</Text> icon to pair with your computer.
        No pairing code is needed to install.</Text>
    </ScrollView>
  </View>;
}

type InstallPrompt = Event & { prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }> };
let installState: InstallPrompt | 'installed' | undefined;
const listeners = new Set<() => void>();

function updateInstallState(next: typeof installState) {
  installState = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

if (browser && !appleMobile && !standalone) {
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    updateInstallState(event as InstallPrompt);
  });
  window.addEventListener('appinstalled', () => updateInstallState('installed'));
}

export function BrowserInstall() {
  const [instructions, setInstructions] = useState(false);
  const state = useSyncExternalStore(subscribe, () => installState, () => undefined);
  if (!browser || appleMobile || standalone || state === 'installed') return null;

  async function install() {
    const pending = installState;
    if (pending === 'installed') return;
    if (!pending) {
      setInstructions(open => !open);
      return;
    }
    updateInstallState(undefined);
    setInstructions(false);
    try {
      await pending.prompt();
    } catch {
      setInstructions(true);
    }
  }

  return <View style={styles.card}>
    <Pressable accessibilityRole="button" accessibilityState={state ? undefined : { expanded: instructions }}
      onPress={() => void install()} style={({ pressed }) => [s.row, styles.installAction, pressed && s.pressed]}>
      <Download color={color.lime} size={16} aria-hidden />
      <Text style={s.body}>Install YapDeck</Text>
    </Pressable>
    {instructions && <View style={s.card}>
      <Text style={s.muted}>Use the install icon in the address bar, or look for Install or Add to Home Screen in your browser’s menu.</Text>
      <Text style={s.muted}>On Mac Safari, choose File → Add to Dock. If your browser doesn’t offer installation, keep using YapDeck here.</Text>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  badge: { width: 48, height: 48, borderRadius: 16, backgroundColor: color.panel, alignItems: 'center', justifyContent: 'center' },
  card: { width: '100%', maxWidth: 390 },
  number: { width: 26, height: 26, borderRadius: 13, backgroundColor: color.raised, alignItems: 'center', justifyContent: 'center' },
  step: { flex: 1 },
  strong: { color: color.white, fontWeight: '700' },
  installAction: { justifyContent: 'center', minHeight: 44 },
});

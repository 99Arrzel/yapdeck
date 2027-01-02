import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Switch, Text, View } from 'react-native-web';
import { Check, MessageCircle, SquareTerminal, WrapText } from 'lucide-react';
import { color, s } from './ui';

type Display = { live: boolean; wrap: boolean };
const displayKey = (origin: string) => `yapdeck.display.${origin}`;

export function loadDisplay(origin: string): Display {
  const current = localStorage.getItem(displayKey(origin));
  return current ? JSON.parse(current) : { live: false, wrap: true };
}

type Props = { origin: string; display: Display; change: (next: Display) => void; dismiss: () => void };

export function DisplaySettings({ origin, display, change, dismiss }: Props) {
  const key = displayKey(origin);
  const [error, setError] = useState(false);

  function update(next: Display) {
    const value = JSON.stringify(next);
    try {
      localStorage.setItem(key, value);
      setError(false);
    } catch {
      setError(true);
    }
    change(next);
  }

  return <Modal transparent visible animationType="fade" onRequestClose={dismiss}>
    <View style={styles.overlay}>
      <Pressable accessibilityLabel="Dismiss settings" style={StyleSheet.absoluteFill} onPress={dismiss} />
      <View style={[styles.sheet, { paddingBottom: 24 }]}>
        <View style={s.between}>
          <Text accessibilityRole="header" style={styles.heading}>Settings</Text>
          <Pressable accessibilityRole="button" style={styles.done} onPress={dismiss}>
            <Text style={styles.link}>Done</Text>
          </Pressable>
        </View>
        <Text style={s.label}>SESSION VIEW</Text>
        <View accessibilityRole="radiogroup" style={styles.group}>
          {[false, true].map(live => {
            const selected = live === display.live;
            const Icon = live ? SquareTerminal : MessageCircle;
            const label = live ? 'Live output' : 'Compact chat';
            return <Pressable key={label} accessibilityRole="radio" accessibilityLabel={label}
              aria-checked={selected} accessibilityState={{ checked: selected }} onPress={() => update({ ...display, live })}
              style={({ pressed }) => [styles.option, pressed && s.pressed]}>
              <Icon size={21} color={selected ? color.lime : color.muted} />
              <View style={styles.details}>
                <Text style={s.body}>{label}</Text>
                <Text style={s.caption}>{live ? 'Follow OMP’s terminal as it works.' : 'Show messages and agent status.'}</Text>
              </View>
              {selected && <Check size={20} color={color.lime} />}
            </Pressable>;
          })}
        </View>
        {display.live && <View style={[styles.group, styles.option]}>
          <WrapText size={20} color={color.muted} />
          <Text style={[s.body, styles.details]}>Wrap long lines</Text>
          <Switch accessibilityLabel="Wrap long lines" value={display.wrap} onValueChange={wrap => update({ ...display, wrap })}
            trackColor={{ true: color.lime, false: color.line }} />
        </View>}
        <Text style={s.muted}>Applies to this computer only. Sessions without terminal access use compact chat.</Text>
        {error && <Text style={s.error}>Couldn’t save this preference. It will reset when the app closes.</Text>}
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.64)' },
  sheet: { width: '100%', maxWidth: 610, padding: 20, backgroundColor: color.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, gap: 14 },
  heading: { ...s.title, fontSize: 24 },
  done: { minHeight: 44, paddingHorizontal: 6, justifyContent: 'center' },
  link: { color: color.lime, fontSize: 16, fontWeight: '600' },
  group: { backgroundColor: color.raised, borderRadius: 16 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 15 },
  details: { flex: 1, gap: 3 },
});

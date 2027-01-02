import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native-web';
import { AppUpdate } from './AppUpdate';
import { Sheet, Toggle } from './Sheet';
import { Check, MessageCircle, SquareTerminal, WrapText } from 'lucide-react';
import { color, s } from './ui';

type Display = { live: boolean; wrap: boolean };
const displayKey = (origin: string) => `yapdeck.display.${origin}`;

export function loadDisplay(origin: string): Display {
  const current = localStorage.getItem(displayKey(origin));
  return current ? JSON.parse(current) : { live: false, wrap: true };
}

type Props = {
  origin: string; display: Display; change: (next: Display) => void; dismiss: () => void;
  blocked: boolean; reload: () => void;
};

export function DisplaySettings({ origin, display, change, dismiss, blocked, reload }: Props) {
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

  return <Sheet title="Settings" dismiss={dismiss}>
      <View style={styles.sheet}>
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
          <Toggle label="Wrap long lines" checked={display.wrap} change={wrap => update({ ...display, wrap })} />
        </View>}
        <Text style={s.muted}>Applies to this computer only. Sessions without terminal access use compact chat.</Text>
        {error && <Text style={s.error}>Couldn’t save this preference. It will reset when the app closes.</Text>}
        <AppUpdate blocked={blocked} reload={reload} />
      </View>
  </Sheet>;
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: 20, gap: 14 },
  heading: { ...s.title, fontSize: 24 },
  done: { minHeight: 44, paddingHorizontal: 6, justifyContent: 'center' },
  link: { color: color.lime, fontSize: 16, fontWeight: '600' },
  group: { backgroundColor: color.raised, borderRadius: 16 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 15 },
  details: { flex: 1, gap: 3 },
});

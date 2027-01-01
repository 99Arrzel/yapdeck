import { useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Pairing, Thread } from '../shared';
import { post } from './api';
import { LiveOutput } from './LiveOutput';
import { color, s } from './ui';

const shortcuts = [
  ['esc', 'Esc'], ['up', '↑'], ['down', '↓'], ['enter', 'Enter'], ['tab', 'Tab'], ['space', 'Space'],
  ['left', '←'], ['right', '→'], ['pageup', 'Page up'], ['pagedown', 'Page down'],
];

export function CommandOutput({ device, thread, name, interaction, dismiss }: {
  device: Pairing; thread: Thread; name?: string; interaction?: string; dismiss: () => void;
}) {
  const [error, setError] = useState('');
  const sending = useRef(false);
  const turn = useRef(thread.turn);
  const disabled = interaction ? thread.busy : !thread.blocked || turn.current !== thread.turn;
  async function press(key: string) {
    if (sending.current) return;
    sending.current = true;
    setError('');
    try {
      await post(device, `/sessions/${thread.id}/key`, { interaction, key, turn: interaction ? undefined : turn.current });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      sending.current = false;
    }
  }
  return <Modal visible animationType="slide" onRequestClose={dismiss}>
    <SafeAreaView style={s.screen}>
      <View style={[s.frame, styles.frame]}>
        <Text numberOfLines={1} style={s.title}>{name ? `/${name}` : 'Oh My Pi needs input'}</Text>
        <LiveOutput device={device} thread={thread} wrap={false} openChat={dismiss} />
        {!!error && <Text style={s.error}>{error}</Text>}
        <Text style={s.caption}>These keys go to Oh My Pi. Use Esc to leave a menu.</Text>
        <ScrollView horizontal style={styles.controls} contentContainerStyle={styles.keys}>
          {shortcuts.map(([key, label]) => <Pressable key={key} accessibilityRole="button" accessibilityLabel={`Press ${key}`}
            disabled={disabled} onPress={() => press(key)} style={({ pressed }) => [styles.key, (disabled || pressed) && s.disabled]}>
            <Text style={[s.body, key === 'enter' && styles.enter]}>{label}</Text>
          </Pressable>)}
        </ScrollView>
      </View>
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  frame: { gap: 8, paddingTop: 12, paddingBottom: 8 },
  controls: { flexGrow: 0 },
  keys: { gap: 6 },
  key: { minWidth: 46, minHeight: 46, paddingHorizontal: 13, borderRadius: 14, backgroundColor: color.raised, justifyContent: 'center', alignItems: 'center' },
  enter: { color: color.lime, fontWeight: '600' },
});

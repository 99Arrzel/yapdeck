import { type ComponentRef, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MessageCircle, Pause, Play, WrapText } from 'lucide-react-native';
import type { Pairing, TerminalOutput } from '../shared';
import { usePoll } from './useSessions';
import { color, s } from './ui';

type Props = { device: Pairing; id: string; onChat: () => void };

export function LiveOutput({ device, id, onChat }: Props) {
  const [paused, setPaused] = useState(false);
  const [wrap, setWrap] = useState(true);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const { state, offline } = usePoll<TerminalOutput>(device, paused ? null : `/sessions/${id}/output`, 1000);
  const text = <Text selectable style={styles.output}>{state?.text || 'Empty screen'}</Text>;
  return <View style={styles.frame}>
    <View style={s.between}>
      <Text style={[s.label, paused && styles.paused]}>{paused ? 'PAUSED' : 'LIVE OUTPUT'}</Text>
      <View style={styles.tools}>
        <Pressable accessibilityRole="button" accessibilityLabel={wrap ? 'Show original line widths' : 'Wrap lines'}
          accessibilityState={{ selected: wrap }} style={styles.button} onPress={() => setWrap(value => !value)}>
          <WrapText size={19} color={wrap ? color.lime : color.muted} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={paused ? 'Resume live output' : 'Pause live output'}
          style={styles.button} onPress={() => {
            if (paused) scroll.current?.scrollToEnd({ animated: false });
            setPaused(value => !value);
          }}>
          {paused ? <Play size={18} color={color.lime} /> : <Pause size={18} color={color.white} />}
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to chat" onPress={onChat} style={styles.button}>
          <MessageCircle color={color.lime} size={17} /><Text style={styles.link}>Chat</Text>
        </Pressable>
      </View>
    </View>
    {offline ? <Text style={s.error}>{offline}</Text> : state?.activity ?
      <Text numberOfLines={2} style={styles.activity}>{state.activity}</Text> : null}
    <ScrollView ref={scroll} style={styles.screen} contentContainerStyle={styles.content}
      onContentSizeChange={() => { if (!paused) scroll.current?.scrollToEnd({ animated: false }); }}>
      {!state ? <ActivityIndicator color={color.lime} /> : wrap ? text :
        <ScrollView horizontal showsHorizontalScrollIndicator>{text}</ScrollView>}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  frame: { flex: 1, paddingTop: 8 },
  tools: { flexDirection: 'row' },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44, minWidth: 44, paddingHorizontal: 6 },
  link: { color: color.lime, fontSize: 14, fontWeight: '600' },
  paused: { color: color.muted },
  activity: { ...s.muted, paddingBottom: 10 },
  screen: { backgroundColor: '#090b0e', borderRadius: 16, flex: 1 },
  content: { padding: 12 },
  output: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 13, lineHeight: 19, color: color.white },
});

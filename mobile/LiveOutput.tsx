import { type ComponentRef, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native-web';
import { MessageCircle, Pause, Play } from 'lucide-react';
import type { Pairing, TerminalOutput, Thread } from '../shared';
import { MessageBody } from './MessageBody';
import { usePoll } from './useSessions';
import { color, s } from './ui';

type Props = { device: Pairing; thread: Thread; wrap: boolean; openChat: () => void };

export function LiveOutput({ device, thread, wrap, openChat }: Props) {
  const { id } = thread;
  const [paused, setPaused] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const { state, offline } = usePoll<TerminalOutput>(device, paused ? null : `/sessions/${id}/output`, 1000);
  const output = state && <MessageBody terminal={thread} device={device} session={id} images={state.images}
    text={state.text || 'Empty screen'} spans={state.spans} />;
  return <View style={styles.frame}>
    <View style={s.between}>
      <Text style={[s.label, paused && styles.paused]}>{paused ? 'PAUSED' : 'LIVE OUTPUT'}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Open chat" style={styles.button} onPress={openChat}>
        <MessageCircle size={16} color={color.lime} /><Text style={styles.link}>Chat</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={paused ? 'Resume live output' : 'Pause live output'}
        style={styles.button} onPress={() => {
          if (paused) scroll.current?.scrollToEnd({ animated: false });
          setPaused(value => !value);
        }}>
        {paused ? <Play size={16} color={color.lime} /> : <Pause size={16} color={color.lime} />}
        <Text style={styles.link}>{paused ? 'Resume' : 'Pause'}</Text>
      </Pressable>
    </View>
    {offline ? <Text style={s.error}>{offline}</Text> : state?.activity ?
      <Text numberOfLines={2} style={styles.activity}>{state.activity}</Text> : null}
    <ScrollView ref={scroll} style={styles.screen} contentContainerStyle={styles.content}
      onContentSizeChange={() => { if (!paused) scroll.current?.scrollToEnd({ animated: false }); }}>
      {!output ? <ActivityIndicator color={color.lime} /> : wrap ? output :
        <ScrollView horizontal showsHorizontalScrollIndicator>{output}</ScrollView>}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  frame: { flex: 1, paddingTop: 8 },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44, minWidth: 44, paddingHorizontal: 6 },
  link: { color: color.lime, fontSize: 14, fontWeight: '600' },
  paused: { color: color.muted },
  activity: { ...s.muted, paddingBottom: 10 },
  screen: { backgroundColor: '#090b0e', borderRadius: 16, flex: 1 },
  content: { padding: 12 },
});

import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ChevronRight, Terminal } from 'lucide-react-native';
import { acceptsArguments, type Pairing, type SlashCommand } from '../shared';
import { loadCommands } from './api';
import { color, s } from './ui';

export type Invocation = { name: string; args: string };
const first = ['model', 'effort', 'new', 'restart', 'compact', 'review'];

export function CommandPreview({ device, session, text, select, literal }: {
  device: Pairing; session: string; text: string; select: (invocation?: Invocation) => void; literal: () => void;
}) {
  const [commands, setCommands] = useState<SlashCommand[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    loadCommands(device, session).then(({ commands }) => {
      if (disposed) return;
      const rank = (name: string) => first.includes(name) ? first.indexOf(name) : first.length;
      setCommands([...commands].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name)));
    }).catch(e => { if (!disposed) setError(e.message); });
    return () => { disposed = true; };
  }, [device, session]);
  const space = text.indexOf(' ');
  const query = text.slice(1, space < 0 ? undefined : space).toLowerCase();
  const args = space < 0 ? '' : text.slice(space + 1).trim();
  const matches = commands?.filter(c => (!args || acceptsArguments(c.name)) && [c.name, ...c.aliases ?? []].some(name =>
    space >= 0 ? name.toLowerCase() === query : name.toLowerCase().startsWith(query)));
  return <View style={styles.preview}>
    <View style={s.between}>
      <Pressable accessibilityRole="button" accessibilityLabel="Browse Oh My Pi commands" style={styles.title} onPress={() => select()}>
        <Terminal size={15} color={color.lime} /><Text style={s.label}>OH MY PI</Text><ChevronRight size={14} color={color.muted} />
      </Pressable>
      <Pressable accessibilityRole="button" style={styles.literal} onPress={literal}><Text style={s.caption}>Use as text</Text></Pressable>
    </View>
    {error ? <Text style={s.error}>{error}</Text> : !matches ? <ActivityIndicator color={color.lime} /> : !matches.length ?
      <Text style={styles.empty}>No matching commands. Send as text instead.</Text> :
      <ScrollView key={query} keyboardShouldPersistTaps="handled" style={styles.results}>
        {matches.map(c => <Pressable key={c.name} accessibilityRole="button" accessibilityLabel={`Preview /${c.name}`}
          onPress={() => select({ name: c.name, args })} style={({ pressed }) => [styles.item, pressed && s.pressed]}>
          <View style={styles.row}>
            <Text style={styles.name}>/{c.name}</Text>
            {!!(args || c.hint) && <Text style={[s.caption, styles.hint]} numberOfLines={1}>{args || c.hint}</Text>}
          </View>
          {!!c.description && <Text numberOfLines={1} style={s.muted}>{c.description}</Text>}
        </Pressable>)}
      </ScrollView>}
  </View>;
}

const styles = StyleSheet.create({
  preview: { backgroundColor: color.panel, borderColor: color.line, borderWidth: 1, borderRadius: 18, overflow: 'hidden' },
  title: { flexDirection: 'row', gap: 7, alignItems: 'center', minHeight: 38, paddingHorizontal: 14 },
  literal: { minHeight: 38, justifyContent: 'center', paddingHorizontal: 14 },
  results: { flexGrow: 0, maxHeight: 194 },
  empty: { ...s.muted, padding: 12 },
  item: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: color.line, paddingHorizontal: 14, paddingVertical: 9 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { ...s.body, fontWeight: '600', flexShrink: 1 },
  hint: { flexShrink: 1 },
});

import { useMemo } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Check, Ellipsis, Plus, Radio } from 'lucide-react-native';
import { OMP_SPACE, type Session, type Space } from '../shared';
import { color, s } from './ui';

type Props = {
  spaces: Space[];
  sessions: Session[];
  selected: string | null;
  loading: boolean;
  offline: boolean;
  onSelect: (id: string) => void;
  onOptions: (session: Session) => void;
  onNew: (space: Space, number: number) => void;
};

export function sessionTitle(session: Session) {
  const title = session.title?.trim();
  return title && title !== 'Untitled session' ? title : session.project || session.terminal || 'Untitled session';
}

export function sessionTab(session: Session) {
  return session.tab && /^\d+$/.test(session.tab) ? `Tab ${session.tab}` : session.tab;
}

function SessionStatus({ session, offline }: { session: Session; offline?: boolean }) {
  const label = offline ? 'Offline' : session.blocked ? 'Blocked' : session.busy ? 'Working' : 'Ready';
  const tint = offline ? color.muted : session.blocked ? color.red : session.busy ? color.lime : color.muted;
  return <View style={styles.status}>
    <View style={[styles.dot, { backgroundColor: tint }]} />
    <Text style={[s.caption, { color: tint }]}>{label}</Text>
  </View>;
}

function SessionRow({ session, selected, showPane, offline, onSelect, onOptions }: {
  session: Session; selected: boolean; showPane: boolean; offline: boolean;
  onSelect: Props['onSelect']; onOptions: Props['onOptions'];
}) {
  const tab = sessionTab(session);
  const context = tab && session.project && tab !== session.project ? `${tab} · ${session.project}` : tab || session.project;
  return <View style={s.row}>
    <Pressable accessibilityRole="button" accessibilityState={{ selected }}
      accessibilityHint="Tap to open or hold for session options."
      style={({ pressed }) => [styles.session, s.between, pressed && s.pressed]}
      onPress={() => onSelect(session.id)} onLongPress={() => onOptions(session)}>
      <View style={styles.sessionDetails}>
        {!!context && <Text style={s.caption} numberOfLines={1}>{context}</Text>}
        <Text style={s.body} numberOfLines={2}>{sessionTitle(session)}</Text>
        <View style={styles.sessionMeta}>
          <Text style={s.caption}>{session.profile || 'Personal'}</Text>
          <SessionStatus session={session} offline={offline} />
          {showPane && !!session.terminal && <Text style={s.caption} numberOfLines={1}>Pane {session.terminal}</Text>}
        </View>
      </View>
      {selected && <Check size={19} color={color.lime} />}
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={`Options for ${sessionTitle(session)}`}
      onPress={() => onOptions(session)} style={({ pressed }) => [s.iconButton, styles.options, pressed && s.pressed]}>
      <Ellipsis size={21} color={color.muted} />
    </Pressable>
  </View>;
}

export function SessionBrowser({ spaces, sessions, selected, loading, offline, onSelect, onOptions, onNew }: Props) {
  const { grouped, other } = useMemo(() => {
    const grouped = new Map(spaces.map(space => [space.id, [] as Session[]]));
    const other: Session[] = [];
    for (const session of sessions) (grouped.get(session.spaceId ?? '') ?? other).push(session);
    return { grouped, other };
  }, [spaces, sessions]);

  function rows(group: Session[]) {
    const tabs = new Map<string, number>();
    for (const { tab } of group) if (tab) tabs.set(tab, (tabs.get(tab) ?? 0) + 1);
    return <View style={styles.group}>
      {group.map((session, index) => <View key={session.id}>
        {index > 0 && <View style={styles.separator} />}
        <SessionRow session={session} selected={session.id === selected} offline={offline}
          showPane={!!session.tab && (tabs.get(session.tab) ?? 0) > 1} onSelect={onSelect} onOptions={onOptions} />
      </View>)}
    </View>;
  }

  return <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
    {loading && <ActivityIndicator color={color.lime} />}
    {!loading && !offline && !spaces.length && !sessions.length && <View style={s.center}>
      <Radio size={40} color={color.lime} />
      <Text style={s.title}>Waiting for OMP</Text>
      <Text style={s.note}>Start Oh My Pi with the YapDeck extension on this computer.</Text>
    </View>}
    {spaces.map((space, index) => {
      const group = grouped.get(space.id)!;
      const direct = space.id === OMP_SPACE;
      const number = spaces[0]?.id === OMP_SPACE ? index : index + 1;
      return <View key={space.id} style={styles.section}>
        <View style={s.between}>
          <View style={styles.spaceDetails} accessibilityRole="header">
            <Text style={[s.label, !direct && !space.active && styles.inactive]}>
              {direct ? 'DIRECT' : `SPACE ${number}${space.active ? ' · ACTIVE' : ''}`}
            </Text>
            <Text style={s.title}>{space.name}</Text>
          </View>
          {!!space.folders.length && <Pressable accessibilityRole="button"
            accessibilityLabel={direct ? 'New Oh My Pi session' : `New session in ${space.name}, space ${number}`}
            accessibilityState={{ disabled: offline }} disabled={offline} onPress={() => onNew(space, number)}
            style={({ pressed }) => [styles.add, offline && s.disabled, pressed && s.pressed]}>
            <Plus size={18} color={color.lime} /><Text style={styles.addLabel}>New session</Text>
          </Pressable>}
        </View>
        {group.length ? rows(group) : <Text style={[s.muted, styles.empty]}>{direct ? 'Start a session directly on this computer.' : 'No live sessions'}</Text>}
      </View>;
    })}
    {!!other.length && <View style={styles.section}>
      <Text accessibilityRole="header" style={s.title}>Other live sessions</Text>
      {rows(other)}
    </View>}
  </ScrollView>;
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { flexGrow: 1, gap: 24, paddingBottom: 16 },
  section: { gap: 10 },
  spaceDetails: { flex: 1, gap: 5 },
  inactive: { color: color.muted },
  group: { backgroundColor: color.panel, borderRadius: 18 },
  session: { flex: 1, minHeight: 64, paddingLeft: 15, paddingVertical: 12 },
  options: { marginRight: 5 },
  sessionDetails: { flex: 1, gap: 3 },
  sessionMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12 },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: color.line, marginLeft: 15 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  add: { minHeight: 44, paddingHorizontal: 12, borderRadius: 22, backgroundColor: color.panel, flexDirection: 'row', alignItems: 'center', gap: 5 },
  addLabel: { color: color.lime, fontSize: 14, fontWeight: '600' },
  empty: { paddingVertical: 8, paddingHorizontal: 15 },
});

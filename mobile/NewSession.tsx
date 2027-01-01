import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Check, ChevronLeft, Folder, Plus, UserRound } from 'lucide-react-native';
import { randomUUID } from 'expo-crypto';
import type { Pairing, Space } from '../shared';
import { post } from './api';
import { Action, color, s } from './ui';

type Props = {
  device: Pairing;
  space?: Space;
  spaceLabel: string;
  profiles: string[];
  offline: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
};

function Option({ label, detail, selected, disabled, kind, onPress }: {
  label: string; detail?: string; selected: boolean; disabled: boolean;
  kind: 'folder' | 'profile'; onPress: () => void;
}) {
  const Icon = kind === 'folder' ? Folder : UserRound;
  return <Pressable accessibilityRole="radio" aria-checked={selected} accessibilityState={{ checked: selected, disabled }} disabled={disabled}
    style={({ pressed }) => [styles.option, s.row, pressed && s.pressed]} onPress={onPress}>
    <Icon size={19} color={selected ? color.lime : color.muted} />
    <View style={styles.details}>
      <Text style={s.body}>{label}</Text>
      {!!detail && <Text style={s.caption}>{detail}</Text>}
    </View>
    {selected && <Check size={19} color={color.lime} />}
  </Pressable>;
}

export function NewSession({ device, space, spaceLabel, profiles, offline, onClose, onCreated }: Props) {
  const [folderId, setFolder] = useState(() => space?.folders[0]?.id ?? '');
  const [profile, setProfile] = useState(() => space?.folders[0]?.profile ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const attempts = useRef<Map<string, string> | null>(null);
  const folder = space?.folders.find(folder => folder.id === folderId);
  const disabled = offline || !folder || !profiles.includes(profile);

  async function launch() {
    if (submitting.current || disabled || !space) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const key = JSON.stringify([folderId, profile]);
      const ids = attempts.current ??= new Map();
      let requestId = ids.get(key);
      if (!requestId) ids.set(key, requestId = randomUUID());
      const { id } = await post<{ id: string }>(device, '/sessions', { spaceId: space.id, folderId, profile, requestId });
      onCreated(id);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back to live sessions" accessibilityState={{ disabled: busy }} disabled={busy}
        onPress={() => { if (!submitting.current) onClose(); }}
        style={({ pressed }) => [s.iconButton, busy && s.disabled, pressed && s.pressed]}>
        <ChevronLeft size={22} color={color.white} />
      </Pressable>
      <View style={styles.details}>
        <Text accessibilityRole="header" style={s.title}>New session</Text>
        <Text style={s.caption}>{spaceLabel}</Text>
      </View>
    </View>
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      {!space?.folders.length ? <Text style={s.muted}>No launch folders are available in this space anymore. Go back to choose another space.</Text> : <>
        <View style={styles.section}>
          <Text accessibilityRole="header" style={s.label}>FOLDER</Text>
          {space.folders.length === 1 && folder ? <View style={[styles.group, styles.option, s.row]}>
            <Folder size={19} color={color.muted} />
            <Text style={[s.body, styles.details]}>{folder.label}</Text>
          </View> : <View accessibilityRole="radiogroup" style={styles.group}>
            {space.folders.map((option, index) => <View key={option.id}>
              {index > 0 && <View style={styles.separator} />}
              <Option label={option.label} kind="folder" selected={option.id === folderId} disabled={busy}
                detail={index === 0 ? 'Default folder' : undefined}
                onPress={() => {
                  if (submitting.current || option.id === folderId) return;
                  setFolder(option.id);
                  setProfile(option.profile);
                  setError('');
                }} />
            </View>)}
          </View>}
        </View>
        <View style={styles.section}>
          <Text accessibilityRole="header" style={s.label}>OMP PROFILE</Text>
          <View accessibilityRole="radiogroup" style={styles.group}>
            {profiles.map((option, index) => <View key={option}>
              {index > 0 && <View style={styles.separator} />}
              <Option label={option || 'Personal'} kind="profile" selected={option === profile} disabled={busy}
                detail={option === folder?.profile ? 'Default for this folder' : option === '' ? 'Default OMP profile' : undefined}
                onPress={() => {
                  if (submitting.current || option === profile) return;
                  setProfile(option);
                  setError('');
                }} />
            </View>)}
          </View>
        </View>
      </>}
    </ScrollView>
    <View style={s.footer}>
      {!!error && <Text accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
      {!error && !!space?.folders.length && !folder && <Text style={s.muted}>Choose an available folder.</Text>}
      {!error && !!folder && !profiles.includes(profile) && <Text style={s.muted}>Choose an available profile.</Text>}
      <Action label={busy ? 'Starting session…' : 'Start session'} busy={busy} disabled={disabled}
        icon={<Plus size={21} color={color.ink} />} onPress={launch} />
    </View>
  </>;
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 18 },
  scroll: { flex: 1 },
  content: { gap: 20, paddingBottom: 12 },
  section: { gap: 9 },
  group: { backgroundColor: color.panel, borderRadius: 18 },
  option: { minHeight: 52, paddingHorizontal: 15, paddingVertical: 10 },
  details: { flex: 1 },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: color.line, marginLeft: 15 },
});

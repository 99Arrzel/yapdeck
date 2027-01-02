import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native-web';
import { Sheet } from './Sheet';
import { Plus } from 'lucide-react';
import type { Library } from './computers';
import { Action, color, s } from './ui';

type Props = {
  library: Library;
  dismiss: () => void;
  add: () => void;
  select: (origin: string) => Promise<void>;
  rename: (origin: string, name: string) => Promise<void>;
  remove: (origin: string, forget: boolean) => Promise<void>;
};

type Edit = { kind: 'rename'; origin: string; name: string } | { kind: 'remove'; origin: string };

function Button({ label, description, onPress, disabled, tone }: {
  label: string; description?: string; onPress: () => void; disabled?: boolean; tone?: 'primary' | 'danger';
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={description ?? label} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, disabled && s.disabled, pressed && s.pressed]}>
    <Text style={[styles.buttonText, tone === 'primary' && styles.primary, tone === 'danger' && styles.danger]}>{label}</Text>
  </Pressable>;
}

export function Computers({ library, dismiss, add, select, rename, remove }: Props) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [unlinkFailed, setUnlinkFailed] = useState(false);
  const submitting = useRef(false);
  const busy = !!status;
  const target = edit && library.computers.find(computer => computer.origin === edit.origin);

  function close() {
    if (!submitting.current) dismiss();
  }

  function show(next: Edit | null) {
    setEdit(next);
    setError('');
    setUnlinkFailed(false);
  }

  async function attempt(message: string, fallback: string, perform: () => Promise<void>): Promise<boolean> {
    if (submitting.current) return false;
    submitting.current = true;
    setStatus(message);
    setError('');
    try {
      await perform();
      return true;
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : fallback);
      return false;
    } finally {
      submitting.current = false;
      setStatus('');
    }
  }

  async function saveName() {
    if (edit?.kind !== 'rename' || !edit.name.trim()) return;
    if (await attempt('Saving name…', 'Could not save the name.', () => rename(edit.origin, edit.name))) show(null);
  }

  async function confirmRemove(forget: boolean) {
    if (edit?.kind !== 'remove' || submitting.current) return;
    const ok = await attempt(forget ? 'Forgetting computer…' : 'Unlinking computer…',
      forget ? 'Could not forget this computer.' : 'Could not unlink this computer.', () => remove(edit.origin, forget));
    if (!ok && !forget) setUnlinkFailed(true);
  }

  return <Sheet title="Computers" dismiss={close} busy={busy}>
      <View style={styles.sheet}>
        <View style={s.between}>
          <Text accessibilityRole="header" style={styles.heading}>Computers</Text>
          <Button label="Cancel" onPress={close} disabled={busy} />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.content}>
          {target && edit ? <>
            <Text accessibilityRole="header" style={s.title}>{edit.kind === 'rename' ? 'Rename computer' : 'Remove computer?'}</Text>
            <View style={styles.card}>
              <Text style={s.title}>{target.name}</Text>
              <Text style={s.caption}>{target.origin}</Text>
            </View>
            {edit.kind === 'rename' ? <>
              <TextInput accessibilityLabel="Computer name" placeholder="Computer name" placeholderTextColor={color.muted}
                value={edit.name} editable={!busy} maxLength={48} autoFocus returnKeyType="done" autoCapitalize="sentences"
                autoComplete="off" autoCorrect={false} selectTextOnFocus
                onChangeText={name => setEdit({ ...edit, name })} onSubmitEditing={() => void saveName()} style={styles.input} />
              <View style={styles.buttons}>
                <Button label="Save name" tone="primary" disabled={busy || !edit.name.trim()} onPress={() => void saveName()} />
                <Button label="Back to computers" disabled={busy} onPress={() => show(null)} />
              </View>
            </> : <>
              <Text style={s.muted}>Unlinking revokes this device’s access on the computer and removes it from this list.</Text>
              {unlinkFailed && <Text style={s.muted}>If you can’t connect, you can forget it here without revoking access on the computer.</Text>}
              <View style={styles.buttons}>
                <Button label="Unlink computer" tone="danger" disabled={busy} onPress={() => void confirmRemove(false)} />
                {unlinkFailed && <Button label="Forget on this device" disabled={busy} onPress={() => void confirmRemove(true)} />}
                <Button label="Back to computers" disabled={busy} onPress={() => show(null)} />
              </View>
            </>}
          </> : <>
            {!library.computers.length && <Text style={s.muted}>No computers saved yet.</Text>}
            {library.computers.map(computer => {
              const active = computer.origin === library.active;
              const description = `${computer.name} (${computer.origin})`;
              return <View key={computer.origin} style={styles.card}>
                <View style={styles.nameRow}>
                  <Text accessibilityRole="header" style={[s.title, styles.name]}>{computer.name}</Text>
                  {active && <Text style={styles.active}>Active</Text>}
                </View>
                <Text style={s.caption}>{computer.origin}</Text>
                <View style={styles.buttons}>
                  {!active && <Button label="Switch" description={`Switch to ${description}`} tone="primary" disabled={busy}
                    onPress={() => void attempt('Switching computers…', 'Could not switch computers.', () => select(computer.origin))} />}
                  <Button label="Rename" description={`Rename ${description}`} disabled={busy}
                    onPress={() => show({ kind: 'rename', origin: computer.origin, name: computer.name })} />
                  <Button label="Remove" description={`Remove ${description}`} disabled={busy}
                    onPress={() => show({ kind: 'remove', origin: computer.origin })} />
                </View>
              </View>;
            })}
          </>}
        </ScrollView>
        {!!status && <Text accessibilityLiveRegion="polite" role="status" style={s.muted}>{status}</Text>}
        {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
        {!target && <Action label="Add computer" icon={<Plus color={color.ink} size={20} />} onPress={add} disabled={busy} />}
      </View>
  </Sheet>;
}

const styles = StyleSheet.create({
  sheet: { minHeight: 0, flexShrink: 1, paddingHorizontal: 20, gap: 12 },
  heading: { ...s.title, fontSize: 24 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 12 },
  card: { borderRadius: 16, padding: 12, gap: 4, backgroundColor: color.raised },
  nameRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 8 },
  name: { flexShrink: 1 },
  active: { ...s.caption, color: color.lime, fontWeight: '700' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  button: { minHeight: 44, paddingHorizontal: 8, justifyContent: 'center', flexShrink: 1 },
  buttonText: { ...s.muted, color: color.white, fontWeight: '600' },
  primary: { color: color.lime },
  danger: { color: color.red },
  input: { minHeight: 48, borderRadius: 12, padding: 12, backgroundColor: color.raised, color: color.white, fontSize: 16 },
});

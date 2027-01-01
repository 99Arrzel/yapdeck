import { useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CircleX, MessageCircle, Terminal, X } from 'lucide-react-native';
import type { Session } from '../shared';
import type { Computer } from './computers';
import { post } from './api';
import { sessionTab, sessionTitle } from './SessionBrowser';
import { color, s } from './ui';

type Props = {
  device: Computer;
  session: Session;
  space?: string;
  offline: boolean;
  dismiss: () => void;
  open?: () => void;
  commands?: () => void;
  closed: (pending: boolean) => void;
};

export function SessionOptions({ device, session, space, offline, dismiss, open, commands, closed }: Props) {
  const [confirm, setConfirm] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const insets = useSafeAreaInsets();
  const location = [device.name, session.terminal && space || session.project, sessionTab(session), session.terminal, session.profile || 'Personal'];

  function cancel() {
    if (!submitting.current) dismiss();
  }

  async function close() {
    if (submitting.current || offline) return;
    if (!confirm) { setConfirm(true); return; }
    submitting.current = true;
    setClosing(true);
    try {
      const result = await post<{ pending?: boolean }>(device, `/sessions/${session.id}/close`);
      closed(!!result.pending);
    } catch (cause) {
      setError((cause as Error).message);
      setClosing(false);
      submitting.current = false;
    }
  }

  return <Modal transparent visible animationType="fade" onRequestClose={cancel}>
    <View style={styles.overlay}>
      <Pressable accessibilityLabel="Dismiss options" style={StyleSheet.absoluteFill} onPress={cancel} />
      <View style={[styles.sheet, { paddingBottom: Math.max(20, insets.bottom) }]}>
        <View style={s.between}>
          <Text style={[s.label, confirm && styles.danger]}>{confirm ? 'CLOSE SESSION?' : 'SESSION OPTIONS'}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" style={s.iconButton} onPress={cancel} disabled={closing}>
            <X size={20} color={color.muted} />
          </Pressable>
        </View>
        <Text style={s.title} numberOfLines={3}>{sessionTitle(session)}</Text>
        <Text style={s.muted}>{location.filter(Boolean).join(' · ')}</Text>
        {confirm && <Text style={styles.warning}>
          {session.terminal ? 'This ends the terminal in Herdr and stops any work running in it.' : 'This ends OMP on your computer and stops any work running in it.'} Saved chat history stays on your computer.
        </Text>}
        {offline || error ? <Text accessibilityLiveRegion="polite" style={s.error}>{offline ? 'Workstation offline.' : error}</Text> : null}
        {!confirm && open && <Pressable accessibilityRole="button" onPress={open} style={[styles.action, s.row]}>
          <MessageCircle size={20} color={color.white} /><Text style={s.body}>Open session</Text>
        </Pressable>}
        {!confirm && commands && <Pressable accessibilityRole="button" onPress={commands} style={[styles.action, s.row]}>
          <Terminal size={20} color={color.lime} /><Text style={s.body}>Oh My Pi commands</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" disabled={closing || offline} onPress={close}
          style={({ pressed }) => [styles.action, s.row, confirm && styles.confirm, offline && s.disabled, pressed && s.pressed]}>
          {closing ? <ActivityIndicator color={color.bg} /> : <CircleX size={21} color={confirm ? color.bg : color.red} />}
          <Text style={[s.body, styles.danger, confirm && styles.confirmText]}>{closing ? 'Closing…' : confirm ? 'Confirm close' : 'Close session'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={cancel} disabled={closing} style={styles.cancel}>
          <Text style={s.body}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.64)' },
  sheet: { width: '100%', maxWidth: 610, padding: 20, borderTopLeftRadius: 28, borderTopRightRadius: 28, gap: 10, backgroundColor: color.panel },
  warning: { ...s.body, paddingVertical: 8 },
  action: { backgroundColor: color.raised, borderRadius: 16, minHeight: 54, paddingHorizontal: 16 },
  danger: { color: color.red },
  confirm: { backgroundColor: color.red, justifyContent: 'center' },
  confirmText: { color: color.bg, fontWeight: '700' },
  cancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});

import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native-web';
import { Check, Monitor, Smartphone } from 'lucide-react';
import { alertEvents, type Activity, type AlertChannel, type AlertPreferences } from '../shared';
import type { Computer } from './computers';
import { prepareAlerts } from './alerts';
import { post, type Snapshot } from './api';
import { color, s } from './ui';

const labels: Record<Activity, string> = {
  started: 'Work starts', completed: 'Work finishes', failed: 'Errors', blocked: 'Needs input', stopped: 'Session interrupted',
};
const channels = ['phone', 'desktop'] as const;
const names = { phone: 'iPhone', desktop: 'PC' };
const track = { true: color.lime, false: color.line };

type Props = { device: Computer; state: Snapshot; offline: boolean; refresh: () => void; dismiss: () => void };

export function AlertSettings({ device, state, offline, refresh, dismiss }: Props) {
  const [setup, setSetup] = useState<Awaited<ReturnType<typeof prepareAlerts>>>();
  const [setupError, setSetupError] = useState('');
  useEffect(() => {
    if (offline) return;
    let disposed = false;
    setSetupError('');
    void prepareAlerts(device).then(result => {
      if (!disposed) setSetup(result);
    }, error => {
      if (!disposed) setSetupError(error.message);
    });
    return () => { disposed = true; };
  }, [device, offline, state.pushId]);
  const [settings, setSettings] = useState(state.alerts);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [unlink, setUnlink] = useState(false);
  const waiting = useRef(false);
  const disabled = !!busy || offline;
  const available = { phone: state.push, desktop: state.desktopAvailable };

  async function run(task: string, action: () => Promise<string>) {
    if (waiting.current || offline) return;
    waiting.current = true;
    setBusy(task);
    setNotice('');
    setError('');
    setUnlink(false);
    try {
      setNotice(await action());
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      waiting.current = false;
      setBusy('');
      refresh();
    }
  }

  function save(next: AlertPreferences) {
    void run('Saving…', async () => {
      setSettings(await post<AlertPreferences>(device, '/notification-preferences', next));
      return '';
    });
  }

  function toggle(channel: AlertChannel, event?: Activity) {
    const { enabled, events } = settings[channel];
    const next = event ? (events.includes(event) ? events.filter(item => item !== event) : [...events, event])
      : (events.length ? events : alertEvents);
    save({ ...settings, [channel]: { enabled: event ? !!next.length : !enabled, events: next } });
  }

  function test(channel: AlertChannel) {
    void run('Sending test…', async () => {
      await post(device, '/test-notification', { channel });
      return `Test sent. Look for a notification on your ${names[channel]}.`;
    });
  }

  function close() {
    if (!waiting.current) dismiss();
  }

  return <Modal transparent visible animationType="fade" onRequestClose={close}>
    <View style={styles.overlay}>
      <Pressable accessibilityLabel="Dismiss notifications" style={StyleSheet.absoluteFill} onPress={close} />
      <View style={[styles.sheet, { paddingBottom: 16 }]}>
        <View style={[s.between, styles.header]}>
          <Text accessibilityRole="header" style={styles.title}>Notifications</Text>
          <Pressable accessibilityRole="button" disabled={!!busy} style={styles.button} onPress={close}>
            <Text style={styles.link}>Done</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <Text style={s.muted}>All live sessions on {device.name}. Changes save automatically for this computer only.</Text>
          {!!setupError && <Text style={s.muted}>{setupError}</Text>}
          {setup && (!state.push || setup.id !== state.pushId) && <View style={s.card}>
            {state.push && <Text style={s.muted}>Your existing alerts stay connected until the new subscription passes a test.</Text>}
            <Pressable accessibilityRole="button" style={styles.button} disabled={disabled}
              onPress={() => run('Linking notifications…', setup.enable)}>
              <Text style={styles.link}>{state.push ? 'Move alerts to this app' : 'Enable notifications'}</Text>
            </Pressable>
          </View>}
          <View style={styles.group}>
            <View style={[styles.row, styles.devices]}>
              <Text style={[styles.flex, s.label]}>DELIVER TO</Text>
              {channels.map(channel => {
                const Icon = channel === 'phone' ? Smartphone : Monitor;
                return <View key={channel} style={styles.column}>
                  <Icon size={18} color={color.muted} />
                  <Text style={styles.device}>{names[channel]}</Text>
                  <Switch accessibilityLabel={`${names[channel]} notifications`} disabled={disabled || !available[channel]}
                    trackColor={track} value={available[channel] && settings[channel].enabled} onValueChange={() => toggle(channel)} />
                </View>;
              })}
            </View>
            {alertEvents.map(event => <View key={event} style={styles.row}>
              <Text style={[styles.flex, styles.label]}>{labels[event]}</Text>
              {channels.map(channel => {
                const on = available[channel] && settings[channel].enabled;
                const selected = on && settings[channel].events.includes(event);
                return <Pressable key={channel} accessibilityRole="checkbox" accessibilityLabel={`${names[channel]}: ${labels[event]}`}
                  accessibilityState={{ checked: selected, disabled: disabled || !on }} aria-checked={selected}
                  style={[styles.column, styles.button, !on && s.disabled]} disabled={disabled || !on} onPress={() => toggle(channel, event)}>
                  <View style={[styles.check, selected && styles.checked]}>{selected && <Check size={15} strokeWidth={3} color={color.ink} />}</View>
                </Pressable>;
              })}
            </View>)}
            <View style={styles.row}>
              <Text style={[styles.flex, s.caption]}>Send a test</Text>
              {channels.map(channel => <Pressable key={channel} accessibilityRole="button" accessibilityLabel={`Test ${names[channel]} notifications`}
                style={[styles.column, styles.button, !available[channel] && s.disabled]} onPress={() => test(channel)} disabled={!available[channel] || disabled}>
                <Text style={styles.link}>Test</Text>
              </Pressable>)}
            </View>
          </View>
          {state.activityAvailable && <View style={[s.card, s.between]}>
            <View style={[styles.flex, styles.description]}>
              <Text style={styles.device}>Quiet iPhone at my PC</Text>
              <Text style={s.caption}>For alerts sent to both, use only your unlocked PC if you’ve used it in the last 2 minutes.</Text>
            </View>
            <Switch accessibilityLabel="Quiet iPhone at my PC" disabled={disabled || !state.push} trackColor={track}
              value={settings.quietAtDesk} onValueChange={quietAtDesk => save({ ...settings, quietAtDesk })} />
          </View>}
          {!state.desktopAvailable && <Text style={s.muted}>PC alerts require a Linux desktop session with notify-send.</Text>}
          {state.push && <Pressable accessibilityRole="button" disabled={disabled} style={styles.button}
            onPress={() => unlink ? run('Disconnecting…', async () => {
              await post(device, '/alerts', { push: null });
              return 'iPhone alerts disconnected.';
            }) : setUnlink(true)}>
            <Text style={[s.muted, unlink && styles.danger]}>{unlink ? 'Confirm removal of iPhone alerts' : 'Disconnect iPhone alerts'}</Text>
          </Pressable>}
        </ScrollView>
        {!!(offline || busy || error || notice) && <View style={styles.feedback}>
          {!!busy && <ActivityIndicator size="small" color={color.lime} />}
          <Text accessibilityLiveRegion="polite" style={[s.muted, styles.flex, (offline || !!error) && styles.danger]}>
            {offline ? 'Workstation offline.' : busy || error || notice}
          </Text>
        </View>}
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.64)' },
  sheet: { width: '100%', maxWidth: 610, maxHeight: '94%', backgroundColor: color.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  header: { paddingTop: 12, paddingHorizontal: 20, paddingBottom: 4 },
  title: { ...s.title, fontSize: 24 },
  content: { paddingHorizontal: 18, gap: 14 },
  group: { backgroundColor: color.raised, borderRadius: 18, paddingHorizontal: 12 },
  devices: { paddingVertical: 12, borderTopWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', borderTopColor: color.line, borderTopWidth: StyleSheet.hairlineWidth },
  flex: { flex: 1 },
  device: { fontSize: 15, fontWeight: '600', color: color.white },
  label: { fontSize: 15, color: color.white },
  column: { width: 66, alignItems: 'center', gap: 6 },
  button: { minHeight: 46, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  link: { fontSize: 16, fontWeight: '600', color: color.lime },
  check: { width: 22, height: 22, borderRadius: 7, borderWidth: 1.5, borderColor: color.muted, alignItems: 'center', justifyContent: 'center' },
  checked: { borderColor: color.lime, backgroundColor: color.lime },
  description: { gap: 5 },
  feedback: { ...s.row, paddingHorizontal: 20, paddingVertical: 8 },
  danger: { color: color.red },
});

import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { AudioLines, Check, Copy } from 'lucide-react-native';
import * as Clipboard from 'expo-clipboard';
import Svg, { Circle, Line } from 'react-native-svg';

export const color = {
  bg: '#101215', panel: '#1b1e23', raised: '#252930', line: '#30343a', white: '#f6f7f1', muted: '#a3a9b2',
  lime: '#d0fc78', ink: '#18210b', red: '#ff927d',
};

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  return <Pressable accessibilityRole="button" accessibilityLabel={status || label} hitSlop={10}
    style={s.copy} onPress={async () => {
      const ok = await Clipboard.setStringAsync(text).catch(() => false);
      setStatus(ok ? 'Copied' : 'Copy failed');
    }}>
    {status === 'Copied' ? <Check size={16} color={color.lime} /> : status ?
      <Text style={s.caption}>{status}</Text> : <Copy size={15} color={color.muted} />}
  </Pressable>;
}

export function Brand({ iconOnly = false }: { iconOnly?: boolean }) {
  return <View style={s.row}>
    <View style={s.logo}><AudioLines size={23} color={color.ink} strokeWidth={2.6} /></View>
    {!iconOnly && <Text style={s.brand}>YapDeck</Text>}
  </View>;
}

const peaks = [4, 8, 6, 15, 23, 12, 29, 45, 24, 15, 35, 57, 32, 19, 39, 21, 14, 24, 9, 12, 5];
export function Signal({ level }: { level?: number }) {
  const live = level !== undefined;
  const height = live ? 100 : 236;
  return <Svg viewBox={`0 0 320 ${height}`} width="100%" height={height}>
    {!live && [70, 92, 114].map((r, i) => <Circle key={r} cx="160" cy="118" r={r}
      stroke={color.lime} strokeOpacity={0.18 - i * 0.05} fill={color.lime} fillOpacity={0.018} />)}
    {peaks.map((peak, i) => {
      const h = live ? 3 + Math.min(43, level * peak) : peak;
      const x = 160 + (i - 10) * 12;
      return <Line key={i} x1={x} x2={x} y1={height / 2 - h} y2={height / 2 + h}
        stroke={color.lime} strokeWidth={6} strokeLinecap="round" opacity={0.5 + Math.min(i, 20 - i) * 0.05} />;
    })}
  </Svg>;
}

type ActionProps = {
  label: string; icon?: ReactNode; onPress?: () => void; disabled?: boolean; busy?: boolean; compact?: boolean;
};
export function Action({ label, icon, onPress, disabled, busy, compact }: ActionProps) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled || busy}
    onPress={onPress} style={({ pressed }) => [s.action, compact && s.compact, disabled && s.disabled, pressed && s.pressed]}>
    {busy ? <ActivityIndicator color={color.ink} /> : icon}
    {!compact && <Text style={s.actionLabel}>{label}</Text>}
  </Pressable>;
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  copy: { alignItems: 'flex-end', justifyContent: 'center', minWidth: 28, minHeight: 24, marginLeft: 'auto' },
  frame: { flex: 1, width: '100%', maxWidth: 610, alignSelf: 'center', paddingHorizontal: 20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  header: { minHeight: 72, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brand: { color: color.white, fontSize: 23, fontWeight: '700', letterSpacing: -1 },
  logo: { backgroundColor: color.lime, borderRadius: 11, width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 20, gap: 16 },
  hero: { fontSize: 37, fontWeight: '700', color: color.white, letterSpacing: -1.6, lineHeight: 42, textAlign: 'center' },
  title: { color: color.white, fontSize: 18, fontWeight: '600', letterSpacing: -0.4 },
  body: { color: color.white, fontSize: 16, lineHeight: 24 },
  muted: { color: color.muted, fontSize: 14, lineHeight: 21 },
  note: { color: color.muted, fontSize: 15, lineHeight: 22, textAlign: 'center', maxWidth: 310 },
  caption: { color: color.muted, fontSize: 12, lineHeight: 18, fontWeight: '500' },
  label: { color: color.lime, fontSize: 11, fontWeight: '700', letterSpacing: 1.7 },
  error: { color: color.red, fontSize: 14, lineHeight: 20, textAlign: 'center', paddingVertical: 8 },
  card: { backgroundColor: color.panel, padding: 16, borderRadius: 20, gap: 10 },
  action: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 64,
    borderRadius: 32, backgroundColor: color.lime, paddingHorizontal: 16, flexGrow: 1, flexShrink: 1 },
  actionLabel: { color: color.ink, fontSize: 17, fontWeight: '700', letterSpacing: -0.4 },
  compact: { width: 64, flexGrow: 0, flexShrink: 0, backgroundColor: color.raised },
  pressed: { opacity: 0.68 },
  disabled: { opacity: 0.42 },
  footer: { paddingTop: 12, paddingBottom: 16, gap: 12 },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22, backgroundColor: color.panel },
});

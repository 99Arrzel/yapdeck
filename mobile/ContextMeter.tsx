import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native-web';
import { Bot, ChevronDown, ChevronUp } from 'lucide-react';
import type { Thread } from '../shared';
import { color, s } from './ui';

function compact(tokens: number) {
  if (tokens < 1000) return String(tokens);
  const divisor = tokens >= 1_000_000 ? 1_000_000 : 1000;
  return `${Number((tokens / divisor).toFixed(tokens < divisor * 100 ? 1 : 0))}${divisor === 1000 ? 'k' : 'M'}`;
}

function Detail({ label, value }: { label: string; value: string }) {
  return <View style={s.between}><Text style={s.caption}>{label}</Text><Text style={[s.caption, styles.value]}>{value}</Text></View>;
}

export function ContextMeter({ context, compactions, subagents }: Pick<Thread, 'context' | 'compactions' | 'subagents'>) {
  const [expanded, setExpanded] = useState(false);
  if (!context && !subagents) return null;
  const { usedTokens: used, contextWindow: limit, thresholdTokens: threshold, estimated } = context ?? {};
  const percent = limit && used !== undefined ? used / limit * 100 : undefined;
  const marker = limit && threshold ? threshold / limit * 100 : undefined;
  const atThreshold = used !== undefined && used >= (threshold ?? limit ?? Infinity);
  const tint = atThreshold ? color.red : color.lime;
  const usage = used === undefined ? '—' : `${estimated ? '~' : ''}${compact(used)}`;
  const boundary = threshold === null ? 'off' : threshold === undefined ? '—' : compact(threshold);
  const label = [
    'Session context', used !== undefined && `${estimated ? 'about ' : ''}${used} tokens used`,
    limit && `${limit} token window`, threshold === null ? 'auto-compaction off' : threshold && `compacts at ${threshold}`,
    compactions !== undefined && `${compactions} compactions`,
    subagents && `${subagents.running} subagents active, ${subagents.total} used this session`,
  ].filter(Boolean).join(', ');

  return <View>
    {expanded && <View style={styles.details}>
      <Detail label={estimated ? 'Context used · estimated' : 'Context used'} value={used?.toLocaleString() ?? 'Not reported'} />
      <Detail label="Context window" value={limit ? `${limit.toLocaleString()} tokens` : 'Not reported'} />
      <Detail label="Auto-compact at" value={threshold === null ? 'Off' : threshold?.toLocaleString() ?? 'Not reported'} />
      {threshold != null && used !== undefined && <Detail label="Until compaction" value={`${Math.max(0, threshold - used).toLocaleString()} tokens`} />}
      {compactions !== undefined && <Detail label="Compactions" value={String(compactions)} />}
      {subagents && <Detail label="Subagents" value={`${subagents.running} active · ${subagents.total} used`} />}
    </View>}
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }}
      accessibilityHint="Show or hide token and subagent details" onPress={() => setExpanded(value => !value)}
      style={({ pressed }) => [styles.meter, pressed && s.pressed]}>
      <View style={styles.labels}>
        <Text style={s.caption}>
          {percent !== undefined && <Text style={[styles.percent, { color: tint }]}>{percent > 0 && percent < 1 ? '<1' : Math.round(percent)}%  </Text>}
          <Text style={styles.value}>{usage}</Text>{` / ${limit ? compact(limit) : '—'}`}
        </Text>
        <Text style={s.caption}>Compact <Text style={styles.value}>{boundary}</Text></Text>
        <View style={styles.agents}>
          {subagents && <><Bot size={15} color={subagents.running ? color.lime : color.muted} />
            <Text style={[s.caption, styles.value]}>{subagents.running} active</Text></>}
          {expanded ? <ChevronDown color={color.muted} size={14} /> : <ChevronUp color={color.muted} size={14} />}
        </View>
      </View>
      <View style={styles.track}>
        {percent !== undefined && <View style={[styles.fill, { width: `${Math.min(percent, 100)}%`, backgroundColor: tint }]} />}
        {marker !== undefined && <View style={[styles.marker, { left: `${marker}%` }]} />}
      </View>
    </Pressable>
  </View>;
}

const styles = StyleSheet.create({
  meter: { paddingHorizontal: 3, paddingVertical: 5, gap: 6, minHeight: 44, marginVertical: -3, justifyContent: 'center' },
  labels: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 6 },
  percent: { fontWeight: '700' },
  value: { color: color.white, fontVariant: ['tabular-nums'] },
  agents: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  track: { height: 3, backgroundColor: color.line, borderRadius: 2 },
  fill: { height: 3, borderRadius: 2 },
  marker: { position: 'absolute', top: -3, height: 9, width: 4, marginLeft: -2, borderWidth: 1, borderColor: color.bg, borderRadius: 2, backgroundColor: color.white },
  details: { gap: 3, paddingVertical: 9, paddingHorizontal: 13, backgroundColor: color.panel, borderRadius: 14 },
});

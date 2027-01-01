import { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { color, s } from './ui';
import { cellText } from './Markdown';

type Metric = { column: number; values: number[]; min: number; max: number };
const time = new Map<string, number>();
for (const [factor, names] of [
  [1e-9, 'ns nanosecond nanoseconds'], [1e-6, 'us µs μs microsecond microseconds'],
  [1e-3, 'ms millisecond milliseconds'], [1, 's sec secs second seconds'],
  [60, 'm min mins minute minutes'], [3600, 'h hr hrs hour hours'], [86400, 'd day days'],
] as const) {
  for (const name of names.split(' ')) time.set(name, factor);
}
const amount = /^([+−-])?\s*([$€£¥]|(?:USD|EUR|GBP|JPY|CAD|AUD|INR)\b)?\s*([+−-])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*([$€£¥%]|[a-zµμ]+)?$/i;
const wholeSpan = /^(\*{1,2}|_{1,2}|`+)(.+?)\1$/;

function quantity(cell: string) {
  const token = (wholeSpan.exec(cell)?.[2] ?? cell).trim();
  const match = amount.exec(token);
  if (!match) return;
  const [, sign, prefix, innerSign, digits, suffix] = match;
  if ((sign && innerSign) || (prefix && suffix)) return;
  const unit = prefix?.toLowerCase() ?? suffix?.toLowerCase() ?? '';
  const factor = time.get(unit);
  const value = Number(digits.replace(/,/g, '')) * (/[-−]/.test(sign ?? innerSign ?? '') ? -1 : 1) * (factor ?? 1);
  if (Number.isFinite(value)) return { value, unit: factor ? 'time:s' : unit };
}

function comparisons(headers: string[], rows: string[][]) {
  const metrics: Metric[] = [];
  let labelColumn = -1;
  if (rows.length < 2) return { metrics, labelColumn };
  for (let column = 0; column < headers.length; column++) {
    let unit: string | undefined, min = 0, max = 0;
    const values: number[] = [];
    for (const row of rows) {
      const parsed = quantity(row[column] ?? '');
      if (!parsed || (unit !== undefined && parsed.unit !== unit)) break;
      unit = parsed.unit;
      values.push(parsed.value);
      min = Math.min(min, parsed.value);
      max = Math.max(max, parsed.value);
    }
    if (values.length === rows.length) metrics.push({ column, values, min, max });
    else if (labelColumn < 0 && rows.some(row => row[column])) labelColumn = column;
  }
  if (labelColumn < 0 && metrics.length > 1) labelColumn = metrics.shift()!.column;
  return { metrics, labelColumn };
}

export function MessageTable({ headers, rows }: { headers: string[]; rows: string[][] }) {
  const { metrics, labelColumn } = useMemo(() => comparisons(headers, rows), [headers, rows]);
  const [chart, setChart] = useState(false);
  const [viewport, setViewport] = useState(0);
  const showChart = chart && metrics.length > 0;
  const widths = useMemo(() => headers.map((label, column) => {
    // Short values fit side by side. Reserve room for headings and let long prose wrap.
    let width = Math.max(88, 28 + label.length * 9);
    for (const row of rows) width = Math.max(width, Math.min(180, 28 + row[column].length * 7));
    return Math.min(220, width);
  }), [headers, rows]);
  const minWidth = widths.reduce((sum, width) => sum + width, 0);
  const innerWidth = viewport - 2; // The scroll viewport has a 1px border on each side.
  const overflow = innerWidth > 0 && minWidth > innerWidth;
  const cellWidth = Math.max(0, (innerWidth - minWidth) / headers.length);

  function renderRow(cells: string[], header: boolean, row: number) {
    return <View role="row" key={row} style={[styles.row, header ? styles.header : row % 2 === 0 && styles.stripe]}>
      {cells.map((cell, i) => <Text key={i} role={header ? 'columnheader' : 'cell'} selectable
        accessibilityLabel={!header && Platform.OS !== 'web' && headers[i] ? `${headers[i]}: ${cell || 'empty'}` : undefined}
        style={[styles.cell, i < headers.length - 1 && styles.cellDivider, header && styles.headerText,
          { width: widths[i] + cellWidth }]}>
        {cellText(cell)}
      </Text>)}
    </View>;
  }

  return <View style={styles.block} onLayout={event => setViewport(event.nativeEvent.layout.width)}>
    {metrics.length > 0 && <Pressable accessibilityRole="button" onPress={() => setChart(!showChart)}
      style={({ pressed }) => [styles.toggle, pressed && s.pressed]}>
      <Text style={[s.caption, styles.toggleText]}>{showChart ? 'Show table' : 'Show chart'}</Text>
    </Pressable>}
    {showChart ? <>
      <Text style={s.caption}>Bars start at zero. Each column has its own scale.</Text>
      {metrics.map(({ column, values, min, max }) => {
        const scale = Math.max(-min, max) || 1;
        const from = min / scale, range = max / scale - from || 1;
        const zero = -from / range;
        return <View key={column} style={styles.metric}>
          <Text selectable accessibilityRole="header" style={styles.chartTitle}>{cellText(headers[column] || `Column ${column + 1}`)}</Text>
          {values.map((value, i) => {
            const point = (value / scale - from) / range;
            return <View key={i} style={styles.barRow}>
              <View style={styles.barLabels}>
                <Text selectable style={[s.muted, styles.barLabel]}>{cellText(rows[i][labelColumn] || `Row ${i + 1}`)}</Text>
                <Text selectable style={styles.barValue}>{cellText(rows[i][column])}</Text>
              </View>
              <View aria-hidden style={styles.track}>
                <View style={[styles.fill, { left: `${Math.min(zero, point) * 100}%`, width: `${Math.abs(point - zero) * 100}%` }]} />
                <View style={[styles.axis, { left: `${zero * 100}%`, marginLeft: zero === 1 ? -1 : 0 }]} />
              </View>
            </View>;
          })}
        </View>;
      })}
    </> : <>
      {overflow && <Text style={s.caption}>← Scroll sideways for more columns →</Text>}
      <ScrollView horizontal showsHorizontalScrollIndicator style={styles.viewport}
        role={overflow ? 'region' : undefined} accessibilityLabel={overflow ? 'Scrollable comparison table' : undefined}
        tabIndex={overflow ? 0 : undefined}>
        <View role="table" accessibilityLabel="Comparison table" style={styles.table}>
          {renderRow(headers, true, -1)}
          {rows.map((row, i) => renderRow(row, false, i))}
        </View>
      </ScrollView>
    </>}
  </View>;
}

const styles = StyleSheet.create({
  block: { alignSelf: 'stretch', minWidth: 0, gap: 8 },
  toggle: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 14,
    borderRadius: 9, backgroundColor: color.raised },
  toggleText: { color: color.lime },
  viewport: { flexGrow: 0, borderWidth: 1, borderColor: color.line, borderRadius: 10, backgroundColor: color.panel },
  table: { alignSelf: 'flex-start' },
  row: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  header: { backgroundColor: color.raised },
  stripe: { backgroundColor: color.bg },
  cell: { flexShrink: 0, color: color.white, fontSize: 14, lineHeight: 21, paddingVertical: 10, paddingHorizontal: 12 },
  cellDivider: { borderRightWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  headerText: { color: color.lime, fontWeight: '700' },
  metric: { backgroundColor: color.panel, borderColor: color.line, borderWidth: 1, borderRadius: 10, padding: 12, gap: 10 },
  chartTitle: { color: color.white, fontSize: 15, fontWeight: '700' },
  barRow: { gap: 4 },
  barLabels: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 },
  barLabel: { flex: 1, minWidth: 0 },
  barValue: { maxWidth: '50%', color: color.white, fontSize: 14, fontVariant: ['tabular-nums'], textAlign: 'right' },
  track: { height: 8, backgroundColor: color.raised, borderRadius: 4, overflow: 'hidden' },
  fill: { position: 'absolute', top: 0, bottom: 0, backgroundColor: color.lime },
  axis: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: color.muted },
});

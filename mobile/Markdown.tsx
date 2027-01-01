import type { ReactNode } from 'react';
import { Alert, Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Square, SquareCheck } from 'lucide-react-native';
import type { Token } from 'markdown-it/browser';
import { inlineTokens } from './reply';
import { color, CopyButton, s } from './ui';

const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

function inline(tokens: Token[], skip = 0) {
  let pos = 0;
  function runs(): ReactNode[] {
    const nodes: ReactNode[] = [];
    while (pos < tokens.length) {
      const key = pos;
      const token = tokens[pos++];
      if (token.nesting === -1) break;
      if (token.type === 'softbreak' || token.type === 'hardbreak') nodes.push('\n');
      else if (token.type === 'code_inline') nodes.push(<Text key={key} style={styles.inlineCode}>{token.content}</Text>);
      else if (token.type === 'link_open') {
        const href = token.attrGet('href');
        const label = runs();
        if (typeof href !== 'string' || !/^https?:\/\//i.test(href)) nodes.push(...label);
        else nodes.push(<Text key={key} accessibilityRole="link" accessibilityHint={href} style={styles.link}
          onPress={() => Linking.openURL(href).catch(() => Alert.alert('Could not open link', href))}>{label}</Text>);
      } else if (token.nesting === 1) {
        const style = token.tag === 'strong' ? styles.bold : token.tag === 'em' ? styles.italic : styles.strike;
        nodes.push(<Text key={key} style={style}>{runs()}</Text>);
      } else nodes.push(key === 0 && skip ? token.content.slice(skip) : token.content);
    }
    return nodes;
  }
  return runs();
}

export function cellText(cell: string) {
  return /[*_`~\[<&\\]|https?:\/\//i.test(cell) ? inline(inlineTokens(cell)) : cell;
}

function CodeBlock({ token }: { token: Token }) {
  const language = token.info.trim().split(/\s+/, 1)[0] || 'Code';
  const code = token.content.replace(/\n$/, '');
  return <View style={styles.code}>
    <View style={[s.row, styles.bar]}>
      <Text style={[s.caption, { flexShrink: 1 }]} numberOfLines={1}>{language}</Text>
      <CopyButton label="Copy code" text={code} />
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator>
      <Text selectable style={styles.source}>{code}</Text>
    </ScrollView>
  </View>;
}

// Walk balanced open/close tokens without allocating another document tree.
export function Markdown({ tokens }: { tokens: Token[] }) {
  let pos = 0;
  function blocks(parent?: Token, skip = 0): ReactNode[] {
    const nodes: ReactNode[] = [];
    let number = Number(parent?.attrGet('start') ?? 1);
    while (pos < tokens.length) {
      const key = pos;
      const token = tokens[pos++];
      if (token.nesting === -1) break;
      switch (token.type) {
        case 'heading_open':
        case 'paragraph_open': {
          const heading = token.type === 'heading_open';
          const level = Number(token.tag[1]);
          const style = level === 1 ? styles.h1 : level === 2 ? styles.h2 : level === 3 ? styles.h3 : styles.h4;
          const children = tokens[pos++].children!;
          pos++; // matching heading_close or paragraph_close
          nodes.push(<Text key={key} selectable accessibilityRole={heading ? 'header' : undefined}
            style={heading ? [s.body, styles.heading, style, key > 0 && styles.section] : s.body}>{inline(children, skip)}</Text>);
          skip = 0;
          break;
        }
        case 'bullet_list_open':
        case 'ordered_list_open':
          nodes.push(<View key={key} role="list" style={styles.list}>{blocks(token)}</View>);
          break;
        case 'list_item_open': {
          const first = tokens[pos]?.type === 'paragraph_open' && tokens[pos + 1]?.children?.[0];
          const task = first && first.type === 'text' && /^\[([ xX])\]\s+/.exec(first.content);
          const ordered = parent?.type === 'ordered_list_open';
          const marker = ordered ? `${number++}${token.markup}` : '•';
          const checked = task && task[1] !== ' ';
          nodes.push(<View key={key} role="listitem" style={styles.item}>
            {task ? <View style={styles.check} accessible accessibilityRole="checkbox" aria-checked={!!checked} aria-disabled>
              {checked ? <SquareCheck size={17} color={color.lime} /> : <Square size={17} color={color.muted} />}
            </View> : <Text style={[s.body, styles.marker]}>{marker}</Text>}
            <View style={styles.contents}>{blocks(token, task ? task[0].length : 0)}</View>
          </View>);
          break;
        }
        case 'blockquote_open':
          nodes.push(<View key={key} style={styles.quote}>{blocks(token)}</View>);
          break;
        case 'fence':
        case 'code_block':
          nodes.push(<CodeBlock key={key} token={token} />);
          break;
        case 'hr':
          nodes.push(<View key={key} style={styles.rule} />);
          break;
      }
    }
    return nodes;
  }
  return <>{blocks()}</>;
}

const styles = StyleSheet.create({
  heading: { fontWeight: '700', letterSpacing: -0.4 },
  section: { marginTop: 8 },
  h1: { fontSize: 25, lineHeight: 31 },
  h2: { fontSize: 21, lineHeight: 27 },
  h3: { fontSize: 18, lineHeight: 24 },
  h4: { fontSize: 16, lineHeight: 23, color: color.lime },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  link: { color: color.lime, textDecorationLine: 'underline' },
  inlineCode: { backgroundColor: color.raised, color: color.lime, fontFamily: mono, fontSize: 14 },
  list: { gap: 7 },
  item: { flexDirection: 'row', gap: 8 },
  marker: { color: color.lime, fontWeight: '600', minWidth: 16, textAlign: 'center' },
  check: { height: 24, justifyContent: 'center' },
  contents: { flex: 1, minWidth: 0, gap: 7 },
  quote: { borderLeftWidth: 3, borderLeftColor: color.lime, paddingLeft: 13, gap: 10, marginVertical: 2 },
  rule: { height: 1, backgroundColor: color.line, marginVertical: 4 },
  code: { backgroundColor: color.panel, borderRadius: 12, overflow: 'hidden' },
  bar: { backgroundColor: color.raised, paddingHorizontal: 12, minHeight: 40 },
  source: { fontFamily: mono, color: color.white, fontSize: 14, lineHeight: 21, padding: 12 },
});

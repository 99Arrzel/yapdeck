import { memo, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ImageOff, X, ZoomIn, ZoomOut } from 'lucide-react-native';
import { imageRefs } from '../media';
import type { Pairing, TerminalSpan, Thread } from '../shared';
import { request } from './api';
import { replyParts } from './reply';
import { Markdown } from './Markdown';
import { MessageTable } from './MessageTable';
import { Diagram } from './Diagrams';
import { color, s } from './ui';

interface Attachment {
  device: Pairing;
  session: string;
  src: string;
  alt: string;
  token?: string;
  photo?: string;
}

export function InlineImage({ device, session, src, alt, token, photo }: Attachment) {
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [ratio, setRatio] = useState(1.6);
  const [blobUrl, setBlobUrl] = useState<string>();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const path = photo ? `/sessions/${session}/photos/${photo}` : token ? `/sessions/${session}/images/${token}` : undefined;
  const external = /^https:\/\//i.test(src) || /^data:image\/(png|jpeg|gif|webp);base64,/i.test(src);

  // Browser images cannot set the private bridge header. Keep it off external URLs.
  useEffect(() => {
    if (!path || Platform.OS !== 'web') return;
    let disposed = false;
    let url: string | undefined;
    request(device, path, {}).then(response => response.blob()).then(blob => {
      if (!disposed) {
        url = URL.createObjectURL(blob);
        setBlobUrl(url);
      }
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [device, path]);

  if (failed || (!path && !external)) return <View style={[s.row, styles.missing]}>
    <ImageOff color={color.muted} size={18} />
    <Text style={s.muted}>{alt ? `${alt} · ` : ''}Image unavailable</Text>
  </View>;
  const source = !path ? { uri: src } : Platform.OS === 'web' ? { uri: blobUrl } : {
    uri: device.origin + path, headers: { Authorization: `Bearer ${device.token}` },
  };
  if (!source.uri) return <ActivityIndicator color={color.lime} />;
  const label = alt || 'Agent image';
  return <View style={{ maxWidth: Math.min(width - 64, 546), width: '100%' }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`Enlarge ${label}`} onPress={() => { setZoom(1); setExpanded(true); }}>
      <Image source={source} accessibilityLabel={label} resizeMode="contain" onError={() => setFailed(true)}
        style={[styles.preview, { aspectRatio: ratio }]}
        onLoad={event => {
          const image = event.nativeEvent?.source;
          if (image?.width && image.height) setRatio(image.width / image.height);
          else if (Platform.OS === 'web') Image.getSize(source.uri!, (w, h) => setRatio(w / h));
        }} />
    </Pressable>
    {expanded && <Modal visible animationType="fade" onRequestClose={() => setExpanded(false)}>
      <View style={s.screen}>
        {Platform.OS === 'web' ? <>
          <ScrollView horizontal>
            <ScrollView style={{ width: width * zoom, height }}>
              <Image source={source} accessibilityLabel={label} resizeMode="contain"
                style={{ width: width * zoom, height: Math.max(height, width * zoom / ratio) }} />
            </ScrollView>
          </ScrollView>
          <Pressable accessibilityRole="button" accessibilityLabel={zoom === 1 ? 'Zoom in' : 'Zoom out'}
            style={[s.iconButton, styles.zoom, { top: insets.top + 12 }]} onPress={() => setZoom(zoom === 1 ? 2.5 : 1)}>
            {zoom === 1 ? <ZoomIn color={color.white} /> : <ZoomOut color={color.white} />}
          </Pressable>
        </> : <ScrollView maximumZoomScale={6} minimumZoomScale={1} centerContent>
          <Image source={source} accessibilityLabel={label} resizeMode="contain" style={{ width, height }} />
        </ScrollView>}
        <Pressable accessibilityRole="button" accessibilityLabel="Close image" onPress={() => setExpanded(false)}
          style={[s.iconButton, styles.close, { top: insets.top + 12 }]}><X color={color.white} /></Pressable>
      </View>
    </Modal>}
  </View>;
}

interface Props {
  device: Pairing;
  session: string;
  images?: Record<string, string>;
  text: string;
  terminal?: Thread;
  spans?: TerminalSpan[];
}

// Only chat prose gets Markdown formatting. Terminal spans use original character offsets.
export const MessageBody = memo(function MessageBody({ device, session, images, text, terminal, spans }: Props) {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let index = 0;
  function append(end: number) {
    if (cursor >= end) return;
    const from = cursor;
    const runs: ReactNode[] = [];
    while (spans && index < spans.length && spans[index].start < end) {
      const span = spans[index];
      if (span.start > cursor) runs.push(text.slice(cursor, span.start));
      if (span.end > cursor) {
        runs.push(<Text key={index} style={{
          color: span.fg, backgroundColor: span.bg, fontFamily: span.bold ? 'YapDeckBold' : 'YapDeckMono',
          fontStyle: span.italic ? 'italic' : 'normal', textDecorationLine: span.underline ? 'underline' : 'none',
        }}>{text.slice(Math.max(cursor, span.start), Math.min(span.end, end))}</Text>);
        cursor = Math.min(span.end, end);
      }
      if (span.end > end) break;
      index++;
    }
    if (cursor < end) runs.push(text.slice(cursor, end));
    nodes.push(<Text selectable key={`text-${from}`} allowFontScaling={false} style={styles.output}>{runs}</Text>);
    cursor = end;
  }
  const refs = terminal ? imageRefs(text) : [];
  // Herdr can replay the occupied cells of a Kitty graphic without its bytes.
  // Recover images from the same conversation, not arbitrary files on the host.
  if (terminal && text.includes('\ufffc')) {
    const attachments = terminal.messages.flatMap(message => message.role === 'assistant'
      ? imageRefs(message.text).filter(ref => message.text[ref.start] === '<') : []);
    for (let i = text.lastIndexOf('\ufffc'); i >= 0; i = i ? text.lastIndexOf('\ufffc', i - 1) : -1) {
      const ref = attachments.pop();
      refs.push({ start: i, end: i + 1, src: ref?.src ?? '', alt: ref?.alt ?? '' });
    }
  }
  if (refs.length > 1) refs.sort((a, b) => a.start - b.start);
  for (const ref of terminal ? refs : replyParts(text)) {
    if (terminal) {
      if (ref.start < cursor) continue;
      append(ref.start);
    }
    if ('type' in ref) {
      if (ref.type === 'markdown') {
        nodes.push(<Markdown key={`md-${ref.start}`} tokens={ref.tokens} />);
      } else if (ref.type === 'table') {
        nodes.push(<MessageTable key={`table-${ref.start}`} headers={ref.headers} rows={ref.rows} />);
      } else {
        nodes.push(<Diagram key={`diagram-${ref.start}`} source={ref.source}
          render={uri => <InlineImage device={device} session={session} src={uri} alt="Diagram" />} />);
      }
      continue;
    }
    const registry = images && Object.hasOwn(images, ref.src) ? images : terminal?.images;
    const token = registry && Object.hasOwn(registry, ref.src) ? registry[ref.src] : undefined;
    nodes.push(<InlineImage key={`${ref.start}:${token ?? ref.src}`} device={device} session={session}
      src={ref.src} alt={ref.alt} token={token} />);
    cursor = ref.end;
  }
  if (terminal) append(text.length);
  return <View style={terminal ? undefined : styles.message}>{nodes}</View>;
});

const styles = StyleSheet.create({
  output: { fontFamily: 'YapDeckMono', fontSize: 13, lineHeight: 17, color: color.white },
  message: { gap: 12 },
  preview: { width: '100%', maxHeight: 460, borderRadius: 10, backgroundColor: color.panel },
  close: { position: 'absolute', right: 16 },
  zoom: { position: 'absolute', right: 70 },
  missing: { paddingVertical: 8 },
});

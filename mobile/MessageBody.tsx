import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native-web';
import { ImageOff, X, ZoomIn, ZoomOut } from 'lucide-react';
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

const rasterMime = /^image\/(?:png|jpeg|gif|webp)$/i;
const publicImage = /^(?:https:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,)/i;

export function InlineImage({ device, session, src, alt, token, photo }: Attachment) {
  const [attachment, setAttachment] = useState<{ device: Pairing; path: string; uri: string | null }>();
  const endpoint = photo ? `photos/${encodeURIComponent(photo)}` : token ? `images/${encodeURIComponent(token)}` : undefined;
  const path = endpoint ? `/sessions/${encodeURIComponent(session)}/${endpoint}` : undefined;

  // Fetch private images only from the bridge, never send its bearer token to an external image.
  useEffect(() => {
    if (!path) return;
    let disposed = false;
    let url: string | undefined;
    void (async () => {
      try {
        const response = await request(device, path, {});
        if (disposed) return;
        if (!rasterMime.test(response.headers.get('Content-Type') ?? '')) throw new Error('Unsupported image type');
        const blob = await response.blob();
        if (disposed) return;
        url = URL.createObjectURL(blob);
        setAttachment({ device, path, uri: url });
      } catch {
        if (!disposed) setAttachment({ device, path, uri: null });
      }
    })();
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [device, path]);

  const uri = path
    ? attachment?.device === device && attachment.path === path ? attachment.uri : undefined
    : publicImage.test(src) ? src : null;
  if (uri === undefined) return <ActivityIndicator color={color.lime} />;
  return uri === null ? <MissingImage alt={alt} /> : <ImagePreview key={uri} uri={uri} alt={alt} />;
}

function MissingImage({ alt }: { alt: string }) {
  return <View style={[s.row, styles.missing]}>
    <ImageOff color={color.muted} size={18} />
    <Text style={s.muted}>{alt ? `${alt} · ` : ''}Image unavailable</Text>
  </View>;
}

function ImagePreview({ uri, alt }: { uri: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [ratio, setRatio] = useState(1.6);
  const label = alt || 'Agent image';
  if (failed) return <MissingImage alt={alt} />;
  return <div style={{ width: '100%', maxWidth: 'min(546px, calc(100vw - 64px))' }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`Enlarge ${label}`} onPress={() => setExpanded(true)}>
      <img src={uri} alt={label} referrerPolicy="no-referrer" onError={() => setFailed(true)}
        style={{ display: 'block', width: '100%', maxHeight: 460, borderRadius: 10, backgroundColor: color.panel,
          objectFit: 'contain', aspectRatio: ratio }}
        onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
          if (naturalWidth && naturalHeight) setRatio(naturalWidth / naturalHeight);
        }} />
    </Pressable>
    {expanded && <ImageModal uri={uri} label={label} close={() => setExpanded(false)} />}
  </div>;
}

export function ImageModal({ uri, label, close }: { uri: string; label: string; close: () => void }) {
  const [zoomed, setZoomed] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = viewport.current;
    if (zoomed && area) area.scrollTo((area.scrollWidth - area.clientWidth) / 2, (area.scrollHeight - area.clientHeight) / 2);
  }, [zoomed]);
  const size = zoomed ? '250%' : '100%';
  return <Modal visible animationType="fade" accessibilityLabel={label} onRequestClose={close}>
    <View style={s.screen}>
      <div ref={viewport} tabIndex={zoomed ? 0 : undefined} role={zoomed ? 'region' : undefined}
        aria-label={zoomed ? 'Zoomed image' : undefined}
        style={{ flex: 1, overflow: zoomed ? 'auto' : 'hidden',
          margin: 'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)' }}>
        <img src={uri} alt={label} referrerPolicy="no-referrer" draggable={false}
          style={{ display: 'block', width: size, height: size, objectFit: 'contain' }} />
      </div>
      <div style={{ display: 'flex', gap: 10, position: 'absolute', top: 'calc(12px + env(safe-area-inset-top))', right: 'calc(16px + env(safe-area-inset-right))' }}>
        <Pressable accessibilityRole="button" accessibilityLabel={zoomed ? 'Zoom out' : 'Zoom in'}
          style={s.iconButton} onPress={() => setZoomed(value => !value)}>
          {zoomed ? <ZoomOut color={color.white} /> : <ZoomIn color={color.white} />}
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Close image" onPress={close}
          style={s.iconButton}><X color={color.white} /></Pressable>
      </div>
    </View>
  </Modal>;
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
          color: span.fg, backgroundColor: span.bg, fontFamily: span.bold ? 'YapDeckBold, monospace' : 'YapDeckMono, monospace',
          fontStyle: span.italic ? 'italic' : 'normal', textDecorationLine: span.underline ? 'underline' : 'none',
        }}>{text.slice(Math.max(cursor, span.start), Math.min(span.end, end))}</Text>);
        cursor = Math.min(span.end, end);
      }
      if (span.end > end) break;
      index++;
    }
    if (cursor < end) runs.push(text.slice(cursor, end));
    nodes.push(<Text selectable key={`text-${from}`} style={styles.output}>{runs}</Text>);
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
  output: { fontFamily: 'YapDeckMono, monospace', fontSize: 13, lineHeight: 17, color: color.white },
  message: { gap: 12 },
  missing: { paddingVertical: 8 },
});

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Pairing } from '../shared';
import DiagramFrame from './DiagramFrame';
import { color, s } from './ui';

type Send = (data: string) => void;
export type DiagramFrameProps = {
  uri: string;
  onLoad: (send: Send) => void;
  onMessage: (data: string) => void;
  onError: () => void;
};

type Result = { uri: string } | { error: string };
type Listener = (result: Result) => void;
type Frame = { id: number; ready: boolean; send?: Send; timeout?: ReturnType<typeof setTimeout> };
const unavailable = 'Diagram renderer unavailable.';

class RenderQueue {
  private pending = new Map<string, Set<Listener>>();
  private active?: { id: number; source: string };
  private frame?: Frame;
  private nextId = 0;

  constructor(private readonly showFrame: (id: number | null) => void) {}

  request(source: string, listener: Listener) {
    if (source.length > 24_000) {
      listener({ error: 'Diagram is too large to render.' });
      return;
    }
    let listeners = this.pending.get(source);
    if (!listeners) this.pending.set(source, listeners = new Set());
    listeners.add(listener);
    if (!this.frame) {
      const id = ++this.nextId;
      this.frame = { id, ready: false, timeout: setTimeout(() => this.fail(id), 15_000) };
      this.showFrame(id);
    }
    this.pump();
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.active?.source !== source && this.pending.get(source) === listeners) {
        this.pending.delete(source);
      }
    };
  }

  loaded(id: number, send: Send) {
    if (this.frame?.id !== id || this.frame.send) return;
    this.frame.send = send;
    send(JSON.stringify({ type: 'hello' }));
  }

  receive(id: number, data: string) {
    const frame = this.frame;
    if (frame?.id !== id || !frame.send) return;
    let message: { type?: unknown; id?: unknown; uri?: unknown } | null;
    try { message = JSON.parse(data); } catch { return; }
    if (message?.type === 'ready' && !frame.ready) {
      clearTimeout(frame.timeout);
      frame.ready = true;
      this.pump();
      return;
    }
    const active = this.active;
    if (!active || message?.type !== 'result' || active.id !== message.id) return;
    clearTimeout(frame.timeout);
    this.active = undefined;
    const listeners = this.pending.get(active.source);
    this.pending.delete(active.source);
    const uri = message.uri;
    const result = typeof uri === 'string' && uri.length <= 10_000_000 && uri.startsWith('data:image/png;base64,iVBORw0KGgo')
      ? { uri } : { error: 'Couldn’t render this diagram.' };
    listeners?.forEach(listener => listener(result));
    this.pump();
  }

  fail(id: number) {
    if (this.frame?.id !== id) return;
    const pending = this.pending;
    this.pending = new Map();
    this.dispose();
    this.showFrame(null);
    for (const listeners of pending.values()) listeners.forEach(listener => listener({ error: unavailable }));
  }

  dispose() {
    clearTimeout(this.frame?.timeout);
    this.frame = undefined;
    this.active = undefined;
    this.pending.clear();
  }

  private pump() {
    const frame = this.frame;
    if (!frame?.ready || !frame.send || this.active) return;
    const next = this.pending.keys().next();
    if (next.done) return;
    const source = next.value;
    const id = ++this.nextId;
    this.active = { id, source };
    frame.timeout = setTimeout(() => this.fail(frame.id), 12_000);
    frame.send(JSON.stringify({ type: 'render', id, source }));
  }
}

const Queue = createContext<RenderQueue | null>(null);

export function DiagramProvider({ device, children }: { device: Pairing; children: ReactNode }) {
  return <RendererProvider key={device.origin} uri={`${device.origin}/diagrams/`}>
    {children}
  </RendererProvider>;
}

function RendererProvider({ uri, children }: { uri: string; children: ReactNode }) {
  const [frame, showFrame] = useState<number | null>(null);
  const [queue] = useState(() => new RenderQueue(showFrame));
  useEffect(() => () => queue.dispose(), [queue]);
  return <Queue.Provider value={queue}>
    {children}
    {frame !== null && <DiagramFrame key={frame} uri={uri} onLoad={send => queue.loaded(frame, send)}
      onMessage={data => queue.receive(frame, data)} onError={() => queue.fail(frame)} />}
  </Queue.Provider>;
}

export function Diagram({ source, render }: { source: string; render: (uri: string) => ReactNode }) {
  const queue = useContext(Queue);
  const [resolution, setResolution] = useState<{ source: string; result: Result }>();
  const [showSource, setShowSource] = useState(false);
  useEffect(() => queue?.request(source, result => setResolution({ source, result })), [queue, source]);
  const result = resolution?.source === source ? resolution.result : undefined;

  return <View style={styles.diagram}>
    {result && 'uri' in result ? render(result.uri) : <Text accessibilityLiveRegion="polite" style={s.muted}>
      {result?.error ?? (queue ? 'Rendering diagram…' : unavailable)}
    </Text>}
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: showSource }}
      onPress={() => setShowSource(shown => !shown)} style={styles.sourceButton}>
      <Text style={styles.sourceLabel}>{showSource ? 'Hide source' : 'Show source'}</Text>
    </Pressable>
    {showSource && <ScrollView horizontal style={styles.sourceBox}>
      <Text selectable style={styles.source}>{source}</Text>
    </ScrollView>}
  </View>;
}

const styles = StyleSheet.create({
  diagram: { gap: 4, width: '100%' },
  sourceButton: { alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center' },
  sourceLabel: { color: color.lime, fontSize: 13, fontWeight: '600' },
  sourceBox: { backgroundColor: color.bg, borderRadius: 8 },
  source: { color: color.white, fontSize: 12, lineHeight: 18, padding: 10,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
});

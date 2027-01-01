import { Terminal } from '@xterm/headless';
import type { IBufferCell, IUnicodeVersionProvider } from '@xterm/headless';
import type { TerminalScreen } from '../shared';

type Span = NonNullable<TerminalScreen['spans']>[number];
const kitty = '\u{10eeee}';
const hex = (rgb: number) => '#' + rgb.toString(16).padStart(6, '0');

// libghostty-vt's default ANSI colors, followed by the xterm cube and grayscale ramp.
const palette = [
  '#1d1f21', '#cc6666', '#b5bd68', '#f0c674', '#81a2be', '#b294bb', '#8abeb7', '#c5c8c6',
  '#666666', '#d54e53', '#b9ca4a', '#e7c547', '#7aa6da', '#c397d8', '#70c0b1', '#eaeaea',
];
const levels = [0, 95, 135, 175, 215, 255];
for (const r of levels) for (const g of levels) for (const b of levels) palette.push(hex(r << 16 | g << 8 | b));
for (let n = 8; n <= 238; n += 10) palette.push(hex(n * 0x010101));

function oscColor(spec: string) {
  const rgb = /^rgb:([\da-f]{1,4})\/([\da-f]{1,4})\/([\da-f]{1,4})$/i.exec(spec)?.slice(1);
  const hash = /^#([\da-f]{3}|[\da-f]{6}|[\da-f]{9}|[\da-f]{12})$/i.exec(spec)?.[1];
  const parts = rgb ?? (hash && hash.match(new RegExp(`.{${hash.length / 3}}`, 'g')));
  if (parts) return hex(parts.reduce((value, part) => value * 256 + Math.round(parseInt(part, 16) * 255 / (16 ** part.length - 1)), 0));
}

// xterm's built-in Unicode 6 width table predates emoji. Use Bun's current
// width table and xterm 6's provider flags to keep common emoji clusters in their cells.
function wcwidth(codepoint: number): 0 | 1 | 2 {
  return codepoint < 32 ? 0 : codepoint < 127 ? 1 : Math.min(2, Bun.stringWidth(String.fromCodePoint(codepoint))) as 0 | 1 | 2;
}
const unicode: IUnicodeVersionProvider = {
  version: 'bun', wcwidth,
  charProperties(codepoint, preceding) {
    const width = wcwidth(codepoint);
    const previousWidth = (preceding >> 1) & 3;
    const pictograph = codepoint >= 169 && /\p{Extended_Pictographic}/u.test(String.fromCodePoint(codepoint));
    const modifier = codepoint >= 0x1f3fb && codepoint <= 0x1f3ff;
    const regional = codepoint >= 0x1f1e6 && codepoint <= 0x1f1ff;
    // State bits track a pictograph, its ZWJ, and an unpaired regional indicator.
    const join = !!previousWidth && (width === 0 || !!(preceding & 8) && modifier || !!(preceding & 16) && pictograph || !!(preceding & 32) && regional);
    const emoji = pictograph || join && !!(preceding & 8);
    const wideCluster = regional || codepoint === 0x20e3 || emoji && codepoint === 0xfe0f;
    const cells = join ? Math.max(previousWidth, width, wideCluster ? 2 : 0) : width;
    return (emoji ? 8 : 0) | (emoji && codepoint === 0x200d ? 16 : 0) | (regional && !join ? 32 : 0) | cells << 1 | +join;
  },
};

function snapshot(terminal: Terminal, colors: Map<number, string>, foreground?: string, background?: string): TerminalScreen {
  const buffer = terminal.buffer.active;
  const cell = buffer.getNullCell();
  const spans: Span[] = [];
  let text = '';
  let lastRow = -1;
  let imageRegion = false;
  function color(value: number, rgb: boolean, fallback?: string) {
    return value < 0 ? fallback : rgb ? hex(value) : colors.get(value) ?? palette[value];
  }
  for (let row = 0; row < terminal.rows; row++) {
    const line = buffer.getLine(buffer.baseY + row);
    if (!line) continue;
    let edge = 0;
    let image = false;
    let glyph = false;
    for (let col = 0; col < terminal.cols; col++) {
      if (!line.getCell(col, cell) || !cell.getWidth()) continue;
      const chars = cell.getChars();
      if (chars.startsWith(kitty)) { image = true; continue; }
      const visible = !!chars && chars !== ' ' && !cell.isInvisible();
      if (visible) glyph = true;
      // Keep visible background and underline runs, but don't serialize right padding.
      if (visible || !cell.isBgDefault() || cell.isInverse() || cell.isUnderline()) edge = col + 1;
    }
    if (image && !glyph) {
      if (!imageRegion) text += '\n'.repeat(lastRow < 0 ? row : row - lastRow) + '\ufffc';
      lastRow = row;
      imageRegion = true;
      continue;
    }
    imageRegion = false;
    if (!edge) continue;
    text += '\n'.repeat(lastRow < 0 ? row : row - lastRow);
    lastRow = row;
    for (let col = 0; col < edge; col++) {
      if (!line.getCell(col, cell) || !cell.getWidth()) continue;
      const chars = cell.getChars();
      const start = text.length;
      if (chars.startsWith(kitty)) { text += ' '; continue; }
      text += cell.isInvisible() ? ' '.repeat(cell.getWidth()) : chars || ' ';
      if (cell.isAttributeDefault() && !foreground && !background) continue;
      let fg = color(cell.getFgColor(), cell.isFgRGB(), foreground);
      let bg = color(cell.getBgColor(), cell.isBgRGB(), background);
      if (cell.isInverse()) [fg, bg] = [bg ?? '#282c34', fg ?? '#ffffff'];
      const bold = cell.isBold() ? true : undefined;
      const italic = cell.isItalic() ? true : undefined;
      const underline = cell.isUnderline() ? true : undefined;
      if (!(fg || bg || bold || italic || underline)) continue;
      const previous = spans.at(-1);
      if (previous?.end === start && previous.fg === fg && previous.bg === bg && previous.bold === bold
        && previous.italic === italic && previous.underline === underline) previous.end = text.length;
      else spans.push({ start, end: text.length, fg, bg, bold, italic, underline });
    }
  }
  return spans.length ? { text, spans } : { text };
}

const dataFrame = 0, creditFrame = 1, closeFrame = 2, resizeFrame = 3;
const headerBytes = 9, maxPayload = 16 * 1024 * 1024;
const empty = Buffer.alloc(0);
function frame(channel: number, kind: number, size: number) {
  const bytes = Buffer.allocUnsafe(headerBytes + size);
  bytes.writeUInt32LE(channel);
  bytes[4] = kind;
  bytes.writeUInt32LE(size, 5);
  return bytes;
}
function validSize(cols: number, rows: number) {
  return Number.isInteger(cols) && Number.isInteger(rows) && cols >= 2 && rows >= 1
    && cols <= 65535 && rows <= 65535 && cols * rows <= 1_000_000;
}

export class TerminalView {
  readonly terminal: Terminal;
  private readonly colors = new Map<number, string>();
  private foreground?: string;
  private background?: string;

  constructor(cols: number, rows: number) {
    const terminal = this.terminal = new Terminal({ cols, rows, scrollback: 0, logLevel: 'off', allowProposedApi: true });
    terminal.unicode.register(unicode);
    terminal.unicode.activeVersion = unicode.version;
    terminal.parser.registerOscHandler(4, value => {
      const parts = value.split(';');
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const index = Number(parts[i]);
        const color = oscColor(parts[i + 1]);
        if (Number.isInteger(index) && index >= 0 && index < 256 && color) this.colors.set(index, color);
      }
      return true;
    });
    terminal.parser.registerOscHandler(104, value => {
      if (!value) this.colors.clear();
      else for (const index of value.split(';')) this.colors.delete(Number(index));
      return true;
    });
    terminal.parser.registerOscHandler(10, value => {
      const [fg, bg] = value.split(';');
      this.foreground = oscColor(fg) ?? this.foreground;
      if (bg) this.background = oscColor(bg) ?? this.background;
      return true;
    });
    terminal.parser.registerOscHandler(11, value => { this.background = oscColor(value) ?? this.background; return true; });
    terminal.parser.registerOscHandler(110, () => { this.foreground = undefined; return true; });
    terminal.parser.registerOscHandler(111, () => { this.background = undefined; return true; });
    terminal.parser.registerEscHandler({ final: 'c' }, () => {
      this.colors.clear();
      this.foreground = this.background = undefined;
      return false;
    });
  }

  readScreen() {
    return snapshot(this.terminal, this.colors, this.foreground, this.background);
  }
}

const observers = new Map<string, Observer>();
class Observer extends TerminalView {
  private readonly abort = new AbortController();
  private ready = Promise.withResolvers<boolean>();
  private painted = false;
  private paintTimeout?: ReturnType<typeof setTimeout>;
  private idleTimeout?: ReturnType<typeof setTimeout>;
  private cached?: TerminalScreen;

  constructor(private readonly address: string, cols: number, rows: number) {
    super(cols, rows);
    // Each authoritative Herdr paint ends its screen data with this win32-mode
    // flag. The paint can span stream frames, so the first DATA frame alone isn't enough.
    for (const final of ['h', 'l']) this.terminal.parser.registerCsiHandler({ prefix: '?', final }, params => {
      if (params.includes(9001)) this.painted = true;
      return false;
    });
    this.waitForPaint();
  }

  private waitForPaint() {
    if (this.painted) this.ready = Promise.withResolvers<boolean>();
    this.painted = false;
    clearTimeout(this.paintTimeout);
    this.paintTimeout = setTimeout(() => this.close(), 1800);
  }

  close() {
    if (this.abort.signal.aborted) return;
    clearTimeout(this.idleTimeout);
    clearTimeout(this.paintTimeout);
    this.abort.abort();
    if (observers.get(this.address) === this) observers.delete(this.address);
    this.ready.resolve(false);
  }

  async read() {
    clearTimeout(this.idleTimeout);
    this.idleTimeout = setTimeout(() => this.close(), 3500);
    while (!this.abort.signal.aborted) {
      const ready = this.ready;
      if (!await ready.promise || this.abort.signal.aborted) return;
      if (ready === this.ready) return this.cached ??= this.readScreen();
    }
  }

  async run(cols: number, rows: number) {
    try {
      // This only negotiates, attaches in observe mode and replenishes output
      // credit. No terminal data, input replies, display facts or resizes are sent.
      const proc = Bun.spawn(['hc', 'connect'], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', signal: this.abort.signal });
      const { stdin, stdout } = proc;
      const hello = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: {
        generation: 1, framed: true, features: ['resize_notifications'],
      } });
      stdin.write(hello + '\n');
      stdin.flush();
      let framed = false;
      let channel = 0;
      let tail = empty;
      try {
        for await (const chunk of stdout) {
          if (this.abort.signal.aborted) return;
          const bytes = tail.length ? Buffer.concat([tail, chunk]) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          let at = 0;
          if (!framed) {
            const end = bytes.indexOf(10);
            if (end < 0) {
              if (bytes.length > 65536) return;
              tail = bytes;
              continue;
            }
            if (JSON.parse(bytes.toString('utf8', 0, end)).result?.framed !== true) return;
            framed = true;
            at = end + 1;
            const request = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'terminal.attach', params: {
              terminal: this.address, cols, rows, history: 0, observe: true, resize_notifications: true,
            } }));
            const message = frame(0, dataFrame, request.length);
            message.set(request, headerBytes);
            stdin.write(message);
            stdin.flush();
          }
          while (bytes.length - at >= headerBytes) {
            const stream = bytes.readUInt32LE(at);
            const kind = bytes[at + 4];
            const size = bytes.readUInt32LE(at + 5);
            if (size > maxPayload) return;
            const end = at + headerBytes + size;
            if (end > bytes.length) break;
            const payload = bytes.subarray(at + headerBytes, end);
            at = end;
            if (stream === 0 && kind === dataFrame) {
              const reply = JSON.parse(payload.toString());
              if (reply.id !== 2) continue;
              const result = reply.result;
              if (!Number.isInteger(result?.channel) || result.channel <= 0) return;
              const { cols, rows } = result.terminal;
              if (!validSize(cols, rows)) return;
              channel = result.channel;
              this.terminal.resize(cols, rows);
            } else if (stream && stream === channel) {
              if (kind === closeFrame) return;
              if (kind === resizeFrame) {
                if (size !== 4) return;
                const cols = payload.readUInt16LE(0), rows = payload.readUInt16LE(2);
                if (!validSize(cols, rows)) return;
                this.waitForPaint();
                this.terminal.resize(cols, rows);
              } else if (kind === dataFrame && size) {
                const parsed = Promise.withResolvers<void>();
                this.terminal.write(payload, parsed.resolve);
                await parsed.promise;
                if (this.abort.signal.aborted) return;
                this.cached = undefined;
                if (this.painted && this.paintTimeout !== undefined) {
                  clearTimeout(this.paintTimeout);
                  this.paintTimeout = undefined;
                  this.ready.resolve(true);
                }
                const credit = frame(channel, creditFrame, 4);
                credit.writeUInt32LE(size, headerBytes);
                stdin.write(credit);
                stdin.flush();
              }
            }
          }
          tail = at === bytes.length ? empty : bytes.subarray(at);
        }
      } finally {
        this.close();
        stdin.end();
      }
    } catch {
      // Old/unreachable cores and failed streams leave capture to the native reader.
    } finally {
      this.close();
      this.terminal.dispose();
    }
  }
}

export async function capture(address: string, cols: number, rows: number): Promise<TerminalScreen | undefined> {
  if (!validSize(cols, rows)) return;
  let observer = observers.get(address);
  if (!observer || observer.terminal.cols !== cols || observer.terminal.rows !== rows) {
    observer?.close();
    observer = new Observer(address, cols, rows);
    observers.set(address, observer);
    void observer.run(cols, rows);
  }
  return observer.read();
}

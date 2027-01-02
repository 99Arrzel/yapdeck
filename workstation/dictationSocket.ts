import type { ServerWebSocket, WebSocketHandler } from 'bun';
import { SAMPLE_RATE, type DictationEvent } from '../shared';
import { authorize, credential, phone } from './auth';
import { Dictation } from './dictation';

type Stream = {
  digest: string;
  speech: Dictation;
  received: number;
  acknowledged: number;
  finishing: boolean;
  lastAudio: number;
};
type State = { cookie?: string; stream?: Stream; timer?: ReturnType<typeof setTimeout> };
type Socket = ServerWebSocket<State>;
let active: Socket | undefined;

function release(ws: Socket) {
  if (ws === active) active = undefined;
  clearTimeout(ws.data.timer);
  const { stream } = ws.data;
  ws.data.stream = undefined;
  stream?.speech.cancel();
}

function send(ws: Socket, event: DictationEvent) {
  if (ws.sendText(JSON.stringify(event)) === 0) {
    release(ws);
    ws.close(1011, 'Lost connection');
  }
}

function fail(ws: Socket, message: string) {
  release(ws);
  send(ws, { type: 'error', message });
  ws.close(1008, 'Dictation ended');
}

function begin(ws: Socket, token: string | Buffer) {
  // Authenticate the first frame without putting secrets in the WebSocket URL.
  const key = typeof token === 'string' && credential(token, ws.data.cookie);
  delete ws.data.cookie;
  const device = key && authorize(key);
  if (!device) return fail(ws, 'Access revoked. Pair again.');
  if (active) fail(active, 'Another dictation started.');
  active = ws;
  const speech = new Dictation(update => {
    if (active !== ws) return;
    if (phone()?.digest !== device.digest) return fail(ws, 'Access revoked. Pair again.');
    send(ws, { type: 'text', ...update });
  }, message => { if (active === ws) fail(ws, message); });
  const stream = { digest: device.digest, speech, received: 0, acknowledged: 0, finishing: false, lastAudio: Date.now() };
  ws.data.stream = stream;
  clearTimeout(ws.data.timer);
  function check() {
    if (phone()?.digest !== stream.digest) return fail(ws, 'Access revoked. Pair again.');
    if (!stream.finishing && Date.now() - stream.lastAudio > 15_000) return fail(ws, 'Microphone audio stopped arriving.');
    ws.data.timer = setTimeout(check, 2000);
  }
  ws.data.timer = setTimeout(check, 2000);
  send(ws, { type: 'ready' });
}

export const dictationSocket: WebSocketHandler<State> = {
  maxPayloadLength: SAMPLE_RATE * 2,
  backpressureLimit: 128 * 1024,
  closeOnBackpressureLimit: true,
  open(ws) {
    ws.data.timer = setTimeout(() => fail(ws, 'Authentication timed out.'), 8000);
  },
  async message(ws, frame) {
    if (ws.readyState !== 1) return;
    const { stream } = ws.data;
    if (!stream) return begin(ws, frame);
    if (stream.finishing) return fail(ws, 'Dictation is already finishing.');
    if (typeof frame === 'string') {
      if (frame !== 'finish') return fail(ws, 'Unknown dictation request.');
      stream.finishing = true;
      await stream.speech.finish();
      if (active !== ws) return;
      send(ws, { type: 'done' });
      release(ws);
      ws.close(1000);
      return;
    }
    if (!frame.byteLength || frame.byteLength % 2) return fail(ws, 'Invalid audio frame.');
    stream.lastAudio = Date.now();
    stream.speech.append(frame);
    stream.received += frame.byteLength;
    if (ws === active && stream.received - stream.acknowledged >= SAMPLE_RATE * 2) {
      stream.acknowledged = stream.received;
      send(ws, { type: 'received', bytes: stream.received });
    }
  },
  close: release,
};

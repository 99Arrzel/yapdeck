import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native-web';
import jsQR from 'jsqr';
import { color, s } from './ui';

function cameraError(error: unknown) {
  switch (error instanceof DOMException ? error.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera access was blocked. Allow it in your browser settings, or paste the pairing code.';
    case 'NotFoundError':
      return 'No camera was found. Paste the pairing code instead.';
    case 'NotReadableError':
      return 'The camera is unavailable. Close other apps using it, or paste the pairing code.';
    default:
      return 'Could not start the camera. Try again or paste the pairing code.';
  }
}

export default function PairingCamera({ onCode, onError }: {
  onCode: (code: string) => void; onError: (message: string) => void;
}) {
  const preview = useRef<HTMLVideoElement>(null);
  const callbacks = useRef({ onCode, onError });
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => { callbacks.current = { onCode, onError }; }, [onCode, onError]);

  useEffect(() => {
    const video = preview.current!;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!navigator.mediaDevices?.getUserMedia || !context) {
      callbacks.current.onError('Camera scanning is unavailable here. Paste the pairing code instead.');
      return;
    }

    let tracks: MediaStreamTrack[] | undefined;
    let stopped = false;
    let timer: number | undefined;
    let startup: number | undefined;
    let lastFrame: number | undefined;

    function stop() {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
      window.clearTimeout(startup);
      window.removeEventListener('pagehide', interrupted);
      document.removeEventListener('visibilitychange', visibility);
      video.removeEventListener('error', interrupted);
      if (tracks) {
        for (const track of tracks) {
          track.removeEventListener('ended', interrupted);
          track.stop();
        }
        video.srcObject = null;
      }
    }

    function fail(message: string) {
      if (stopped) return;
      stop();
      callbacks.current.onError(message);
    }

    function interrupted() {
      fail('The camera stopped. Try scanning again or paste the pairing code.');
    }

    function visibility() {
      if (document.hidden && tracks) interrupted();
    }

    function scanFrame(ctx: CanvasRenderingContext2D) {
      const width = video.videoWidth;
      const height = video.videoHeight;
      const time = video.currentTime;
      if (video.readyState < 2 || !width || !height || time === lastFrame) return;
      if (lastFrame === undefined) {
        window.clearTimeout(startup);
        setReady(true);
      }
      lastFrame = time;

      // Match the square preview and cap the amount of pixel data decoded per frame.
      const crop = Math.min(width, height);
      const size = Math.min(crop, 640);
      if (canvas.width !== size || canvas.height !== size) {
        canvas.width = size;
        canvas.height = size;
      }
      let code: string | undefined;
      try {
        ctx.drawImage(video, (width - crop) / 2, (height - crop) / 2, crop, crop, 0, 0, size, size);
        code = jsQR(ctx.getImageData(0, 0, size, size).data, size, size)?.data;
      } catch {
        fail('Could not read the camera image. Paste the pairing code instead.');
        return;
      }
      if (code) {
        stop();
        callbacks.current.onCode(code);
      }
    }

    async function start(ctx: CanvasRenderingContext2D) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        if (stopped) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        tracks = stream.getTracks();
        if (document.hidden) {
          interrupted();
          return;
        }
        for (const track of tracks) track.addEventListener('ended', interrupted);
        video.srcObject = stream;
        startup = window.setTimeout(() => fail('The camera did not start. Try again or paste the pairing code.'), 10_000);
        timer = window.setInterval(() => scanFrame(ctx), 140);
        await video.play();
      } catch (error) {
        fail(cameraError(error));
      }
    }

    window.addEventListener('pagehide', interrupted);
    document.addEventListener('visibilitychange', visibility);
    video.addEventListener('error', interrupted);
    void start(context);
    return stop;
  }, []);

  return <View style={s.screen}>
    <video ref={preview} autoPlay playsInline muted aria-hidden="true"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
    {!ready && <View accessibilityLiveRegion="polite"
      style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', gap: 10 }}>
      <ActivityIndicator color={color.lime} />
      <Text style={s.note}>Allow camera access to scan</Text>
    </View>}
  </View>;
}

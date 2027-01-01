import { useLayoutEffect, useRef } from 'react';
import type { DiagramFrameProps } from './Diagrams';

export default function DiagramFrame({ uri, onLoad, onMessage, onError }: DiagramFrameProps) {
  const iframe = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin === 'null' && event.source === iframe.current?.contentWindow && typeof event.data === 'string') {
        onMessage(event.data);
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [onMessage]);

  return <iframe ref={iframe} src={uri} sandbox="allow-scripts" title="Mermaid renderer" aria-hidden="true" tabIndex={-1}
    referrerPolicy="no-referrer" style={{ position: 'absolute', top: 0, left: 0, width: 1, height: 1,
      opacity: 0, border: 0, pointerEvents: 'none' }}
    onLoad={() => {
      const target = iframe.current?.contentWindow;
      // The sandboxed child has an opaque origin, so its WindowProxy is the address.
      if (target) onLoad(data => target.postMessage(data, '*'));
    }} onError={onError} />;
}

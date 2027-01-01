(() => {
  const preview = 'http://localhost:8081';
  const native = window.parent === window ? window.ReactNativeWebView : null;
  const root = document.getElementById('diagram-root');
  const mermaid = window.mermaid;
  const maxSource = 24_000;
  const maxResult = 10_000_000;
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const settings = {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'dark',
    htmlLabels: false,
    fontFamily: 'system-ui, sans-serif',
    maxTextSize: maxSource,
    maxEdges: 250,
    suppressErrorRendering: true,
    logLevel: 'fatal',
  };
  // Keep Mermaid directives from overriding these settings even before rendering.
  mermaid.initialize({ ...settings, secure: ['secure', ...Object.keys(settings)] });

  function reply(message) {
    const data = JSON.stringify(message);
    if (native) native.postMessage(data);
    else window.parent.postMessage(data, preview);
  }

  async function toPng(markup) {
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
    if (svg.namespaceURI !== svgNamespace || svg.localName !== 'svg') return null;
    const { width, height } = svg.viewBox.baseVal;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;

    // Rasterize at native zoom resolution while bounding WKWebView's canvas allocation.
    const scale = Math.min(3, 4096 / Math.max(width, height), Math.sqrt(5_000_000 / (width * height)));
    const pixelWidth = Math.max(1, Math.floor(width * scale));
    const pixelHeight = Math.max(1, Math.floor(height * scale));
    svg.style.removeProperty('max-width');
    svg.setAttribute('width', pixelWidth);
    svg.setAttribute('height', pixelHeight);
    svg.querySelectorAll('foreignObject, image').forEach(element => element.remove());
    for (const element of svg.querySelectorAll('[href], [*|href]')) {
      for (const attr of Array.from(element.attributes)) {
        if (attr.localName === 'href' && !attr.value.startsWith('#')) element.removeAttributeNode(attr);
      }
    }

    // SVG image mode is inert; only the resulting PNG leaves this document.
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
    const canvas = document.createElement('canvas');
    try {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = url;
      });
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.fillStyle = '#101215';
      context.fillRect(0, 0, pixelWidth, pixelHeight);
      context.drawImage(image, 0, 0);
      const png = canvas.toDataURL('image/png');
      return png.length <= maxResult ? png : null;
    } finally {
      URL.revokeObjectURL(url);
      // Release the backing store now, rather than waiting for garbage collection.
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  let busy = false;
  async function receive(event) {
    if (native ? event.source !== null : event.source !== window.parent || event.origin !== preview) return;
    if (typeof event.data !== 'string') return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message?.type === 'hello') {
      reply({ type: 'ready' });
      return;
    }
    if (busy || message?.type !== 'render' || !Number.isSafeInteger(message.id) ||
      typeof message.source !== 'string' || message.source.length > maxSource) return;

    busy = true;
    let uri = null;
    try {
      // Diagram-owned configuration is not needed for drawing, and stays in the source view.
      const source = message.source.replace(/\r\n?/g, '\n').trimStart()
        .replace(/^---[^\S\n]*\n[\s\S]*?\n---[^\S\n]*(?:\n|$)/, '')
        .replace(/%%\{[\s\S]*?\}%%/g, '');
      if (!source.includes('%%{')) {
        const { svg } = await mermaid.render('yapdeck-diagram', source, root);
        uri = await toPng(svg);
      }
    } catch {
      // Don't forward parser output or include private diagram text in logs.
    } finally {
      root.replaceChildren();
      busy = false;
    }
    reply({ type: 'result', id: message.id, uri });
  }

  window.addEventListener('message', receive);
  if (native) document.addEventListener('message', receive); // Android dispatches here instead of window.
})();

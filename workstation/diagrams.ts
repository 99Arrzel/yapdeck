const renderer = Bun.file(new URL('./diagrams/render.js', import.meta.url));
const mermaid = Bun.file(new URL('../node_modules/mermaid/dist/mermaid.min.js', import.meta.url));
const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export function diagramAsset(path: string): Response {
  if (path === '/diagrams/mermaid.js' || path === '/diagrams/render.js') {
    const library = path === '/diagrams/mermaid.js';
    return new Response(library ? mermaid : renderer, {
      headers: {
        ...headers,
        'Cache-Control': library ? 'private, max-age=300' : headers['Cache-Control'],
        'Content-Type': 'text/javascript; charset=utf-8',
      },
    });
  }
  if (path !== '/diagrams/') return new Response(null, { status: 404, headers });

  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mermaid renderer</title>
<script defer nonce="${nonce}" src="./mermaid.js"></script><script defer nonce="${nonce}" src="./render.js"></script>
</head><body><main id="diagram-root" style="width:1024px"></main></body></html>`, {
    headers: {
      ...headers,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors http://localhost:8081; sandbox allow-scripts`,
    },
  });
}

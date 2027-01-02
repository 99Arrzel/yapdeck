importScripts('/push.js');

(() => {
  const { version, script, versionHeader, paths } = '__YAPDECK_BUILD__';
  const prefix = 'yapdeck-pwa-';
  const cacheName = prefix + version;
  const assets = new Set(paths);

  self.addEventListener('install', event => {
    event.waitUntil((async () => {
      // Drain each body immediately: an installing worker has a limited number of
      // concurrent fetches. This release won't activate until the entire set matches.
      const cache = await caches.open(cacheName);
      await Promise.all(paths.map(async path => {
        const response = await fetch(path, { cache: 'reload', credentials: 'omit', redirect: 'error' });
        if (!response.ok || response.headers.get(versionHeader) !== version) {
          throw new Error(`Could not precache ${path} for ${version}`);
        }
        await cache.put(path, response);
      }));
      // Replace the offline shell without forcing open chats to navigate or lose a draft.
      await self.skipWaiting();
    })());
  });

  self.addEventListener('activate', event => {
    event.waitUntil((async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
      await self.clients.claim();
    })());
  });

  async function networkFirst(request, path) {
    try {
      return await fetch(request);
    } catch (error) {
      const saved = await caches.match(path, { cacheName });
      if (saved) return saved;
      throw error;
    }
  }

  self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET' || request.headers.has('Authorization') || request.headers.has('Range')) return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin || !assets.has(url.pathname)) return;

    if (url.pathname === '/') {
      if (request.mode === 'navigate') event.respondWith(networkFirst(request, '/'));
    } else if (!url.search) {
      event.respondWith(url.pathname === script
        ? caches.match(script, { cacheName }).then(saved => saved || fetch(request))
        : networkFirst(request, url.pathname));
    }
  });
})();

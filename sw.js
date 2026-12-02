/* Jarvis Clip service worker — offline shell + Web Share Target handoff. */
const CACHE = 'jarvis-clip-v7';
const SHARE_CACHE = 'jarvis-clip-incoming';
const ASSETS = [
  './',
  './index.html',
  './app.css',
  './app.js',
  './analyze.js',
  './export.js',
  './captions.js',
  './caption-worker.js',
  './manifest.webmanifest',
  './sw.js',
  './vendor/mediabunny.min.mjs',
  './vendor/mediabunny-aac-encoder.min.mjs',
  './fonts/BarlowCondensed-Regular.woff2',
  './fonts/BarlowCondensed-Bold.woff2',
  './fonts/SourceSansPro-Regular.woff2',
  './fonts/SourceSansPro-Semibold.woff2',
  './fonts/SourceSansPro-Bold.woff2',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-192-maskable.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
  './icons/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k !== CACHE && k !== SHARE_CACHE)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (event.request.method === 'POST' && isSharePath(url)) {
    event.respondWith(handleShareTarget(event.request));
    return;
  }

  if (event.request.method !== 'GET') return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(event.request, { ignoreSearch: true });
    const network = fetch(event.request)
      .then((res) => {
        if (res && res.ok && event.request.url.startsWith(self.registration.scope)) {
          cache.put(event.request, res.clone());
        }
        return res;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(network);
      return cached;
    }
    const res = await network;
    if (res) return res;
    if (event.request.mode === 'navigate') {
      return (await cache.match('./index.html')) || (await cache.match('./'));
    }
    throw new Error('Jarvis Clip is offline and this file is not cached.');
  })());
});

function isSharePath(url) {
  const path = url.pathname.replace(/\/+$/, '');
  return path.endsWith('/share');
}

async function handleShareTarget(request) {
  const formData = await request.formData();
  const files = [...formData.getAll('videos'), ...formData.getAll('video')].filter(
    (f) => f && typeof f === 'object' && typeof f.size === 'number' && f.size > 0
  );
  const cache = await caches.open(SHARE_CACHE);
  const existing = await cache.keys();
  await Promise.all(existing.map((k) => cache.delete(k)));
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const name = f.name || `video-${i + 1}.mp4`;
    await cache.put(
      `./incoming/${i}`,
      new Response(f, {
        headers: {
          'Content-Type': f.type || 'video/mp4',
          'X-Filename': encodeURIComponent(name),
          'X-Last-Modified': String(f.lastModified || Date.now()),
        },
      })
    );
  }
  const dest = new URL('./?shared=1', self.registration.scope);
  return Response.redirect(dest.href, 303);
}

self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'get-shared-files') return;
  const port = event.ports && event.ports[0];
  if (!port) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHARE_CACHE);
      const keys = await cache.keys();
      const files = [];
      for (const req of keys) {
        const res = await cache.match(req);
        if (!res) continue;
        const blob = await res.blob();
        const name = decodeURIComponent(res.headers.get('X-Filename') || 'video.mp4');
        const lastModified = Number(res.headers.get('X-Last-Modified') || Date.now());
        files.push(new File([blob], name, { type: blob.type || 'video/mp4', lastModified }));
        await cache.delete(req);
      }
      port.postMessage({ files });
    })()
  );
});

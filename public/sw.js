// Service worker: makes the app installable and keeps plants you opened before readable offline.
const VERSION = 'v2';
const SHELL = `shell-${VERSION}`;
const DATA = 'data-v1';
const PHOTOS = 'photos-v1';
const SHELL_FILES = ['/', '/app.js', '/util.js', '/plants.js', '/camera.js', '/photos.js', '/styles.css', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png'];
const MAX_PHOTOS = 300;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, DATA, PHOTOS]);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (url.pathname.startsWith('/api/')) return event.respondWith(networkFirst(req, DATA));
  if (url.pathname.startsWith('/photos/')) return event.respondWith(cacheFirst(req, PHOTOS));
  if (req.mode === 'navigate') return event.respondWith(navigation(req));
  event.respondWith(shellFile(req));
});

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req);
    return hit || new Response(JSON.stringify({ error: "You're offline and this hasn't been opened before" }), {
      status: 503, headers: { 'Content-Type': 'application/json' },
    });
  }
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(req, res.clone());
    trim(cache, MAX_PHOTOS);
  }
  return res;
}

// Network first, so the page, scripts and styles always come from the same version.
async function shellFile(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(new URL(req.url).pathname, res.clone());
    return res;
  } catch {
    return (await cache.match(req, { ignoreSearch: true })) || new Response('Offline', { status: 503 });
  }
}

async function navigation(req) {
  try {
    return await fetch(req);
  } catch {
    const cache = await caches.open(SHELL);
    return (await cache.match('/')) || new Response('Offline', { status: 503 });
  }
}

async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

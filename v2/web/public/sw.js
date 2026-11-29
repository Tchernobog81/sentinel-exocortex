// THE LOOM V2 — Service Worker (offline-first : CACHE FIRST + network fallback, mise à jour en fond)
// Nom de cache versionné — mis à jour automatiquement par scripts/bump-version.sh
const CACHE_NAME = 'the-loom-v3.1.1';
const PRECACHE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './loom_data.json', './telemetry.json', './rag.json'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE_NAME);
    await Promise.all(PRECACHE.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

const cleanUrl = (req) => {
  const u = new URL(req.url);
  u.search = '';
  return u.toString();
};

const VOLATILE = ['index.html', 'loom_data.json', 'telemetry.json', 'rag.json', 'scan_heartbeat.json', 'sw.js', 'manifest.webmanifest'];
const isVolatile = (url) => VOLATILE.some(v => url.split('?')[0].endsWith('/' + v) || url.endsWith(v));

// Network-First avec timeout court (2 s) sur les fichiers volatils : jamais de blocage au
// rechargement ; bascule immédiate sur le cache en mode Air-Gap / hors-ligne.
const networkFirst2s = async (req) => {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 2000);
  try {
    const res = await fetch(req, { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(to);
    if (res && res.ok) {
      const c = await caches.open(CACHE_NAME);
      c.put(cleanUrl(req), res.clone()).catch(() => {});
    }
    return res;
  } catch (err) {
    clearTimeout(to);
    return null;
  }
};

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.location.origin)) return;
  if (isVolatile(req.url)) {
    e.respondWith((async () => {
      const fresh = await networkFirst2s(req);
      if (fresh && fresh.ok) return fresh;
      const cached = await caches.match(req, { ignoreSearch: true });
      if (cached) return cached;
      if (req.mode === 'navigate') return (await caches.match('./index.html', { ignoreSearch: true })) || Response.error();
      return fresh || Response.error();
    })());
    return;
  }
  // le reste : cache-first + mise à jour en fond
  e.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: true });
    const bg = fetch(req).then(async (res) => {
      if (res && res.ok) {
        const c = await caches.open(CACHE_NAME);
        c.put(cleanUrl(req), res.clone()).catch(() => {});
      }
      return res;
    }).catch(() => null);
    if (cached) { bg.catch(() => {}); return cached; }
    const fresh = await bg;
    if (fresh && fresh.ok) return fresh;
    if (req.mode === 'navigate') return (await caches.match('./index.html', { ignoreSearch: true })) || Response.error();
    return fresh || Response.error();
  })());
});

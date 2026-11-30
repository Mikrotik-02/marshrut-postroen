// This service worker is required to expose an exported Godot project as a
// Progressive Web App. It provides an offline fallback page telling the user
// that they need an Internet connection to run the project if desired.
// Incrementing CACHE_VERSION will kick off the install event and force
// previously cached resources to be updated from the network.
/** @type {string} */
const CACHE_VERSION = '1796037606|21670131';
/** @type {string} */
const CACHE_PREFIX = 'Маршрут построен-sw-cache-';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;
/** @type {string} */
const OFFLINE_URL = 'index.offline.html';
/** @type {boolean} */
const ENSURE_CROSSORIGIN_ISOLATION_HEADERS = false;
// Files that will be cached on load.
/** @type {string[]} */
const CACHED_FILES = ["index.html","index.js","index.offline.html","index.icon.png","index.apple-touch-icon.png","index.audio.worklet.js","index.audio.position.worklet.js"];
// Files that we might not want the user to preload, and will only be cached on first load.
/** @type {string[]} */
const CACHEABLE_FILES = ["index.wasm","index.pck"];
const FULL_CACHE = CACHED_FILES.concat(CACHEABLE_FILES);

const APP_ICONS = ["index.manifest.json","index.144x144.png","index.180x180.png","index.512x512.png"];
const DOWNLOAD_BYTES = {"index.pck":24128564,"index.wasm":39514754};
// Godot supplies CACHE_PREFIX, CACHE_VERSION, OFFLINE_URL and the export's
// FULL_CACHE in the preceding header. Each installation owns its directory.
const directory = self.registration.scope;
const prefix = CACHE_PREFIX + encodeURIComponent(directory) + ':';
const release = prefix + CACHE_VERSION;
const entry = new URL(CACHED_FILES[0], directory).href;
const urls = new Set([...FULL_CACHE, ...APP_ICONS].map(file => new URL(file, directory).href));
const sizes = new Map(Object.entries(DOWNLOAD_BYTES).map(([name, bytes]) => [new URL(name, directory).href, bytes]));
const total = [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0);
const listeners = new Set();
let loaded = 0;
let lastUpdate = 0;

function report(bytes) {
  loaded += bytes;
  if (loaded < total && Date.now() - lastUpdate < 120) return;
  lastUpdate = Date.now();
  for (const port of listeners) port.postMessage({loaded, total});
}

async function cacheAsset(cache, url, signal) {
  const response = await fetch(new Request(url, {cache: 'reload', signal}));
  if (!response.ok) throw new Error('HTTP ' + response.status);
  if (!sizes.has(url) || !response.body || typeof TransformStream === 'undefined') {
    await cache.put(url, response);
    report(sizes.get(url) || 0);
    return;
  }
  const counted = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      report(chunk.byteLength);
      controller.enqueue(chunk);
    }
  }));
  // Fetch exposes decoded bytes; keep the cached response headers consistent.
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.set('content-length', String(sizes.get(url)));
  await cache.put(url, new Response(counted, {headers}));
}

self.addEventListener('install', event => {
  // This worker only activates once its own versioned cache is complete.
  const abort = new AbortController();
  event.waitUntil(caches.open(release).then(cache =>
    Promise.all([...urls].map(url => cacheAsset(cache, url, abort.signal)))
  ).catch(async error => {
    abort.abort();
    await caches.delete(release);
    throw error;
  }).finally(() => {
    for (const port of listeners) port.close();
    listeners.clear();
  }));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== release) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

function isEntrance(url) {
  const address = new URL(url);
  address.search = '';
  address.hash = '';
  return address.href === directory || address.href === entry;
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const navigation = req.mode === 'navigate' && isEntrance(req.url);
  if (!navigation && !urls.has(req.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(release);
    const saved = await cache.match(navigation ? entry : req.url);
    if (saved) return saved;
    try { return await fetch(req); }
    catch (error) {
      if (navigation) {
        const help = await cache.match(new URL(OFFLINE_URL, directory).href);
        if (help) return help;
      }
      throw error;
    }
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'download-progress' && event.ports[0]) {
    listeners.add(event.ports[0]);
    event.ports[0].postMessage({loaded, total});
    return;
  }
  if (event.data !== 'activate-on-open' || !event.ports[0] || !event.source || !isEntrance(event.source.url)) return;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    const safe = !clients.some(client => client.id !== event.source.id && isEntrance(client.url));
    if (safe) await self.skipWaiting();
    event.ports[0].postMessage(safe);
  })());
});

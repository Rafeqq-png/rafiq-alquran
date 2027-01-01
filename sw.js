/*
 * Service worker: caches ONLY the static app shell so the PWA opens fast
 * and installs on Android/iOS. It must NEVER cache API responses — student
 * data and ID tokens always go straight to the network and are never stored
 * on the device by this worker. (The app itself keeps a teacher-scoped
 * read cache in localStorage for instant render; see js/data-cache.js.)
 *
 * Update strategy (v28): navigations and unversioned same-origin assets are
 * NETWORK-FIRST with cache:'no-store', so a normal browser picks up a new
 * GitHub Pages deploy on the next open/refresh without clearing site data.
 * Shell assets are referenced from index.html/manifest with ?v=28; those
 * immutable versioned URLs may be cache-first because the next deploy bumps
 * the version in the (network-first) index, producing fresh URLs. The cache
 * is only an offline fallback. Install fetches bypass the HTTP cache
 * (cache:'reload') so a new worker never precaches stale shell files.
 */
const SHELL_VERSION = '28';
const CACHE_NAME = 'rafiq-alquran-shell-v28';
const INDEX_URL = './index.html?v=' + SHELL_VERSION;
const APP_SHELL = [
  INDEX_URL,
  './css/styles.css?v=' + SHELL_VERSION,
  './js/config.js?v=' + SHELL_VERSION,
  './js/quran-data.js?v=' + SHELL_VERSION,
  './js/i18n.js?v=' + SHELL_VERSION,
  './js/invitation-logic.js?v=' + SHELL_VERSION,
  './js/progress-logic.js?v=' + SHELL_VERSION,
  './js/data-cache.js?v=' + SHELL_VERSION,
  './js/app.js?v=' + SHELL_VERSION,
  './manifest.webmanifest?v=' + SHELL_VERSION,
  './icons/icon.svg?v=' + SHELL_VERSION,
  './icons/icon-192.png?v=' + SHELL_VERSION,
  './icons/icon-512.png?v=' + SHELL_VERSION,
  './icons/icon-maskable-512.png?v=' + SHELL_VERSION,
  './icons/apple-touch-icon.png?v=' + SHELL_VERSION
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(APP_SHELL.map((url) =>
        // cache:'reload' bypasses the browser HTTP cache: precaching must
        // never store the previous deploy's files under the new cache name.
        fetch(new Request(url, { cache: 'reload' })).then((response) => {
          if (!response.ok) throw new Error('shell fetch failed: ' + url);
          return cache.put(url, response);
        })
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function putInCache(key, response) {
  const copy = response.clone();
  return caches.open(CACHE_NAME).then((cache) => cache.put(key, copy));
}

// Network-first: fresh deploy wins immediately; cache is offline fallback.
function networkFirst(request, cacheKey, fallbackKey) {
  return fetch(request, { cache: 'no-store' }).then((response) => {
    if (response.ok && cacheKey) {
      // Store under the canonical key only — never under a navigation URL,
      // which may carry an invitation token in its query string.
      putInCache(cacheKey, response).catch(() => {});
    }
    return response;
  }).catch(() =>
    caches.match(fallbackKey || cacheKey || request, { ignoreSearch: true })
      .then((cached) => {
        if (cached) return cached;
        if (request.mode === 'navigate') {
          return caches.match(INDEX_URL).then((index) => {
            if (index) return index;
            throw new Error('offline');
          });
        }
        throw new Error('offline');
      })
  );
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // API calls (Apps Script) and Google Identity: network only, never cached.
  if (request.method !== 'GET' ||
      url.hostname.endsWith('script.google.com') ||
      url.hostname.endsWith('script.googleusercontent.com') ||
      url.hostname === 'accounts.google.com') {
    return; // default network behaviour
  }
  if (url.origin !== self.location.origin) return;

  // The worker script itself must always come from the network so update
  // checks see a new deploy right away.
  if (url.pathname.endsWith('/sw.js')) return;

  // Navigation / index: network-first. This is the fix for "normal browser
  // keeps opening the old version until I clear cache": the old
  // stale-while-revalidate handler returned the cached index immediately
  // and only refreshed it in the background for a later open.
  if (request.mode === 'navigate' ||
      url.pathname.endsWith('/') ||
      url.pathname.endsWith('/index.html')) {
    event.respondWith(networkFirst(request, INDEX_URL, INDEX_URL));
    return;
  }

  // Versioned shell assets (?v=<current>) are immutable for this deploy and
  // were precached with cache:'reload', so cache-first is safe and fast.
  // A future deploy's index references a new ?v=, which misses this branch
  // (different version) and goes network-first below.
  if (url.searchParams.get('v') === SHELL_VERSION) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request, { cache: 'reload' }).then((response) => {
          if (response.ok) putInCache(request, response).catch(() => {});
          return response;
        });
      })
    );
    return;
  }

  // Everything else same-origin (unversioned icons, future-version assets):
  // network-first so nothing stale is ever served while online.
  event.respondWith(networkFirst(request, request, request));
});

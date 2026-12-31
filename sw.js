/*
 * Service worker: caches ONLY the static app shell so the PWA opens fast
 * and installs on Android/iOS. It must NEVER cache API responses — student
 * data and ID tokens always go straight to the network and are never stored
 * on the device by this worker. (The app itself keeps a teacher-scoped
 * read cache in localStorage for instant render; see js/data-cache.js.)
 */
const CACHE_NAME = 'rafiq-alquran-shell-v15';
const APP_SHELL = [
  './',
  './index.html',
  './css/styles.css',
  './js/config.js',
  './js/quran-data.js',
  './js/i18n.js',
  './js/invitation-logic.js',
  './js/progress-logic.js',
  './js/data-cache.js',
  './js/app.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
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

  // App shell: stale-while-revalidate so a new GitHub Pages deploy (e.g. a
  // filled-in js/config.js) is picked up on the next load instead of being
  // pinned forever by cache-first, while offline opens still work from
  // cache (offline notice shown; no student data offline by design).
  // Only same-origin GETs reach here; API/GIS traffic returned above.
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      const network = fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(() => {
        if (cached) return cached;
        if (request.mode === 'navigate') return caches.match('./index.html');
        throw new Error('offline');
      });
      return cached || network;
    })
  );
});

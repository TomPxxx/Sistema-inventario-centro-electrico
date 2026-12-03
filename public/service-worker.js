const CACHE_NAME = 'inventario-ce-v34';
const API_CACHE_NAME = 'inventario-api-v4';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/manifest.json',
  '/css/style.css',
  '/css/material-symbols.css',
  '/fonts/material-symbols-outlined.woff2',
  '/js/tailwindcss.js',
  '/js/html5-qrcode.min.js',
  '/js/passwordPolicy.js',
  '/js/i18n.js',
  '/js/app.js',
  '/images/logo-background.png'
];

// --- Eventos del Service Worker ---

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(ASSETS_TO_CACHE.map((url) => cache.add(url)))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME && cacheName !== API_CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = event.request.url;
  const isApi = url.includes('/api/');
  const method = event.request.method;

  if (isApi) {
    // NUNCA interceptar ni fingir éxito en operaciones de escritura (POST/PUT/DELETE/PATCH).
    // Siempre deben ir directo al servidor y reportar error real si falla la red.
    if (method !== 'GET') {
      return;
    }

    // Rutas de autenticación, usuarios y auditoría nunca se cachean para evitar datos fantasma
    if (url.includes('/api/auth/') || url.includes('/api/dashboard/') || url.includes('/api/solicitudes')) {
      return;
    }

    // Resto de GET /api (catálogo solo-lectura): siempre ir primero a red sin caché HTTP; fallback solo si sin internet
    event.respondWith(
      fetch(event.request, { cache: 'no-store' })
        .then((response) => {
          if (response && response.status === 200) {
            const resClone = response.clone();
            caches.open(API_CACHE_NAME).then(cache => cache.put(event.request, resClone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Activos estáticos locales: Network-First con fallback a caché para modo offline.
  if (method !== 'GET') return;
  if (!url.startsWith(self.location.origin)) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const resClone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, resClone));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request, { ignoreSearch: true });
        return cached || new Response('', { status: 503, statusText: 'Offline' });
      })
  );
});

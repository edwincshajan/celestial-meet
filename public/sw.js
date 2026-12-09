const CACHE_NAME = 'celestial-meet-static-v26';
const PRECACHE_ASSETS = [
  '/styles.css',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isStaticAsset(pathname) {
  return (
    pathname === '/styles.css' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/favicon.svg' ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/js/')
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/')) return;

  // Never cache HTML navigations containing SSR session/CSRF state; show clean offline fallback if network fails
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() =>
        new Response(
          `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#0B0B0F"><title>Celestial Meet — Offline</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#0B0B0F;color:#fff;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;padding:24px;text-align:center}.card{max-width:380px;background:#14151C;border:1px solid #262A36;border-radius:18px;padding:28px}.btn{margin-top:16px;padding:10px 18px;border:none;border-radius:10px;background:#155EEF;color:#fff;font-weight:700;cursor:pointer}</style></head><body><div class="card"><img src="/icons/icon-192.png" width="64" height="64" style="border-radius:14px;margin-bottom:12px" alt=""><h1 style="margin:0 0 8px;font-size:20px">You are offline</h1><p style="margin:0;color:#AEB6C4;font-size:14px;line-height:1.5">Celestial Meet could not reach the server. Check your internet connection and retry.</p><form method="GET" style="margin:0"><button class="btn" type="submit">Retry Connection</button></form></div></body></html>`,
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        )
      )
    );
    return;
  }

  if (isStaticAsset(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const fresh = await fetch(new Request(request, { cache: 'reload' }));
          if (fresh && fresh.ok) {
            cache.put(request, fresh.clone());
          }
          return fresh;
        } catch {
          const cached = await cache.match(request);
          return cached || Response.error();
        }
      })
    );
  }
});

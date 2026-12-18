'use strict';
/* VORTEX standalone service worker: keeps the app working offline and answers
   the player's data routes from the phone's own storage (no PC needed). */
importScripts('db.js');
const VERSION = "aa45f7c0fb11";
const SHELL = ["./","index.html","phone.css","phone.js","scenes.js","timed.js","music-motion.js","db.js","tags.js","pcsync.js","jsqr.js","local.js","icon.ico","icon.png","manifest.webmanifest"];
const CACHE = 'vortex-shell-' + VERSION;
const DATA = /^(library|collections|action|pair|(audio|art|lyrics|download|tags|cover)\/[\w-]+)$/;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('vortex-shell-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const route = decodeURIComponent(url.pathname.slice(scope.pathname.length));
  if (DATA.test(route)) {
    e.respondWith(VortexDB.handle(route, e.request)
      .then(r => r || new Response(null, { status: 404 }))
      .catch(() => new Response(null, { status: 503 })));
    return;
  }
  if (e.request.method !== 'GET') return;
  // App shell: network first (so a new version shows up on the next open), falling back
  // to the saved copy when offline or the connection is too slow.
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = route === '' ? 'index.html' : route;
    const fresh = fetch(e.request, { cache: 'no-cache' })
      .then(r => { if (r.ok && SHELL.includes(key)) cache.put(key, r.clone()); return r; }).catch(() => null);
    const slow = new Promise(ok => setTimeout(() => ok(null), 3000));
    const net = await Promise.race([fresh, slow]);
    if (net && net.ok) return net;
    return (await cache.match(key, { ignoreSearch: true })) || (await fresh) || new Response('Offline', { status: 503 });
  })());
});

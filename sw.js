// Guarda la app y su librería para que abra sin internet.
// (Los modelos de IA los guarda la propia librería en la caché del navegador.)
const CACHE = 'vozflow-v3';
const CORE = ['./', './index.html', './manifest.json', './icon.svg', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // La app: primero internet (para recibir mejoras); si no hay, la copia guardada.
  if (url.origin === location.origin) {
    e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return r; })
      .catch(() => caches.match(e.request).then(r => r || caches.match('./index.html'))));
    return;
  }
  // Librerías (transformers.js, lector de PDF/EPUB/Word, MP3): primero la copia guardada.
  // (el diccionario de pronunciación de Piper ya lo guarda la app; no se duplica aquí)
  if ((url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'cdnjs.cloudflare.com') && !url.pathname.includes('piper-wasm')) {
    e.respondWith(caches.match(e.request.url).then(r => r || fetch(e.request).then(res => { const cp = res.clone(); caches.open(CACHE).then(c => c.put(e.request.url, cp)); return res; })));
  }
});

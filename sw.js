// Guarda la app y sus librerías para que abra sin internet, y añade las cabeceras
// de aislamiento (COOP/COEP) que GitHub Pages no envía: sin ellas la IA solo puede
// usar 1 núcleo del procesador.
// (Los modelos de IA y las voces los guarda la propia app en la caché del navegador.)
const CACHE = 'vozflow-v14';
const CORE = ['./', './index.html', './ai-worker.js', './manifest.json', './icon.svg', './icon-192.png', './icon-512.png'];

function isolate(r) {
  if (!r || r.status === 0 || r.type === 'opaque' || r.type === 'opaqueredirect') return r;
  const h = new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'credentialless');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && /^vozflow-v\d+$/.test(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Audio o texto compartido desde otra app (WhatsApp, Telegram, Grabadora…) con la app instalada
async function receiveShare(req) {
  try {
    const f = await req.formData(), c = await caches.open('vozflow-compartido');
    for (const k of await c.keys()) await c.delete(k);
    const file = f.getAll('audio').find(x => x && x.size);
    if (file) await c.put('./compartido/audio', new Response(file, { headers: { 'Content-Type': file.type || 'audio/ogg', 'X-Name': encodeURIComponent(file.name || 'audio') } }));
    const text = [f.get('title'), f.get('text'), f.get('url')].filter(Boolean).join('\n').trim();
    if (!file && text) await c.put('./compartido/texto', new Response(text));
  } catch (e) {}
  return Response.redirect(new URL('./?compartido=1', self.registration.scope).href, 303);
}
self.addEventListener('fetch', e => {
  if (e.request.method === 'POST' && new URL(e.request.url).pathname.endsWith('/compartir')) { e.respondWith(receiveShare(e.request)); return; }
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // La app: primero internet (para recibir mejoras); si no hay, la copia guardada.
  // Las voces las guarda la propia app en su caché: aquí no se duplican
  if (url.origin === location.origin && url.pathname.includes('/voces/')) return;
  if (url.origin === location.origin) {
    e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return isolate(r); })
      .catch(() => caches.match(e.request).then(r => isolate(r || caches.match('./index.html')))));
    return;
  }
  // Librerías: primero la copia guardada.
  // (el diccionario de pronunciación de Piper ya lo guarda la app; no se duplica aquí)
  if ((url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'cdnjs.cloudflare.com') && !url.pathname.includes('piper-wasm') && e.request.mode === 'cors') {
    e.respondWith(caches.match(e.request.url).then(r => r || fetch(e.request).then(res => { if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(e.request.url, cp)); } return res; })));
  }
});

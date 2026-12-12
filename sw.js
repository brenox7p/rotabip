// RotaBip — funciona sem internet depois da primeira abertura
const V = 'rotabip-1.0.0';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'js/app.js', 'js/util.js', 'js/parser.js', 'js/geo.js', 'js/scanner.js',
  'js/solver.js', 'js/solver-worker.js', 'js/map.js', 'icons/icon.svg', 'icons/icon-192.png', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('rotabip-') && k !== V).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin !== location.origin) return; // mapas e APIs: direto na rede
  if (u.pathname.includes('/vendor/')) {
    // bibliotecas grandes (leitor de texto, códigos): guarda na primeira vez
    e.respondWith(caches.open(V).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
    return;
  }
  // app: tenta a rede (pega atualizações); com internet ruim ou sem internet, abre na hora com a cópia guardada
  e.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
    const net = fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(V).then(c => c.put(req, copy)); }
      return res;
    });
    e.waitUntil(net.catch(() => {}));
    if (!cached) return net.catch(() => caches.match('index.html'));
    const slow = new Promise(r => setTimeout(() => r(null), 2500));
    try { return (await Promise.race([net, slow])) || cached; } catch { return cached; }
  })());
});

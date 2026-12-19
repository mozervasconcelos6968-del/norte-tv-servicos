// Service worker do Norte Play web: guarda só a casca do aplicativo
// (página, estilos, scripts e ícones) para abrir rápido e instalável.
// Login, listas e vídeo sempre vêm da rede, nada fica guardado aqui.
var CACHE = 'norte-play-web-v7';
var SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/style.css?v=7',
  'css/mobile.css?v=7',
  'js/config.js?v=7',
  'js/xtream.js?v=7',
  'js/supabase.js?v=7',
  'js/hls.min.js?v=7',
  'js/app.js?v=7',
  'js/pwa.js?v=7',
  'icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-180.png'
];

self.addEventListener('install', function (ev) {
  ev.waitUntil(
    caches.open(CACHE).then(function (c) { return c.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (ev) {
  ev.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (ev) {
  var url = new URL(ev.request.url);
  // Só a casca do próprio site usa cache; o resto vai direto na rede.
  if (ev.request.method !== 'GET' || url.origin !== self.location.origin) return;
  ev.respondWith(
    fetch(ev.request, { cache: 'no-store' }).then(function (res) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(ev.request, copy); });
      return res;
    }).catch(function () {
      return caches.match(ev.request, { ignoreSearch: true });
    })
  );
});

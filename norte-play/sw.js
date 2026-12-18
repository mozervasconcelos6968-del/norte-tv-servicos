// Service worker do Norte Play web: guarda só a casca do aplicativo
// (página, estilos, scripts e ícones) para abrir rápido e instalável.
// Login, listas e vídeo sempre vêm da rede, nada fica guardado aqui.
var CACHE = 'norte-play-web-v1';
var SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/style.css',
  'css/mobile.css',
  'js/config.js',
  'js/xtream.js',
  'js/supabase.js',
  'js/hls.min.js',
  'js/app.js',
  'js/pwa.js',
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
    fetch(ev.request).then(function (res) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(ev.request, copy); });
      return res;
    }).catch(function () {
      return caches.match(ev.request, { ignoreSearch: true });
    })
  );
});

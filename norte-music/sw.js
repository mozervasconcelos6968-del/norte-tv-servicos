// Norte Music IA (web) — service worker sem prender versão velha.
// Não guarda a página em cache: sempre busca a versão nova na rede.
self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const chaves = await caches.keys();
    await Promise.all(chaves.map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  e.respondWith(fetch(e.request));
});

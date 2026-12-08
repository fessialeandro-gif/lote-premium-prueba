// Service worker mínimo: permite instalar el programa como app.
// Siempre busca la versión nueva en internet; si no hay conexión, abre la última copia guardada.
const CACHE = "lote-app-v1";
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", "/manifest.webmanifest", "/icon.svg", "/icon-192.png", "/icon-512.png"])).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).pathname.startsWith("/api/")) return; // los datos siempre van directo al servidor
  if (r.mode === "navigate") {
    e.respondWith(
      fetch(r)
        .then((res) => { const cp = res.clone(); caches.open(CACHE).then((c) => c.put("/", cp)); return res; })
        .catch(() => caches.match("/"))
    );
  }
});

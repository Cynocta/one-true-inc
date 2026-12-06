/*
 * Service worker del panel (alcance /admin/). Existe para que el panel se pueda instalar como app
 * y para mostrar una pantalla de "sin conexión" si no hay internet al abrirlo.
 *
 * NO guarda páginas, datos ni respuestas de /api: el panel muestra pedidos y datos de compradores,
 * así que todo se pide siempre al servidor. Solo se guarda la pantalla offline y los íconos.
 */
const CACHE = "ot-panel-shell-v1";
const OFFLINE = "/admin/offline.html";
const SHELL = [OFFLINE, "/admin/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const r = e.request;
  // Solo las navegaciones (abrir el panel). Todo lo demás, incluida /api, va directo a la red.
  if (r.mode !== "navigate") return;
  e.respondWith(fetch(r).catch(() => caches.match(OFFLINE)));
});

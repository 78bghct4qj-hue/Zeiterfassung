'use strict';
/* Hält die App-Oberfläche für den Betrieb ohne Netz vor. Daten (/api) werden nie zwischengespeichert –
 * die App merkt sich nur die eigene Anzeige und Stempel, bis wieder Netz da ist. */
const CACHE = 'ze-shell-1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));

/** Antwort speichern; ältere Versionen derselben Datei (anderes ?v=) entfernen. */
async function keep(req, res) {
  const c = await caches.open(CACHE);
  const url = new URL(req.url);
  for (const k of await c.keys()) { const u = new URL(k.url); if (u.pathname === url.pathname && u.search !== url.search) await c.delete(k); }
  await c.put(url.pathname === '/' ? '/' : req, res);
}

self.addEventListener('fetch', (e) => {
  const req = e.request; const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/brand/')) return;
  if (req.mode === 'navigate') {
    // Seite immer zuerst frisch laden, ohne Netz die zuletzt geladene
    e.respondWith(fetch(req).then((res) => { if (res.ok) keep(new Request('/'), res.clone()); return res; })
      .catch(() => caches.match('/').then((r) => r || Response.error())));
    return;
  }
  if (url.pathname.startsWith('/static/') || url.pathname === '/manifest.webmanifest') {
    // Dateien tragen eine Versionskennung im Namen: einmal geladen, bleiben sie gültig
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) keep(req, res.clone()); return res; })));
  }
});

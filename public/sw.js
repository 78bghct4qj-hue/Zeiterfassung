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

/* Benachrichtigungen: Text kommt verschlüsselt vom Server, Antippen öffnet die passende Seite. */
self.addEventListener('push', (e) => {
  let m = {}; try { m = e.data ? e.data.json() : {}; } catch (err) { m = {}; }
  e.waitUntil(self.registration.showNotification(m.title || 'Zeiterfassung', { body: m.body || '', tag: m.tag, icon: '/static/icon-192.png', badge: '/static/icon-192.png', data: { url: m.url || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if (new URL(c.url).origin === self.location.origin) return c.navigate(url).then((w) => (w || c).focus());
    return self.clients.openWindow(url);
  }));
});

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

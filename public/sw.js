'use strict';
/* Nur zum Installieren der App nötig. Es wird nichts zwischengespeichert, alles kommt immer frisch vom Server. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

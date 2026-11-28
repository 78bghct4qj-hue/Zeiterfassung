'use strict';
/* Passwort eines Logins zurücksetzen (falls das Betreiberpasswort vergessen wurde).
 * Aufruf:  node reset-password.js <benutzername> <neues-passwort>      (mind. 10 Zeichen)
 * Im Docker-Container:  docker compose exec zeiterfassung node reset-password.js lorenz 'NeuesPasswort123' */
const { db } = require('./lib/db');
const A = require('./lib/auth');
const [login, pw] = process.argv.slice(2);
if (!login || !pw || pw.length < 10) { console.error('Aufruf: node reset-password.js <benutzername> <neues-passwort (mind. 10 Zeichen)>'); process.exit(1); }
const p = db.prepare('SELECT id FROM persons WHERE login=?').get(login);
if (!p) { console.error('Benutzer nicht gefunden.'); process.exit(1); }
db.prepare('UPDATE persons SET pw_hash=?, pw_version=pw_version+1, active=1 WHERE id=?').run(A.hashPassword(pw), p.id);
console.log('Passwort gesetzt. Bestehende Anmeldungen dieses Benutzers sind damit abgemeldet.');

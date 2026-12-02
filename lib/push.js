'use strict';
/* Web-Push ohne Zusatzpakete: VAPID-Anmeldung (RFC 8292, ES256) und verschlüsselte Nachricht (RFC 8291, aes128gcm). */
const crypto = require('node:crypto');
const { db, getSetting, setSetting } = require('./db');
const U = require('./util');

db.exec(`
CREATE TABLE IF NOT EXISTS push_subs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  created TEXT NOT NULL, last_ok TEXT, fails INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_push_person ON push_subs(person_id);
`);

const b64u = (buf) => Buffer.from(buf).toString('base64url');

/* ---------- Schlüssel des Servers (einmal erzeugt, privat verschlüsselt gespeichert) ---------- */
let keys = null;
function vapid() {
  if (keys) return keys;
  let priv = getSetting('vapid_private');
  if (!priv) {
    const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    setSetting('vapid_private', U.seal(kp.privateKey.export({ format: 'pem', type: 'pkcs8' })));
    priv = getSetting('vapid_private');
  }
  const key = crypto.createPrivateKey(U.unseal(priv));
  const jwk = crypto.createPublicKey(key).export({ format: 'jwk' });
  keys = { key, pub: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])) };
  return keys;
}
const publicKey = () => vapid().pub;

function jwt(aud) {
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const contact = (db.prepare('SELECT from_addr FROM mail_accounts ORDER BY id LIMIT 1').get() || {}).from_addr || 'zeiterfassung@example.com';
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:' + contact }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: vapid().key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${b64u(sig)}`;
}

/** Nachricht für ein Abo verschlüsseln (ein Datensatz, aes128gcm). */
function encrypt(sub, payload) {
  const ua = Buffer.from(sub.p256dh, 'base64url'); const auth = Buffer.from(sub.auth, 'base64url');
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const as = ecdh.getPublicKey(); const shared = ecdh.computeSecret(ua);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([as.length]), as, ct]);
}

/* Nur bekannte Push-Dienste anschreiben (sonst könnte ein Abo den Server beliebige Adressen aufrufen lassen). */
const HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
function validEndpoint(s) {
  try { const u = new URL(s); return u.protocol === 'https:' && !u.port && HOSTS.some((r) => r.test(u.hostname)) && s.length < 1000; } catch (e) { return false; }
}

function subscribe(personId, sub) {
  if (!sub || !validEndpoint(sub.endpoint) || !sub.keys || !/^[A-Za-z0-9_-]{80,100}$/.test(sub.keys.p256dh || '') || !/^[A-Za-z0-9_-]{16,30}$/.test(sub.keys.auth || '')) return false;
  db.prepare(`INSERT INTO push_subs(person_id,endpoint,p256dh,auth,created) VALUES(?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET person_id=excluded.person_id, p256dh=excluded.p256dh, auth=excluded.auth, fails=0`)
    .run(personId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, new Date().toISOString());
  return true;
}
function unsubscribe(personId, endpoint) {
  if (endpoint) db.prepare('DELETE FROM push_subs WHERE person_id=? AND endpoint=?').run(personId, endpoint);
  else db.prepare('DELETE FROM push_subs WHERE person_id=?').run(personId);
}
const count = (personId) => db.prepare('SELECT COUNT(*) n FROM push_subs WHERE person_id=?').get(personId).n;

let sender = (url, opts) => fetch(url, opts); // in Tests austauschbar
/** An alle Geräte einer Person senden. msg: { title, body, url, tag } */
async function send(personId, msg) {
  let ok = 0;
  for (const s of db.prepare('SELECT * FROM push_subs WHERE person_id=?').all(personId)) {
    try {
      const u = new URL(s.endpoint);
      const res = await sender(s.endpoint, { method: 'POST', signal: AbortSignal.timeout(10000), headers: {
        TTL: '86400', Urgency: 'normal', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        Authorization: `vapid t=${jwt(u.origin)}, k=${publicKey()}`,
      }, body: encrypt(s, JSON.stringify(msg)) });
      if (res.status === 404 || res.status === 410) { db.prepare('DELETE FROM push_subs WHERE id=?').run(s.id); continue; }
      if (res.status >= 200 && res.status < 300) { ok++; db.prepare('UPDATE push_subs SET last_ok=?, fails=0 WHERE id=?').run(new Date().toISOString(), s.id); }
      else db.prepare('UPDATE push_subs SET fails=fails+1 WHERE id=?').run(s.id);
    } catch (e) { db.prepare('UPDATE push_subs SET fails=fails+1 WHERE id=?').run(s.id); }
  }
  db.prepare('DELETE FROM push_subs WHERE fails>=20').run();
  return ok;
}

module.exports = { publicKey, subscribe, unsubscribe, count, send, encrypt, validEndpoint, jwt, _setSender: (f) => { sender = f; } };

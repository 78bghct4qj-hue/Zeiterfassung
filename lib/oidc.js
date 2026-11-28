'use strict';
/* Anmeldung über Pocket ID (OpenID Connect, Authorization Code + PKCE). Ohne externe Bibliotheken.
 * Zuordnung: 1. feste Verknüpfung über die Pocket-ID-Kennung (sub)
 *            2. beim ersten Login über den Namen (genau eine noch nicht verknüpfte Person mit gleichem Namen)
 *            Betreiberkonten werden nie über den Namen verknüpft, nur bewusst über "Mein Pocket-ID-Konto verknüpfen".
 *            Kein Treffer oder mehrere Treffer: Anmeldung landet in einer Liste, der Betreiber ordnet zu. */
const crypto = require('node:crypto');
const { db, tx, audit, getSetting, setSetting } = require('./db');
const U = require('./util');
const { HttpError, bad } = require('./time');

/* ---------- Einstellungen ---------- */
function config() {
  return {
    enabled: getSetting('oidc_enabled', '0') === '1',
    issuer: getSetting('oidc_issuer', ''),
    clientId: getSetting('oidc_client_id', ''),
    hasSecret: !!getSetting('oidc_secret_enc', ''),
    publicUrl: getSetting('public_url', ''),
    label: getSetting('oidc_label', 'Pocket ID'),
    links: getSetting('links_enabled', '1') === '1',
    password: getSetting('password_login', 'all'), // 'all' | 'super'
    passwordScope: getSetting('password_scope', 'all'), // 'all' | 'local' (Passwort nur im Heimnetz)
  };
}
const ready = () => { const c = config(); return c.enabled && !!c.issuer && !!c.clientId && !!c.publicUrl; };
const callbackUrl = () => config().publicUrl.replace(/\/+$/, '') + '/api/oidc/callback';

function normUrl(u, what) {
  u = String(u || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(u)) throw bad(`Bitte ${what} mit https:// angeben.`);
  return u;
}

function saveConfig(b) {
  const next = config();
  if (b.issuer !== undefined) next.issuer = b.issuer ? normUrl(b.issuer, 'die Pocket-ID-Adresse') : '';
  if (b.publicUrl !== undefined) next.publicUrl = b.publicUrl ? normUrl(b.publicUrl, 'die Adresse der Zeiterfassung') : '';
  if (b.clientId !== undefined) next.clientId = U.cleanText(b.clientId, 200);
  if (b.label !== undefined) next.label = U.cleanText(b.label, 40) || 'Pocket ID';
  if (typeof b.enabled === 'boolean') next.enabled = b.enabled;
  if (typeof b.links === 'boolean') next.links = b.links;
  if (b.password !== undefined) { if (!['all', 'super'].includes(b.password)) throw bad('Ungültige Einstellung.'); next.password = b.password; }
  if (b.passwordScope !== undefined) { if (!['all', 'local'].includes(b.passwordScope)) throw bad('Ungültige Einstellung.'); next.passwordScope = b.passwordScope; }
  if (next.enabled && (!next.issuer || !next.clientId || !next.publicUrl)) throw bad('Zum Einschalten bitte Pocket-ID-Adresse, Client-ID und Adresse der Zeiterfassung angeben.');
  if (!next.enabled && (!next.links || next.password !== 'all')) throw bad('Links abschalten oder die Passwort-Anmeldung einschränken geht nur, wenn die Pocket-ID-Anmeldung eingeschaltet ist.');
  setSetting('oidc_issuer', next.issuer); setSetting('public_url', next.publicUrl); setSetting('oidc_client_id', next.clientId);
  setSetting('oidc_label', next.label); setSetting('oidc_enabled', next.enabled ? '1' : '0');
  setSetting('links_enabled', next.links ? '1' : '0'); setSetting('password_login', next.password); setSetting('password_scope', next.passwordScope);
  if (typeof b.secret === 'string' && b.secret.trim()) setSetting('oidc_secret_enc', U.seal(b.secret.trim()));
  if (b.secret === null) setSetting('oidc_secret_enc', '');
  disco = null; jwks = null;
}

/* ---------- Pocket ID abfragen ---------- */
let disco = null; let jwks = null;
async function getJson(url, opts) {
  let res;
  try { res = await fetch(url, { ...opts, signal: AbortSignal.timeout(10000), redirect: 'error' }); } catch (e) { throw new HttpError(502, 'Pocket ID ist nicht erreichbar: ' + (e.cause ? e.cause.message : e.message)); }
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { /* unten */ }
  if (!res.ok) throw new HttpError(502, `Pocket ID antwortet mit ${res.status}${data && (data.error_description || data.error) ? ': ' + (data.error_description || data.error) : ''}`);
  if (!data) throw new HttpError(502, 'Pocket ID hat keine gültige Antwort geliefert.');
  return data;
}
async function discovery(force) {
  const c = config();
  if (!force && disco && disco.issuerKey === c.issuer && Date.now() - disco.at < 3600000) return disco.d;
  const d = await getJson(c.issuer + '/.well-known/openid-configuration');
  if (String(d.issuer).replace(/\/+$/, '') !== c.issuer) throw new HttpError(502, `Die Pocket-ID-Adresse passt nicht zum Aussteller (${d.issuer}).`);
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) if (!d[k]) throw new HttpError(502, 'Pocket ID meldet keine ' + k + '.');
  disco = { d, at: Date.now(), issuerKey: c.issuer };
  return d;
}
async function keyFor(kid, d) {
  if (!jwks || (kid && !jwks.keys.some((k) => k.kid === kid)) || Date.now() - jwks.at > 3600000) jwks = { keys: (await getJson(d.jwks_uri)).keys || [], at: Date.now() };
  const jwk = jwks.keys.find((k) => !kid || k.kid === kid);
  if (!jwk) throw new HttpError(502, 'Signaturschlüssel von Pocket ID nicht gefunden.');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}
const b64 = (s) => Buffer.from(s, 'base64url');
async function verifyIdToken(idToken, nonce, d) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new HttpError(502, 'Ungültige Antwort von Pocket ID (kein ID-Token).');
  const header = JSON.parse(b64(parts[0]).toString('utf8'));
  const claims = JSON.parse(b64(parts[1]).toString('utf8'));
  const key = await keyFor(header.kid, d);
  const data = Buffer.from(parts[0] + '.' + parts[1]); const sig = b64(parts[2]);
  const alg = { RS256: ['sha256'], RS384: ['sha384'], RS512: ['sha512'], ES256: ['sha256', 'ieee-p1363'], ES384: ['sha384', 'ieee-p1363'], EdDSA: [null] }[header.alg];
  if (!alg) throw new HttpError(502, 'Nicht unterstütztes Signaturverfahren: ' + header.alg);
  const ok = crypto.verify(alg[0], data, alg[1] ? { key, dsaEncoding: alg[1] } : key, sig);
  if (!ok) throw new HttpError(502, 'Die Signatur der Anmeldung ist ungültig.');
  const now = Date.now() / 1000; const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (String(claims.iss).replace(/\/+$/, '') !== config().issuer) throw new HttpError(502, 'Die Anmeldung stammt von einem falschen Aussteller.');
  if (!aud.includes(config().clientId)) throw new HttpError(502, 'Die Anmeldung ist für eine andere Anwendung bestimmt.');
  if (!(claims.exp > now - 60)) throw new HttpError(401, 'Die Anmeldung ist abgelaufen. Bitte erneut versuchen.');
  if (claims.nonce !== nonce) throw new HttpError(401, 'Die Anmeldung passt nicht zu dieser Sitzung. Bitte erneut versuchen.');
  if (!claims.sub) throw new HttpError(502, 'Pocket ID hat keine Benutzerkennung geliefert.');
  return claims;
}

/* ---------- Ablauf ---------- */
const COOKIE = 'ze_oidc';
const sign = (p) => crypto.createHmac('sha256', getSetting('session_secret')).update('oidc.' + p).digest('base64url');

/** Start: Weiterleitung zu Pocket ID. linkPersonId = bestehende Person verknüpft bewusst ihr Konto. */
async function start(req, linkPersonId, secure) {
  if (!ready()) throw new HttpError(404, 'Die Anmeldung über Pocket ID ist nicht eingerichtet.');
  const d = await discovery();
  const st = { s: crypto.randomBytes(16).toString('base64url'), v: crypto.randomBytes(32).toString('base64url'), n: crypto.randomBytes(16).toString('base64url'), e: Date.now() + 600000, l: linkPersonId || 0 };
  const payload = Buffer.from(JSON.stringify(st)).toString('base64url');
  const q = new URLSearchParams({
    response_type: 'code', client_id: config().clientId, redirect_uri: callbackUrl(), scope: 'openid profile email',
    state: st.s, nonce: st.n, code_challenge: crypto.createHash('sha256').update(st.v).digest('base64url'), code_challenge_method: 'S256',
  });
  // SameSite=Lax, damit das Cookie beim Rücksprung von Pocket ID mitkommt; nur für /api/oidc gültig.
  const cookie = `${COOKIE}=${payload}.${sign(payload)}; HttpOnly; SameSite=Lax; Path=/api/oidc; Max-Age=600${secure ? '; Secure' : ''}`;
  return { location: d.authorization_endpoint + (d.authorization_endpoint.includes('?') ? '&' : '?') + q, cookie };
}

function readState(req) {
  const m = (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE + '='));
  if (!m) throw new HttpError(400, 'Die Anmeldung ist abgelaufen oder wurde in einem anderen Browser begonnen. Bitte erneut versuchen.');
  const [payload, sig] = m.slice(COOKIE.length + 1).split('.');
  const a = Buffer.from(sign(payload || '')); const b = Buffer.from(sig || '');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(400, 'Ungültiger Anmeldevorgang.');
  const st = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (st.e < Date.now()) throw new HttpError(400, 'Die Anmeldung hat zu lange gedauert. Bitte erneut versuchen.');
  return st;
}

/** Rücksprung: Code einlösen, Token prüfen, Person bestimmen. Rückgabe: Person (Datenbankzeile). */
async function callback(req, q) {
  if (!ready()) throw new HttpError(404, 'Die Anmeldung über Pocket ID ist nicht eingerichtet.');
  const st = readState(req);
  if (q.error) throw new HttpError(401, q.error === 'access_denied' ? 'Die Anmeldung wurde abgebrochen.' : 'Pocket ID meldet: ' + (q.error_description || q.error));
  if (!q.state || q.state !== st.s) throw new HttpError(400, 'Ungültiger Anmeldevorgang. Bitte erneut versuchen.');
  if (!q.code) throw new HttpError(400, 'Pocket ID hat keinen Anmeldecode geliefert.');
  const d = await discovery();
  const c = config(); const secret = c.hasSecret ? U.unseal(getSetting('oidc_secret_enc', '')) : '';
  const body = new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: callbackUrl(), code_verifier: st.v, client_id: c.clientId });
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  const methods = d.token_endpoint_auth_methods_supported || ['client_secret_basic'];
  if (secret) {
    if (methods.includes('client_secret_basic')) headers.Authorization = 'Basic ' + Buffer.from(encodeURIComponent(c.clientId) + ':' + encodeURIComponent(secret)).toString('base64');
    else body.set('client_secret', secret);
  }
  const tok = await getJson(d.token_endpoint, { method: 'POST', headers, body });
  const claims = await verifyIdToken(tok.id_token, st.n, d);
  let info = claims;
  if (!claims.name && !claims.given_name && d.userinfo_endpoint && tok.access_token) {
    const ui = await getJson(d.userinfo_endpoint, { headers: { Authorization: 'Bearer ' + tok.access_token } });
    if (ui.sub === claims.sub) info = { ...claims, ...ui };
  }
  const ident = {
    sub: String(claims.sub),
    name: U.cleanText(info.name || [info.given_name, info.family_name].filter(Boolean).join(' '), 80),
    email: U.cleanText(info.email || '', 254), username: U.cleanText(info.preferred_username || '', 80),
  };
  return resolvePerson(ident, st.l);
}

/* ---------- Zuordnung ---------- */
const norm = (s) => String(s || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

function bind(person, ident, how, ctx) {
  db.prepare('UPDATE persons SET oidc_sub=?, oidc_email=? WHERE id=?').run(ident.sub, ident.email || '', person.id);
  db.prepare('DELETE FROM oidc_pending WHERE sub=?').run(ident.sub);
  audit(ctx || { person, via: 'oidc' }, 'oidc_link', { subjectPersonId: person.id, next: { how, name: ident.name, email: ident.email, username: ident.username } });
}

function resolvePerson(ident, linkPersonId) {
  const r = tx(() => resolveInner(ident, linkPersonId));
  if (r.person) return r.person;
  // Offene Anmeldung außerhalb der Transaktion speichern, sonst würde der Fehler sie zurückrollen.
  db.prepare(`INSERT INTO oidc_pending(sub,name,email,username,reason,ts) VALUES(?,?,?,?,?,?)
    ON CONFLICT(sub) DO UPDATE SET name=excluded.name, email=excluded.email, username=excluded.username, reason=excluded.reason, ts=excluded.ts`)
    .run(ident.sub, ident.name, ident.email, ident.username, r.reason, new Date().toISOString());
  throw new HttpError(403, `Dein Pocket-ID-Konto (${ident.name || ident.email || ident.username}) ist noch keiner Person zugeordnet. Die Betriebsleitung wurde informiert und schaltet dich frei.`);
}
function resolveInner(ident, linkPersonId) {
  {
    const bound = db.prepare('SELECT * FROM persons WHERE oidc_sub=?').get(ident.sub);
    if (linkPersonId) {
      if (bound && bound.id !== linkPersonId) throw new HttpError(409, 'Dieses Pocket-ID-Konto ist schon mit einer anderen Person verknüpft.');
      const me = db.prepare('SELECT * FROM persons WHERE id=? AND active=1').get(linkPersonId);
      if (!me) throw new HttpError(404, 'Person nicht gefunden.');
      if (me.oidc_sub && me.oidc_sub !== ident.sub) throw new HttpError(409, 'Dein Zugang ist schon mit einem anderen Pocket-ID-Konto verknüpft. Der Betreiber kann die Verknüpfung lösen.');
      if (!bound) bind(me, ident, 'selbst');
      return { person: db.prepare('SELECT * FROM persons WHERE id=?').get(me.id) };
    }
    if (bound) {
      if (!bound.active) throw new HttpError(403, 'Dein Zugang ist deaktiviert. Bitte melde dich bei der Betriebsleitung.');
      if (ident.email && ident.email !== bound.oidc_email) db.prepare('UPDATE persons SET oidc_email=? WHERE id=?').run(ident.email, bound.id);
      return { person: bound };
    }
    const want = norm(ident.name);
    const hits = want ? db.prepare('SELECT * FROM persons WHERE oidc_sub IS NULL AND active=1').all().filter((p) => norm(p.name) === want) : [];
    const ok = hits.filter((p) => !p.is_super);
    let reason = '';
    if (ok.length === 1 && hits.length === 1) { bind(ok[0], ident, 'name'); return { person: db.prepare('SELECT * FROM persons WHERE id=?').get(ok[0].id) }; }
    if (!want) reason = 'Pocket ID liefert keinen Namen';
    else if (hits.length > 1) reason = 'Mehrere Personen heißen so';
    else if (hits.length === 1) reason = 'Betreiberkonto: bitte selbst verknüpfen';
    else reason = 'Keine Person mit diesem Namen';
    return { reason };
  }
}

/** Betreiber ordnet eine offene Anmeldung zu (bestehende Person oder neu anlegen). */
function assignPending(ctx, sub, personId, create) {
  return tx(() => {
    const p = db.prepare('SELECT * FROM oidc_pending WHERE sub=?').get(sub);
    if (!p) throw new HttpError(404, 'Diese Anmeldung gibt es nicht mehr.');
    if (db.prepare('SELECT 1 FROM persons WHERE oidc_sub=?').get(sub)) throw bad('Dieses Pocket-ID-Konto ist schon verknüpft.');
    let person;
    if (create) {
      const name = p.name || p.username || p.email;
      if (!name) throw bad('Kein Name vorhanden.');
      person = db.prepare('SELECT * FROM persons WHERE id=?').get(Number(db.prepare('INSERT INTO persons(name) VALUES(?)').run(U.cleanText(name, 80)).lastInsertRowid));
    } else {
      person = db.prepare('SELECT * FROM persons WHERE id=?').get(Number(personId));
      if (!person) throw new HttpError(404, 'Person nicht gefunden.');
      if (person.oidc_sub) throw bad('Diese Person ist schon mit einem anderen Pocket-ID-Konto verknüpft. Bitte zuerst die Verknüpfung lösen.');
    }
    bind(person, { sub, name: p.name, email: p.email, username: p.username }, create ? 'neu angelegt' : 'Betreiber', ctx);
    return person.id;
  });
}

function unlink(ctx, personId) {
  db.prepare('UPDATE persons SET oidc_sub=NULL, oidc_email=\'\', pw_version=pw_version+1 WHERE id=?').run(personId);
  audit(ctx, 'oidc_unlink', { subjectPersonId: personId });
}

function pending() {
  return db.prepare('SELECT sub,name,email,username,reason,ts FROM oidc_pending ORDER BY ts DESC').all();
}

module.exports = { config, ready, saveConfig, callbackUrl, discovery, start, callback, assignPending, unlink, pending, norm, resolvePerson, COOKIE };

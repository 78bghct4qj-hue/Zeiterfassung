'use strict';
const crypto = require('node:crypto');
const { db, getSetting } = require('./db');

const TRUST_PROXY = process.env.TRUST_PROXY === '1';

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return salt.toString('hex') + ':' + hash.toString('hex');
}
function verifyPassword(pw, stored) {
  if (!stored || typeof pw !== 'string') return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const salt = Buffer.from(parts[0], 'hex');
  const expected = Buffer.from(parts[1], 'hex');
  const actual = crypto.scryptSync(pw, salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function makeToken() { return crypto.randomBytes(24).toString('base64url'); }

/* ---------- Client-Infos ---------- */
function clientIp(req) {
  if (TRUST_PROXY) {
    const cf = req.headers['cf-connecting-ip'];
    if (cf) return String(cf);
    const xf = req.headers['x-forwarded-for'];
    if (xf) return String(xf).split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}
/** Private Adressen: Heimnetz, Docker-Netze, Loopback. */
function isPrivateIp(ip) {
  ip = String(ip || '').replace(/^::ffff:/i, '').toLowerCase();
  if (ip === '::1' || ip.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(ip)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
  if (!m) return false;
  const a = Number(m[1]); const b = Number(m[2]);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
/**
 * Kommt die Anfrage direkt aus dem Heimnetz? Alles, was über Cloudflare läuft (Tunnel, Proxy), trägt Cloudflare-Kopfzeilen
 * und zählt als extern – auch wenn man selbst zu Hause sitzt. Cloudflare setzt die Kopfzeilen immer; von außen lassen sie sich nicht weglassen.
 */
function isLocal(req) {
  const h = req.headers;
  if (h['cf-connecting-ip'] || h['cf-ray'] || h['cf-ipcountry'] || h['cf-visitor'] || h['cdn-loop']) return false;
  return isPrivateIp(clientIp(req));
}
function isHttps(req) {
  return !!req.socket.encrypted || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https');
}

/* ---------- Sperre nach Fehlversuchen ---------- */
const limiters = { login: new Map(), token: new Map() };
function limited(kind, ip, max) {
  const e = limiters[kind].get(ip);
  return !!e && e.reset >= Date.now() && e.count >= max;
}
function hit(kind, ip) {
  const m = limiters[kind]; const now = Date.now(); const e = m.get(ip);
  if (!e || e.reset < now) m.set(ip, { count: 1, reset: now + 15 * 60 * 1000 });
  else e.count++;
}
function clearHits(kind, ip) { limiters[kind].delete(ip); }
setInterval(() => {
  const now = Date.now();
  for (const m of Object.values(limiters)) for (const [k, v] of m) if (v.reset < now) m.delete(k);
}, 600000).unref();

/* ---------- Sitzung (Cookie) ---------- */
const COOKIE = 'ze_session';
const SESSION_MS = 14 * 24 * 3600 * 1000;
const secret = () => getSetting('session_secret');
function sign(payload) { return crypto.createHmac('sha256', secret()).update(payload).digest('base64url'); }
function makeCookie(req, person) {
  const exp = Date.now() + SESSION_MS;
  const payload = `${person.id}.${exp}.${person.pw_version}`;
  return `${COOKIE}=${payload}.${sign(payload)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${isHttps(req) ? '; Secure' : ''}`;
}
function clearCookie(req) {
  return `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${isHttps(req) ? '; Secure' : ''}`;
}
function sessionPerson(req) {
  const raw = req.headers.cookie || '';
  const m = raw.split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE + '='));
  if (!m) return null;
  const parts = m.slice(COOKIE.length + 1).split('.');
  if (parts.length !== 4) return null;
  const payload = parts.slice(0, 3).join('.');
  const a = Buffer.from(sign(payload)); const b = Buffer.from(parts[3]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (!(Number(parts[1]) > Date.now())) return null;
  const p = db.prepare('SELECT * FROM persons WHERE id=? AND active=1').get(Number(parts[0]));
  if (!p || String(p.pw_version) !== parts[2]) return null;
  // Gültig, solange mindestens ein erlaubter Anmeldeweg für die Person besteht.
  const O = require('./oidc');
  const pwOk = !!(p.login && p.pw_hash) && (getSetting('password_login', 'all') === 'all' || !!p.is_super);
  const oidcOk = !!p.oidc_sub && O.ready();
  return pwOk || oidcOk ? p : null;
}

/**
 * Wer ruft auf? Rückgabe { person, via:'session'|'token' } oder null.
 * Persönliche Links (Token) dürfen niemals private Bereiche öffnen, das erzwingt orgAccess().
 */
function principal(req) {
  const sp = sessionPerson(req);
  if (sp) return { person: sp, via: 'session' };
  const token = String(req.headers['x-helper-token'] || '');
  if (token.length >= 20 && linksEnabled()) {
    const p = db.prepare('SELECT * FROM persons WHERE token_hash=? AND active=1').get(sha256(token));
    if (p) return { person: p, via: 'token' };
  }
  return null;
}

function linksEnabled() { return getSetting('links_enabled', '1') === '1'; }

/** Zugriff auf eine Firma/einen privaten Bereich. */
function orgAccess(pr, orgId) {
  if (!pr) return null;
  const org = db.prepare('SELECT * FROM orgs WHERE id=? AND active=1').get(orgId);
  if (!org) return null;
  if (org.kind === 'privat') {
    if (pr.via === 'session' && org.owner_person_id === pr.person.id) return { org, role: 'admin', member: true, own: true };
    return null;
  }
  const mem = db.prepare('SELECT * FROM members WHERE org_id=? AND person_id=? AND active=1').get(orgId, pr.person.id);
  if (mem) return { org, role: pr.via === 'token' ? 'mitarbeiter' : mem.role, member: true, own: false };
  if (pr.via === 'session' && pr.person.is_super) return { org, role: 'admin', member: false, own: false };
  return null;
}

module.exports = {
  hashPassword, verifyPassword, sha256, makeToken, clientIp, isLocal, isPrivateIp, isHttps, limited, hit, clearHits,
  makeCookie, clearCookie, principal, orgAccess, sessionPerson, linksEnabled, sign,
};

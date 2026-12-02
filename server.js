'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR, getOrgSetting, setOrgSetting } = require('./lib/db');
const U = require('./lib/util');
U.loadKey(DATA_DIR);
const A = require('./lib/auth');
const { send, json, fail, SEC_HEADERS } = require('./lib/http');
const api = require('./lib/api');
const P = require('./lib/planner');
const M = require('./lib/mailer');
const K = require('./lib/kimai');
const N = require('./lib/notify');
const LOGO = require('./lib/logo');
const { seedDefaultRules } = require('./lib/breaks');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

/* ---------- Erststart ---------- */
function bootstrap() {
  if (!db.prepare('SELECT 1 FROM persons WHERE is_super=1').get()) {
    const pw = process.env.ADMIN_PASSWORD;
    if (!pw || pw.length < 10) {
      console.error('Beim ersten Start muss ADMIN_PASSWORD gesetzt sein (mindestens 10 Zeichen).');
      process.exit(1);
    }
    const name = U.cleanText(process.env.ADMIN_NAME || 'Admin', 80);
    const login = (process.env.ADMIN_LOGIN || 'admin').trim();
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(login)) { console.error('ADMIN_LOGIN enthält ungültige Zeichen.'); process.exit(1); }
    db.prepare('INSERT INTO persons(name,login,pw_hash,is_super) VALUES(?,?,?,1)').run(name, login, A.hashPassword(pw));
    console.log(`Betreiberkonto angelegt (Benutzername: ${login}).`);
  }
  if (!db.prepare("SELECT 1 FROM orgs WHERE kind='firma'").get()) {
    const firm = U.cleanText(process.env.FIRST_ORG_NAME || 'Meine Firma', 80);
    const oid = Number(db.prepare("INSERT INTO orgs(name,kind) VALUES(?,'firma')").run(firm).lastInsertRowid);
    setOrgSetting(oid, 'letterhead_name', firm); setOrgSetting(oid, 'planner_enabled', '1');
    seedDefaultRules(oid);
    const su = db.prepare('SELECT id FROM persons WHERE is_super=1 ORDER BY id LIMIT 1').get();
    db.prepare("INSERT INTO members(org_id,person_id,role) VALUES(?,?,'admin')").run(oid, su.id);
    console.log(`Firma "${firm}" angelegt.`);
  }
}
bootstrap();

/* ---------- Statische Dateien: einmal beim Start laden, vorkomprimieren, mit ETag ausliefern ---------- */
const zlib = require('node:zlib');
const crypto = require('node:crypto');
function asset(buf, type, cache) {
  const etag = '"' + crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 16) + '"';
  return { buf, type, cache, etag,
    br: zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }), gz: zlib.gzipSync(buf, { level: 9 }) };
}
const read = (f) => fs.readFileSync(path.join(PUBLIC_DIR, f));
// Alle Skripte in fester Reihenfolge zu einer Datei zusammenfassen: eine Anfrage statt sechs.
const bundle = Buffer.concat(['core.js', 'time.js', 'plan.js', 'admin.js', 'settings.js', 'super.js'].map((f) => Buffer.concat([read(f), Buffer.from('\n')])));
const STATIC = {
  '/static/style.css': asset(read('style.css'), 'text/css; charset=utf-8', 'no-cache'),
  '/static/app.js': asset(bundle, 'application/javascript; charset=utf-8', 'no-cache'),
  '/manifest.webmanifest': asset(read('manifest.webmanifest'), 'application/manifest+json; charset=utf-8', 'no-cache'),
  '/sw.js': asset(read('sw.js'), 'application/javascript; charset=utf-8', 'no-cache'),
  '/static/icon-180.png': asset(read('icon-180.png'), 'image/png', 'public, max-age=86400'),
  '/static/icon-192.png': asset(read('icon-192.png'), 'image/png', 'public, max-age=86400'),
  '/static/icon-512.png': asset(read('icon-512.png'), 'image/png', 'public, max-age=86400'),
};
// Versionskennung an die Dateinamen hängen, damit Browser und Cloudflare nach einem Update nie alte Dateien liefern.
const ver = (k) => STATIC[k].etag.replace(/"/g, '');
const PAGE = asset(Buffer.from(read('app.html').toString()
  .replace('/static/style.css', '/static/style.css?v=' + ver('/static/style.css'))
  .replace('/static/app.js', '/static/app.js?v=' + ver('/static/app.js'))), 'text/html; charset=utf-8', 'no-cache, no-store');
function sendAsset(req, res, a) {
  const head = { 'Cache-Control': a.cache, ETag: a.etag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === a.etag) return send(res, 304, '', a.type, head);
  const ae = String(req.headers['accept-encoding'] || '');
  if (/\bbr\b/.test(ae)) return send(res, 200, a.br, a.type, { ...head, 'Content-Encoding': 'br' });
  if (/\bgzip\b/.test(ae)) return send(res, 200, a.gz, a.type, { ...head, 'Content-Encoding': 'gzip' });
  return send(res, 200, a.buf, a.type, head);
}

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
    if (url === '/healthz') return send(res, 200, 'ok', 'text/plain');
    if (url.startsWith('/api/')) return await api.handle(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Nicht erlaubt');
    if (STATIC[url]) return sendAsset(req, res, STATIC[url]);
    const bm = /^\/brand\/(\d+)$/.exec(url);
    if (bm) {
      const l = LOGO.publicLogo(Number(bm[1]));
      if (!l) return send(res, 404, 'Nicht gefunden', 'text/plain; charset=utf-8');
      return send(res, 200, l.buf, l.mime, { 'Cache-Control': 'public, max-age=3600' });
    }
    if (url === '/') return sendAsset(req, res, PAGE);
    // Alte persönliche Links und Lesezeichen führen zur Anmeldung
    if (url === '/admin' || url.startsWith('/h/')) { res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }); return res.end(); }
    return send(res, 404, 'Nicht gefunden', 'text/plain; charset=utf-8');
  } catch (e) {
    if (e.message === 'bad json' || e.message === 'too large') return fail(res, 400, 'Ungültige Anfrage');
    console.error(e);
    if (!res.headersSent) fail(res, 500, 'Serverfehler');
  }
});

/* ---------- Hintergrundarbeit ---------- */
function housekeeping() {
  try {
    P.purgeAll();
    for (const o of db.prepare('SELECT id FROM orgs').all()) {
      const months = Math.max(24, Number(getOrgSetting(o.id, 'time_retention_months')) || 36);
      const limit = U.addMonths(U.today().slice(0, 7), -months) + '-01';
      db.prepare('DELETE FROM time_entries WHERE org_id=? AND start_ts<? AND end_ts IS NOT NULL').run(o.id, U.localToIso(limit, '00:00'));
    }
  } catch (e) { console.error('Aufräumen:', e.message); }
}

if (require.main === module) {
  server.listen(PORT, () => console.log(`Zeiterfassung läuft auf Port ${PORT}`));
  housekeeping();
  setInterval(housekeeping, 6 * 3600 * 1000).unref();
  setInterval(() => { M.autoSendTick().catch((e) => console.error('Versand:', e.message)); K.tick().catch(() => {}); N.tick().catch((e) => console.error('Hinweise:', e.message)); }, 5 * 60 * 1000).unref();
  setTimeout(() => { M.autoSendTick().catch(() => {}); K.tick().catch(() => {}); }, 15000).unref();
}

module.exports = { server };

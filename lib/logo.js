'use strict';
/* Logo je Firma bzw. privatem Bereich: Original speichern, für PDFs vorbereitet im Speicher halten. */
const { db } = require('./db');
const IMG = require('./image');

const MAX_BYTES = 1024 * 1024;
const cache = new Map(); // orgId -> vorbereitetes Bild oder null

function get(orgId) {
  if (cache.has(orgId)) return cache.get(orgId);
  const row = db.prepare('SELECT original FROM org_logos WHERE org_id=?').get(orgId);
  let img = null;
  if (row) { try { img = IMG.prepare(Buffer.from(row.original)); } catch (e) { img = null; } }
  cache.set(orgId, img);
  return img;
}
function info(orgId) {
  const row = db.prepare('SELECT mime, original FROM org_logos WHERE org_id=?').get(orgId);
  return row ? { dataUrl: `data:${row.mime};base64,${Buffer.from(row.original).toString('base64')}` } : null;
}
/** dataUrl: "data:image/png;base64,…" */
function save(orgId, dataUrl) {
  const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new IMG.ImageError('Bitte ein Logo als PNG oder JPEG hochladen.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_BYTES) throw new IMG.ImageError('Das Logo darf höchstens 1 MB groß sein.');
  const img = IMG.prepare(buf); // prüft das Bild
  db.prepare(`INSERT INTO org_logos(org_id,mime,original,updated) VALUES(?,?,?,?)
    ON CONFLICT(org_id) DO UPDATE SET mime=excluded.mime, original=excluded.original, updated=excluded.updated`).run(orgId, m[1], buf, new Date().toISOString());
  cache.set(orgId, img);
  return { w: img.w, h: img.h };
}
function remove(orgId) { db.prepare('DELETE FROM org_logos WHERE org_id=?').run(orgId); cache.set(orgId, null); }

/** Für die öffentliche Anmeldeseite und das Favicon: nur Firmen, nie private Bereiche. */
function publicLogo(orgId) {
  const row = db.prepare("SELECT l.mime, l.original, l.updated FROM org_logos l JOIN orgs o ON o.id=l.org_id WHERE l.org_id=? AND o.kind='firma' AND o.active=1").get(orgId);
  return row ? { mime: row.mime, buf: Buffer.from(row.original), v: String(Date.parse(row.updated) || 1) } : null;
}
/** Version (Änderungszeit) eines Firmenlogos oder null. */
function version(orgId) {
  const r = db.prepare("SELECT l.updated FROM org_logos l JOIN orgs o ON o.id=l.org_id WHERE l.org_id=? AND o.kind='firma' AND o.active=1").get(orgId);
  return r ? String(Date.parse(r.updated) || 1) : null;
}
/** Welche Firma auf der Anmeldeseite gezeigt wird: die zuletzt benutzte, sonst die erste mit Logo. */
function loginBrand(preferred) {
  const want = Number(preferred) || 0;
  let v = want ? version(want) : null;
  if (v) return { id: want, v };
  const row = db.prepare("SELECT o.id FROM orgs o JOIN org_logos l ON l.org_id=o.id WHERE o.kind='firma' AND o.active=1 ORDER BY o.name COLLATE NOCASE LIMIT 1").get();
  return row ? { id: row.id, v: version(row.id) } : null;
}

module.exports = { get, info, save, remove, publicLogo, version, loginBrand, MAX_BYTES };

'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(process.env.DB_FILE || path.join(DATA_DIR, 'zeit.db'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000;');

/* SQL wird nur einmal übersetzt: vorbereitete Anweisungen werden wiederverwendet (node:sqlite cached sie nicht selbst). */
const rawPrepare = db.prepare.bind(db);
const stmtCache = new Map();
db.prepare = (sql) => {
  let st = stmtCache.get(sql);
  if (!st) { st = rawPrepare(sql); stmtCache.set(sql, st); }
  return st;
};

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS persons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  token_hash TEXT UNIQUE,
  token_created TEXT,
  last_seen TEXT,
  login TEXT UNIQUE COLLATE NOCASE,
  pw_hash TEXT,
  pw_version INTEGER NOT NULL DEFAULT 1,
  is_super INTEGER NOT NULL DEFAULT 0,
  kimai_user_id INTEGER,
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS orgs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'firma' CHECK (kind IN ('firma','privat')),
  owner_person_id INTEGER REFERENCES persons(id) ON DELETE CASCADE,
  active INTEGER NOT NULL DEFAULT 1,
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS org_settings (
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  key TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (org_id, key)
);
CREATE TABLE IF NOT EXISTS org_logos (
  org_id INTEGER PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
  mime TEXT NOT NULL, original BLOB NOT NULL, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'mitarbeiter' CHECK (role IN ('admin','mitarbeiter')),
  hanger INTEGER NOT NULL DEFAULT 0,
  anreise TEXT NOT NULL DEFAULT 'direkt',
  active INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, person_id)
);

CREATE TABLE IF NOT EXISTS break_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES persons(id) ON DELETE CASCADE,
  threshold_min INTEGER NOT NULL,
  break_min INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS time_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  start_ts TEXT NOT NULL,
  end_ts TEXT,
  pause_min INTEGER NOT NULL DEFAULT 0,
  pause_auto INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'live',
  note TEXT NOT NULL DEFAULT '',
  kimai_id INTEGER,
  created_ts TEXT NOT NULL,
  created_by INTEGER,
  updated_ts TEXT NOT NULL,
  updated_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_te_org_person_start ON time_entries(org_id, person_id, start_ts);
CREATE UNIQUE INDEX IF NOT EXISTS idx_te_kimai ON time_entries(org_id, kimai_id) WHERE kimai_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  org_id INTEGER,
  actor_person_id INTEGER,
  actor_via TEXT,
  action TEXT NOT NULL,
  entry_id INTEGER,
  subject_person_id INTEGER,
  old_json TEXT,
  new_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_org ON audit(org_id, id);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'Das Protokoll ist unveränderlich'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'Das Protokoll ist unveränderlich'); END;

CREATE TABLE IF NOT EXISTS mail_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  security TEXT NOT NULL DEFAULT 'starttls' CHECK (security IN ('ssl','starttls','none')),
  username TEXT NOT NULL DEFAULT '',
  pass_enc TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '',
  from_addr TEXT NOT NULL,
  last_test_ts TEXT,
  last_test_ok INTEGER
);

CREATE TABLE IF NOT EXISTS sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  person_id INTEGER,
  ts TEXT NOT NULL,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  to_addr TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sends_org_month ON sends(org_id, month);

CREATE INDEX IF NOT EXISTS idx_br_org_person ON break_rules(org_id, person_id, threshold_min);
CREATE INDEX IF NOT EXISTS idx_members_person ON members(person_id);
CREATE INDEX IF NOT EXISTS idx_te_org_start ON time_entries(org_id, start_ts);

CREATE TABLE IF NOT EXISTS kimai_org_map (customer_id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE);
`);

/* ---------- Einstellungen ---------- */
/* Einstellungen liegen zusätzlich im Speicher; alle Schreibzugriffe laufen über diese Funktionen. */
let settingsCache = null;
function loadSettings() {
  settingsCache = new Map(db.prepare('SELECT key,value FROM settings').all().map((r) => [r.key, r.value]));
}
function getSetting(key, def) {
  if (!settingsCache) loadSettings();
  return settingsCache.has(key) ? settingsCache.get(key) : def;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
  if (settingsCache) settingsCache.set(key, String(value));
}
function delSetting(key) { db.prepare('DELETE FROM settings WHERE key=?').run(key); if (settingsCache) settingsCache.delete(key); }

const ORG_DEFAULTS = {
  letterhead_name: '', letterhead_address: '', lohn_mail: '', send_mode: 'sammel', auto_send: '0', send_day: '1', send_hour: '6',
  smtp_account_id: '', mail_subject: '', mail_body: '',
  planner_enabled: '0', weeks_ahead: process.env.WEEKS_AHEAD || '6', fromHof: '1', retentionDays: '90',
  lead_label: 'Schichtleitung', show_earn_self: '1', datev_berater: '', datev_mandant: '', datev_lohnart: '',
  time_retention_months: '36',
};
/* Firmeneinstellungen: pro Firma einmal lesen, danach aus dem Speicher (Schreiben aktualisiert den Speicher).
 * Nach ROLLBACK einer Transaktion wird der Speicher verworfen, damit er nie von der Datenbank abweicht. */
const orgCache = new Map();
function orgSettings(orgId) {
  let c = orgCache.get(orgId);
  if (!c) {
    c = Object.assign({}, ORG_DEFAULTS);
    for (const r of db.prepare('SELECT key,value FROM org_settings WHERE org_id=?').all(orgId)) c[r.key] = r.value;
    orgCache.set(orgId, c);
  }
  return Object.assign({}, c);
}
function getOrgSetting(orgId, key) { return orgSettings(orgId)[key]; }
function setOrgSetting(orgId, key, value) {
  db.prepare('INSERT INTO org_settings(org_id,key,value) VALUES(?,?,?) ON CONFLICT(org_id,key) DO UPDATE SET value=excluded.value').run(orgId, key, String(value));
  const c = orgCache.get(orgId); if (c) c[key] = String(value);
}
function dropCaches() { settingsCache = null; orgCache.clear(); }

/* ---------- Transaktionen ---------- */
let txDepth = 0;
function tx(fn) {
  if (txDepth) return fn(); // verschachtelt: läuft in der äußeren Transaktion mit
  txDepth++;
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); dropCaches(); throw e; } finally { txDepth--; }
}

/* ---------- Protokoll ---------- */
function audit(ctx, action, fields = {}) {
  db.prepare('INSERT INTO audit(ts,org_id,actor_person_id,actor_via,action,entry_id,subject_person_id,old_json,new_json) VALUES(?,?,?,?,?,?,?,?,?)').run(
    new Date().toISOString(), fields.orgId == null ? null : fields.orgId,
    ctx && ctx.person ? ctx.person.id : null, ctx ? ctx.via || null : 'system', action,
    fields.entryId == null ? null : fields.entryId, fields.subjectPersonId == null ? null : fields.subjectPersonId,
    fields.old ? JSON.stringify(fields.old) : null, fields.next ? JSON.stringify(fields.next) : null,
  );
}

/* ---------- Erweiterungen bestehender Datenbanken ---------- */
function addColumn(table, col, def) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addColumn('persons', 'oidc_sub', 'TEXT');
addColumn('persons', 'oidc_email', "TEXT NOT NULL DEFAULT ''");
db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS idx_persons_oidc ON persons(oidc_sub) WHERE oidc_sub IS NOT NULL;
CREATE TABLE IF NOT EXISTS oidc_pending (
  sub TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  ts TEXT NOT NULL
);
`);

addColumn('time_entries', 'area_id', 'INTEGER');
addColumn('time_entries', 'shift_id', 'INTEGER');
addColumn('members', 'minijob', 'INTEGER NOT NULL DEFAULT 1');
addColumn('members', 'pnr', "TEXT NOT NULL DEFAULT ''");

db.exec(`
CREATE TABLE IF NOT EXISTS areas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  need INTEGER NOT NULL DEFAULT 2,
  lead_required INTEGER NOT NULL DEFAULT 0,
  early_min INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_areas_org ON areas(org_id);
CREATE TABLE IF NOT EXISTS shift_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  area_id INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, need INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  area_id INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
  date TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, need INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '', tpl_id INTEGER, cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shifts_tpl ON shifts(tpl_id, date) WHERE tpl_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shifts_org_date ON shifts(org_id, date);
CREATE TABLE IF NOT EXISTS shift_avail (
  shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  ok INTEGER NOT NULL, PRIMARY KEY (shift_id, person_id)
);
CREATE TABLE IF NOT EXISTS shift_assign (
  shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  PRIMARY KEY (shift_id, person_id)
);
CREATE INDEX IF NOT EXISTS idx_assign_person ON shift_assign(person_id);
CREATE TABLE IF NOT EXISTS wages (
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  from_month TEXT NOT NULL, cents INTEGER NOT NULL,
  PRIMARY KEY (org_id, person_id, from_month)
);
`);

addColumn('areas', 'cost_center', "TEXT NOT NULL DEFAULT ''");
addColumn('members', 'no_export', 'INTEGER NOT NULL DEFAULT 0');
addColumn('persons', 'notify_off', "TEXT NOT NULL DEFAULT ''");
db.exec(`CREATE TABLE IF NOT EXISTS member_areas (
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  area_id INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
  PRIMARY KEY (org_id, person_id, area_id)
)`);

db.exec('PRAGMA optimize=0x10002');

if (!getSetting('session_secret')) setSetting('session_secret', crypto.randomBytes(32).toString('hex'));

module.exports = { db, DATA_DIR, addColumn, getSetting, setSetting, delSetting, getOrgSetting, setOrgSetting, orgSettings, ORG_DEFAULTS, tx, audit, dropCaches };

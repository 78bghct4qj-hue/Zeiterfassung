'use strict';
/** Lesende Kimai-Anbindung: Buchungen aus Kimai in die Zeiterfassung spiegeln (Testphase). Es wird nichts in Kimai verändert. */
const { db, tx, audit, getSetting, setSetting } = require('./db');
const U = require('./util');
const { seal, unseal } = U;
const T = require('./time');
const { rulesFor, breakFor, grossMinutes } = require('./breaks');

const PAGE = 500;

function config() {
  return {
    url: getSetting('kimai_url', ''), hasToken: !!getSetting('kimai_token_enc', ''), enabled: getSetting('kimai_enabled', '0') === '1',
    defaultOrg: Number(getSetting('kimai_default_org', '0')) || null, applyBreaks: getSetting('kimai_apply_breaks', '1') === '1', localTime: getSetting('kimai_local_time', '1') === '1',
    since: getSetting('kimai_since', ''), intervalMin: Math.max(5, Number(getSetting('kimai_interval_min', '15')) || 15),
    lastSync: getSetting('kimai_last_sync', ''), lastStatus: getSetting('kimai_last_status', ''),
  };
}

function normUrl(u) {
  u = String(u || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(u)) throw T.bad('Bitte die Kimai-Adresse mit http:// oder https:// angeben.');
  return u;
}

function saveConfig(b) {
  if (b.url !== undefined) setSetting('kimai_url', normUrl(b.url));
  if (typeof b.token === 'string' && b.token.trim()) setSetting('kimai_token_enc', seal(b.token.trim()));
  if (typeof b.enabled === 'boolean') setSetting('kimai_enabled', b.enabled ? '1' : '0');
  if (b.defaultOrg !== undefined) {
    const id = Number(b.defaultOrg) || 0;
    if (id && !db.prepare("SELECT 1 FROM orgs WHERE id=? AND kind='firma'").get(id)) throw T.bad('Die gewählte Firma gibt es nicht.');
    setSetting('kimai_default_org', id);
  }
  if (typeof b.applyBreaks === 'boolean') setSetting('kimai_apply_breaks', b.applyBreaks ? '1' : '0');
  if (typeof b.localTime === 'boolean') setSetting('kimai_local_time', b.localTime ? '1' : '0');
  if (b.since !== undefined) {
    if (b.since && !U.isDate(b.since)) throw T.bad('Das Startdatum ist ungültig.');
    setSetting('kimai_since', b.since || '');
  }
  if (b.intervalMin !== undefined) setSetting('kimai_interval_min', Math.max(5, Math.min(1440, Number(b.intervalMin) || 15)));
}

async function api(path, params) {
  const url = getSetting('kimai_url', ''); const tokenEnc = getSetting('kimai_token_enc', '');
  if (!url || !tokenEnc) throw T.bad('Kimai ist noch nicht eingerichtet (Adresse und API-Token fehlen).');
  const qs = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => { if (v !== undefined && v !== null) qs.set(k, String(v)); });
  let res;
  try {
    res = await fetch(`${url}/api/${path}${qs.size ? '?' + qs : ''}`, {
      headers: { Authorization: 'Bearer ' + unseal(tokenEnc), Accept: 'application/json' }, signal: AbortSignal.timeout(25000),
    });
  } catch (e) {
    throw new T.HttpError(502, `Kimai ist nicht erreichbar (${(e.cause && e.cause.code) || e.name}). Adresse und Netzwerk prüfen.`);
  }
  if (res.status === 401 || res.status === 403) throw new T.HttpError(502, 'Kimai lehnt den API-Token ab (' + res.status + '). Token und Rechte prüfen (für alle Benutzer wird Admin benötigt).');
  if (!res.ok) throw new T.HttpError(502, `Kimai antwortet mit Fehler ${res.status}.`);
  let json;
  try { json = await res.json(); } catch { throw new T.HttpError(502, 'Kimai hat keine gültige JSON-Antwort geliefert. Ist die Adresse die von Kimai?'); }
  return { json, pages: Number(res.headers.get('x-total-pages')) || 0 };
}

async function allPages(path, params) {
  const out = [];
  for (let page = 1; page < 200; page++) {
    const { json, pages } = await api(path, { ...params, page, size: PAGE });
    if (!Array.isArray(json)) throw new T.HttpError(502, 'Unerwartete Antwort von Kimai.');
    out.push(...json);
    if (json.length < PAGE || (pages && page >= pages)) break;
  }
  return out;
}

async function test() {
  const me = (await api('users/me')).json;
  let version = '';
  try { version = (await api('version')).json.version || ''; } catch { /* optional */ }
  return { user: me.alias || me.username, version };
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

async function listUsers() {
  const users = await allPages('users', { visible: 3 });
  const persons = db.prepare('SELECT id,name,active,kimai_user_id FROM persons').all();
  const waiting = new Set(unmappedUsers().map((u) => u.id));
  return users.map((u) => {
    const names = [u.alias, u.username].map(norm).filter(Boolean);
    const mapped = persons.find((p) => p.kimai_user_id === u.id);
    // Nur aktive, noch freie Personen vorschlagen
    const guess = mapped || persons.find((p) => p.active && p.kimai_user_id == null && names.includes(norm(p.name)));
    return { id: u.id, username: u.username, alias: u.alias || '', enabled: u.enabled !== false, personId: mapped ? mapped.id : null, suggestedPersonId: guess ? guess.id : null, hasUnmappedTimes: !mapped && waiting.has(u.id) };
  });
}

/** Kimai-Benutzer, deren Zeiten der letzte Abgleich mangels Zuordnung übersprungen hat: [{ id, name, months: ['<Firma>:<JJJJ-MM>'] }] */
function unmappedUsers() {
  let list; try { list = JSON.parse(getSetting('kimai_unmapped', '[]')); } catch { list = []; }
  const mapped = new Set(db.prepare('SELECT kimai_user_id FROM persons WHERE kimai_user_id IS NOT NULL').all().map((r) => r.kimai_user_id));
  return list.filter((u) => !mapped.has(u.id));
}

/** Namen der Kimai-Benutzer, deren Zeiten in diesem Monat und dieser Firma fehlen. */
function missingNames(orgId, ym) {
  if (!config().enabled) return [];
  return unmappedUsers().filter((u) => u.months.includes(orgId + ':' + ym)).map((u) => u.name);
}

/**
 * Legt für Kimai-Benutzer neue Personen in der Zielfirma an und ordnet sie zu.
 * Bereits zugeordnete Benutzer und solche, deren Name hier schon vorkommt, werden übersprungen (keine Doppelten).
 */
async function createPersons(ids) {
  const org = config().defaultOrg;
  if (!org) throw T.bad('Bitte zuerst die Firma wählen, in die die Kimai-Buchungen übernommen werden.');
  const wanted = new Set(ids);
  const users = (await listUsers()).filter((u) => wanted.has(u.id));
  const created = []; const skipped = [];
  tx(() => {
    const taken = new Set(db.prepare('SELECT name FROM persons').all().map((p) => norm(p.name)));
    for (const u of users) {
      const name = U.cleanText(u.alias || u.username, 80);
      const names = [u.alias, u.username].map(norm).filter(Boolean);
      if (!name || u.personId || names.some((n) => taken.has(n))) { skipped.push(name || String(u.id)); continue; }
      const pid = Number(db.prepare('INSERT INTO persons(name,kimai_user_id) VALUES(?,?)').run(name, u.id).lastInsertRowid);
      db.prepare("INSERT INTO members(org_id,person_id,role) VALUES(?,?,'mitarbeiter')").run(org, pid);
      taken.add(norm(name)); created.push(name);
    }
  });
  return { orgId: org, created, skipped };
}

function setMapping(kimaiUserId, personId) {
  tx(() => {
    db.prepare('UPDATE persons SET kimai_user_id=NULL WHERE kimai_user_id=?').run(kimaiUserId);
    if (personId) db.prepare('UPDATE persons SET kimai_user_id=? WHERE id=?').run(kimaiUserId, personId);
  });
}

/**
 * Kimai liefert z. B. 2026-11-03T08:00:00+0100. Bei manchen Installationen steht dort
 * immer +0000, obwohl die Uhrzeit die angezeigte Ortszeit ist. Dann (localTime) wird
 * die Angabe nach dem Offset ignoriert und die Uhrzeit als Ortszeit gelesen.
 */
function parseTs(s, localTime = true) {
  if (!s) return null;
  const str = String(s);
  if (localTime) {
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(str);
    return m ? U.localToIso(m[1], m[2]) : null;
  }
  const t = Date.parse(str.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(t) ? null : new Date(t).toISOString().replace(/:\d{2}\.\d{3}Z$/, ':00.000Z');
}

let running = false;
async function sync(ctx) {
  const c = config();
  if (!c.url || !c.hasToken) throw T.bad('Kimai ist noch nicht eingerichtet.');
  if (!c.defaultOrg) throw T.bad('Bitte zuerst die Firma wählen, in die die Kimai-Buchungen übernommen werden.');
  if (running) throw T.bad('Ein Abgleich läuft bereits.');
  running = true;
  const stats = { added: 0, updated: 0, removed: 0, unmapped: new Set(), skippedOpen: 0, membersAdded: 0, total: 0 };
  try {
    const since = c.since || U.addMonths(U.today().slice(0, 7), -1) + '-01';
    const begin = since + 'T00:00:00';
    const sheets = await allPages('timesheets', { user: 'all', begin, order_by: 'begin', order: 'ASC' });
    // Zuordnung Projekt -> Kunde nur laden, wenn Kunden auf Firmen abgebildet sind
    const custMap = new Map(db.prepare('SELECT customer_id, org_id FROM kimai_org_map').all().map((r) => [r.customer_id, r.org_id]));
    const projCustomer = new Map();
    if (custMap.size) (await allPages('projects', { visible: 3 })).forEach((p) => projCustomer.set(p.id, typeof p.customer === 'object' && p.customer ? p.customer.id : p.customer));
    const personByKimai = new Map(db.prepare('SELECT id, kimai_user_id FROM persons WHERE kimai_user_id IS NOT NULL').all().map((p) => [p.kimai_user_id, p.id]));
    const seenByOrg = new Map(); const unmappedMonths = new Map();
    const nowStr = new Date().toISOString();
    const memberKey = new Set(db.prepare('SELECT org_id, person_id FROM members').all().map((r) => r.org_id + ':' + r.person_id));
    const rulesCache = new Map();
    const rulesOf = (o, p) => { const k = o + ':' + p; if (!rulesCache.has(k)) rulesCache.set(k, rulesFor(o, p)); return rulesCache.get(k); };
    const existing = new Map(db.prepare('SELECT * FROM time_entries WHERE kimai_id IS NOT NULL').all().map((r) => [r.org_id + ':' + r.kimai_id, r]));
    tx(() => {
      for (const s of sheets) {
        stats.total++;
        const personId = personByKimai.get(typeof s.user === 'object' && s.user ? s.user.id : s.user);
        if (!personId) {
          const kid = typeof s.user === 'object' && s.user ? s.user.id : s.user;
          stats.unmapped.add(kid);
          const iso = parseTs(s.begin, c.localTime);
          if (iso) {
            const proj = typeof s.project === 'object' && s.project ? s.project.id : s.project;
            if (!unmappedMonths.has(kid)) unmappedMonths.set(kid, new Set());
            unmappedMonths.get(kid).add((custMap.get(projCustomer.get(proj)) || c.defaultOrg) + ':' + U.localParts(iso).date.slice(0, 7));
          }
          continue;
        }
        const startIso = parseTs(s.begin, c.localTime); const endIso = parseTs(s.end, c.localTime);
        if (!startIso) continue;
        if (!endIso) { stats.skippedOpen++; continue; }
        if (Date.parse(endIso) <= Date.parse(startIso)) continue;
        const projId = typeof s.project === 'object' && s.project ? s.project.id : s.project;
        const orgId = custMap.get(projCustomer.get(projId)) || c.defaultOrg;
        if (!memberKey.has(orgId + ':' + personId)) {
          db.prepare("INSERT INTO members(org_id,person_id,role,hanger,anreise,active) VALUES(?,?,'mitarbeiter',0,'direkt',1)").run(orgId, personId);
          memberKey.add(orgId + ':' + personId); stats.membersAdded++;
        }
        let pause; let pauseAuto;
        if (typeof s.break === 'number' && s.break > 0) { pause = Math.round(s.break / 60); pauseAuto = 0; }
        else if (c.applyBreaks) { pause = breakFor(grossMinutes(startIso, endIso), rulesOf(orgId, personId)); pauseAuto = 1; }
        else { pause = 0; pauseAuto = 0; }
        const note = U.cleanText([typeof s.project === 'object' && s.project ? s.project.name : '', s.description].filter(Boolean).join(' – '), 200);
        if (!seenByOrg.has(orgId)) seenByOrg.set(orgId, new Set());
        seenByOrg.get(orgId).add(s.id);
        const ex = existing.get(orgId + ':' + s.id);
        if (!ex) {
          const info = db.prepare("INSERT INTO time_entries(org_id,person_id,start_ts,end_ts,pause_min,pause_auto,source,note,kimai_id,created_ts,created_by,updated_ts,updated_by) VALUES(?,?,?,?,?,?,'kimai',?,?,?,NULL,?,NULL)")
            .run(orgId, personId, startIso, endIso, pause, pauseAuto, note, s.id, nowStr, nowStr);
          existing.set(orgId + ':' + s.id, { id: Number(info.lastInsertRowid), person_id: personId, start_ts: startIso, end_ts: endIso, pause_min: pause, note });
          stats.added++;
        } else if (ex.person_id !== personId || ex.start_ts !== startIso || ex.end_ts !== endIso || ex.pause_min !== pause || ex.note !== note) {
          db.prepare('UPDATE time_entries SET person_id=?, start_ts=?, end_ts=?, pause_min=?, pause_auto=?, note=?, updated_ts=? WHERE id=?')
            .run(personId, startIso, endIso, pause, pauseAuto, note, nowStr, ex.id);
          Object.assign(ex, { person_id: personId, start_ts: startIso, end_ts: endIso, pause_min: pause, note });
          stats.updated++;
        }
      }
      // In Kimai gelöschte Buchungen im Abgleichzeitraum entfernen
      const winStart = U.localToIso(since, '00:00');
      for (const row of db.prepare("SELECT id, org_id, kimai_id FROM time_entries WHERE source='kimai' AND kimai_id IS NOT NULL AND start_ts>=?").all(winStart)) {
        const seen = seenByOrg.get(row.org_id);
        if (!seen || !seen.has(row.kimai_id)) {
          audit(ctx, 'kimai_removed', { orgId: row.org_id, entryId: row.id });
          db.prepare('DELETE FROM time_entries WHERE id=?').run(row.id); stats.removed++;
        }
      }
    });
    // Übersprungene Benutzer mit Namen merken, damit Monat und Einstellungen darauf hinweisen können
    const nameOf = new Map();
    if (unmappedMonths.size) {
      try { (await allPages('users', { visible: 3 })).forEach((u) => nameOf.set(u.id, u.alias || u.username)); } catch { /* dann nur die Nummer */ }
    }
    const missing = [...unmappedMonths].map(([id, m]) => ({ id, name: nameOf.get(id) || `Kimai-Benutzer ${id}`, months: [...m] }));
    setSetting('kimai_unmapped', JSON.stringify(missing));
    const msg = `${stats.total} Buchungen gelesen: ${stats.added} neu, ${stats.updated} geändert, ${stats.removed} entfernt`
      + (stats.unmapped.size ? `, ${stats.unmapped.size} Kimai-Benutzer noch nicht zugeordnet${missing.length ? ` (${missing.map((u) => u.name).join(', ')})` : ''}` : '') + (stats.skippedOpen ? `, ${stats.skippedOpen} laufende übersprungen` : '');
    setSetting('kimai_last_sync', new Date().toISOString()); setSetting('kimai_last_status', 'ok: ' + msg);
    return { ...stats, unmapped: [...stats.unmapped], message: msg };
  } catch (e) {
    setSetting('kimai_last_sync', new Date().toISOString()); setSetting('kimai_last_status', 'Fehler: ' + e.message);
    throw e;
  } finally { running = false; }
}

async function tick() {
  const c = config();
  if (!c.enabled || !c.url || !c.hasToken || !c.defaultOrg) return;
  if (c.lastSync && Date.now() - Date.parse(c.lastSync) < c.intervalMin * 60000) return;
  try { await sync({ person: null, via: 'system' }); } catch (e) { console.error('Kimai-Abgleich:', e.message); }
}

module.exports = { config, saveConfig, test, listUsers, setMapping, missingNames, createPersons, sync, tick };

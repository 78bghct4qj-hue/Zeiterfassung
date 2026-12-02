'use strict';
const { db, tx, audit, getSetting } = require('./db');
const U = require('./util');
const { rulesFor, breakFor, grossMinutes } = require('./breaks');

class HttpError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}
const bad = (msg) => new HttpError(400, msg);

const MAX_ENTRY_MIN = 16 * 60;
const nowIso = () => { const d = new Date(); d.setSeconds(0, 0); return d.toISOString(); };

function kimaiLocked(row) { return row.source === 'kimai' && getSetting('kimai_enabled', '0') === '1'; }

/* ---------- Darstellung ---------- */
function view(row) {
  const s = U.localParts(row.start_ts);
  const e = row.end_ts ? U.localParts(row.end_ts) : null;
  const gross = row.end_ts ? grossMinutes(row.start_ts, row.end_ts) : null;
  const net = gross == null ? null : Math.max(0, gross - row.pause_min);
  const recorded = Date.parse(row.created_ts);
  const lateDays = row.end_ts && !['live', 'offline', 'kimai'].includes(row.source)
    ? Math.floor((recorded - Date.parse(row.end_ts)) / 86400000) : 0;
  return {
    id: row.id, orgId: row.org_id, personId: row.person_id, date: s.date, start: s.time,
    end: e ? e.time : null, endDate: e ? e.date : null, pauseMin: row.pause_min, pauseAuto: !!row.pause_auto,
    source: row.source, note: row.note, open: !row.end_ts, grossMin: gross, netMin: net,
    recordedAt: row.created_ts, late: lateDays > 7, lateDays: Math.max(0, lateDays),
    locked: kimaiLocked(row), kimaiId: row.kimai_id, areaId: row.area_id || null, shiftId: row.shift_id || null,
  };
}

function monthBounds(ym) {
  const [from, to] = U.monthRange(ym);
  return [U.localToIso(from, '00:00'), U.localToIso(to, '00:00')];
}

function listEntries(orgId, ym, personId) {
  const [a, b] = monthBounds(ym);
  const rows = personId
    ? db.prepare('SELECT * FROM time_entries WHERE org_id=? AND person_id=? AND start_ts>=? AND start_ts<? ORDER BY start_ts').all(orgId, personId, a, b)
    : db.prepare('SELECT * FROM time_entries WHERE org_id=? AND start_ts>=? AND start_ts<? ORDER BY person_id, start_ts').all(orgId, a, b);
  return rows.map(view);
}

function totals(list) {
  let net = 0; const days = new Set(); let open = 0; let autoPause = 0;
  for (const e of list) {
    if (e.open) { open++; continue; }
    net += e.netMin; days.add(e.date);
    if (e.pauseAuto && e.pauseMin) autoPause++;
  }
  return { netMin: net, days: days.size, entries: list.length, open, autoPause };
}

/* ---------- Versandsperre ---------- */
function sentInfo(orgId, ym, personId) {
  return db.prepare("SELECT ts FROM sends WHERE org_id=? AND month=? AND status='ok' AND (person_id IS NULL OR person_id=?) ORDER BY id DESC LIMIT 1").get(orgId, ym, personId) || null;
}

/* ---------- Prüfungen ---------- */
function assertNoOverlap(orgId, personId, startIso, endIso, ignoreId) {
  const r = db.prepare(`SELECT id FROM time_entries WHERE org_id=? AND person_id=? AND id<>? AND start_ts<? AND COALESCE(end_ts,'9999-12-31T00:00:00.000Z')>?`)
    .get(orgId, personId, ignoreId || 0, endIso || '9999-12-31T00:00:00.000Z', startIso);
  if (r) throw bad('Die Zeit überschneidet sich mit einer anderen Buchung.');
}

function autoPause(orgId, personId, startIso, endIso) {
  return breakFor(grossMinutes(startIso, endIso), rulesFor(orgId, personId));
}

function parseTimes(d) {
  if (!U.isDate(d.date)) throw bad('Bitte ein gültiges Datum angeben.');
  if (!U.isTime(d.start) || !U.isTime(d.end)) throw bad('Bitte Beginn und Ende als Uhrzeit angeben (HH:MM).');
  const startIso = U.localToIso(d.date, d.start);
  let endDate = d.date;
  if (d.end <= d.start) endDate = U.addDays(d.date, 1); // über Mitternacht
  const endIso = U.localToIso(endDate, d.end);
  const gross = grossMinutes(startIso, endIso);
  if (gross <= 0) throw bad('Das Ende muss nach dem Beginn liegen.');
  if (gross > MAX_ENTRY_MIN) throw bad('Eine einzelne Buchung darf höchstens 16 Stunden lang sein.');
  if (Date.parse(endIso) > Date.now() + 5 * 60000) throw bad('Das Ende liegt in der Zukunft. Buchungen sind nur für vergangene Zeiten möglich.');
  return { startIso, endIso, gross };
}

function parsePause(v, gross) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 600) throw bad('Die Pause muss in ganzen Minuten angegeben werden.');
  if (n >= gross) throw bad('Die Pause ist länger als die Anwesenheit.');
  return n;
}

/** Bereich prüfen: null/leer = ohne Bereich, sonst ein aktiver Bereich dieser Firma. */
function areaId(orgId, v) {
  if (v === undefined || v === null || v === '') return null;
  const id = Number(v);
  if (!db.prepare('SELECT 1 FROM areas WHERE org_id=? AND id=? AND active=1').get(orgId, id)) throw bad('Diesen Bereich gibt es nicht (mehr).');
  return id;
}

/* ---------- Live ---------- */
function openEntry(orgId, personId) {
  return db.prepare('SELECT * FROM time_entries WHERE org_id=? AND person_id=? AND end_ts IS NULL ORDER BY id DESC LIMIT 1').get(orgId, personId) || null;
}

/**
 * Zeitpunkt eines Stempels. Ohne Angabe: jetzt. Mit Angabe: ein Stempel, den die App ohne Netz gespeichert hat
 * und jetzt nachreicht – höchstens 48 Stunden alt, nicht in der Zukunft, gekennzeichnet als „offline“.
 */
const OFFLINE_MAX_H = 48;
function stampTime(at) {
  if (!at) return { iso: nowIso(), offline: false };
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) throw bad('Ungültige Stempelzeit.');
  if (ms > Date.now() + 2 * 60000) throw bad('Die Stempelzeit liegt in der Zukunft. Bitte die Uhrzeit am Handy prüfen.');
  if (ms < Date.now() - OFFLINE_MAX_H * 3600000) throw bad(`Offline-Stempel, die älter als ${OFFLINE_MAX_H} Stunden sind, werden nicht angenommen. Bitte die Zeit nachtragen.`);
  const d = new Date(ms); d.setSeconds(0, 0);
  return { iso: d.toISOString(), offline: true };
}

function startLive(ctx, orgId, personId, area, at) {
  return tx(() => {
    const t = stampTime(at);
    if (t.offline) { // doppelt gesendet (Antwort ging verloren)? Dann die vorhandene Buchung liefern.
      const dup = db.prepare('SELECT * FROM time_entries WHERE org_id=? AND person_id=? AND start_ts=?').get(orgId, personId, t.iso);
      if (dup) return view(dup);
    }
    if (openEntry(orgId, personId)) throw bad('Es läuft bereits eine Buchung.');
    assertNoOverlap(orgId, personId, t.iso, null, 0);
    const info = db.prepare('INSERT INTO time_entries(org_id,person_id,start_ts,pause_min,pause_auto,source,area_id,created_ts,created_by,updated_ts,updated_by) VALUES(?,?,?,0,1,?,?,?,?,?,?)')
      .run(orgId, personId, t.iso, t.offline ? 'offline' : 'live', areaId(orgId, area), new Date().toISOString(), ctx.person.id, new Date().toISOString(), ctx.person.id);
    const row = db.prepare('SELECT * FROM time_entries WHERE id=?').get(Number(info.lastInsertRowid));
    audit(ctx, t.offline ? 'start_offline' : 'start', { orgId, entryId: row.id, subjectPersonId: personId, next: view(row) });
    return view(row);
  });
}

function stopLive(ctx, orgId, personId, at) {
  return tx(() => {
    const t = stampTime(at);
    const row = openEntry(orgId, personId);
    if (!row && t.offline) {
      const dup = db.prepare('SELECT * FROM time_entries WHERE org_id=? AND person_id=? AND end_ts=?').get(orgId, personId, t.iso);
      if (dup) return view(dup);
    }
    if (!row) throw bad('Es läuft keine Buchung.');
    const end = t.iso;
    if (grossMinutes(row.start_ts, end) < 1) throw bad('Die Buchung ist noch keine Minute lang. Bitte kurz warten.');
    if (grossMinutes(row.start_ts, end) > MAX_ENTRY_MIN) throw bad('Die Buchung läuft länger als 16 Stunden und muss korrigiert werden. Bitte unter "Meine Zeiten" Beginn und Ende eintragen.');
    const pause = autoPause(orgId, personId, row.start_ts, end);
    const old = view(row);
    db.prepare('UPDATE time_entries SET end_ts=?, pause_min=?, pause_auto=1, source=?, updated_ts=?, updated_by=? WHERE id=?').run(end, pause, t.offline ? 'offline' : row.source, new Date().toISOString(), ctx.person.id, row.id);
    const fresh = db.prepare('SELECT * FROM time_entries WHERE id=?').get(row.id);
    audit(ctx, t.offline ? 'stop_offline' : 'stop', { orgId, entryId: row.id, subjectPersonId: personId, old, next: view(fresh) });
    return view(fresh);
  });
}

/** Bereich der laufenden Buchung ändern (z. B. gleich nach dem Einstempeln am falschen Tag vertippt). */
function setRunningArea(ctx, orgId, personId, area) {
  return tx(() => {
    const row = openEntry(orgId, personId);
    if (!row) throw bad('Es läuft keine Buchung.');
    const old = view(row);
    db.prepare('UPDATE time_entries SET area_id=?, updated_ts=?, updated_by=? WHERE id=?').run(areaId(orgId, area), new Date().toISOString(), ctx.person.id, row.id);
    const fresh = db.prepare('SELECT * FROM time_entries WHERE id=?').get(row.id);
    audit(ctx, 'edit', { orgId, entryId: row.id, subjectPersonId: personId, old, next: view(fresh) });
    return view(fresh);
  });
}

/* ---------- Nachtrag, Bearbeiten, Löschen ---------- */
function addManual(ctx, orgId, personId, d, source) {
  return tx(() => {
    const t = parseTimes(d);
    assertNoOverlap(orgId, personId, t.startIso, t.endIso, 0);
    const manual = parsePause(d.pause, t.gross);
    const pause = manual == null ? autoPause(orgId, personId, t.startIso, t.endIso) : manual;
    const nowStr = new Date().toISOString();
    const info = db.prepare('INSERT INTO time_entries(org_id,person_id,start_ts,end_ts,pause_min,pause_auto,source,note,area_id,shift_id,created_ts,created_by,updated_ts,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(orgId, personId, t.startIso, t.endIso, pause, manual == null ? 1 : 0, source || 'nachtrag', U.cleanText(d.note, 200), areaId(orgId, d.areaId), d.shiftId || null, nowStr, ctx.person.id, nowStr, ctx.person.id);
    const row = db.prepare('SELECT * FROM time_entries WHERE id=?').get(Number(info.lastInsertRowid));
    const ym = U.monthOf(U.localParts(row.start_ts).date);
    audit(ctx, sentInfo(orgId, ym, personId) ? 'add_after_send' : 'add', { orgId, entryId: row.id, subjectPersonId: personId, next: view(row) });
    return view(row);
  });
}

function loadEntry(orgId, id) {
  const row = db.prepare('SELECT * FROM time_entries WHERE id=? AND org_id=?').get(id, orgId);
  if (!row) throw new HttpError(404, 'Buchung nicht gefunden');
  return row;
}

/** Darf der Aufrufer die Buchung ändern? Mitarbeiter nur eigene, solange der Monat nicht versendet ist. */
function assertCanEdit(access, ctx, row) {
  if (kimaiLocked(row)) throw new HttpError(409, 'Diese Buchung kommt aus Kimai und ist schreibgeschützt, solange die Kimai-Anbindung aktiv ist.');
  const ym = U.monthOf(U.localParts(row.start_ts).date);
  const sent = sentInfo(row.org_id, ym, row.person_id);
  if (access.role === 'admin') return { sent: !!sent };
  if (row.person_id !== ctx.person.id) throw new HttpError(403, 'Das ist nicht deine Buchung.');
  if (sent) throw new HttpError(409, 'Dieser Monat wurde bereits an die Lohnbuchhaltung gesendet. Änderungen bitte über die Verwaltung.');
  return { sent: false };
}

function updateEntry(access, ctx, orgId, id, d) {
  return tx(() => {
    const row = loadEntry(orgId, id);
    const { sent } = assertCanEdit(access, ctx, row);
    const cur = view(row);
    const merged = {
      date: d.date !== undefined ? d.date : cur.date,
      start: d.start !== undefined ? d.start : cur.start,
      end: d.end !== undefined ? d.end : cur.end,
    };
    if (!merged.end) throw bad('Die laufende Buchung bitte zuerst beenden.');
    const t = parseTimes(merged);
    assertNoOverlap(orgId, row.person_id, t.startIso, t.endIso, row.id);
    let manual = null; let pauseAuto = 1;
    if (d.pause !== undefined && d.pause !== null && d.pause !== '') { manual = parsePause(d.pause, t.gross); pauseAuto = 0; }
    else if (d.pause === undefined && !row.pause_auto) { manual = parsePause(row.pause_min, t.gross); pauseAuto = 0; }
    const pause = manual == null ? autoPause(orgId, row.person_id, t.startIso, t.endIso) : manual;
    const note = d.note !== undefined ? U.cleanText(d.note, 200) : row.note;
    const area = d.areaId !== undefined ? (d.areaId === row.area_id ? row.area_id : areaId(orgId, d.areaId)) : row.area_id;
    db.prepare('UPDATE time_entries SET start_ts=?, end_ts=?, pause_min=?, pause_auto=?, note=?, area_id=?, updated_ts=?, updated_by=? WHERE id=?')
      .run(t.startIso, t.endIso, pause, pauseAuto, note, area, new Date().toISOString(), ctx.person.id, row.id);
    const fresh = db.prepare('SELECT * FROM time_entries WHERE id=?').get(row.id);
    audit(ctx, sent ? 'edit_after_send' : 'edit', { orgId, entryId: row.id, subjectPersonId: row.person_id, old: cur, next: view(fresh) });
    return view(fresh);
  });
}

function deleteEntry(access, ctx, orgId, id) {
  return tx(() => {
    const row = loadEntry(orgId, id);
    const { sent } = assertCanEdit(access, ctx, row);
    audit(ctx, sent ? 'delete_after_send' : 'delete', { orgId, entryId: row.id, subjectPersonId: row.person_id, old: view(row) });
    db.prepare('DELETE FROM time_entries WHERE id=?').run(row.id);
  });
}

/** Pausen aller Einträge einer Person im Monat neu berechnen (nur automatische). */
function recomputeAutoBreaks(ctx, orgId, ym) {
  const [a, b] = monthBounds(ym);
  let n = 0;
  tx(() => {
    for (const row of db.prepare('SELECT * FROM time_entries WHERE org_id=? AND start_ts>=? AND start_ts<? AND end_ts IS NOT NULL AND pause_auto=1').all(orgId, a, b)) {
      if (kimaiLocked(row)) continue;
      const p = autoPause(orgId, row.person_id, row.start_ts, row.end_ts);
      if (p !== row.pause_min) {
        db.prepare('UPDATE time_entries SET pause_min=?, updated_ts=?, updated_by=? WHERE id=?').run(p, new Date().toISOString(), ctx.person.id, row.id);
        audit(ctx, 'recompute_break', { orgId, entryId: row.id, subjectPersonId: row.person_id, old: { pauseMin: row.pause_min }, next: { pauseMin: p } });
        n++;
      }
    }
  });
  return n;
}

module.exports = {
  HttpError, bad, view, listEntries, totals, sentInfo, startLive, stopLive, setRunningArea, addManual, updateEntry, deleteEntry,
  openEntry, recomputeAutoBreaks, monthBounds, areaId, autoPause, kimaiLocked, loadEntry, nowIso,
};

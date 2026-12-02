'use strict';
/* Hinweise per Push (alle 5 Minuten geprüft, jeder Hinweis nur einmal):
 * neue Einteilung, Schicht begonnen aber nicht eingestempelt, vergessen auszustempeln, Minijob-Grenze (an die Verwaltung). */
const { db, getSetting, setSetting, orgSettings } = require('./db');
const U = require('./util');
const P = require('./planner');
const E = require('./earn');
const PUSH = require('./push');

db.exec('CREATE TABLE IF NOT EXISTS notices (key TEXT PRIMARY KEY, ts TEXT NOT NULL)');
const seen = (k) => !!db.prepare('SELECT 1 FROM notices WHERE key=?').get(k);
const mark = (k) => db.prepare('INSERT OR IGNORE INTO notices(key,ts) VALUES(?,?)').run(k, new Date().toISOString());
const mins = P.mins;
const dayShort = (d) => `${U.WD[U.weekday(d)]} ${d.slice(8, 10)}.${d.slice(5, 7)}.`;

/** Arten, die jeder für sich abschalten kann. */
const KINDS = ['plan', 'missed', 'forgot', 'limit'];
const wants = (pid, kind) => !(db.prepare('SELECT notify_off FROM persons WHERE id=?').get(pid) || { notify_off: '' }).notify_off.split(',').includes(kind);

const FORGOT_AFTER_END = 60; // Minuten nach Schichtende
const FORGOT_NO_SHIFT = 10 * 60; // ohne Schicht: nach 10 Stunden
const MISSED_AFTER = 30; // Minuten nach Schichtbeginn

async function tick(now = new Date()) {
  const loc = U.localParts(now.toISOString()); const nowMin = mins(loc.time); const today = loc.date;
  const firstRun = getSetting('notify_init') !== '1';
  const out = [];
  for (const o of db.prepare("SELECT id FROM orgs WHERE kind='firma' AND active=1").all()) {
    const planner = orgSettings(o.id).planner_enabled === '1';
    const mem = new Map(P.members(o.id).filter((m) => m.active).map((m) => [m.id, m]));
    if (planner) {
      P.upcoming(o.id);
      // 1. Neue Einteilungen (gesammelt je Person)
      const fresh = new Map();
      for (const r of db.prepare(`SELECT s.*, a.name AS area, a.early_min, x.person_id FROM shift_assign x JOIN shifts s ON s.id=x.shift_id JOIN areas a ON a.id=s.area_id
        WHERE s.org_id=? AND s.date>=? AND s.cancelled=0 ORDER BY s.date, s.start`).all(o.id, today)) {
        const k = `a|${r.id}|${r.person_id}`;
        if (seen(k) || !mem.has(r.person_id)) continue;
        mark(k);
        if (firstRun) continue;
        if (!fresh.has(r.person_id)) fresh.set(r.person_id, []);
        fresh.get(r.person_id).push(`${dayShort(r.date)} ${r.area} ${P.timesFor(r, mem.get(r.person_id)).start}`);
      }
      for (const [pid, l] of fresh) out.push([pid, { title: 'Neu im Dienstplan', body: `Du bist eingeteilt: ${l.slice(0, 3).join(', ')}${l.length > 3 ? ` (+${l.length - 3} weitere)` : ''}`, url: '/#plan', tag: 'plan', kind: 'plan' }]);
      // 2. Schicht hat begonnen, aber nicht eingestempelt
      for (const r of db.prepare(`SELECT s.*, a.name AS area, a.early_min, x.person_id FROM shift_assign x JOIN shifts s ON s.id=x.shift_id JOIN areas a ON a.id=s.area_id
        WHERE s.org_id=? AND s.date=? AND s.cancelled=0`).all(o.id, today)) {
        const m = mem.get(r.person_id); if (!m) continue;
        const t = P.timesFor(r, m);
        if (nowMin < mins(t.start) + MISSED_AFTER || nowMin > mins(r.end) || seen(`m|${r.id}|${r.person_id}`)) continue;
        const has = db.prepare('SELECT 1 FROM time_entries WHERE org_id=? AND person_id=? AND (end_ts IS NULL OR shift_id=? OR start_ts>=?) LIMIT 1')
          .get(o.id, r.person_id, r.id, U.localToIso(today, t.start));
        mark(`m|${r.id}|${r.person_id}`);
        if (!has && !firstRun) out.push([r.person_id, { title: 'Schon eingestempelt?', body: `Deine Schicht ${r.area} hat um ${t.start} Uhr begonnen. Tippe hier, um einzustempeln.`, url: '/#zeit', tag: 'stempel', kind: 'missed' }]);
      }
    }
    // 3. Vergessen auszustempeln
    for (const e of db.prepare('SELECT * FROM time_entries WHERE org_id=? AND end_ts IS NULL').all(o.id)) {
      if (seen(`f|${e.id}`)) continue;
      const run = (now.getTime() - Date.parse(e.start_ts)) / 60000;
      const s = U.localParts(e.start_ts);
      const shift = planner ? db.prepare(`SELECT s.* FROM shift_assign x JOIN shifts s ON s.id=x.shift_id WHERE x.person_id=? AND s.org_id=? AND s.date=? AND s.cancelled=0 AND s.end>? ORDER BY s.end DESC LIMIT 1`)
        .get(e.person_id, o.id, s.date, s.time) : null;
      const due = shift && s.date === today ? nowMin >= mins(shift.end) + FORGOT_AFTER_END : run >= FORGOT_NO_SHIFT;
      if (!due) continue;
      mark(`f|${e.id}`);
      if (!firstRun) out.push([e.person_id, { title: 'Noch eingestempelt', body: `Du bist seit ${s.date === today ? '' : dayShort(s.date) + ' '}${s.time} Uhr eingestempelt. Vergessen auszustempeln? Tippe hier.`, url: '/#zeit', tag: 'stempel', kind: 'forgot' }]);
    }
    // 4. Minijob-Grenze: Verwaltung informieren (je Person, Monat und Stufe einmal)
    const ym = today.slice(0, 7);
    const admins = db.prepare("SELECT person_id FROM members WHERE org_id=? AND role='admin' AND active=1").all(o.id).map((r) => r.person_id);
    for (const [pid, r] of E.statusMap(o.id, ym, planner ? P.plannedMinutes(o.id).get(ym) : null)) {
      if (!r.minijob || r.level !== 'over' || !mem.has(pid)) continue;
      const k = `l|${o.id}|${pid}|${ym}`;
      if (seen(k)) continue;
      mark(k);
      if (!firstRun) admins.forEach((a) => out.push([a, { title: 'Minijob-Grenze', body: `${mem.get(pid).name}: ${r.text}`, url: '/#monat', tag: `grenze-${pid}`, kind: 'limit' }]));
    }
  }
  if (firstRun) setSetting('notify_init', '1');
  db.prepare('DELETE FROM notices WHERE ts<?').run(new Date(now.getTime() - 120 * 86400000).toISOString());
  let sent = 0;
  for (const [pid, { kind, ...msg }] of out) if (wants(pid, kind)) sent += await PUSH.send(pid, msg);
  return { messages: out.length, sent };
}

module.exports = { tick, KINDS };

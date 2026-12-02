'use strict';
/* Dienstplan: Bereiche (z. B. Hofladen, Markt), wiederkehrende Schichten, Zusagen und Einteilung. */
const { db, tx, orgSettings, setOrgSetting, dropCaches } = require('./db');
const U = require('./util');
const { rulesFor, breakFor } = require('./breaks');
const E = require('./earn');

const pad = (n) => String(n).padStart(2, '0');
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m) => { const x = ((m % 1440) + 1440) % 1440; return `${pad(Math.floor(x / 60))}:${pad(x % 60)}`; };
const durMin = (s, e) => { const d = mins(e) - mins(s); return d > 0 ? d : d + 1440; };

function cfg(orgId) {
  const s = orgSettings(orgId);
  return {
    weeks: Math.min(12, Math.max(1, Number(s.weeks_ahead) || 6)),
    retentionDays: Math.max(14, Math.min(730, Number(s.retentionDays) || 90)),
    fromHof: s.fromHof === '1', leadLabel: s.lead_label || 'Schichtleitung',
  };
}

/* ---------- Bereiche ---------- */
function areas(orgId, withInactive) {
  return db.prepare(`SELECT id, name, sort, active, need, lead_required, early_min, cost_center FROM areas WHERE org_id=? ${withInactive ? '' : 'AND active=1'} ORDER BY sort, name COLLATE NOCASE`).all(orgId)
    .map((a) => ({ id: a.id, name: a.name, sort: a.sort, active: !!a.active, need: a.need, leadRequired: !!a.lead_required, earlyMin: a.early_min, costCenter: a.cost_center }));
}
function area(orgId, id) {
  return db.prepare('SELECT * FROM areas WHERE org_id=? AND id=?').get(orgId, id) || null;
}
function templates(orgId) {
  return db.prepare('SELECT id, area_id AS areaId, weekday, start, end, need FROM shift_templates WHERE org_id=? ORDER BY area_id, weekday=0, weekday, start').all(orgId);
}

/* ---------- Schichten aus den Vorlagen erzeugen (höchstens einmal am Tag je Firma) ---------- */
const ensured = new Map();
function ensureShifts(orgId) {
  const key = U.today() + '|' + cfg(orgId).weeks;
  if (ensured.get(orgId) === key) return;
  const tpls = db.prepare('SELECT t.* FROM shift_templates t JOIN areas a ON a.id=t.area_id WHERE t.org_id=? AND a.active=1').all(orgId);
  const ins = db.prepare('INSERT OR IGNORE INTO shifts(org_id,area_id,date,start,end,need,tpl_id) VALUES(?,?,?,?,?,?,?)');
  const t = U.today(); const n = cfg(orgId).weeks * 7;
  if (tpls.length) {
    tx(() => {
      for (let i = 0; i < n; i++) {
        const d = U.addDays(t, i); const wd = U.weekday(d);
        for (const p of tpls) if (p.weekday === wd) ins.run(orgId, p.area_id, d, p.start, p.end, p.need, p.id);
      }
    });
  }
  ensured.set(orgId, key);
}
const invalidate = (orgId) => ensured.delete(orgId);

/** Wiederkehrende Schichten eines Bereichs ersetzen. Bestehende mit gleicher Zeit bleiben erhalten (mit ihren Zusagen). */
function saveTemplates(orgId, areaId, list) {
  const t = U.today();
  tx(() => {
    const old = db.prepare('SELECT * FROM shift_templates WHERE org_id=? AND area_id=?').all(orgId, areaId);
    const k = (x) => `${x.weekday}|${x.start}|${x.end}`;
    const want = new Map(list.map((x) => [k(x), x]));
    for (const o of old) {
      const w = want.get(k(o));
      if (w) {
        if (w.need !== o.need) {
          db.prepare('UPDATE shift_templates SET need=? WHERE id=?').run(w.need, o.id);
          db.prepare('UPDATE shifts SET need=? WHERE tpl_id=? AND date>=? AND need=?').run(w.need, o.id, t, o.need);
        }
        want.delete(k(o));
      } else {
        // Künftige Schichten ohne Zusagen und Einteilung entfallen, die übrigen bleiben als Einzelschicht stehen.
        db.prepare(`DELETE FROM shifts WHERE tpl_id=? AND date>=? AND id NOT IN (SELECT shift_id FROM shift_avail) AND id NOT IN (SELECT shift_id FROM shift_assign)`).run(o.id, t);
        db.prepare('UPDATE shifts SET tpl_id=NULL WHERE tpl_id=?').run(o.id);
        db.prepare('DELETE FROM shift_templates WHERE id=?').run(o.id);
      }
    }
    const ins = db.prepare('INSERT INTO shift_templates(org_id,area_id,weekday,start,end,need) VALUES(?,?,?,?,?,?)');
    for (const x of want.values()) ins.run(orgId, areaId, x.weekday, x.start, x.end, x.need);
  });
  invalidate(orgId);
}

/* ---------- Schichten lesen ---------- */
const SHIFT_SQL = `SELECT s.*, a.name AS area, a.lead_required, a.early_min FROM shifts s JOIN areas a ON a.id=s.area_id
  WHERE s.org_id=? AND s.cancelled=0 AND s.date>=? AND s.date<=? ORDER BY s.date, s.start, a.sort, a.name`;
function shiftView(r) {
  return { id: r.id, date: r.date, start: r.start, end: r.end, need: r.need, note: r.note, areaId: r.area_id, area: r.area,
    lead: !!r.lead_required, earlyMin: r.early_min, repeat: r.tpl_id != null };
}
function horizon(orgId) { return [U.today(), U.addDays(U.today(), cfg(orgId).weeks * 7 - 1)]; }
function upcoming(orgId) { ensureShifts(orgId); const [a, b] = horizon(orgId); return db.prepare(SHIFT_SQL).all(orgId, a, b); }
function loadShift(orgId, id) {
  return db.prepare('SELECT s.*, a.name AS area, a.lead_required, a.early_min FROM shifts s JOIN areas a ON a.id=s.area_id WHERE s.org_id=? AND s.id=? AND s.cancelled=0').get(orgId, id) || null;
}

/** Beginn und Ende einer Schicht für eine Person: Wer vom Betrieb aus mitfährt, beginnt früher. */
function timesFor(shift, member) {
  const early = member && member.anreise === 'hof' ? shift.early_min || 0 : 0;
  return { start: hhmm(mins(shift.start) - early), end: shift.end };
}

/** Bereiche (Teams), denen eine Person zugeordnet ist. Leer = alle Bereiche. */
function areasOf(orgId, personId) {
  return db.prepare('SELECT area_id FROM member_areas WHERE org_id=? AND person_id=?').all(orgId, personId).map((r) => r.area_id);
}
function teamMap(orgId) {
  const m = new Map();
  db.prepare('SELECT person_id, area_id FROM member_areas WHERE org_id=?').all(orgId).forEach((r) => { if (!m.has(r.person_id)) m.set(r.person_id, []); m.get(r.person_id).push(r.area_id); });
  return m;
}
const inTeam = (team, pid, areaId) => { const l = team.get(pid); return !l || !l.length || l.includes(areaId); };

function members(orgId) {
  return db.prepare(`SELECT p.id, p.name, m.hanger, m.anreise, m.active, m.role, m.minijob, m.pnr, p.last_seen, p.login, p.oidc_sub
    FROM members m JOIN persons p ON p.id=m.person_id WHERE m.org_id=? ORDER BY p.name COLLATE NOCASE`).all(orgId);
}
function peopleOf(orgId) {
  const team = teamMap(orgId);
  const ex = new Set(db.prepare('SELECT person_id FROM members WHERE org_id=? AND no_export=1').all(orgId).map((r) => r.person_id));
  return members(orgId).map((p) => ({
    areas: team.get(p.id) || [], noExport: ex.has(p.id),
    id: p.id, name: p.name, hanger: !!p.hanger, anreise: p.anreise, active: !!p.active, role: p.role, minijob: !!p.minijob, pnr: p.pnr,
    oidc: !!p.oidc_sub, lastSeen: p.last_seen, hasLogin: !!p.login,
  }));
}

function assignMap(orgId, from) {
  const plan = {};
  db.prepare('SELECT x.shift_id, x.person_id FROM shift_assign x JOIN shifts s ON s.id=x.shift_id WHERE s.org_id=? AND s.date>=? AND s.cancelled=0').all(orgId, from)
    .forEach((r) => { (plan[r.shift_id] = plan[r.shift_id] || []).push(r.person_id); });
  return plan;
}

/** Geplante, noch nicht gebuchte Arbeitsminuten je Person und Monat (ab heute). */
function plannedMinutes(orgId) {
  const byMonth = new Map();
  const mem = new Map(members(orgId).map((m) => [m.id, m]));
  const rows = db.prepare(`SELECT s.*, x.person_id FROM shift_assign x JOIN shifts s ON s.id=x.shift_id JOIN areas a ON a.id=s.area_id
    WHERE s.org_id=? AND s.date>=? AND s.cancelled=0`).all(orgId, U.today());
  for (const r of rows) {
    const t = timesFor(r, mem.get(r.person_id));
    const g = durMin(t.start, t.end);
    const net = g - breakFor(g, rulesFor(orgId, r.person_id));
    const ym = r.date.slice(0, 7);
    if (!byMonth.has(ym)) byMonth.set(ym, new Map());
    const m = byMonth.get(ym); m.set(r.person_id, (m.get(r.person_id) || 0) + net);
  }
  return byMonth;
}

/** Ampel zur Verdienstgrenze je Monat, in dem geplant ist (nur für die Verwaltung). */
function limits(orgId, shifts) {
  const planned = plannedMinutes(orgId);
  const months = [...new Set(shifts.map((s) => s.date.slice(0, 7)))];
  const out = {};
  for (const ym of months) {
    const m = {};
    for (const [pid, r] of E.statusMap(orgId, ym, planned.get(ym))) if (r.minijob && r.level !== 'ok') m[pid] = { level: r.level, text: r.text };
    out[ym] = m;
  }
  return out;
}

function adminState(orgId) {
  const list = upcoming(orgId);
  const from = U.today();
  const avail = {};
  db.prepare('SELECT v.shift_id, v.person_id, v.ok FROM shift_avail v JOIN shifts s ON s.id=v.shift_id WHERE s.org_id=? AND s.date>=?').all(orgId, from)
    .forEach((r) => { (avail[r.shift_id] = avail[r.shift_id] || {})[r.person_id] = !!r.ok; });
  const c = cfg(orgId);
  // Vergangene Schichten (7 Tage), bei denen noch nicht alle Eingeteilten eine Buchung haben
  const now = U.localParts(new Date().toISOString());
  const open = db.prepare(`SELECT s.*, a.name AS area, a.lead_required, a.early_min,
      (SELECT COUNT(*) FROM shift_assign x WHERE x.shift_id=s.id AND NOT EXISTS (SELECT 1 FROM time_entries t WHERE t.shift_id=s.id AND t.person_id=x.person_id)) AS missing
    FROM shifts s JOIN areas a ON a.id=s.area_id WHERE s.org_id=? AND s.cancelled=0 AND s.date>=? AND s.date<=? ORDER BY s.date, s.start`).all(orgId, U.addDays(from, -7), from)
    .filter((r) => r.missing > 0 && (r.date < now.date || r.end <= now.time)).map((r) => ({ ...shiftView(r), missing: r.missing }));
  return {
    today: from, shifts: list.map(shiftView), unbooked: open, people: peopleOf(orgId), avail, plan: assignMap(orgId, U.addDays(from, -7)),
    areas: areas(orgId), limits: limits(orgId, list), settings: { leadLabel: c.leadLabel, weeks: c.weeks },
  };
}

function personState(orgId, personId) {
  const list = upcoming(orgId);
  const mem = db.prepare('SELECT anreise FROM members WHERE org_id=? AND person_id=?').get(orgId, personId);
  const avail = {};
  db.prepare('SELECT v.shift_id, v.ok FROM shift_avail v JOIN shifts s ON s.id=v.shift_id WHERE s.org_id=? AND v.person_id=? AND s.date>=?').all(orgId, personId, U.today())
    .forEach((r) => { avail[r.shift_id] = !!r.ok; });
  const mine = new Set(db.prepare('SELECT x.shift_id FROM shift_assign x JOIN shifts s ON s.id=x.shift_id WHERE s.org_id=? AND x.person_id=? AND s.date>=?').all(orgId, personId, U.today()).map((r) => r.shift_id));
  const my = areasOf(orgId, personId);
  return {
    shifts: list.filter((s) => !my.length || my.includes(s.area_id) || mine.has(s.id)).map((s) => ({ ...shiftView(s), ...timesFor(s, mem), assigned: mine.has(s.id) })),
    avail, retentionDays: cfg(orgId).retentionDays,
  };
}

/* ---------- Ändern ---------- */
function setAvailability(orgId, personId, shiftId, ok) {
  if (ok === null) db.prepare('DELETE FROM shift_avail WHERE shift_id=? AND person_id=?').run(shiftId, personId);
  else db.prepare('INSERT INTO shift_avail(shift_id,person_id,ok) VALUES(?,?,?) ON CONFLICT(shift_id,person_id) DO UPDATE SET ok=excluded.ok').run(shiftId, personId, ok ? 1 : 0);
}
function setAssign(orgId, shiftId, personIds) {
  tx(() => {
    db.prepare('DELETE FROM shift_assign WHERE shift_id=?').run(shiftId);
    const ins = db.prepare('INSERT OR IGNORE INTO shift_assign(shift_id,person_id) VALUES(?,?)');
    const isMember = db.prepare('SELECT 1 FROM members WHERE org_id=? AND person_id=?');
    personIds.forEach((pid) => { if (isMember.get(orgId, pid)) ins.run(shiftId, pid); });
  });
}
function addShift(orgId, d) {
  return Number(db.prepare('INSERT INTO shifts(org_id,area_id,date,start,end,need,note) VALUES(?,?,?,?,?,?,?)').run(orgId, d.areaId, d.date, d.start, d.end, d.need, d.note || '').lastInsertRowid);
}
function updateShift(id, d) {
  db.prepare('UPDATE shifts SET start=?, end=?, need=?, note=? WHERE id=?').run(d.start, d.end, d.need, d.note || '', id);
}
/** Wiederkehrende Schichten werden nur abgesagt (sonst entstünden sie neu), einzelne gelöscht. */
function cancelShift(row) {
  if (row.tpl_id != null) { db.prepare('UPDATE shifts SET cancelled=1 WHERE id=?').run(row.id); db.prepare('DELETE FROM shift_assign WHERE shift_id=?').run(row.id); }
  else db.prepare('DELETE FROM shifts WHERE id=?').run(row.id);
}
function clearPlan(orgId) {
  db.prepare('DELETE FROM shift_assign WHERE shift_id IN (SELECT id FROM shifts WHERE org_id=? AND date>=?)').run(orgId, U.today());
}

/**
 * Plan erstellen: verteilt jede künftige Schicht fair auf alle, die zugesagt haben.
 * Wer zuletzt seltener dran war, kommt zuerst; wer zeitgleich schon eingeteilt ist, nicht.
 * Minijobber, die mit der Schicht über ihre Verdienstgrenze kämen, kommen nur zum Zug, wenn sonst niemand kann.
 */
function generatePlan(orgId) {
  const c = cfg(orgId); const t = U.today();
  const list = upcoming(orgId);
  const all = members(orgId).filter((p) => p.active);
  const cnt = {}; all.forEach((p) => { cnt[p.id] = 0; });
  db.prepare('SELECT x.person_id, COUNT(*) c FROM shift_assign x JOIN shifts s ON s.id=x.shift_id WHERE s.org_id=? AND s.date>=? AND s.date<? GROUP BY x.person_id').all(orgId, U.addDays(t, -56), t)
    .forEach((r) => { if (r.person_id in cnt) cnt[r.person_id] = r.c; });
  // Verdienst bis heute je Monat und Lohn, um die Grenze mitzuzählen
  const budget = new Map();
  const money = (pid, ym) => {
    const k = pid + '|' + ym;
    if (!budget.has(k)) {
      const st = E.statusMap(orgId, ym, null, pid).get(pid);
      budget.set(k, st && st.minijob ? { left: st.limit - st.monthCents, wage: st.wage } : null);
    }
    return budget.get(k);
  };
  const availStmt = db.prepare('SELECT person_id FROM shift_avail WHERE shift_id=? AND ok=1');
  const team = teamMap(orgId);
  const ins = db.prepare('INSERT OR IGNORE INTO shift_assign(shift_id,person_id) VALUES(?,?)');
  const busy = new Map(); // date -> [{pid,start,end}]
  tx(() => {
    clearPlan(orgId);
    list.forEach((s, idx) => {
      const ok = new Set(availStmt.all(s.id).map((r) => r.person_id));
      const day = busy.get(s.date) || [];
      const free = (p) => !day.some((b) => b.pid === p.id && mins(b.start) < mins(s.end) && mins(s.start) < mins(b.end));
      const cost = (p) => { const tt = timesFor(s, p); const g = durMin(tt.start, tt.end); return (g - breakFor(g, rulesFor(orgId, p.id))) / 60; };
      const over = (p) => { const b = money(p.id, s.date.slice(0, 7)); return b ? b.left < cost(p) * b.wage : false; };
      const av = all.filter((p) => ok.has(p.id) && free(p) && inTeam(team, p.id, s.area_id));
      const tie = (p) => (p.id * 7919 + idx * 104729) % 1009;
      const best = (l) => l.slice().sort((a, b) => over(a) - over(b) || cnt[a.id] - cnt[b.id] || tie(a) - tie(b))[0];
      const pick = [];
      const take = (p) => { pick.push(p); cnt[p.id]++; const b = money(p.id, s.date.slice(0, 7)); if (b) b.left -= cost(p) * b.wage; };
      if (s.lead_required) {
        let h = av.filter((p) => p.hanger);
        if (c.fromHof) { const hh = h.filter((p) => p.anreise === 'hof'); if (hh.length) h = hh; }
        if (h.length) take(best(h));
      }
      while (pick.length < s.need) {
        const rest = av.filter((p) => !pick.includes(p));
        if (!rest.length) break;
        take(best(rest));
      }
      pick.forEach((p) => { ins.run(s.id, p.id); day.push({ pid: p.id, start: s.start, end: s.end }); });
      busy.set(s.date, day);
    });
  });
}

/** Eingeteilte Schichten der letzten 14 Tage (bis heute), zu denen die Person noch keine passende Buchung hat. */
function pendingFromPlan(orgId, personId) {
  const t = U.today(); const from = U.addDays(t, -14);
  const rows = db.prepare(`SELECT s.*, a.name AS area, a.early_min FROM shift_assign x JOIN shifts s ON s.id=x.shift_id JOIN areas a ON a.id=s.area_id
    WHERE s.org_id=? AND x.person_id=? AND s.date>=? AND s.date<=? AND s.cancelled=0 ORDER BY s.date, s.start`).all(orgId, personId, from, t);
  if (!rows.length) return [];
  const mem = db.prepare('SELECT anreise FROM members WHERE org_id=? AND person_id=?').get(orgId, personId);
  const booked = db.prepare('SELECT start_ts, area_id, shift_id FROM time_entries WHERE org_id=? AND person_id=? AND start_ts>=? AND start_ts<?')
    .all(orgId, personId, U.localToIso(from, '00:00'), U.localToIso(U.addDays(t, 1), '00:00'))
    .map((r) => ({ date: U.localParts(r.start_ts).date, area: r.area_id, shift: r.shift_id }));
  return rows.filter((s) => !booked.some((b) => b.shift === s.id || (b.date === s.date && (b.area == null || b.area === s.area_id))))
    .map((s) => ({ shiftId: s.id, date: s.date, area: s.area, areaId: s.area_id, ...timesFor(s, mem) }));
}

/* ---------- Aufräumen ---------- */
function purge(orgId) {
  db.prepare('DELETE FROM shifts WHERE org_id=? AND date<?').run(orgId, U.addDays(U.today(), -cfg(orgId).retentionDays));
}
function purgeAll() {
  for (const o of db.prepare("SELECT id FROM orgs WHERE kind='firma' AND active=1").all()) purge(o.id);
}

/* ---------- Übernahme des früheren Markt-Planers (einmalig) ---------- */
function migrateLegacy() {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='planner_plan'").get()) return;
  tx(() => {
    for (const o of db.prepare("SELECT id FROM orgs WHERE kind='firma'").all()) {
      const s = orgSettings(o.id);
      const has = db.prepare('SELECT 1 FROM planner_avail WHERE org_id=? UNION ALL SELECT 1 FROM planner_plan WHERE org_id=? LIMIT 1').get(o.id, o.id);
      if (s.planner_enabled !== '1' && !has) continue;
      const start = U.isTime(s.plan_start_direkt) ? s.plan_start_direkt : '06:30';
      const end = U.isTime(s.plan_end) ? s.plan_end : '14:00';
      const early = Math.max(0, mins(start) - mins(U.isTime(s.plan_start_hof) ? s.plan_start_hof : '05:30'));
      const need = Math.max(1, Math.min(20, Number(s.need) || 3));
      const aid = Number(db.prepare('INSERT INTO areas(org_id,name,need,lead_required,early_min) VALUES(?,?,?,?,?)').run(o.id, 'Markt', need, s.hangerRequired === '0' ? 0 : 1, early).lastInsertRowid);
      const tpl = {};
      for (const wd of String(s.market_days || '3,6').split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)) {
        tpl[wd] = Number(db.prepare('INSERT INTO shift_templates(org_id,area_id,weekday,start,end,need) VALUES(?,?,?,?,?,?)').run(o.id, aid, wd, start, end, need).lastInsertRowid);
      }
      const needs = new Map(db.prepare('SELECT date,n FROM planner_need WHERE org_id=?').all(o.id).map((r) => [r.date, r.n]));
      const dates = db.prepare('SELECT date FROM planner_avail WHERE org_id=? UNION SELECT date FROM planner_plan WHERE org_id=? UNION SELECT date FROM planner_need WHERE org_id=?').all(o.id, o.id, o.id).map((r) => r.date);
      for (const d of dates) {
        const sid = Number(db.prepare('INSERT INTO shifts(org_id,area_id,date,start,end,need,tpl_id) VALUES(?,?,?,?,?,?,?)').run(o.id, aid, d, start, end, needs.get(d) || need, tpl[U.weekday(d)] || null).lastInsertRowid);
        for (const a of db.prepare('SELECT person_id, ok FROM planner_avail WHERE org_id=? AND date=?').all(o.id, d)) db.prepare('INSERT OR IGNORE INTO shift_avail(shift_id,person_id,ok) VALUES(?,?,?)').run(sid, a.person_id, a.ok);
        for (const a of db.prepare('SELECT person_id FROM planner_plan WHERE org_id=? AND date=?').all(o.id, d)) db.prepare('INSERT OR IGNORE INTO shift_assign(shift_id,person_id) VALUES(?,?)').run(sid, a.person_id);
        db.prepare('UPDATE time_entries SET area_id=? WHERE org_id=? AND source=? AND area_id IS NULL AND start_ts>=? AND start_ts<?').run(aid, o.id, 'plan', U.localToIso(d, '00:00'), U.localToIso(U.addDays(d, 1), '00:00'));
      }
      setOrgSetting(o.id, 'lead_label', 'Hänger-Fahrer');
      setOrgSetting(o.id, 'planner_enabled', '1');
    }
    db.exec('DROP TABLE planner_avail; DROP TABLE planner_plan; DROP TABLE planner_need;');
    db.prepare("DELETE FROM org_settings WHERE key IN ('market_days','need','hangerRequired','plan_start_hof','plan_start_direkt','plan_end')").run();
  });
  dropCaches();
}
migrateLegacy();

module.exports = {
  cfg, areas, areasOf, area, templates, saveTemplates, invalidate, upcoming, loadShift, shiftView, timesFor, members, peopleOf,
  adminState, personState, setAvailability, setAssign, addShift, updateShift, cancelShift, clearPlan, generatePlan,
  pendingFromPlan, plannedMinutes, purge, purgeAll, durMin, mins,
};

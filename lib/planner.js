'use strict';
const { db, tx, orgSettings, setOrgSetting } = require('./db');
const U = require('./util');

function cfg(orgId) {
  const s = orgSettings(orgId);
  return {
    need: Math.max(1, Math.min(20, Number(s.need) || 3)),
    hangerRequired: s.hangerRequired === '1',
    fromHof: s.fromHof === '1',
    retentionDays: Math.max(14, Math.min(730, Number(s.retentionDays) || 90)),
    marketDays: String(s.market_days).split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6),
    weeks: Math.min(12, Math.max(1, Number(s.weeks_ahead) || 6)),
    planStartHof: s.plan_start_hof, planStartDirekt: s.plan_start_direkt, planEnd: s.plan_end,
  };
}

function marketDays(orgId) {
  const c = cfg(orgId); const t = U.today(); const out = [];
  for (let i = 0; i < c.weeks * 7; i++) {
    const d = U.addDays(t, i);
    if (c.marketDays.includes(U.weekday(d))) out.push(d);
  }
  return out;
}

function members(orgId) {
  return db.prepare(`SELECT p.id, p.name, m.hanger, m.anreise, m.active, m.role, p.token_hash, p.token_created, p.last_seen, p.login
    FROM members m JOIN persons p ON p.id=m.person_id WHERE m.org_id=? ORDER BY p.name COLLATE NOCASE`).all(orgId);
}

function purge(orgId) {
  const limit = U.addDays(U.today(), -cfg(orgId).retentionDays);
  db.prepare('DELETE FROM planner_avail WHERE org_id=? AND date<?').run(orgId, limit);
  db.prepare('DELETE FROM planner_plan WHERE org_id=? AND date<?').run(orgId, limit);
  db.prepare('DELETE FROM planner_need WHERE org_id=? AND date<?').run(orgId, limit);
}
function purgeAll() {
  for (const o of db.prepare("SELECT id FROM orgs WHERE kind='firma' AND active=1").all()) purge(o.id);
}

function generatePlan(orgId) {
  const c = cfg(orgId); const t = U.today();
  const all = members(orgId).filter((p) => p.active);
  const cnt = {}; all.forEach((p) => { cnt[p.id] = 0; });
  db.prepare('SELECT person_id, COUNT(*) c FROM planner_plan WHERE org_id=? AND date>=? AND date<? GROUP BY person_id').all(orgId, U.addDays(t, -56), t)
    .forEach((r) => { if (r.person_id in cnt) cnt[r.person_id] = r.c; });
  const availStmt = db.prepare('SELECT person_id FROM planner_avail WHERE org_id=? AND date=? AND ok=1');
  const needStmt = db.prepare('SELECT n FROM planner_need WHERE org_id=? AND date=?');
  const ins = db.prepare('INSERT OR IGNORE INTO planner_plan(org_id,date,person_id) VALUES(?,?,?)');
  tx(() => {
    db.prepare('DELETE FROM planner_plan WHERE org_id=? AND date>=?').run(orgId, t);
    marketDays(orgId).forEach((d, idx) => {
      const okIds = new Set(availStmt.all(orgId, d).map((r) => r.person_id));
      const av = all.filter((p) => okIds.has(p.id));
      const nr = needStmt.get(orgId, d);
      const n = nr ? nr.n : c.need;
      const tie = (p) => (p.id * 7919 + idx * 104729) % 1009;
      const best = (list) => list.slice().sort((a, b) => cnt[a.id] - cnt[b.id] || tie(a) - tie(b))[0];
      const pick = [];
      if (c.hangerRequired) {
        let h = av.filter((p) => p.hanger);
        if (c.fromHof) { const hh = h.filter((p) => p.anreise === 'hof'); if (hh.length) h = hh; }
        if (h.length) { const b = best(h); pick.push(b); cnt[b.id]++; }
      }
      while (pick.length < n) {
        const rest = av.filter((p) => !pick.includes(p));
        if (!rest.length) break;
        const b = best(rest); pick.push(b); cnt[b.id]++;
      }
      pick.forEach((p) => ins.run(orgId, d, p.id));
    });
  });
}

function peopleOf(orgId) {
  return members(orgId).map((p) => ({
    id: p.id, name: p.name, hanger: !!p.hanger, anreise: p.anreise, active: !!p.active, role: p.role,
    hasLink: !!p.token_hash, linkCreated: p.token_created, lastSeen: p.last_seen, hasLogin: !!p.login,
  }));
}

function adminState(orgId) {
  const ds = marketDays(orgId);
  const from = ds[0] || U.today();
  const c = cfg(orgId);
  const people = peopleOf(orgId);
  const avail = {};
  db.prepare('SELECT person_id,date,ok FROM planner_avail WHERE org_id=? AND date>=?').all(orgId, from).forEach((r) => {
    (avail[r.date] = avail[r.date] || {})[r.person_id] = !!r.ok;
  });
  const plan = {};
  db.prepare('SELECT date,person_id FROM planner_plan WHERE org_id=? AND date>=?').all(orgId, from).forEach((r) => {
    (plan[r.date] = plan[r.date] || []).push(r.person_id);
  });
  const need = {};
  db.prepare('SELECT date,n FROM planner_need WHERE org_id=? AND date>=?').all(orgId, from).forEach((r) => { need[r.date] = r.n; });
  return {
    today: U.today(), days: ds, people, avail, plan, need,
    settings: { need: c.need, hangerRequired: c.hangerRequired, fromHof: c.fromHof, retentionDays: c.retentionDays,
      planStartHof: c.planStartHof, planStartDirekt: c.planStartDirekt, planEnd: c.planEnd },
  };
}

function personState(orgId, personId) {
  const ds = marketDays(orgId);
  const avail = {};
  db.prepare('SELECT date,ok FROM planner_avail WHERE org_id=? AND person_id=?').all(orgId, personId).forEach((r) => { avail[r.date] = !!r.ok; });
  const assigned = db.prepare('SELECT date FROM planner_plan WHERE org_id=? AND person_id=?').all(orgId, personId).map((r) => r.date).filter((d) => ds.includes(d));
  const mem = db.prepare('SELECT anreise FROM members WHERE org_id=? AND person_id=?').get(orgId, personId);
  return { days: ds, avail, assigned, anreise: mem ? mem.anreise : 'direkt', retentionDays: cfg(orgId).retentionDays };
}

/** Markttage in der Vergangenheit (letzte 14 Tage) und heute, an denen die Person eingeteilt war und noch keine Buchung hat. */
function pendingFromPlan(orgId, personId) {
  const t = U.today(); const from = U.addDays(t, -14);
  const days = db.prepare('SELECT date FROM planner_plan WHERE org_id=? AND person_id=? AND date>=? AND date<=? ORDER BY date').all(orgId, personId, from, t).map((r) => r.date);
  const c = cfg(orgId);
  const mem = db.prepare('SELECT anreise FROM members WHERE org_id=? AND person_id=?').get(orgId, personId);
  const start = mem && mem.anreise === 'hof' ? c.planStartHof : c.planStartDirekt;
  if (!days.length) return [];
  // Alle Buchungen des Zeitraums einmal lesen statt eine Abfrage je Tag
  const booked = new Set(db.prepare('SELECT start_ts FROM time_entries WHERE org_id=? AND person_id=? AND start_ts>=? AND start_ts<?')
    .all(orgId, personId, U.localToIso(days[0], '00:00'), U.localToIso(U.addDays(t, 1), '00:00')).map((r) => U.localParts(r.start_ts).date));
  return days.filter((d) => !booked.has(d)).map((d) => ({ date: d, start, end: c.planEnd }));
}

function setAvailability(orgId, personId, date, ok) {
  if (ok === null) db.prepare('DELETE FROM planner_avail WHERE org_id=? AND person_id=? AND date=?').run(orgId, personId, date);
  else db.prepare('INSERT INTO planner_avail(org_id,person_id,date,ok) VALUES(?,?,?,?) ON CONFLICT(org_id,person_id,date) DO UPDATE SET ok=excluded.ok').run(orgId, personId, date, ok ? 1 : 0);
}

function setPlan(orgId, date, personIds) {
  tx(() => {
    db.prepare('DELETE FROM planner_plan WHERE org_id=? AND date=?').run(orgId, date);
    const ins = db.prepare('INSERT OR IGNORE INTO planner_plan(org_id,date,person_id) VALUES(?,?,?)');
    const isMember = db.prepare('SELECT 1 FROM members WHERE org_id=? AND person_id=?');
    personIds.forEach((pid) => { if (isMember.get(orgId, pid)) ins.run(orgId, date, pid); });
  });
}

function setNeed(orgId, date, n) {
  db.prepare('INSERT INTO planner_need(org_id,date,n) VALUES(?,?,?) ON CONFLICT(org_id,date) DO UPDATE SET n=excluded.n').run(orgId, date, n);
}

module.exports = {
  cfg, marketDays, members, peopleOf, purge, purgeAll, generatePlan, adminState, personState, pendingFromPlan,
  setAvailability, setPlan, setNeed, setOrgSetting,
};

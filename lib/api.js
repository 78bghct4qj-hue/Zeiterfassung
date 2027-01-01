'use strict';
const { db, tx, audit, getSetting, orgSettings, setOrgSetting, ORG_DEFAULTS } = require('./db');
const A = require('./auth');
const U = require('./util');
const T = require('./time');
const P = require('./planner');
const E = require('./earn');
const PUSH = require('./push');
const X = require('./export');
const M = require('./mailer');
const K = require('./kimai');
const O = require('./oidc');
const smtp = require('./smtp');
const { seedDefaultRules } = require('./breaks');
const LOGO = require('./logo');
const IMG = require('./image');
const { json, fail, file, readBody, query, redirect } = require('./http');

const { HttpError, bad } = T;
const CSRF_VALUE = 'zeiterfassung';
const VERSION = require('../package.json').version;

/* ---------- Hilfen ---------- */
const cleanName = (s) => U.cleanText(s, 80);
const b01 = (v) => (v ? '1' : '0');
const intIn = (v, lo, hi, what) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`${what} muss eine ganze Zahl von ${lo} bis ${hi} sein.`);
  return n;
};
function needSuper(ctx) {
  if (!ctx.pr.person.is_super) throw new HttpError(403, 'Nur für den Betreiber.');
}
function orgOf(ctx, id, { admin = false, firm = false, member = false } = {}) {
  const acc = A.orgAccess(ctx.pr, Number(id));
  if (!acc) throw new HttpError(404, 'Nicht gefunden');
  if (admin && acc.role !== 'admin') throw new HttpError(403, 'Dafür fehlt die Berechtigung.');
  if (firm && acc.org.kind !== 'firma') throw new HttpError(404, 'Nicht verfügbar für private Zeiterfassung.');
  if (member && !acc.member) throw new HttpError(403, 'Du bist in dieser Firma nicht als Mitarbeiter angelegt.');
  return acc;
}
const ctxOf = (ctx) => ({ person: ctx.pr.person, via: ctx.pr.via });
/** Person, für die gebucht oder gelesen wird: Mitarbeiter immer sich selbst, Admins wahlweise andere. */
function subjectOf(ctx, acc, raw) {
  const id = raw !== undefined && raw !== null && raw !== '' ? Number(raw) : ctx.pr.person.id;
  if (id === ctx.pr.person.id) {
    if (!acc.member) throw new HttpError(403, 'Du bist in dieser Firma nicht als Mitarbeiter angelegt.');
    return id;
  }
  if (acc.role !== 'admin') throw new HttpError(403, 'Das ist nicht deine Zeiterfassung.');
  if (acc.org.kind === 'privat') throw new HttpError(403, 'Privater Bereich.');
  if (!db.prepare('SELECT 1 FROM members WHERE org_id=? AND person_id=?').get(acc.org.id, id)) throw new HttpError(404, 'Person nicht in dieser Firma');
  return id;
}

function orgList(pr) {
  const out = [];
  const plannerOn = (id) => orgSettings(id).planner_enabled === '1';
  if (pr.person.is_super) {
    const mine = new Set(db.prepare('SELECT org_id FROM members WHERE person_id=? AND active=1').all(pr.person.id).map((r) => r.org_id));
    for (const o of db.prepare("SELECT * FROM orgs WHERE kind='firma' AND active=1 ORDER BY name COLLATE NOCASE").all()) {
      out.push({ id: o.id, name: o.name, kind: 'firma', role: 'admin', member: mine.has(o.id), planner: plannerOn(o.id) });
    }
  } else {
    for (const r of db.prepare("SELECT o.*, m.role FROM members m JOIN orgs o ON o.id=m.org_id WHERE m.person_id=? AND m.active=1 AND o.kind='firma' AND o.active=1 ORDER BY o.name COLLATE NOCASE").all(pr.person.id)) {
      out.push({ id: r.id, name: r.name, kind: 'firma', role: r.role, member: true, planner: plannerOn(r.id) });
    }
  }
  {
    for (const o of db.prepare("SELECT * FROM orgs WHERE kind='privat' AND owner_person_id=? AND active=1 ORDER BY name COLLATE NOCASE").all(pr.person.id)) {
      out.push({ id: o.id, name: o.name, kind: 'privat', role: 'admin', member: true, planner: false });
    }
  }
  return out;
}

const areaList = (orgId) => db.prepare('SELECT id,name FROM areas WHERE org_id=? AND active=1 ORDER BY sort, name COLLATE NOCASE').all(orgId);
function mePayload(pr) {
  return {
    person: { id: pr.person.id, name: pr.person.name, isSuper: !!pr.person.is_super, hasPassword: !!(pr.person.login && pr.person.pw_hash), oidc: !!pr.person.oidc_sub },
    oidcReady: O.ready(), oidcLabel: O.config().label,
    version: VERSION, via: pr.via, orgs: orgList(pr).map((o) => (o.kind === 'firma' ? { ...o, logoV: LOGO.version(o.id), areas: areaList(o.id), myAreas: P.areasOf(o.id, pr.person.id) } : { ...o, areas: [], myAreas: [] })), tz: U.TZ, today: U.today(),
  };
}

/* ---------- Einstellungen einer Firma ---------- */
function settingsPayload(acc) {
  const s = orgSettings(acc.org.id);
  const rules = db.prepare('SELECT person_id, threshold_min, break_min FROM break_rules WHERE org_id=? ORDER BY person_id IS NOT NULL, person_id, threshold_min').all(acc.org.id)
    .map((r) => ({ personId: r.person_id, thresholdMin: r.threshold_min, breakMin: r.break_min }));
  return {
    name: acc.org.name, kind: acc.org.kind, settings: s, breakRules: rules, logo: LOGO.info(acc.org.id),
    mailAccounts: db.prepare('SELECT id,name,from_addr FROM mail_accounts ORDER BY name').all(),
    defaults: { subject: M.DEFAULT_SUBJECT, body: M.DEFAULT_BODY },
    members: acc.org.kind === 'firma' ? db.prepare('SELECT p.id,p.name FROM members m JOIN persons p ON p.id=m.person_id WHERE m.org_id=? ORDER BY p.name COLLATE NOCASE').all(acc.org.id) : [],
  };
}

function saveSettings(ctx, acc, b) {
  const orgId = acc.org.id; const s = b.settings || {};
  const out = {};
  const text = (k, max) => { if (s[k] !== undefined) out[k] = U.cleanText(s[k], max); };
  const multi = (k, max) => { if (s[k] !== undefined) out[k] = String(s[k]).replace(/\r/g, '').split('\n').map((l) => U.cleanText(l, 120)).filter(Boolean).join('\n').slice(0, max); };
  const flag = (k) => { if (s[k] !== undefined) out[k] = b01(s[k] === true || s[k] === '1' || s[k] === 1); };
  text('letterhead_name', 120); multi('letterhead_address', 400);
  if (s.lohn_mail !== undefined) {
    const list = String(s.lohn_mail).split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    if (list.length > 5) throw bad('Bitte höchstens 5 Empfängeradressen angeben.');
    if (list.some((x) => !U.isEmail(x))) throw bad('Eine Empfängeradresse ist ungültig.');
    out.lohn_mail = list.join(', ');
  }
  if (s.send_mode !== undefined) { if (!['sammel', 'einzeln'].includes(s.send_mode)) throw bad('Ungültiger Versandmodus.'); out.send_mode = s.send_mode; }
  flag('auto_send');
  if (s.send_day !== undefined) out.send_day = String(intIn(s.send_day, 1, 28, 'Der Versandtag'));
  if (s.send_hour !== undefined) out.send_hour = String(intIn(s.send_hour, 0, 23, 'Die Versandstunde'));
  if (s.smtp_account_id !== undefined) {
    if (s.smtp_account_id === '' || s.smtp_account_id === null) out.smtp_account_id = '';
    else {
      const id = Number(s.smtp_account_id);
      if (!db.prepare('SELECT 1 FROM mail_accounts WHERE id=?').get(id)) throw bad('Das Mailkonto gibt es nicht.');
      out.smtp_account_id = String(id);
    }
  }
  if (s.mail_subject !== undefined) out.mail_subject = U.cleanText(s.mail_subject, 150);
  if (s.mail_body !== undefined) out.mail_body = String(s.mail_body).replace(/\r/g, '').slice(0, 2000);
  if (s.time_retention_months !== undefined) out.time_retention_months = String(intIn(s.time_retention_months, 24, 120, 'Die Aufbewahrung (Monate)'));
  if (acc.org.kind === 'firma') {
    flag('planner_enabled'); flag('fromHof'); flag('show_earn_self');
    const digits = (k, max, what) => { if (s[k] !== undefined) { const v = String(s[k]).trim(); if (v && !new RegExp(`^\\d{1,${max}}$`).test(v)) throw bad(`${what}: bitte nur Ziffern (höchstens ${max}).`); out[k] = v; } };
    digits('datev_berater', 7, 'Beraternummer'); digits('datev_mandant', 5, 'Mandantennummer'); digits('datev_lohnart', 4, 'Lohnart');
    if (s.lead_label !== undefined) out.lead_label = U.cleanText(s.lead_label, 40) || 'Schichtleitung';
    if (s.weeks_ahead !== undefined) out.weeks_ahead = String(intIn(s.weeks_ahead, 1, 12, 'Wochen im Voraus'));
    if (s.retentionDays !== undefined) out.retentionDays = String(intIn(s.retentionDays, 14, 730, 'Aufbewahrung der Planungsdaten'));
  }
  if (out.auto_send === '1') {
    const merged = { ...orgSettings(orgId), ...out };
    if (!merged.lohn_mail || !merged.smtp_account_id) throw bad('Für den automatischen Versand bitte zuerst Empfänger und Mailkonto angeben.');
  }
  tx(() => {
    if (b.name !== undefined) {
      const n = cleanName(b.name); if (!n) throw bad('Der Name darf nicht leer sein.');
      db.prepare('UPDATE orgs SET name=? WHERE id=?').run(n, orgId);
    }
    const old = orgSettings(orgId);
    for (const [k, v] of Object.entries(out)) if (k in ORG_DEFAULTS) setOrgSetting(orgId, k, v);
    const changed = Object.keys(out).filter((k) => old[k] !== out[k]);
    if (changed.length) audit(ctxOf(ctx), 'settings', { orgId, old: Object.fromEntries(changed.map((k) => [k, old[k]])), next: Object.fromEntries(changed.map((k) => [k, out[k]])) });
  });
}

function saveBreakRules(ctx, acc, rules) {
  if (!Array.isArray(rules) || rules.length > 40) throw bad('Ungültige Pausenregeln.');
  const clean = rules.map((r) => {
    const personId = r.personId === null || r.personId === undefined || r.personId === '' ? null : Number(r.personId);
    if (personId !== null && !db.prepare('SELECT 1 FROM members WHERE org_id=? AND person_id=?').get(acc.org.id, personId)) throw bad('Eine Pausenregel gehört zu einer Person, die nicht in der Firma ist.');
    return { personId, thresholdMin: intIn(r.thresholdMin, 0, 1440, 'Die Schwelle (Minuten)'), breakMin: intIn(r.breakMin, 1, 240, 'Die Pause (Minuten)') };
  });
  tx(() => {
    const old = db.prepare('SELECT person_id AS personId, threshold_min AS thresholdMin, break_min AS breakMin FROM break_rules WHERE org_id=?').all(acc.org.id);
    db.prepare('DELETE FROM break_rules WHERE org_id=?').run(acc.org.id);
    const ins = db.prepare('INSERT INTO break_rules(org_id,person_id,threshold_min,break_min) VALUES(?,?,?,?)');
    clean.forEach((r) => ins.run(acc.org.id, r.personId, r.thresholdMin, r.breakMin));
    audit(ctxOf(ctx), 'breakrules', { orgId: acc.org.id, old, next: clean });
  });
}

/* ---------- Übersicht eines Monats (Verwaltung) ---------- */
function overview(acc, ym) {
  const orgId = acc.org.id;
  const chk = M.checkMonth(orgId, ym);
  const byId = new Map(M.monthPeople(orgId, ym, true).map((p) => [p.personId, p]));
  const excluded = M.excludedIds(orgId);
  // Letzter erfolgreicher Versand je Person (person_id NULL = Sammelversand gilt für alle)
  let allSent = null; const sentBy = new Map();
  for (const r of db.prepare("SELECT person_id, MAX(ts) ts FROM sends WHERE org_id=? AND month=? AND status='ok' GROUP BY person_id").all(orgId, ym)) {
    if (r.person_id == null) allSent = r.ts; else sentBy.set(r.person_id, r.ts);
  }
  const people = db.prepare('SELECT p.id,p.name,m.active FROM members m JOIN persons p ON p.id=m.person_id WHERE m.org_id=? ORDER BY p.name COLLATE NOCASE').all(orgId)
    .map((p) => {
      const d = byId.get(p.id);
      const own = sentBy.get(p.id) || null;
      const sentAt = own && allSent ? (own > allSent ? own : allSent) : own || allSent;
      return { id: p.id, name: p.name, active: !!p.active, noExport: excluded.has(p.id), totals: d ? d.totals : { netMin: 0, days: 0, entries: 0, open: 0, autoPause: 0 }, sentAt };
    })
    .filter((p) => p.active || p.totals.entries);
  const earn = E.statusMap(orgId, ym, ym >= U.today().slice(0, 7) ? P.plannedMinutes(orgId).get(ym) : null);
  people.forEach((p) => { const e = earn.get(p.id); if (e) p.earn = { cents: e.monthCents, planCents: e.planCents, level: e.minijob ? e.level : 'none', text: e.text }; });
  const openList = chk.people.flatMap((p) => p.entries.filter((e) => e.open).map((e) => ({ ...e, name: p.name })));
  const sends = db.prepare('SELECT s.*, p.name AS person FROM sends s LEFT JOIN persons p ON p.id=s.person_id WHERE s.org_id=? ORDER BY s.id DESC LIMIT 30').all(orgId)
    .map((r) => ({ id: r.id, month: r.month, ts: r.ts, origin: r.origin, status: r.status, to: r.to_addr, detail: r.detail, person: r.person }));
  const st = orgSettings(orgId);
  return { month: ym, datev: !!(st.datev_berater && st.datev_mandant && st.datev_lohnart), people, open: openList, problems: chk.problems, recipients: chk.recipients, sends, totalMin: people.reduce((a, p) => a + p.totals.netMin, 0) };
}

/* ---------- Mitglieder ---------- */
function newPerson(name) {
  const info = db.prepare('INSERT INTO persons(name) VALUES(?)').run(name);
  return Number(info.lastInsertRowid);
}


/* ---------- Router ---------- */
const routes = [];
const on = (method, re, fn, opts) => routes.push({ method, re: new RegExp('^' + re + '$'), fn, opts });

/* Anmeldung */
on('POST', '/api/login', async (c) => {
  const ip = A.clientIp(c.req);
  if (A.limited('login', ip, 8)) throw new HttpError(429, 'Zu viele Versuche. Bitte in 15 Minuten erneut probieren.');
  if (O.config().passwordScope === 'local' && !A.isLocal(c.req)) throw new HttpError(403, O.ready() ? `Mit Passwort kann man sich nur im Heimnetz anmelden. Bitte über ${O.config().label} anmelden.` : 'Mit Passwort kann man sich nur im Heimnetz anmelden.');
  const login = String(c.body.login || '').trim(); const pw = String(c.body.password || '');
  const p = login ? db.prepare('SELECT * FROM persons WHERE login=? AND active=1').get(login) : null;
  // Gleiche Rechenzeit, ob der Benutzer existiert oder nicht
  const ok = A.verifyPassword(pw, p ? p.pw_hash : '0'.repeat(32) + ':' + '0'.repeat(128)) && !!p && !!p.pw_hash;
  if (!ok) { A.hit('login', ip); throw new HttpError(401, 'Benutzername oder Passwort falsch'); }
  if (O.ready() && O.config().password === 'super' && !p.is_super) throw new HttpError(403, `Bitte über ${O.config().label} anmelden.`);
  A.clearHits('login', ip); A.touch(p.id);
  json(c.res, 200, mePayload({ person: p, via: 'session' }), { 'Set-Cookie': A.makeCookie(c.req, p) });
}, { public: true });
on('GET', '/api/auth-config', async (c) => {
  const cf = O.config();
  json(c.res, 200, { oidc: O.ready(), label: cf.label, password: O.ready() ? cf.password : 'all', passwordHere: cf.passwordScope !== 'local' || A.isLocal(c.req), brand: LOGO.loginBrand(c.q.org) });
}, { public: true });
const loginError = (res, msg) => redirect(res, '/?anmeldung=' + encodeURIComponent(msg));
on('GET', '/api/oidc/start', async (c) => {
  try {
    let link = 0;
    if (c.q.link) {
      const pr = A.principal(c.req);
      if (!pr || pr.via !== 'session') throw new HttpError(401, 'Bitte zuerst anmelden.');
      link = pr.person.id;
    }
    const r = await O.start(c.req, link, A.isHttps(c.req));
    redirect(c.res, r.location, [r.cookie]);
  } catch (e) { if (e instanceof HttpError) return loginError(c.res, e.message); throw e; }
}, { public: true });
on('GET', '/api/oidc/callback', async (c) => {
  const clear = `${O.COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/oidc; Max-Age=0${A.isHttps(c.req) ? '; Secure' : ''}`;
  try {
    const ip = A.clientIp(c.req);
    if (A.limited('login', ip, 20)) throw new HttpError(429, 'Zu viele Versuche. Bitte später erneut probieren.');
    const p = await O.callback(c.req, c.q);
    A.touch(p.id);
    redirect(c.res, '/', [clear, A.makeCookie(c.req, p)]);
  } catch (e) {
    if (!(e instanceof HttpError)) { console.error('Pocket ID:', e); e = new HttpError(500, 'Die Anmeldung ist fehlgeschlagen.'); }
    if (e.code === 400 || e.code === 401) A.hit('login', A.clientIp(c.req));
    redirect(c.res, '/?anmeldung=' + encodeURIComponent(e.message), [clear]);
  }
}, { public: true });
on('POST', '/api/logout', async (c) => { json(c.res, 200, { ok: true }, { 'Set-Cookie': A.clearCookie(c.req) }); }, { public: true });

on('GET', '/api/me', async (c) => { json(c.res, 200, mePayload(c.pr)); });
on('POST', '/api/me/password', async (c) => {
  if (!A.verifyPassword(String(c.body.current || ''), c.pr.person.pw_hash)) throw new HttpError(403, 'Aktuelles Passwort ist falsch');
  const np = String(c.body.next || '');
  if (np.length < 10) throw bad('Das neue Passwort braucht mindestens 10 Zeichen.');
  db.prepare('UPDATE persons SET pw_hash=?, pw_version=pw_version+1 WHERE id=?').run(A.hashPassword(np), c.pr.person.id);
  const fresh = db.prepare('SELECT * FROM persons WHERE id=?').get(c.pr.person.id);
  audit(ctxOf(c), 'password_change', { subjectPersonId: fresh.id });
  json(c.res, 200, { ok: true }, { 'Set-Cookie': A.makeCookie(c.req, fresh) });
});
/* Benachrichtigungen (Web-Push) für das eigene Gerät */
const notifyOff = (pid) => (db.prepare('SELECT notify_off FROM persons WHERE id=?').get(pid).notify_off || '').split(',').filter(Boolean);
on('GET', '/api/me/push', async (c) => { json(c.res, 200, { publicKey: PUSH.publicKey(), devices: PUSH.count(c.pr.person.id), off: notifyOff(c.pr.person.id) }); });
on('PUT', '/api/me/push/prefs', async (c) => {
  if (!Array.isArray(c.body.off)) throw bad('Ungültige Angabe');
  const off = [...new Set(c.body.off)].filter((k) => require('./notify').KINDS.includes(k));
  db.prepare('UPDATE persons SET notify_off=? WHERE id=?').run(off.join(','), c.pr.person.id);
  json(c.res, 200, { off });
});
on('POST', '/api/me/push', async (c) => {
  if (!PUSH.subscribe(c.pr.person.id, c.body.subscription)) throw bad('Dieser Browser liefert keinen bekannten Benachrichtigungsdienst.');
  json(c.res, 200, { devices: PUSH.count(c.pr.person.id) });
});
on('DELETE', '/api/me/push', async (c) => { PUSH.unsubscribe(c.pr.person.id, c.q.endpoint); json(c.res, 200, { devices: PUSH.count(c.pr.person.id) }); });
on('POST', '/api/me/push/test', async (c) => {
  if (A.limited('pushtest', String(c.pr.person.id), 10)) throw new HttpError(429, 'Bitte etwas warten.');
  A.hit('pushtest', String(c.pr.person.id));
  const n = await PUSH.send(c.pr.person.id, { title: 'Zeiterfassung', body: 'Benachrichtigungen funktionieren.', url: '/#zeit', tag: 'test' });
  json(c.res, 200, { sent: n });
});
on('POST', '/api/me/private-orgs', async (c) => {
  const name = cleanName(c.body.name);
  if (!name) throw bad('Bitte einen Namen angeben, z. B. den Arbeitgeber.');
  if (db.prepare("SELECT COUNT(*) n FROM orgs WHERE kind='privat' AND owner_person_id=? AND active=1").get(c.pr.person.id).n >= 10) throw bad('Es sind höchstens 10 private Zeiterfassungen möglich.');
  const id = tx(() => {
    const oid = Number(db.prepare("INSERT INTO orgs(name,kind,owner_person_id) VALUES(?,'privat',?)").run(name, c.pr.person.id).lastInsertRowid);
    db.prepare("INSERT INTO members(org_id,person_id,role) VALUES(?,?,'admin')").run(oid, c.pr.person.id);
    setOrgSetting(oid, 'letterhead_name', name);
    seedDefaultRules(oid);
    return oid;
  });
  json(c.res, 200, { id, me: mePayload(c.pr) });
});

function earnFor(orgId, ym, pid) {
  const e = E.statusMap(orgId, ym, null, pid).get(pid);
  return e ? { cents: e.monthCents, limit: e.minijob ? e.limit : null, level: e.minijob ? e.level : 'none', text: e.text } : null;
}

/* Zeiterfassung (jeder Berechtigte) */
on('GET', '/api/o/(\\d+)/time/state', async (c) => {
  const acc = orgOf(c, c.m[1]);
  const ym = c.q.month && U.isMonth(c.q.month) ? c.q.month : U.today().slice(0, 7);
  const pid = subjectOf(c, acc, c.q.person);
  const entries = T.listEntries(acc.org.id, ym, pid);
  const running = T.openEntry(acc.org.id, pid);
  const sent = T.sentInfo(acc.org.id, ym, pid);
  const s = orgSettings(acc.org.id);
  json(c.res, 200, {
    month: ym, personId: pid, entries, totals: T.totals(entries), running: running ? T.view(running) : null,
    sentAt: sent ? sent.ts : null, now: new Date().toISOString(),
    pendingPlan: acc.org.kind === 'firma' && s.planner_enabled === '1' && pid === c.pr.person.id ? P.pendingFromPlan(acc.org.id, pid) : [],
    rules: require('./breaks').rulesFor(acc.org.id, pid),
    earn: acc.org.kind === 'firma' && (acc.role === 'admin' || s.show_earn_self === '1') ? earnFor(acc.org.id, ym, pid) : null,
  });
});
on('POST', '/api/o/(\\d+)/time/start', async (c) => {
  const acc = orgOf(c, c.m[1]);
  json(c.res, 200, { entry: T.startLive(ctxOf(c), acc.org.id, subjectOf(c, acc, c.body.person), c.body.areaId, c.body.at) });
});
on('POST', '/api/o/(\\d+)/time/stop', async (c) => {
  const acc = orgOf(c, c.m[1]);
  json(c.res, 200, { entry: T.stopLive(ctxOf(c), acc.org.id, subjectOf(c, acc, c.body.person), c.body.at) });
});
on('POST', '/api/o/(\\d+)/time/running-area', async (c) => {
  const acc = orgOf(c, c.m[1]);
  json(c.res, 200, { entry: T.setRunningArea(ctxOf(c), acc.org.id, subjectOf(c, acc, c.body.person), c.body.areaId) });
});
on('POST', '/api/o/(\\d+)/time/entries', async (c) => {
  const acc = orgOf(c, c.m[1]);
  const pid = subjectOf(c, acc, c.body.person);
  const ym = U.isDate(c.body.date) ? c.body.date.slice(0, 7) : '';
  if (acc.role !== 'admin' && ym && T.sentInfo(acc.org.id, ym, pid)) throw new HttpError(409, 'Dieser Monat wurde bereits an die Lohnbuchhaltung gesendet. Änderungen bitte über die Verwaltung.');
  const source = acc.role === 'admin' && pid !== c.pr.person.id ? 'admin' : 'nachtrag';
  json(c.res, 200, { entry: T.addManual(ctxOf(c), acc.org.id, pid, c.body, source) });
});
on('PATCH', '/api/o/(\\d+)/time/entries/(\\d+)', async (c) => {
  const acc = orgOf(c, c.m[1]);
  json(c.res, 200, { entry: T.updateEntry(acc, ctxOf(c), acc.org.id, Number(c.m[2]), c.body) });
});
on('DELETE', '/api/o/(\\d+)/time/entries/(\\d+)', async (c) => {
  const acc = orgOf(c, c.m[1]);
  T.deleteEntry(acc, ctxOf(c), acc.org.id, Number(c.m[2]));
  json(c.res, 200, { ok: true });
});
/** Eine eingeteilte Schicht als Arbeitszeit buchen (Zeiten aus dem Plan, auf Wunsch angepasst). */
function bookShift(c, acc, shift, pid, over) {
  if (!db.prepare('SELECT 1 FROM shift_assign WHERE shift_id=? AND person_id=?').get(shift.id, pid)) throw bad('Diese Person ist für die Schicht nicht eingeteilt.');
  if (db.prepare('SELECT 1 FROM time_entries WHERE org_id=? AND person_id=? AND shift_id=?').get(acc.org.id, pid, shift.id)) throw bad('Für diese Schicht gibt es schon eine Buchung.');
  const mem = db.prepare('SELECT anreise FROM members WHERE org_id=? AND person_id=?').get(acc.org.id, pid);
  const t = P.timesFor(shift, mem);
  return T.addManual(ctxOf(c), acc.org.id, pid, { date: shift.date, start: over && U.isTime(over.start) ? over.start : t.start, end: over && U.isTime(over.end) ? over.end : t.end,
    pause: over ? over.pause : undefined, areaId: shift.area_id, shiftId: shift.id }, 'plan');
}
on('POST', '/api/o/(\\d+)/time/from-plan', async (c) => {
  const acc = orgOf(c, c.m[1], { firm: true });
  const pid = subjectOf(c, acc, c.body.person);
  const shift = P.loadShift(acc.org.id, Number(c.body.shiftId));
  if (!shift || shift.date > U.today()) throw bad('Diese Schicht gibt es nicht oder sie liegt in der Zukunft.');
  json(c.res, 200, { entry: bookShift(c, acc, shift, pid, c.body) });
});
on('GET', '/api/o/(\\d+)/time/export/pdf', async (c) => {
  const acc = orgOf(c, c.m[1]);
  const ym = U.isMonth(c.q.month) ? c.q.month : null;
  if (!ym) throw bad('Bitte einen Monat angeben.');
  const pid = subjectOf(c, acc, c.q.person);
  const r = M.pdfForPerson(acc.org.id, ym, pid);
  file(c.res, r.name, r.buf, 'application/pdf');
});

/* Verwaltung einer Firma / eines privaten Bereichs */
on('GET', '/api/o/(\\d+)/admin/settings', async (c) => { json(c.res, 200, settingsPayload(orgOf(c, c.m[1], { admin: true }))); });
on('PUT', '/api/o/(\\d+)/admin/settings', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true });
  saveSettings(c, acc, c.body);
  if (c.body.breakRules !== undefined) saveBreakRules(c, acc, c.body.breakRules);
  const fresh = A.orgAccess(c.pr, acc.org.id);
  json(c.res, 200, { ...settingsPayload(fresh), me: mePayload(c.pr) });
});
on('PUT', '/api/o/(\\d+)/admin/logo', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true });
  try { LOGO.save(acc.org.id, c.body.dataUrl); } catch (e) { if (e instanceof IMG.ImageError) throw bad(e.message); throw e; }
  audit(ctxOf(c), 'settings', { orgId: acc.org.id, next: { logo: 'neu' } });
  json(c.res, 200, settingsPayload(acc));
});
on('DELETE', '/api/o/(\\d+)/admin/logo', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true });
  LOGO.remove(acc.org.id);
  audit(ctxOf(c), 'settings', { orgId: acc.org.id, next: { logo: 'entfernt' } });
  json(c.res, 200, settingsPayload(acc));
});
on('POST', '/api/o/(\\d+)/admin/recompute-breaks', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true });
  if (!U.isMonth(c.body.month)) throw bad('Bitte einen Monat angeben.');
  json(c.res, 200, { changed: T.recomputeAutoBreaks(ctxOf(c), acc.org.id, c.body.month) });
});
on('GET', '/api/o/(\\d+)/admin/overview', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true });
  const ym = U.isMonth(c.q.month) ? c.q.month : U.today().slice(0, 7);
  // Nur der Betreiber kann Kimai-Benutzer zuordnen, daher sieht auch nur er den Hinweis
  json(c.res, 200, { ...overview(acc, ym), kimaiMissing: c.pr.person.is_super ? K.missingNames(acc.org.id, ym) : [] });
});
on('GET', '/api/o/(\\d+)/admin/export/zip', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true });
  if (!U.isMonth(c.q.month)) throw bad('Bitte einen Monat angeben.');
  file(c.res, `Arbeitszeit_${c.q.month}_${M.fileSafe(acc.org.name)}.zip`, M.zipForMonth(acc.org.id, c.q.month), 'application/zip');
});
on('GET', '/api/o/(\\d+)/admin/export/(csv|summen|datev)', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true });
  const ym = c.q.month; if (!U.isMonth(ym)) throw bad('Bitte einen Monat angeben.');
  const nm = M.fileSafe(acc.org.name);
  if (c.m[2] === 'csv') return file(c.res, `Buchungen_${ym}_${nm}.csv`, X.entriesCsv(acc.org.id, ym), 'text/csv; charset=utf-8');
  if (c.m[2] === 'summen') return file(c.res, `Summen_${ym}_${nm}.csv`, X.totalsCsv(acc.org.id, ym), 'text/csv; charset=utf-8');
  const p = X.datevProblems(acc.org.id, ym);
  if (p.length) throw bad('DATEV-Export noch nicht möglich: ' + p.join(' '));
  file(c.res, `DATEV_LODAS_${ym}_${nm}.txt`, X.datevLodas(acc.org.id, ym), 'text/plain; charset=windows-1252');
});
on('POST', '/api/o/(\\d+)/admin/send', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true });
  if (!U.isMonth(c.body.month)) throw bad('Bitte einen Monat angeben.');
  const r = await M.sendMonth(acc.org.id, c.body.month, 'manuell', { onlyPersonId: c.body.onlyPersonId ? Number(c.body.onlyPersonId) : undefined });
  audit(ctxOf(c), 'send', { orgId: acc.org.id, next: { month: c.body.month, ok: r.ok, sent: r.sent.length } });
  json(c.res, 200, { ...r, overview: overview(acc, c.body.month) });
});
on('GET', '/api/o/(\\d+)/admin/audit', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true });
  const lim = Math.max(1, Math.min(500, Number(c.q.limit) || 100));
  const rows = db.prepare(`SELECT a.*, pa.name AS actor, ps.name AS subject FROM audit a LEFT JOIN persons pa ON pa.id=a.actor_person_id
    LEFT JOIN persons ps ON ps.id=a.subject_person_id WHERE a.org_id=? ORDER BY a.id DESC LIMIT ?`).all(acc.org.id, lim);
  json(c.res, 200, rows.map((r) => ({ id: r.id, ts: r.ts, action: r.action, actor: r.actor || (r.actor_via === 'system' ? 'System' : ''), via: r.actor_via, subject: r.subject || '', entryId: r.entry_id,
    old: r.old_json ? JSON.parse(r.old_json) : null, next: r.new_json ? JSON.parse(r.new_json) : null })));
});
/* Mitarbeiter einer Firma */
/** Mitarbeiterliste für die Verwaltung, mit Stundenlohn und Stand zur Verdienstgrenze. */
function teamOf(orgId) {
  const ym = U.today().slice(0, 7);
  const earn = E.statusMap(orgId, ym, P.plannedMinutes(orgId).get(ym));
  return P.peopleOf(orgId).map((p) => {
    const e = earn.get(p.id);
    return { ...p, wages: E.wageHistory(orgId, p.id), earn: e ? { cents: e.monthCents, planCents: e.planCents, level: e.minijob ? e.level : 'none', text: e.text, belowMin: e.belowMin } : null };
  });
}
on('GET', '/api/o/(\\d+)/admin/members', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true });
  json(c.res, 200, { people: teamOf(acc.org.id), limit: E.limitCents(Number(U.today().slice(0, 4))), minWage: E.minWage(Number(U.today().slice(0, 4))), leadLabel: orgSettings(acc.org.id).lead_label });
});
on('POST', '/api/o/(\\d+)/admin/members', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true });
  const ins = db.prepare('INSERT INTO members(org_id,person_id,role) VALUES(?,?,?) ON CONFLICT(org_id,person_id) DO UPDATE SET active=1');
  if (c.body.self) {
    ins.run(acc.org.id, c.pr.person.id, 'admin');
  } else if (c.body.personId !== undefined) {
    needSuper(c);
    const pid = Number(c.body.personId);
    if (!db.prepare('SELECT 1 FROM persons WHERE id=?').get(pid)) throw new HttpError(404, 'Person nicht gefunden');
    ins.run(acc.org.id, pid, 'mitarbeiter');
  } else {
    const names = (Array.isArray(c.body.names) ? c.body.names : [c.body.name]).map(cleanName).filter(Boolean).slice(0, 100);
    if (!names.length) throw bad('Bitte einen Namen angeben.');
    tx(() => names.forEach((n) => ins.run(acc.org.id, newPerson(n), 'mitarbeiter')));
  }
  audit(ctxOf(c), 'members_add', { orgId: acc.org.id });
  json(c.res, 200, { people: teamOf(acc.org.id) });
});
on('PATCH', '/api/o/(\\d+)/admin/members/(\\d+)', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true });
  const pid = Number(c.m[2]); const b = c.body;
  const mem = db.prepare('SELECT * FROM members WHERE org_id=? AND person_id=?').get(acc.org.id, pid);
  if (!mem) throw new HttpError(404, 'Person nicht gefunden');
  if (b.name !== undefined) {
    const n = cleanName(b.name); if (!n) throw bad('Der Name fehlt.');
    const others = db.prepare('SELECT COUNT(*) n FROM members WHERE person_id=? AND org_id<>?').get(pid, acc.org.id).n;
    if (others && !c.pr.person.is_super) throw new HttpError(403, 'Diese Person ist auch in einer anderen Firma. Den Namen kann nur der Betreiber ändern.');
    db.prepare('UPDATE persons SET name=? WHERE id=?').run(n, pid);
  }
  if (typeof b.hanger === 'boolean') db.prepare('UPDATE members SET hanger=? WHERE org_id=? AND person_id=?').run(b.hanger ? 1 : 0, acc.org.id, pid);
  if (b.anreise === 'hof' || b.anreise === 'direkt') db.prepare('UPDATE members SET anreise=? WHERE org_id=? AND person_id=?').run(b.anreise, acc.org.id, pid);
  if (typeof b.active === 'boolean') db.prepare('UPDATE members SET active=? WHERE org_id=? AND person_id=?').run(b.active ? 1 : 0, acc.org.id, pid);
  if (b.pnr !== undefined) {
    const v = String(b.pnr).trim();
    if (v && !/^\d{1,5}$/.test(v)) throw bad('Die Personalnummer besteht aus bis zu 5 Ziffern (wie in DATEV).');
    db.prepare('UPDATE members SET pnr=? WHERE org_id=? AND person_id=?').run(v, acc.org.id, pid);
  }
  if (typeof b.noExport === 'boolean') db.prepare('UPDATE members SET no_export=? WHERE org_id=? AND person_id=?').run(b.noExport ? 1 : 0, acc.org.id, pid);
  if (Array.isArray(b.areas)) {
    const valid = new Set(P.areas(acc.org.id, true).map((a) => a.id));
    tx(() => {
      db.prepare('DELETE FROM member_areas WHERE org_id=? AND person_id=?').run(acc.org.id, pid);
      b.areas.map(Number).filter((id) => valid.has(id)).forEach((id) => db.prepare('INSERT OR IGNORE INTO member_areas(org_id,person_id,area_id) VALUES(?,?,?)').run(acc.org.id, pid, id));
    });
  }
  if (typeof b.minijob === 'boolean') db.prepare('UPDATE members SET minijob=? WHERE org_id=? AND person_id=?').run(b.minijob ? 1 : 0, acc.org.id, pid);
  if (b.wage !== undefined) {
    if (b.wage === null || b.wage === '') E.setWage(ctxOf(c), acc.org.id, pid, null);
    else {
      const eur = Number(String(b.wage).replace(',', '.'));
      if (!(eur > 0 && eur <= 500)) throw bad('Bitte den Stundenlohn in Euro angeben, z. B. 15,00.');
      const from = U.isMonth(b.wageFrom) ? b.wageFrom : U.today().slice(0, 7);
      E.setWage(ctxOf(c), acc.org.id, pid, Math.round(eur * 100), from);
    }
  }
  if (b.role !== undefined) {
    needSuper(c);
    if (!['admin', 'mitarbeiter'].includes(b.role)) throw bad('Ungültige Rolle.');
    db.prepare('UPDATE members SET role=? WHERE org_id=? AND person_id=?').run(b.role, acc.org.id, pid);
    audit(ctxOf(c), 'member_role', { orgId: acc.org.id, subjectPersonId: pid, next: { role: b.role } });
  }
  json(c.res, 200, { people: teamOf(acc.org.id) });
});
on('DELETE', '/api/o/(\\d+)/admin/members/(\\d+)', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true });
  const pid = Number(c.m[2]);
  if (db.prepare('SELECT 1 FROM time_entries WHERE org_id=? AND person_id=? LIMIT 1').get(acc.org.id, pid)) {
    throw new HttpError(409, 'Zu dieser Person gibt es Zeitbuchungen, die aufbewahrt werden müssen. Bitte stattdessen auf "inaktiv" setzen.');
  }
  tx(() => {
    db.prepare('DELETE FROM members WHERE org_id=? AND person_id=?').run(acc.org.id, pid);
    db.prepare('DELETE FROM shift_avail WHERE person_id=? AND shift_id IN (SELECT id FROM shifts WHERE org_id=?)').run(pid, acc.org.id);
    db.prepare('DELETE FROM shift_assign WHERE person_id=? AND shift_id IN (SELECT id FROM shifts WHERE org_id=?)').run(pid, acc.org.id);
    db.prepare('DELETE FROM wages WHERE org_id=? AND person_id=?').run(acc.org.id, pid);
    db.prepare('DELETE FROM member_areas WHERE org_id=? AND person_id=?').run(acc.org.id, pid);
    db.prepare('DELETE FROM break_rules WHERE org_id=? AND person_id=?').run(acc.org.id, pid);
    const left = db.prepare('SELECT COUNT(*) n FROM members WHERE person_id=?').get(pid).n;
    const p = db.prepare('SELECT is_super, login FROM persons WHERE id=?').get(pid);
    const hasEntries = db.prepare('SELECT 1 FROM time_entries WHERE person_id=? LIMIT 1').get(pid);
    if (!left && p && !p.is_super && !p.login && !hasEntries) db.prepare('DELETE FROM persons WHERE id=?').run(pid);
    audit(ctxOf(c), 'member_remove', { orgId: acc.org.id, subjectPersonId: pid });
  });
  json(c.res, 200, { people: teamOf(acc.org.id) });
});
/* Bereiche und wiederkehrende Schichten */
function cleanShift(b, need0) {
  if (!U.isTime(b.start) || !U.isTime(b.end)) throw bad('Bitte Beginn und Ende als Uhrzeit angeben.');
  if (P.durMin(b.start, b.end) > 16 * 60) throw bad('Eine Schicht darf höchstens 16 Stunden lang sein.');
  return { start: b.start, end: b.end, need: b.need === undefined ? need0 : intIn(b.need, 1, 50, 'Personen pro Schicht'), note: U.cleanText(b.note, 120) };
}
function areaOf(c, acc, id) { const a = P.area(acc.org.id, Number(id)); if (!a) throw new HttpError(404, 'Bereich nicht gefunden'); return a; }
const areasPayload = (orgId) => ({ areas: P.areas(orgId, true), templates: P.templates(orgId) });
on('GET', '/api/o/(\\d+)/admin/areas', async (c) => { json(c.res, 200, areasPayload(orgOf(c, c.m[1], { admin: true, firm: true }).org.id)); });
on('POST', '/api/o/(\\d+)/admin/areas', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true });
  const name = cleanName(c.body.name); if (!name) throw bad('Bitte einen Namen angeben, z. B. Hofladen.');
  if (db.prepare('SELECT COUNT(*) n FROM areas WHERE org_id=?').get(acc.org.id).n >= 30) throw bad('Es sind höchstens 30 Bereiche möglich.');
  const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 n FROM areas WHERE org_id=?').get(acc.org.id).n;
  db.prepare('INSERT INTO areas(org_id,name,sort) VALUES(?,?,?)').run(acc.org.id, name, sort);
  audit(ctxOf(c), 'area', { orgId: acc.org.id, next: { name } });
  json(c.res, 200, { ...areasPayload(acc.org.id), me: mePayload(c.pr) });
});
on('PATCH', '/api/o/(\\d+)/admin/areas/(\\d+)', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true }); const a = areaOf(c, acc, c.m[2]); const b = c.body;
  const name = b.name !== undefined ? cleanName(b.name) : a.name; if (!name) throw bad('Der Name fehlt.');
  const need = b.need !== undefined ? intIn(b.need, 1, 50, 'Personen pro Schicht') : a.need;
  const early = b.earlyMin !== undefined ? intIn(b.earlyMin, 0, 240, 'Früherer Beginn (Minuten)') : a.early_min;
  const lead = typeof b.leadRequired === 'boolean' ? (b.leadRequired ? 1 : 0) : a.lead_required;
  const active = typeof b.active === 'boolean' ? (b.active ? 1 : 0) : a.active;
  const cc = b.costCenter !== undefined ? U.cleanText(b.costCenter, 20) : a.cost_center;
  tx(() => {
    db.prepare('UPDATE areas SET name=?, need=?, early_min=?, lead_required=?, active=?, cost_center=? WHERE id=?').run(name, need, early, lead, active, cc, a.id);
    if (Array.isArray(b.templates)) {
      if (b.templates.length > 30) throw bad('Höchstens 30 wiederkehrende Schichten je Bereich.');
      P.saveTemplates(acc.org.id, a.id, b.templates.map((t) => ({ weekday: intIn(t.weekday, 0, 6, 'Der Wochentag'), ...cleanShift(t, need) })));
    }
    audit(ctxOf(c), 'area', { orgId: acc.org.id, old: { name: a.name }, next: { name, need, earlyMin: early, leadRequired: !!lead, active: !!active } });
  });
  P.invalidate(acc.org.id);
  json(c.res, 200, { ...areasPayload(acc.org.id), me: mePayload(c.pr) });
});
on('DELETE', '/api/o/(\\d+)/admin/areas/(\\d+)', async (c) => {
  const acc = orgOf(c, c.m[1], { admin: true, firm: true }); const a = areaOf(c, acc, c.m[2]);
  if (db.prepare('SELECT 1 FROM time_entries WHERE area_id=? LIMIT 1').get(a.id)) throw new HttpError(409, 'Zu diesem Bereich gibt es Buchungen. Bitte stattdessen ausschalten.');
  db.prepare('DELETE FROM areas WHERE id=?').run(a.id);
  audit(ctxOf(c), 'area_remove', { orgId: acc.org.id, old: { name: a.name } });
  P.invalidate(acc.org.id);
  json(c.res, 200, { ...areasPayload(acc.org.id), me: mePayload(c.pr) });
});

/* Dienstplan */
function plannerOrg(c, id, opts) {
  const acc = orgOf(c, id, { firm: true, ...opts });
  if (orgSettings(acc.org.id).planner_enabled !== '1') throw new HttpError(404, 'Der Dienstplan ist für diese Firma nicht eingeschaltet.');
  return acc;
}
function shiftOf(acc, id, future) {
  const s = P.loadShift(acc.org.id, Number(id));
  if (!s) throw new HttpError(404, 'Schicht nicht gefunden');
  if (future && s.date < U.today()) throw bad('Diese Schicht liegt in der Vergangenheit.');
  return s;
}
const adminPlan = (acc) => P.adminState(acc.org.id);
on('GET', '/api/o/(\\d+)/planner/state', async (c) => { json(c.res, 200, adminPlan(plannerOrg(c, c.m[1], { admin: true }))); });
on('GET', '/api/o/(\\d+)/planner/me', async (c) => {
  const acc = plannerOrg(c, c.m[1], { member: true });
  json(c.res, 200, P.personState(acc.org.id, c.pr.person.id));
});
on('PUT', '/api/o/(\\d+)/planner/me/availability', async (c) => {
  const acc = plannerOrg(c, c.m[1], { member: true });
  const s = shiftOf(acc, c.body.shiftId, true);
  if (c.body.ok !== null && typeof c.body.ok !== 'boolean') throw bad('Ungültige Angabe');
  P.setAvailability(acc.org.id, c.pr.person.id, s.id, c.body.ok);
  json(c.res, 200, { ok: true });
});
on('PUT', '/api/o/(\\d+)/planner/availability', async (c) => {
  const acc = plannerOrg(c, c.m[1], { admin: true });
  const s = shiftOf(acc, c.body.shiftId, true);
  if (!db.prepare('SELECT 1 FROM members WHERE org_id=? AND person_id=?').get(acc.org.id, c.body.personId)) throw bad('Ungültige Angabe');
  P.setAvailability(acc.org.id, c.body.personId, s.id, c.body.ok === null ? null : !!c.body.ok);
  json(c.res, 200, adminPlan(acc));
});
on('PUT', '/api/o/(\\d+)/planner/shifts/(\\d+)/assign', async (c) => {
  const acc = plannerOrg(c, c.m[1], { admin: true }); const s = shiftOf(acc, c.m[2]);
  if (!Array.isArray(c.body.personIds)) throw bad('Ungültige Angabe');
  P.setAssign(acc.org.id, s.id, c.body.personIds.map(Number));
  json(c.res, 200, adminPlan(acc));
});
on('POST', '/api/o/(\\d+)/planner/shifts', async (c) => {
  const acc = plannerOrg(c, c.m[1], { admin: true });
  const a = areaOf(c, acc, c.body.areaId);
  if (!U.isDate(c.body.date) || c.body.date < U.addDays(U.today(), -14)) throw bad('Bitte ein Datum angeben (nachträglich höchstens zwei Wochen zurück).');
  const id = P.addShift(acc.org.id, { areaId: a.id, date: c.body.date, ...cleanShift(c.body, a.need) });
  json(c.res, 200, { ...adminPlan(acc), created: id });
});
on('PATCH', '/api/o/(\\d+)/planner/shifts/(\\d+)', async (c) => {
  const acc = plannerOrg(c, c.m[1], { admin: true }); const s = shiftOf(acc, c.m[2]);
  P.updateShift(s.id, cleanShift({ start: s.start, end: s.end, need: s.need, note: s.note, ...c.body }, s.need));
  json(c.res, 200, adminPlan(acc));
});
on('DELETE', '/api/o/(\\d+)/planner/shifts/(\\d+)', async (c) => {
  const acc = plannerOrg(c, c.m[1], { admin: true }); const s = shiftOf(acc, c.m[2], true);
  P.cancelShift(s);
  json(c.res, 200, adminPlan(acc));
});
on('POST', '/api/o/(\\d+)/planner/shifts/(\\d+)/book', async (c) => {
  const acc = plannerOrg(c, c.m[1], { admin: true }); const s = shiftOf(acc, c.m[2]);
  if (s.date > U.today()) throw bad('Die Schicht liegt in der Zukunft.');
  let created = 0; const problems = [];
  for (const r of db.prepare('SELECT x.person_id, p.name FROM shift_assign x JOIN persons p ON p.id=x.person_id WHERE x.shift_id=?').all(s.id)) {
    try { bookShift(c, acc, s, r.person_id); created++; } catch (e) { if (!(e instanceof HttpError)) throw e; problems.push(`${r.name}: ${e.message}`); }
  }
  json(c.res, 200, { created, problems });
});
on('POST', '/api/o/(\\d+)/planner/generate', async (c) => { const acc = plannerOrg(c, c.m[1], { admin: true }); P.generatePlan(acc.org.id); json(c.res, 200, adminPlan(acc)); });
on('DELETE', '/api/o/(\\d+)/planner/plan', async (c) => {
  const acc = plannerOrg(c, c.m[1], { admin: true });
  P.clearPlan(acc.org.id);
  json(c.res, 200, adminPlan(acc));
});

/* Mindestlohn (Betreiber) – daraus ergibt sich die Minijob-Grenze */
const mlPayload = () => ({ rows: E.mlTable().map(([year, cents]) => ({ year, value: cents / 100, limit: E.limitCents(year) / 100 })) });
on('GET', '/api/super/mindestlohn', async (c) => { needSuper(c); json(c.res, 200, mlPayload()); });
on('PUT', '/api/super/mindestlohn', async (c) => {
  needSuper(c);
  try { E.saveMindestlohn(ctxOf(c), c.body.rows); } catch (e) { throw bad(e.message); }
  json(c.res, 200, mlPayload());
});

/* Betreiber: Firmen, Personen, Mailkonten, Kimai */
on('GET', '/api/super/orgs', async (c) => {
  needSuper(c);
  json(c.res, 200, db.prepare("SELECT id,name,active FROM orgs WHERE kind='firma' ORDER BY name COLLATE NOCASE").all());
});
on('POST', '/api/super/orgs', async (c) => {
  needSuper(c);
  const name = cleanName(c.body.name); if (!name) throw bad('Bitte einen Firmennamen angeben.');
  const id = tx(() => {
    const oid = Number(db.prepare("INSERT INTO orgs(name,kind) VALUES(?, 'firma')").run(name).lastInsertRowid);
    setOrgSetting(oid, 'letterhead_name', name);
    seedDefaultRules(oid);
    audit(ctxOf(c), 'org_create', { orgId: oid });
    return oid;
  });
  json(c.res, 200, { id, me: mePayload(c.pr) });
});
on('GET', '/api/super/persons', async (c) => {
  needSuper(c);
  json(c.res, 200, db.prepare('SELECT id,name,active,login,is_super AS isSuper, (pw_hash IS NOT NULL) AS hasPassword, kimai_user_id AS kimaiUserId, (oidc_sub IS NOT NULL) AS oidc, oidc_email AS oidcEmail FROM persons ORDER BY name COLLATE NOCASE').all()
    .map((p) => ({ ...p, active: !!p.active, isSuper: !!p.isSuper, hasPassword: !!p.hasPassword, oidc: !!p.oidc })));
});
on('PATCH', '/api/super/persons/(\\d+)', async (c) => {
  needSuper(c);
  const id = Number(c.m[1]); const b = c.body;
  const p = db.prepare('SELECT * FROM persons WHERE id=?').get(id);
  if (!p) throw new HttpError(404, 'Person nicht gefunden');
  if (b.name !== undefined) { const n = cleanName(b.name); if (!n) throw bad('Der Name fehlt.'); db.prepare('UPDATE persons SET name=? WHERE id=?').run(n, id); }
  if (b.login !== undefined) {
    const l = String(b.login || '').trim();
    if (l && !/^[A-Za-z0-9._-]{3,40}$/.test(l)) throw bad('Der Benutzername darf nur Buchstaben, Ziffern, Punkt, Minus und Unterstrich enthalten (3 bis 40 Zeichen).');
    if (l && db.prepare('SELECT 1 FROM persons WHERE login=? AND id<>?').get(l, id)) throw bad('Dieser Benutzername ist schon vergeben.');
    db.prepare('UPDATE persons SET login=?, pw_version=pw_version+1 WHERE id=?').run(l || null, id);
  }
  if (b.password !== undefined) {
    const pw = String(b.password);
    if (pw.length < 10) throw bad('Das Passwort braucht mindestens 10 Zeichen.');
    if (!db.prepare('SELECT login FROM persons WHERE id=?').get(id).login) throw bad('Bitte zuerst einen Benutzernamen festlegen.');
    db.prepare('UPDATE persons SET pw_hash=?, pw_version=pw_version+1 WHERE id=?').run(A.hashPassword(pw), id);
    audit(ctxOf(c), 'password_set', { subjectPersonId: id });
  }
  if (typeof b.active === 'boolean') {
    if (!b.active && id === c.pr.person.id) throw bad('Du kannst dich nicht selbst deaktivieren.');
    db.prepare('UPDATE persons SET active=? WHERE id=?').run(b.active ? 1 : 0, id);
  }
  json(c.res, 200, { ok: true });
});
on('GET', '/api/super/mail', async (c) => {
  needSuper(c);
  json(c.res, 200, db.prepare('SELECT * FROM mail_accounts ORDER BY name').all().map(M.publicAccount));
});
function mailFields(b, existing) {
  const out = {};
  const name = cleanName(b.name !== undefined ? b.name : existing && existing.name);
  const host = U.cleanText(b.host !== undefined ? b.host : existing && existing.host, 253);
  if (!name) throw bad('Bitte einen Namen für das Mailkonto angeben.');
  if (!/^[A-Za-z0-9.-]+$/.test(host)) throw bad('Bitte einen gültigen Servernamen angeben (z. B. mail.example.de).');
  const port = intIn(b.port !== undefined ? b.port : existing && existing.port, 1, 65535, 'Der Port');
  const security = b.security !== undefined ? b.security : existing && existing.security;
  if (!['ssl', 'starttls', 'none'].includes(security)) throw bad('Ungültige Verschlüsselung.');
  const fromAddr = String(b.fromAddr !== undefined ? b.fromAddr : existing && existing.from_addr).trim();
  if (!U.isEmail(fromAddr)) throw bad('Die Absenderadresse ist ungültig.');
  const username = U.cleanText(b.username !== undefined ? b.username : existing ? existing.username : '', 254);
  if (security === 'none' && username) throw bad('Eine Anmeldung ist nur mit SSL oder STARTTLS möglich, damit das Passwort nicht unverschlüsselt übertragen wird.');
  Object.assign(out, { name, host, port, security, fromAddr, username, fromName: U.cleanText(b.fromName !== undefined ? b.fromName : existing ? existing.from_name : '', 80) });
  return out;
}
on('POST', '/api/super/mail', async (c) => {
  needSuper(c);
  const f = mailFields(c.body, null);
  const pw = typeof c.body.password === 'string' ? c.body.password : '';
  if (f.username && !pw) throw bad('Bitte das Passwort des Mailkontos eingeben.');
  const id = Number(db.prepare('INSERT INTO mail_accounts(name,host,port,security,username,pass_enc,from_name,from_addr) VALUES(?,?,?,?,?,?,?,?)')
    .run(f.name, f.host, f.port, f.security, f.username, pw ? U.seal(pw) : '', f.fromName, f.fromAddr).lastInsertRowid);
  audit(ctxOf(c), 'mail_account_create', { next: { id, host: f.host } });
  json(c.res, 200, { id, accounts: db.prepare('SELECT * FROM mail_accounts ORDER BY name').all().map(M.publicAccount) });
});
on('PATCH', '/api/super/mail/(\\d+)', async (c) => {
  needSuper(c);
  const id = Number(c.m[1]);
  const ex = db.prepare('SELECT * FROM mail_accounts WHERE id=?').get(id);
  if (!ex) throw new HttpError(404, 'Mailkonto nicht gefunden');
  const f = mailFields(c.body, ex);
  const pw = typeof c.body.password === 'string' && c.body.password !== '' ? U.seal(c.body.password) : ex.pass_enc;
  if (f.username && !pw) throw bad('Bitte das Passwort des Mailkontos eingeben.');
  db.prepare('UPDATE mail_accounts SET name=?,host=?,port=?,security=?,username=?,pass_enc=?,from_name=?,from_addr=?,last_test_ts=NULL,last_test_ok=NULL WHERE id=?')
    .run(f.name, f.host, f.port, f.security, f.username, f.username ? pw : '', f.fromName, f.fromAddr, id);
  audit(ctxOf(c), 'mail_account_update', { next: { id, host: f.host } });
  json(c.res, 200, { accounts: db.prepare('SELECT * FROM mail_accounts ORDER BY name').all().map(M.publicAccount) });
});
on('DELETE', '/api/super/mail/(\\d+)', async (c) => {
  needSuper(c);
  const id = Number(c.m[1]);
  tx(() => {
    for (const o of db.prepare("SELECT org_id FROM org_settings WHERE key='smtp_account_id' AND value=?").all(String(id))) {
      setOrgSetting(o.org_id, 'smtp_account_id', ''); setOrgSetting(o.org_id, 'auto_send', '0');
    }
    db.prepare('DELETE FROM mail_accounts WHERE id=?').run(id);
  });
  json(c.res, 200, { accounts: db.prepare('SELECT * FROM mail_accounts ORDER BY name').all().map(M.publicAccount) });
});
on('POST', '/api/super/mail/(\\d+)/test', async (c) => {
  needSuper(c);
  const id = Number(c.m[1]);
  const acc = M.loadAccount(id);
  if (!acc) throw new HttpError(404, 'Mailkonto nicht gefunden');
  const to = c.body.to ? String(c.body.to).trim() : '';
  let ok = false; let message = '';
  try {
    if (to) {
      if (!U.isEmail(to)) throw bad('Die Empfängeradresse für die Testmail ist ungültig.');
      await smtp.send(acc, { to: [to], subject: 'Testmail der Zeiterfassung', text: 'Diese Testmail bestätigt, dass die Anmeldung am Mailserver funktioniert.\n' });
      message = 'Anmeldung erfolgreich, Testmail an ' + to + ' gesendet.';
    } else { await smtp.test(acc); message = 'Verbindung und Anmeldung erfolgreich.'; }
    ok = true;
  } catch (e) { message = e instanceof HttpError ? e.message : e.message; }
  db.prepare('UPDATE mail_accounts SET last_test_ts=?, last_test_ok=? WHERE id=?').run(new Date().toISOString(), ok ? 1 : 0, id);
  json(c.res, 200, { ok, message, accounts: db.prepare('SELECT * FROM mail_accounts ORDER BY name').all().map(M.publicAccount) });
});

on('GET', '/api/super/kimai', async (c) => {
  needSuper(c);
  json(c.res, 200, { config: K.config(), orgs: db.prepare("SELECT id,name FROM orgs WHERE kind='firma' ORDER BY name").all() });
});
on('PUT', '/api/super/kimai', async (c) => {
  needSuper(c);
  K.saveConfig(c.body);
  audit(ctxOf(c), 'kimai_config', { next: { enabled: K.config().enabled } });
  json(c.res, 200, { config: K.config() });
});
on('POST', '/api/super/kimai/test', async (c) => { needSuper(c); json(c.res, 200, await K.test()); });
on('GET', '/api/super/kimai/users', async (c) => {
  needSuper(c);
  json(c.res, 200, { users: await K.listUsers(), persons: db.prepare('SELECT id,name FROM persons WHERE active=1 ORDER BY name COLLATE NOCASE').all() });
});
on('PUT', '/api/super/kimai/mapping', async (c) => {
  needSuper(c);
  const kid = Number(c.body.kimaiUserId); const pid = c.body.personId ? Number(c.body.personId) : null;
  if (!Number.isInteger(kid)) throw bad('Ungültiger Kimai-Benutzer.');
  if (pid && !db.prepare('SELECT 1 FROM persons WHERE id=?').get(pid)) throw bad('Person nicht gefunden.');
  K.setMapping(kid, pid);
  json(c.res, 200, { ok: true });
});
on('POST', '/api/super/kimai/persons', async (c) => {
  needSuper(c);
  const ids = (Array.isArray(c.body.kimaiUserIds) ? c.body.kimaiUserIds : []).map(Number).filter(Number.isInteger).slice(0, 200);
  if (!ids.length) throw bad('Kein Kimai-Benutzer ausgewählt.');
  const r = await K.createPersons(ids);
  if (r.created.length) audit(ctxOf(c), 'members_add', { orgId: r.orgId });
  json(c.res, 200, { created: r.created, skipped: r.skipped });
});
on('POST', '/api/super/kimai/sync', async (c) => { needSuper(c); json(c.res, 200, await K.sync(ctxOf(c))); });

/* Betreiber: Anmeldung (Pocket ID) */
const authPayload = (req) => {
  const cf = O.config();
  return { config: cf, localNow: A.isLocal(req), seenIp: A.clientIp(req), callbackUrl: cf.publicUrl ? O.callbackUrl() : '', pending: O.pending(),
    linked: db.prepare('SELECT COUNT(*) n FROM persons WHERE oidc_sub IS NOT NULL').get().n,
    persons: db.prepare('SELECT id,name,(oidc_sub IS NOT NULL) AS oidc FROM persons WHERE active=1 ORDER BY name COLLATE NOCASE').all().map((p) => ({ ...p, oidc: !!p.oidc })) };
};
on('GET', '/api/super/auth', async (c) => { needSuper(c); json(c.res, 200, authPayload(c.req)); });
on('PUT', '/api/super/auth', async (c) => {
  needSuper(c);
  if (c.body.passwordScope === 'local' && !A.isLocal(c.req)) throw bad('Du bist gerade nicht direkt im Heimnetz (zum Beispiel über Cloudflare verbunden). Mit dieser Einstellung würdest du dich selbst aussperren. Öffne die Zeiterfassung über die interne Adresse und speichere dort.');
  O.saveConfig(c.body);
  audit(ctxOf(c), 'auth_config', { next: { ...O.config() } });
  json(c.res, 200, authPayload(c.req));
});
on('POST', '/api/super/auth/test', async (c) => {
  needSuper(c);
  const d = await O.discovery(true);
  json(c.res, 200, { ok: true, message: `Pocket ID erreichbar (${d.issuer}).` });
});
on('POST', '/api/super/auth/pending/assign', async (c) => {
  needSuper(c);
  O.assignPending(ctxOf(c), String(c.body.sub || ''), c.body.personId, !!c.body.create);
  json(c.res, 200, authPayload(c.req));
});
on('POST', '/api/super/auth/pending/dismiss', async (c) => {
  needSuper(c);
  db.prepare('DELETE FROM oidc_pending WHERE sub=?').run(String(c.body.sub || ''));
  json(c.res, 200, authPayload(c.req));
});
on('DELETE', '/api/super/persons/(\\d+)/oidc', async (c) => {
  needSuper(c);
  O.unlink(ctxOf(c), Number(c.m[1]));
  json(c.res, 200, { ok: true });
});

/* ---------- Verteiler ---------- */
async function handle(req, res, url) {
  const method = req.method;
  const route = routes.find((r) => r.method === method && r.re.test(url));
  if (!route) {
    if (routes.some((r) => r.re.test(url))) return fail(res, 405, 'Nicht erlaubt');
    return fail(res, 404, 'Nicht gefunden');
  }
  if (method !== 'GET' && req.headers['x-requested-with'] !== CSRF_VALUE) return fail(res, 403, 'Nicht erlaubt');
  let pr = null;
  if (!route.opts) {
    pr = A.principal(req);
    if (!pr) return fail(res, 401, 'Bitte anmelden');
  }
  const m = url.match(route.re);
  const body = method === 'GET' || method === 'DELETE' ? {} : await readBody(req, url.endsWith('/admin/logo') ? 1500000 : 65536);
  const ctx = { req, res, pr, m, body, q: query(req) };
  try { await route.fn(ctx); } catch (e) {
    if (e instanceof HttpError) return fail(res, e.code, e.message);
    throw e;
  }
}

module.exports = { handle, mePayload };

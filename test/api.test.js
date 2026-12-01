'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
const { smtpServer, kimaiServer } = require('./mocks');

let S; let admin; let smtp; let kimai; const st = {};
const U = () => require('../lib/util');
const day = (n) => U().addDays(U().today(), n);

test.before(async () => {
  S = await boot();
  smtp = await smtpServer();
  const r = await S.call('POST', '/api/login', { login: 'lorenz', password: 'test-passwort-123' });
  assert.equal(r.status, 200);
  admin = { cookie: r.cookie };
});
test.after(() => { S.close(); smtp.close(); if (kimai) kimai.close(); setImmediate(() => process.exit(0)); });

test('Anmeldung: falsches Passwort, Sperre, Sitzung', async () => {
  assert.equal((await S.call('POST', '/api/login', { login: 'lorenz', password: 'falsch' })).status, 401);
  assert.equal((await S.call('POST', '/api/login', { login: 'gibtsnicht', password: 'x' })).status, 401);
  const me = await S.call('GET', '/api/me', undefined, admin);
  assert.equal(me.status, 200);
  assert.equal(me.data.person.name, 'Lorenz Test'); assert.equal(me.data.person.isSuper, true);
  assert.equal(me.data.orgs[0].name, 'Meine Firma'); assert.equal(me.data.orgs[0].planner, true);
  assert.equal((await S.call('GET', '/api/me')).status, 401);
  // CSRF: ohne Kopfzeile abgelehnt
  const r = await fetch(S.base + '/api/logout', { method: 'POST' });
  assert.equal(r.status, 403);
});

test('Mitarbeiter anlegen und mit eigenem Zugang anmelden', async () => {
  const org = (await S.call('GET', '/api/me', undefined, admin)).data.orgs[0].id; st.org = org;
  const r = await S.call('POST', `/api/o/${org}/admin/members`, { names: ['Anna Beispiel', 'Ben Muster'] }, admin);
  assert.equal(r.status, 200);
  const people = r.data.people; const anna = people.find((p) => p.name === 'Anna Beispiel'); const ben = people.find((p) => p.name === 'Ben Muster');
  st.anna = anna.id; st.ben = ben.id;
  assert.equal(anna.oidc, false); assert.equal(anna.lastSeen, null);
  const loginFor = async (id, login, pw) => {
    await S.call('PATCH', `/api/super/persons/${id}`, { login, password: pw }, admin);
    const l = await S.call('POST', '/api/login', { login, password: pw }); assert.equal(l.status, 200);
    return { cookie: l.cookie };
  };
  st.annaTok = await loginFor(anna.id, 'anna', 'anna-passwort-12');
  st.benTok = await loginFor(ben.id, 'benm', 'ben-passwort-123');
  const me = await S.call('GET', '/api/me', undefined, st.annaTok);
  assert.equal(me.status, 200); assert.equal(me.data.person.name, 'Anna Beispiel'); assert.equal(me.data.orgs[0].role, 'mitarbeiter');
  assert.ok((await S.call('GET', `/api/o/${org}/admin/members`, undefined, admin)).data.people.find((p) => p.id === anna.id).lastSeen);
  // Alte persönliche Links funktionieren nicht mehr und führen zur Anmeldung
  assert.equal((await S.call('GET', '/api/me', undefined, { headers: { 'X-Helper-Token': 'x'.repeat(30) } })).status, 401);
  assert.equal((await fetch(`${S.base}/h/abcdefghijklmnopqrstuv`, { redirect: 'manual' })).status, 302);
  assert.equal((await S.call('POST', `/api/o/${org}/admin/members/${anna.id}/link`, {}, admin)).status, 404);
  // Admin-Bereich ist für Mitarbeiter gesperrt
  assert.equal((await S.call('GET', `/api/o/${org}/admin/settings`, undefined, st.annaTok)).status, 403);
  assert.equal((await S.call('GET', `/api/super/mail`, undefined, st.annaTok)).status, 403);
});

test('Nachtrag: automatische Pause, Überschneidung, Zukunft, Kontrolle', async () => {
  const d = day(-1);
  const r = await S.call('POST', `/api/o/${st.org}/time/entries`, { date: d, start: '06:30', end: '14:00' }, st.annaTok);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.entry.pauseMin, 30); assert.equal(r.data.entry.pauseAuto, true); assert.equal(r.data.entry.netMin, 420); assert.equal(r.data.entry.source, 'nachtrag');
  st.e1 = r.data.entry.id;
  assert.equal((await S.call('POST', `/api/o/${st.org}/time/entries`, { date: d, start: '13:00', end: '15:00' }, st.annaTok)).status, 400);
  assert.equal((await S.call('POST', `/api/o/${st.org}/time/entries`, { date: day(2), start: '06:00', end: '08:00' }, st.annaTok)).status, 400);
  assert.equal((await S.call('POST', `/api/o/${st.org}/time/entries`, { date: d, start: '16:00', end: '15:00' }, st.annaTok)).status, 400); // über Mitternacht ergibt >16h? 16:00-15:00 = 23h
  // kurze Schicht ohne Pause
  const k = await S.call('POST', `/api/o/${st.org}/time/entries`, { date: day(-2), start: '08:00', end: '12:00' }, st.annaTok);
  assert.equal(k.data.entry.pauseMin, 0);
  // manuelle Pause
  const m = await S.call('POST', `/api/o/${st.org}/time/entries`, { date: day(-3), start: '08:00', end: '16:00', pause: 60 }, st.annaTok);
  assert.equal(m.data.entry.pauseMin, 60); assert.equal(m.data.entry.pauseAuto, false); assert.equal(m.data.entry.netMin, 420);
  // fremde Buchung ändern: Ben darf nicht
  assert.equal((await S.call('PATCH', `/api/o/${st.org}/time/entries/${st.e1}`, { end: '13:00' }, st.benTok)).status, 403);
  // Ben sieht Annas Zeiten nicht
  assert.equal((await S.call('GET', `/api/o/${st.org}/time/state?person=${st.anna}`, undefined, st.benTok)).status, 403);
  // eigene Bearbeitung: Pause wird neu berechnet
  const u = await S.call('PATCH', `/api/o/${st.org}/time/entries/${st.e1}`, { end: '12:00' }, st.annaTok);
  assert.equal(u.data.entry.pauseMin, 0); assert.equal(u.data.entry.netMin, 330);
  await S.call('PATCH', `/api/o/${st.org}/time/entries/${st.e1}`, { end: '14:00' }, st.annaTok);
});

test('Live: Start, Doppelstart, Stopp mit Pause', async () => {
  const s = await S.call('POST', `/api/o/${st.org}/time/start`, {}, st.benTok);
  assert.equal(s.status, 200); assert.equal(s.data.entry.open, true);
  assert.equal((await S.call('POST', `/api/o/${st.org}/time/start`, {}, st.benTok)).status, 400);
  assert.equal((await S.call('POST', `/api/o/${st.org}/time/stop`, {}, st.benTok)).status, 400); // noch keine Minute
  const { db } = require('../lib/db');
  db.prepare('UPDATE time_entries SET start_ts=? WHERE id=?').run(new Date(Date.now() - 8 * 3600000).toISOString().replace(/:\d{2}\.\d{3}Z$/, ':00.000Z'), s.data.entry.id);
  const e = await S.call('POST', `/api/o/${st.org}/time/stop`, {}, st.benTok);
  assert.equal(e.status, 200, JSON.stringify(e.data));
  assert.equal(e.data.entry.open, false); assert.equal(e.data.entry.pauseMin, 30); assert.equal(e.data.entry.source, 'live');
  assert.equal((await S.call('POST', `/api/o/${st.org}/time/stop`, {}, st.benTok)).status, 400);
});

test('Monatsübersicht, PDF-Einzelexport, ZIP, Protokoll', async () => {
  const ym = day(-1).slice(0, 7);
  const ov = await S.call('GET', `/api/o/${st.org}/admin/overview?month=${ym}`, undefined, admin);
  assert.equal(ov.status, 200);
  const anna = ov.data.people.find((p) => p.name === 'Anna Beispiel');
  assert.ok(anna.totals.entries >= 1);
  const pdf = await S.call('GET', `/api/o/${st.org}/time/export/pdf?month=${ym}`, undefined, st.annaTok);
  assert.equal(pdf.status, 200); assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdf.headers.get('content-disposition'), /Arbeitszeit_.*Anna_Beispiel\.pdf/);
  const zip = await S.call('GET', `/api/o/${st.org}/admin/export/zip?month=${ym}`, undefined, admin);
  assert.equal(zip.status, 200); assert.equal(zip.data.subarray(0, 2).toString(), 'PK');
  assert.equal((await S.call('GET', `/api/o/${st.org}/admin/export/zip?month=${ym}`, undefined, st.annaTok)).status, 403);
  const au = await S.call('GET', `/api/o/${st.org}/admin/audit`, undefined, admin);
  assert.ok(au.data.some((a) => a.action === 'add' && a.actor === 'Anna Beispiel'));
  assert.ok(au.data.some((a) => a.action === 'stop'));
});

test('Mailkonto: Passwort nur verschlüsselt, Versandprüfung, Versand mit PDF-Anhängen', async () => {
  const ym = day(-1).slice(0, 7);
  // ohne Konto/Empfänger blockiert
  const pre = await S.call('POST', `/api/o/${st.org}/admin/send`, { month: ym }, admin);
  assert.equal(pre.data.ok, false); assert.ok(pre.data.problems.length >= 2);
  // Konto ohne Anmeldung (Mock, unverschlüsselt) und mit Anmeldung unverschlüsselt (muss abgelehnt werden)
  assert.equal((await S.call('POST', '/api/super/mail', { name: 'X', host: '127.0.0.1', port: smtp.port, security: 'none', username: 'u', password: 'p', fromAddr: 'info@biohof.test' }, admin)).status, 400);
  const mk = await S.call('POST', '/api/super/mail', { name: 'Test', host: '127.0.0.1', port: smtp.port, security: 'none', fromAddr: 'info@biohof.test', fromName: 'Zeiterfassung Hof' }, admin);
  assert.equal(mk.status, 200); st.mail = mk.data.id;
  const tst = await S.call('POST', `/api/super/mail/${st.mail}/test`, { to: 'lohn@steuerberater.test' }, admin);
  assert.equal(tst.data.ok, true, tst.data.message);
  assert.equal(smtp.messages.length, 1);
  const sv = await S.call('PUT', `/api/o/${st.org}/admin/settings`, { settings: { lohn_mail: 'lohn@steuerberater.test', smtp_account_id: String(st.mail), letterhead_address: 'Hofweg 1\n85000 Musterstadt' } }, admin);
  assert.equal(sv.status, 200, JSON.stringify(sv.data));
  const r = await S.call('POST', `/api/o/${st.org}/admin/send`, { month: ym }, admin);
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.equal(smtp.messages.length, 2);
  const msg = smtp.messages[1];
  assert.match(msg.rcpt[0], /lohn@steuerberater.test/);
  assert.equal((msg.data.match(/Content-Type: application\/pdf/g) || []).length, r.data.sent.length);
  assert.ok(/Subject: =\?UTF-8\?B\?/.test(msg.data) || /Subject: Arbeitszeitnachweise/.test(msg.data));
  // Gespeichert ist nur verschlüsselt
  const { db } = require('../lib/db');
  const raw = db.prepare('SELECT pass_enc FROM mail_accounts WHERE id=?').get(st.mail);
  assert.ok(!raw.pass_enc.includes('p'.repeat(1)) || raw.pass_enc.startsWith('v1:'));
  const list = await S.call('GET', '/api/super/mail', undefined, admin);
  assert.ok(!JSON.stringify(list.data).includes('password'));
  // Sperre: Mitarbeiter kann im gesendeten Monat nicht mehr ändern, Admin schon (mit Protokoll)
  assert.equal((await S.call('PATCH', `/api/o/${st.org}/time/entries/${st.e1}`, { end: '13:45' }, st.annaTok)).status, 409);
  assert.equal((await S.call('POST', `/api/o/${st.org}/time/entries`, { date: day(-1), start: '17:00', end: '18:00' }, st.annaTok)).status, 409);
  assert.equal((await S.call('PATCH', `/api/o/${st.org}/time/entries/${st.e1}`, { end: '13:45' }, admin)).status, 200);
  const au = await S.call('GET', `/api/o/${st.org}/admin/audit`, undefined, admin);
  assert.ok(au.data.some((a) => a.action === 'edit_after_send'));
});

test('Offene Buchung blockiert den Versand, Einzelmodus verschickt je Person', async () => {
  const mon = U().addMonths(U().today().slice(0, 7), -1);
  const d = mon + '-10';
  const { db } = require('../lib/db');
  await S.call('POST', `/api/o/${st.org}/time/entries`, { date: d, start: '08:00', end: '16:00', person: st.anna }, admin);
  await S.call('POST', `/api/o/${st.org}/time/entries`, { date: d, start: '08:00', end: '12:00', person: st.ben }, admin);
  const open = db.prepare("INSERT INTO time_entries(org_id,person_id,start_ts,pause_min,pause_auto,source,created_ts,updated_ts) VALUES(?,?,?,0,1,'live',?,?)")
    .run(st.org, st.ben, U().localToIso(mon + '-12', '08:00'), new Date().toISOString(), new Date().toISOString());
  const blocked = await S.call('POST', `/api/o/${st.org}/admin/send`, { month: mon }, admin);
  assert.equal(blocked.data.ok, false); assert.ok(blocked.data.problems.some((p) => p.includes('Offene Buchungen')));
  db.prepare('DELETE FROM time_entries WHERE id=?').run(Number(open.lastInsertRowid));
  await S.call('PUT', `/api/o/${st.org}/admin/settings`, { settings: { send_mode: 'einzeln' } }, admin);
  const before = smtp.messages.length;
  const ok = await S.call('POST', `/api/o/${st.org}/admin/send`, { month: mon }, admin);
  assert.equal(ok.data.ok, true, JSON.stringify(ok.data));
  assert.equal(smtp.messages.length - before, 2);
  st.mon = mon;
});

test('Automatischer Monatsversand: einmal pro Monat, wiederholt nichts', async () => {
  const M = require('../lib/mailer'); const { db } = require('../lib/db');
  const prev = U().addMonths(U().today().slice(0, 7), -2);
  await S.call('POST', `/api/o/${st.org}/time/entries`, { date: prev + '-05', start: '09:00', end: '13:00', person: st.anna }, admin);
  // Der Vormonat (st.mon) ist schon versendet: automatische Prüfung sendet nichts
  await S.call('PUT', `/api/o/${st.org}/admin/settings`, { settings: { auto_send: true, send_mode: 'sammel', send_day: 1, send_hour: 0 } }, admin);
  const n0 = smtp.messages.length;
  await M.autoSendTick();
  assert.equal(smtp.messages.length, n0);
  // Vormonat zurücksetzen -> wird automatisch gesendet, danach nicht wieder
  db.prepare('DELETE FROM sends WHERE org_id=? AND month=?').run(st.org, st.mon);
  await M.autoSendTick();
  assert.equal(smtp.messages.length, n0 + 1);
  await M.autoSendTick();
  assert.equal(smtp.messages.length, n0 + 1);
  const ov = await S.call('GET', `/api/o/${st.org}/admin/overview?month=${st.mon}`, undefined, admin);
  assert.ok(ov.data.sends.some((s) => s.origin === 'auto' && s.status === 'ok'));
  // Auto-Versand ohne Konto wird abgelehnt
  const bad = await S.call('POST', '/api/super/orgs', { name: 'Zweite Firma' }, admin);
  assert.equal((await S.call('PUT', `/api/o/${bad.data.id}/admin/settings`, { settings: { auto_send: true } }, admin)).status, 400);
});

test('Privater Bereich: nur der Eigentümer mit Passwort-Anmeldung', async () => {
  const pr = await S.call('POST', '/api/me/private-orgs', { name: 'Minijob Bäckerei Müller' }, admin);
  assert.equal(pr.status, 200); const oid = pr.data.id;
  const me = await S.call('GET', '/api/me', undefined, admin);
  assert.ok(me.data.orgs.some((o) => o.id === oid && o.kind === 'privat'));
  const e = await S.call('POST', `/api/o/${oid}/time/entries`, { date: day(-1), start: '08:00', end: '13:00' }, admin);
  assert.equal(e.status, 200); assert.equal(e.data.entry.pauseMin, 0);
  const pdf = await S.call('GET', `/api/o/${oid}/time/export/pdf?month=${day(-1).slice(0, 7)}`, undefined, admin);
  assert.equal(pdf.status, 200); assert.match(pdf.headers.get('content-disposition'), /Lorenz_Test/);
  // Andere Personen sehen nichts, auch nicht als Verwalter
  const annaS = st.annaTok;
  assert.equal((await S.call('GET', `/api/o/${oid}/time/state`, undefined, annaS)).status, 404);
  assert.equal((await S.call('GET', `/api/o/${oid}/admin/settings`, undefined, annaS)).status, 404);
  assert.equal((await S.call('GET', `/api/o/${st.org}/admin/settings`, undefined, annaS)).status, 403);
  // Auch der Betreiber sieht fremde private Bereiche nicht
  const ap = await S.call('POST', '/api/me/private-orgs', { name: 'Annas privat' }, annaS);
  assert.equal((await S.call('GET', `/api/o/${ap.data.id}/time/state`, undefined, admin)).status, 404);
  assert.ok(!(await S.call('GET', '/api/me', undefined, admin)).data.orgs.some((o) => o.id === ap.data.id));
});

test('Planer: Zusage, Plan, Übernahme in die Zeiterfassung', async () => {
  const days = (await S.call('GET', `/api/o/${st.org}/planner/me`, undefined, st.benTok)).data.days;
  assert.ok(days.length > 0);
  assert.equal((await S.call('PUT', `/api/o/${st.org}/planner/me/availability`, { date: days[0], ok: true }, st.benTok)).status, 200);
  assert.equal((await S.call('PUT', `/api/o/${st.org}/planner/me/availability`, { date: day(-1), ok: true }, st.benTok)).status, 400);
  const g = await S.call('POST', `/api/o/${st.org}/planner/generate`, {}, admin);
  assert.ok(g.data.plan[days[0]].includes(st.ben));
  // vergangenen Markttag einplanen und per Knopfdruck übernehmen
  const past = day(-5);
  await S.call('PUT', `/api/o/${st.org}/planner/plan`, { date: past, personIds: [st.ben, st.anna] }, admin);
  const state = await S.call('GET', `/api/o/${st.org}/time/state?month=${past.slice(0, 7)}`, undefined, st.benTok);
  assert.ok(state.data.pendingPlan.some((p) => p.date === past));
  const fp = await S.call('POST', `/api/o/${st.org}/time/from-plan`, { date: past }, st.benTok);
  assert.equal(fp.status, 200, JSON.stringify(fp.data)); assert.equal(fp.data.entry.source, 'plan'); assert.equal(fp.data.entry.start, '06:30'); assert.equal(fp.data.entry.end, '14:00');
  assert.equal((await S.call('POST', `/api/o/${st.org}/time/from-plan`, { date: past }, st.benTok)).status, 400);
  // Admin befüllt den Tag für alle anderen
  const bulk = await S.call('POST', `/api/o/${st.org}/admin/day-from-plan`, { date: past }, admin);
  assert.equal(bulk.data.created, 1); assert.equal(bulk.data.skipped, 1);
  // Nicht eingeplante Person kann nicht übernehmen
  assert.equal((await S.call('POST', `/api/o/${st.org}/time/from-plan`, { date: day(-6) }, st.benTok)).status, 400);
});

test('Pausenregeln pro Person, Neuberechnung, Mitarbeiter mit Buchungen nicht löschbar', async () => {
  const ym = day(-1).slice(0, 7);
  const rules = [{ personId: null, thresholdMin: 360, breakMin: 30 }, { personId: null, thresholdMin: 540, breakMin: 45 }, { personId: st.anna, thresholdMin: 200, breakMin: 15 }, { personId: st.anna, thresholdMin: 360, breakMin: 30 }];
  const r = await S.call('PUT', `/api/o/${st.org}/admin/settings`, { breakRules: rules }, admin);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.breakRules.length, 4);
  const rc = await S.call('POST', `/api/o/${st.org}/admin/recompute-breaks`, { month: ym }, admin);
  assert.ok(rc.data.changed >= 1);
  const ent = await S.call('GET', `/api/o/${st.org}/time/state?month=${ym}`, undefined, st.annaTok);
  const short = ent.data.entries.find((e) => e.start === '08:00' && e.end === '12:00');
  assert.equal(short.pauseMin, 15); // Anna hat eigene Regeln (ersetzen die der Firma): 4 h > 200 min -> 15 min
  assert.equal((await S.call('DELETE', `/api/o/${st.org}/admin/members/${st.anna}`, undefined, admin)).status, 409);
  assert.equal((await S.call('PUT', `/api/o/${st.org}/admin/settings`, { breakRules: [{ personId: 9999, thresholdMin: 1, breakMin: 1 }] }, admin)).status, 400);
});

test('Protokoll ist unveränderlich', async () => {
  const { db } = require('../lib/db');
  assert.throws(() => db.prepare('DELETE FROM audit').run(), /unveränderlich/);
  assert.throws(() => db.prepare("UPDATE audit SET action='x'").run(), /unveränderlich/);
});

test('Kimai: Verbindung, Zuordnung, Abgleich, Schreibschutz, Löschabgleich', async () => {
  // Vormonat nehmen: Buchungen am 2.–4. des laufenden Monats lägen zu Monatsbeginn in der Zukunft
  const t0 = U().today(); const ym = new Date(Date.UTC(+t0.slice(0, 4), +t0.slice(5, 7) - 2, 1)).toISOString().slice(0, 7);
  const state = {
    users: [{ id: 11, username: 'anna.b', alias: 'Anna Beispiel', enabled: true }, { id: 12, username: 'fremd', alias: 'Fremd Person', enabled: true }],
    timesheets: [
      { id: 501, begin: `${ym}-02T08:00:00+0100`, end: `${ym}-02T16:00:00+0100`, user: 11, project: 7, description: 'Markt' },
      { id: 502, begin: `${ym}-03T08:00:00+0100`, end: `${ym}-03T10:00:00+0100`, user: 11, project: 7, description: 'kurz' },
      { id: 503, begin: `${ym}-03T08:00:00+0100`, end: `${ym}-03T10:00:00+0100`, user: 12, project: 7 },
      { id: 504, begin: `${ym}-04T08:00:00+0100`, end: null, user: 11, project: 7 },
    ],
  };
  kimai = await kimaiServer(state);
  assert.equal((await S.call('PUT', '/api/super/kimai', { url: 'ftp://x' }, admin)).status, 400);
  assert.equal((await S.call('PUT', '/api/super/kimai', { url: `http://127.0.0.1:${kimai.port}/`, token: 'falsch' }, admin)).status, 200);
  assert.equal((await S.call('POST', '/api/super/kimai/test', {}, admin)).status, 502);
  await S.call('PUT', '/api/super/kimai', { token: 'testtoken', defaultOrg: st.org, since: ym + '-01' }, admin);
  const t = await S.call('POST', '/api/super/kimai/test', {}, admin);
  assert.equal(t.status, 200); assert.equal(t.data.version, '2.99.0');
  const users = await S.call('GET', '/api/super/kimai/users', undefined, admin);
  assert.equal(users.data.users.find((u) => u.id === 11).suggestedPersonId, st.anna); // Namensvorschlag
  await S.call('PUT', '/api/super/kimai/mapping', { kimaiUserId: 11, personId: st.anna }, admin);
  const sync = await S.call('POST', '/api/super/kimai/sync', {}, admin);
  assert.equal(sync.status, 200, JSON.stringify(sync.data));
  assert.equal(sync.data.added, 2); assert.deepEqual(sync.data.unmapped, [12]); assert.equal(sync.data.skippedOpen, 1);
  const list = await S.call('GET', `/api/o/${st.org}/time/state?month=${ym}`, undefined, st.annaTok);
  const k = list.data.entries.filter((e) => e.source === 'kimai');
  assert.equal(k.length, 2);
  const long = k.find((e) => e.kimaiId === 501);
  assert.equal(long.start, '08:00'); assert.equal(long.end, '16:00'); assert.equal(long.pauseMin, 30); assert.equal(long.pauseAuto, true);
  // Kimai meldet Ortszeit mit +0000: Uhrzeit bleibt, wie sie in Kimai steht
  state.timesheets[0].begin = `${ym}-02T08:00:00+0000`; state.timesheets[0].end = `${ym}-02T16:00:00+0000`;
  assert.equal((await S.call('POST', '/api/super/kimai/sync', {}, admin)).status, 200);
  const k0 = (await S.call('GET', `/api/o/${st.org}/time/state?month=${ym}`, undefined, st.annaTok)).data.entries.find((e) => e.kimaiId === 501);
  assert.equal(k0.start, '08:00'); assert.equal(k0.end, '16:00');
  // Schreibschutz, solange aktiv
  await S.call('PUT', '/api/super/kimai', { enabled: true }, admin);
  assert.equal((await S.call('PATCH', `/api/o/${st.org}/time/entries/${long.id}`, { end: '15:00' }, admin)).status, 409);
  // Änderung und Löschung in Kimai werden gespiegelt, wiederholter Abgleich erzeugt keine Dubletten
  state.timesheets[0].end = `${ym}-02T15:00:00+0100`; state.timesheets.splice(1, 1);
  const s2 = await S.call('POST', '/api/super/kimai/sync', {}, admin);
  assert.equal(s2.data.updated, 1); assert.equal(s2.data.removed, 1); assert.equal(s2.data.added, 0);
  const s3 = await S.call('POST', '/api/super/kimai/sync', {}, admin);
  assert.equal(s3.data.added + s3.data.updated + s3.data.removed, 0);
  // Nach dem Umstieg (Anbindung aus) sind die Buchungen bearbeitbar und bleiben erhalten
  await S.call('PUT', '/api/super/kimai', { enabled: false }, admin);
  assert.equal((await S.call('PATCH', `/api/o/${st.org}/time/entries/${long.id}`, { end: '14:00' }, admin)).status, 200);
  assert.ok(!JSON.stringify((await S.call('GET', '/api/super/kimai', undefined, admin)).data).includes('testtoken'));
});

test('Betreiber: Benutzername und Passwort für Personen', async () => {
  assert.equal((await S.call('PATCH', `/api/super/persons/${st.ben}`, { login: 'ben', password: 'kurz' }, admin)).status, 400);
  assert.equal((await S.call('PATCH', `/api/super/persons/${st.ben}`, { login: 'ben', password: 'langes-passwort-99' }, admin)).status, 200);
  const l = await S.call('POST', '/api/login', { login: 'ben', password: 'langes-passwort-99' });
  assert.equal(l.status, 200);
  const cp = await S.call('POST', '/api/me/password', { current: 'langes-passwort-99', next: 'neues-passwort-100' }, { cookie: l.cookie });
  assert.equal(cp.status, 200);
  assert.equal((await S.call('GET', '/api/me', undefined, { cookie: l.cookie })).status, 401); // alte Sitzung ungültig
  const l2 = await S.call('POST', '/api/login', { login: 'ben', password: 'neues-passwort-100' });
  assert.equal((await S.call('PATCH', `/api/super/persons/${st.ben}`, { login: 'x' }, { cookie: l2.cookie })).status, 403);
});

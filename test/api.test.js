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

test('Dienstplan: Bereich, wiederkehrende Schicht, Zusage, Plan, Übernahme', async () => {
  const o = `/api/o/${st.org}`;
  const ar = await S.call('POST', `${o}/admin/areas`, { name: 'Markt' }, admin);
  assert.equal(ar.status, 200, JSON.stringify(ar.data));
  const markt = ar.data.areas.find((a) => a.name === 'Markt'); st.markt = markt.id;
  assert.ok(ar.data.me.orgs[0].areas.some((a) => a.id === markt.id));
  const wd = new Date(day(2) + 'T12:00:00Z').getUTCDay();
  const up = await S.call('PATCH', `${o}/admin/areas/${markt.id}`, { earlyMin: 60, templates: [{ weekday: wd, start: '06:30', end: '14:00', need: 2 }] }, admin);
  assert.equal(up.status, 200, JSON.stringify(up.data)); assert.equal(up.data.templates.length, 1);
  // Gleiche Vorlage erneut speichern erzeugt keine doppelten Schichten
  await S.call('PATCH', `${o}/admin/areas/${markt.id}`, { templates: [{ weekday: wd, start: '06:30', end: '14:00', need: 2 }] }, admin);
  const me = (await S.call('GET', `${o}/planner/me`, undefined, st.benTok)).data;
  const fut = me.shifts.filter((s) => s.date === day(2));
  assert.equal(fut.length, 1); assert.equal(fut[0].area, 'Markt');
  assert.equal((await S.call('PUT', `${o}/planner/me/availability`, { shiftId: fut[0].id, ok: true }, st.benTok)).status, 200);
  assert.equal((await S.call('PUT', `${o}/planner/me/availability`, { shiftId: 99999, ok: true }, st.benTok)).status, 404);
  const g = await S.call('POST', `${o}/planner/generate`, {}, admin);
  assert.ok(g.data.plan[fut[0].id].includes(st.ben));
  assert.equal((await S.call('GET', `${o}/planner/me`, undefined, st.benTok)).data.shifts.find((s) => s.id === fut[0].id).assigned, true);
  // Nachträglich angelegte Schicht vor fünf Tagen, Ben und Anna eingeteilt
  const past = day(-5);
  const ns = await S.call('POST', `${o}/planner/shifts`, { areaId: markt.id, date: past, start: '06:30', end: '14:00' }, admin);
  assert.equal(ns.status, 200, JSON.stringify(ns.data));
  const shiftId = ns.data.created; assert.ok(shiftId);
  assert.equal((await S.call('PUT', `${o}/planner/shifts/${shiftId}/assign`, { personIds: [st.ben, st.anna] }, admin)).status, 200);
  const state = await S.call('GET', `${o}/time/state?month=${past.slice(0, 7)}`, undefined, st.benTok);
  assert.ok(state.data.pendingPlan.some((p) => p.shiftId === shiftId), JSON.stringify(state.data.pendingPlan));
  const fp = await S.call('POST', `${o}/time/from-plan`, { shiftId }, st.benTok);
  assert.equal(fp.status, 200, JSON.stringify(fp.data)); assert.equal(fp.data.entry.source, 'plan');
  assert.equal(fp.data.entry.start, '06:30'); assert.equal(fp.data.entry.end, '14:00'); assert.equal(fp.data.entry.areaId, markt.id);
  assert.equal((await S.call('POST', `${o}/time/from-plan`, { shiftId }, st.benTok)).status, 400);
  // Verwaltung bucht die Schicht für alle übrigen
  const bulk = await S.call('POST', `${o}/planner/shifts/${shiftId}/book`, {}, admin);
  assert.equal(bulk.data.created, 1); assert.equal(bulk.data.problems.length, 1);
  // Bereich mit Buchungen lässt sich nicht löschen, nur ausschalten
  assert.equal((await S.call('DELETE', `${o}/admin/areas/${markt.id}`, undefined, admin)).status, 409);
  // Live stempeln mit Bereich
  const live = await S.call('POST', `${o}/time/start`, { areaId: markt.id }, st.benTok);
  assert.equal(live.status, 200); assert.equal(live.data.entry.areaId, markt.id);
  await S.call('DELETE', `${o}/time/entries/${live.data.entry.id}`, undefined, st.benTok);
  assert.equal((await S.call('POST', `${o}/time/start`, { areaId: 424242 }, st.benTok)).status, 400);
});

test('Offline-Stempel: nachgereicht, gekennzeichnet, doppelt gesendet, Grenzen', async () => {
  const o = `/api/o/${st.org}/time`;
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  assert.equal((await S.call('POST', `${o}/start`, { at: new Date(Date.now() + 10 * 60000).toISOString() }, st.annaTok)).status, 400);
  assert.equal((await S.call('POST', `${o}/start`, { at: ago(60 * 49) }, st.annaTok)).status, 400);
  const at = ago(90);
  const a = await S.call('POST', `${o}/start`, { at, areaId: st.markt }, st.annaTok);
  assert.equal(a.status, 200, JSON.stringify(a.data)); assert.equal(a.data.entry.source, 'offline');
  // Antwort ging verloren, die App sendet erneut: keine zweite Buchung
  const again = await S.call('POST', `${o}/start`, { at, areaId: st.markt }, st.annaTok);
  assert.equal(again.status, 200); assert.equal(again.data.entry.id, a.data.entry.id);
  const end = ago(30);
  const b = await S.call('POST', `${o}/stop`, { at: end }, st.annaTok);
  assert.equal(b.status, 200, JSON.stringify(b.data)); assert.equal(b.data.entry.netMin, 60);
  assert.equal((await S.call('POST', `${o}/stop`, { at: end }, st.annaTok)).data.entry.id, a.data.entry.id);
  await S.call('DELETE', `${o}/entries/${a.data.entry.id}`, undefined, st.annaTok);
});

test('Push: Abo, verschlüsselte Nachricht, Hinweis bei neuer Einteilung', async () => {
  const crypto = require('node:crypto');
  const PUSH = require('../lib/push'); const N = require('../lib/notify');
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys(); const auth = crypto.randomBytes(16);
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/test123', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
  const got = [];
  PUSH._setSender(async (url, opts) => { got.push({ url, opts }); return { status: 201 }; });
  const decrypt = (body) => {
    const salt = body.subarray(0, 16); const idlen = body[20]; const as = body.subarray(21, 21 + idlen); const ct = body.subarray(21 + idlen);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', ua.computeSecret(as), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), as]), 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    return JSON.parse(plain.subarray(0, plain.length - 1).toString());
  };
  assert.equal((await S.call('POST', '/api/me/push', { subscription: { ...sub, endpoint: 'https://evil.example/x' } }, st.benTok)).status, 400);
  assert.equal((await S.call('POST', '/api/me/push', { subscription: sub }, st.benTok)).data.devices, 1);
  assert.equal((await S.call('POST', '/api/me/push/test', {}, st.benTok)).data.sent, 1);
  assert.match(got[0].opts.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
  assert.equal(decrypt(got[0].opts.body).body, 'Benachrichtigungen funktionieren.');
  // Erster Lauf merkt sich den Bestand, erst neue Einteilungen werden gemeldet
  await N.tick();
  const plan = (await S.call('GET', `/api/o/${st.org}/planner/state`, undefined, admin)).data;
  const free = plan.shifts.find((x) => !(plan.plan[x.id] || []).includes(st.ben));
  await S.call('PUT', `/api/o/${st.org}/planner/shifts/${free.id}/assign`, { personIds: [st.ben] }, admin);
  got.length = 0;
  const r = await N.tick();
  assert.ok(r.sent >= 1, JSON.stringify(r));
  assert.equal(decrypt(got[0].opts.body).title, 'Neu im Dienstplan');
  got.length = 0; await N.tick(); assert.equal(got.length, 0); // nur einmal
  // Abgelaufenes Abo wird entfernt
  PUSH._setSender(async () => ({ status: 410 }));
  await S.call('POST', '/api/me/push/test', {}, st.benTok);
  assert.equal((await S.call('GET', '/api/me/push', undefined, st.benTok)).data.devices, 0);
});

test('Export: CSV und DATEV LODAS', async () => {
  const o = `/api/o/${st.org}`; const ym = day(-5).slice(0, 7);
  const csv = await S.call('GET', `${o}/admin/export/csv?month=${ym}`, undefined, admin);
  assert.equal(csv.status, 200); const t = csv.data.toString('utf8');
  assert.ok(t.startsWith('﻿Personalnummer;Name;Datum')); assert.match(t, /Ben Muster;.*;06:30;14:00;30;7:00;7,00;Markt;aus Dienstplan/);
  const sum = (await S.call('GET', `${o}/admin/export/summen?month=${ym}`, undefined, admin)).data.toString('utf8');
  assert.match(sum, /Ben Muster;/);
  assert.equal((await S.call('GET', `${o}/admin/export/csv?month=${ym}`, undefined, st.benTok)).status, 403);
  // DATEV erst nach Einrichtung
  const d0 = await S.call('GET', `${o}/admin/export/datev?month=${ym}`, undefined, admin);
  assert.equal(d0.status, 400); assert.match(d0.data.error, /Beraternummer/);
  assert.equal((await S.call('PUT', `${o}/admin/settings`, { settings: { datev_berater: '12a' } }, admin)).status, 400);
  await S.call('PUT', `${o}/admin/settings`, { settings: { datev_berater: '12345', datev_mandant: '678', datev_lohnart: '100' } }, admin);
  assert.match((await S.call('GET', `${o}/admin/export/datev?month=${ym}`, undefined, admin)).data.error, /Personalnummer/);
  const people = (await S.call('GET', `${o}/admin/members`, undefined, admin)).data.people;
  let n = 1000;
  for (const p of people) assert.equal((await S.call('PATCH', `${o}/admin/members/${p.id}`, { pnr: String(++n) }, admin)).status, 200);
  assert.equal((await S.call('PATCH', `${o}/admin/members/${st.ben}`, { pnr: 'x1' }, admin)).status, 400);
  await S.call('PATCH', `${o}/admin/areas/${st.markt}`, { costCenter: '20' }, admin);
  const d = await S.call('GET', `${o}/admin/export/datev?month=${ym}`, undefined, admin);
  assert.equal(d.status, 200, String(d.data.error)); const txt = d.data.toString('latin1');
  assert.match(txt, /^\[Allgemein\]\r\nZiel=LODAS\r\n/); assert.match(txt, /BeraterNr=12345/); assert.match(txt, /u_lod_bwd_buchung_standard/);
  const pnrBen = people.find((p) => p.id === st.ben) ? 1000 + people.findIndex((p) => p.id === st.ben) + 1 : 0;
  assert.match(txt, new RegExp(`\\r\\n10;${pnrBen};01\\.${ym.slice(5, 7)}\\.${ym.slice(0, 4)};7,00;1;100;"20";"Zeiterfassung";`));
});

test('Teams, Ausschluss aus dem Versand, Benachrichtigungs-Auswahl', async () => {
  const o = `/api/o/${st.org}`; const ym = day(-5).slice(0, 7);
  // Zweiter Bereich, Ben nur im Hofladen-Team
  const hof = (await S.call('POST', `${o}/admin/areas`, { name: 'Hofladen' }, admin)).data.areas.find((a) => a.name === 'Hofladen');
  const wd = new Date(day(3) + 'T12:00:00Z').getUTCDay();
  await S.call('PATCH', `${o}/admin/areas/${hof.id}`, { templates: [{ weekday: wd, start: '09:00', end: '13:00', need: 1 }] }, admin);
  const r = await S.call('PATCH', `${o}/admin/members/${st.ben}`, { areas: [hof.id, 999999] }, admin);
  assert.deepEqual(r.data.people.find((p) => p.id === st.ben).areas, [hof.id]);
  const me = (await S.call('GET', '/api/me', undefined, st.benTok)).data;
  assert.deepEqual(me.orgs.find((x) => x.id === st.org).myAreas, [hof.id]);
  const mine = (await S.call('GET', `${o}/planner/me`, undefined, st.benTok)).data.shifts;
  assert.ok(mine.every((x) => x.areaId === hof.id || x.assigned), 'nur Schichten des eigenen Teams');
  // Zusage für eine Markt-Schicht wird beim Planen nicht berücksichtigt
  const markt = (await S.call('GET', `${o}/planner/state`, undefined, admin)).data.shifts.find((x) => x.areaId === st.markt && x.date > day(0));
  await S.call('PUT', `${o}/planner/availability`, { personId: st.ben, shiftId: markt.id, ok: true }, admin);
  const g = (await S.call('POST', `${o}/planner/generate`, {}, admin)).data;
  assert.ok(!(g.plan[markt.id] || []).includes(st.ben));
  await S.call('PATCH', `${o}/admin/members/${st.ben}`, { areas: [] }, admin);
  // Ben nicht an die Lohnbuchhaltung
  await S.call('PATCH', `${o}/admin/members/${st.ben}`, { noExport: true }, admin);
  const csv = (await S.call('GET', `${o}/admin/export/csv?month=${ym}`, undefined, admin)).data.toString('utf8');
  assert.ok(!csv.includes('Ben Muster'));
  const ov = (await S.call('GET', `${o}/admin/overview?month=${ym}`, undefined, admin)).data;
  const b = ov.people.find((p) => p.id === st.ben);
  assert.equal(b.noExport, true); assert.ok(b.totals.netMin > 0, 'Stunden bleiben sichtbar');
  assert.ok(!require('../lib/mailer').checkMonth(st.org, ym).people.some((p) => p.personId === st.ben));
  await S.call('PATCH', `${o}/admin/members/${st.ben}`, { noExport: false }, admin);
  // Benachrichtigungen abwählen
  assert.equal((await S.call('PUT', '/api/me/push/prefs', { off: ['plan', 'quatsch'] }, st.benTok)).data.off.join(), 'plan');
  assert.deepEqual((await S.call('GET', '/api/me/push', undefined, st.benTok)).data.off, ['plan']);
  await S.call('PUT', '/api/me/push/prefs', { off: [] }, st.benTok);
});

test('Stundenlohn und Minijob-Grenze', async () => {
  const o = `/api/o/${st.org}`;
  assert.equal((await S.call('PATCH', `${o}/admin/members/${st.ben}`, { wage: 'abc' }, admin)).status, 400);
  const r = await S.call('PATCH', `${o}/admin/members/${st.ben}`, { wage: '15,00', wageFrom: '2020-01' }, admin);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const ben = r.data.people.find((p) => p.id === st.ben);
  assert.equal(ben.wages[0].cents, 1500); assert.ok(ben.earn); assert.equal(ben.minijob, true);
  const tm = await S.call('GET', `${o}/admin/members`, undefined, admin);
  assert.equal(tm.data.limit, require('../lib/earn').limitCents(Number(day(0).slice(0, 4))));
  // 2026: Mindestlohn 13,90 € → Grenze 603 €
  assert.equal(require('../lib/earn').limitCents(2026), 60300); assert.equal(require('../lib/earn').limitCents(2027), 63300);
  // Mitarbeiter sieht seinen eigenen Stand, aber keine fremden Löhne
  const own = await S.call('GET', `${o}/time/state?month=${day(-5).slice(0, 7)}`, undefined, st.benTok);
  assert.ok(own.data.earn && own.data.earn.cents > 0, JSON.stringify(own.data.earn));
  assert.equal((await S.call('GET', `${o}/admin/members`, undefined, st.benTok)).status, 403);
  const ov = await S.call('GET', `${o}/admin/overview?month=${day(-5).slice(0, 7)}`, undefined, admin);
  assert.ok(ov.data.people.find((p) => p.id === st.ben).earn);
  // Stundenlohn unter Mindestlohn wird gemeldet
  const low = await S.call('PATCH', `${o}/admin/members/${st.ben}`, { wage: '9' }, admin);
  assert.equal(low.data.people.find((p) => p.id === st.ben).earn.belowMin, true);
  assert.equal((await S.call('PATCH', `${o}/admin/members/${st.ben}`, { wage: null }, admin)).data.people.find((p) => p.id === st.ben).earn, null);
});

test('Pausenregeln pro Person, Neuberechnung, Mitarbeiter mit Buchungen nicht löschbar', async () => {
  const ym = day(-2).slice(0, 7); // Monat der 08:00–12:00-Buchung von Anna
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
  // Ohne Zuordnung: Zeiten fehlen, der Betreiber wird im betroffenen Monat darauf hingewiesen
  const missing = async (m, tok) => (await S.call('GET', `/api/o/${st.org}/admin/overview?month=${m}`, undefined, tok || admin)).data.kimaiMissing;
  await S.call('PUT', '/api/super/kimai', { enabled: true }, admin);
  const s0 = await S.call('POST', '/api/super/kimai/sync', {}, admin);
  assert.equal(s0.data.added, 0); assert.match(s0.data.message, /Anna Beispiel, Fremd Person/);
  assert.deepEqual(await missing(ym), ['Anna Beispiel', 'Fremd Person']);
  assert.deepEqual(await missing(t0.slice(0, 7)), []);
  await S.call('PUT', '/api/super/kimai/mapping', { kimaiUserId: 11, personId: st.anna }, admin);
  const sync = await S.call('POST', '/api/super/kimai/sync', {}, admin);
  assert.equal(sync.status, 200, JSON.stringify(sync.data));
  assert.equal(sync.data.added, 2); assert.deepEqual(sync.data.unmapped, [12]); assert.equal(sync.data.skippedOpen, 1);
  const list = await S.call('GET', `/api/o/${st.org}/time/state?month=${ym}`, undefined, st.annaTok);
  const k = list.data.entries.filter((e) => e.source === 'kimai');
  assert.equal(k.length, 2);
  const long = k.find((e) => e.kimaiId === 501);
  assert.equal(long.start, '08:00'); assert.equal(long.end, '16:00'); assert.equal(long.pauseMin, 30); assert.equal(long.pauseAuto, true);
  assert.deepEqual(await missing(ym), ['Fremd Person']);
  await S.call('PUT', '/api/super/kimai', { enabled: false }, admin);
  assert.deepEqual(await missing(ym), []); // nach dem Umstieg kein Hinweis mehr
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

test('Kimai: fehlende Personen anlegen', async () => {
  const t0 = U().today(); const ym = new Date(Date.UTC(+t0.slice(0, 4), +t0.slice(5, 7) - 2, 1)).toISOString().slice(0, 7);
  const create = (ids, tok) => S.call('POST', '/api/super/kimai/persons', { kimaiUserIds: ids }, tok);
  assert.equal((await create([12], st.annaTok)).status, 403);
  assert.equal((await create([], admin)).status, 400);
  const r = await create([11, 12], admin);
  assert.deepEqual(r.data, { created: ['Fremd Person'], skipped: ['Anna Beispiel'] });
  assert.deepEqual((await create([12], admin)).data, { created: [], skipped: ['Fremd Person'] }); // keine Doppelten
  // Zeiten aus dem Vormonat kommen mit, obwohl die Person erst jetzt angelegt wurde
  await S.call('POST', '/api/super/kimai/sync', {}, admin);
  const ov = (await S.call('GET', `/api/o/${st.org}/admin/overview?month=${ym}`, undefined, admin)).data;
  assert.equal(ov.people.find((p) => p.name === 'Fremd Person').totals.netMin, 120);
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

test('PDF: Namen mit Sonderzeichen werden umgeschrieben statt „?“', () => {
  const { toWinAnsi } = require('../lib/pdf');
  const s = (x) => toWinAnsi(x).toString('latin1');
  assert.equal(s('Rebecca Gulaș'), 'Rebecca Gulas');
  assert.equal(s('Łukasz Wójcik'), 'Lukasz Wójcik');
  assert.equal(s('Nguyễn'), 'Nguyen');
  assert.equal(s('Gula​'), 'Gula');
  assert.equal(s('Zoë Müller'), 'Zoë Müller');
  assert.equal(toWinAnsi('Š')[0], 0x8A);
});

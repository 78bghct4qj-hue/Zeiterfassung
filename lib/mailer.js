'use strict';
const { db, orgSettings } = require('./db');
const U = require('./util');
const smtp = require('./smtp');
const T = require('./time');
const { monthPdf } = require('./report');
const { zip } = require('./zip');
const LOGO = require('./logo');

/* ---------- Mailkonten (Passwort nur verschlüsselt gespeichert) ---------- */
function publicAccount(a) {
  return { id: a.id, name: a.name, host: a.host, port: a.port, security: a.security, username: a.username, hasPassword: !!a.pass_enc,
    fromName: a.from_name, fromAddr: a.from_addr, lastTestTs: a.last_test_ts, lastTestOk: a.last_test_ok == null ? null : !!a.last_test_ok };
}
function loadAccount(id) {
  const a = db.prepare('SELECT * FROM mail_accounts WHERE id=?').get(id);
  if (!a) return null;
  return { ...a, password: a.pass_enc ? U.unseal(a.pass_enc) : '' };
}

/* ---------- Texte ---------- */
const fileSafe = (s) => String(s).replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
const DEFAULT_SUBJECT = 'Arbeitszeitnachweise {monat} – {firma}';
const DEFAULT_BODY = 'Guten Tag,\n\nanbei die Arbeitszeitnachweise für {monat} ({firma}).\n\n{liste}\n\nDiese Nachricht wurde automatisch erstellt.\n';
function fill(tpl, vars) { return tpl.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m)); }

function recipients(settings) {
  return String(settings.lohn_mail || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
}

/* ---------- Monatsdaten ---------- */
const excludedIds = (orgId) => new Set(db.prepare('SELECT person_id FROM members WHERE org_id=? AND no_export=1').all(orgId).map((r) => r.person_id));
/** Personen mit Buchungen im Monat. Wer „nicht an die Lohnbuchhaltung“ ist, fehlt – außer mit withExcluded. */
function monthPeople(orgId, ym, withExcluded) {
  const skip = withExcluded ? new Set() : excludedIds(orgId);
  const entries = T.listEntries(orgId, ym, null).filter((e) => !skip.has(e.personId));
  const byPerson = new Map();
  for (const e of entries) { if (!byPerson.has(e.personId)) byPerson.set(e.personId, []); byPerson.get(e.personId).push(e); }
  const names = new Map(byPerson.size ? db.prepare('SELECT DISTINCT p.id, p.name FROM time_entries t JOIN persons p ON p.id=t.person_id WHERE t.org_id=?').all(orgId).map((r) => [r.id, r.name]) : []);
  const out = [];
  for (const [pid, list] of byPerson) out.push({ personId: pid, name: names.get(pid) || 'Unbekannt', entries: list, totals: T.totals(list) });
  return out.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

function pdfFor(org, settings, person, ym) {
  return monthPdf({
    employer: settings.letterhead_name || org.name, address: settings.letterhead_address, logo: LOGO.get(org.id), person: person.name, month: ym,
    entries: person.entries, kind: org.kind,
    areas: new Map(db.prepare('SELECT id,name FROM areas WHERE org_id=?').all(org.id).map((r) => [r.id, r.name])),
  });
}
function pdfName(person, ym) { return `Arbeitszeit_${ym}_${fileSafe(person.name) || 'Person'}.pdf`; }

/** Prüft, ob der Monat versandfertig ist. */
function checkMonth(orgId, ym) {
  const org = db.prepare('SELECT * FROM orgs WHERE id=?').get(orgId);
  const settings = orgSettings(orgId);
  const people = monthPeople(orgId, ym);
  const problems = [];
  const rec = recipients(settings);
  if (!rec.length) problems.push('Keine Empfängeradresse der Lohnbuchhaltung hinterlegt.');
  else if (rec.some((r) => !U.isEmail(r))) problems.push('Eine Empfängeradresse der Lohnbuchhaltung ist ungültig.');
  if (!settings.smtp_account_id || !db.prepare('SELECT 1 FROM mail_accounts WHERE id=?').get(Number(settings.smtp_account_id))) problems.push('Kein Mailkonto für den Versand ausgewählt.');
  if (!people.length) problems.push('In diesem Monat gibt es keine Buchungen.');
  const open = people.filter((p) => p.totals.open > 0);
  if (open.length) problems.push('Offene Buchungen (nicht beendet): ' + open.map((p) => p.name).join(', ') + '.');
  return { org, settings, people, problems, recipients: rec };
}

function logSend(orgId, ym, personId, origin, status, to, detail) {
  db.prepare('INSERT INTO sends(org_id,month,person_id,ts,origin,status,to_addr,detail) VALUES(?,?,?,?,?,?,?,?)')
    .run(orgId, ym, personId, new Date().toISOString(), origin, status, to, String(detail || '').slice(0, 500));
}

/**
 * Monatsnachweise senden. origin: 'auto' | 'manuell'.
 * Rückgabe: { ok, sent:[{name}], problems:[], error? }
 */
async function sendMonth(orgId, ym, origin, opts = {}) {
  const chk = checkMonth(orgId, ym);
  const { org, settings } = chk;
  let people = chk.people;
  if (opts.onlyPersonId) people = people.filter((p) => p.personId === opts.onlyPersonId);
  if (origin === 'auto' && settings.send_mode === 'einzeln') {
    const okIds = new Set(db.prepare("SELECT person_id FROM sends WHERE org_id=? AND month=? AND status='ok' AND person_id IS NOT NULL").all(orgId, ym).map((r) => r.person_id));
    people = people.filter((p) => !okIds.has(p.personId));
  }
  if (chk.problems.length) {
    if (origin === 'auto') logSend(orgId, ym, null, origin, 'blockiert', chk.recipients.join(', '), chk.problems.join(' '));
    return { ok: false, problems: chk.problems, sent: [] };
  }
  const acc = loadAccount(Number(settings.smtp_account_id));
  const vars = { firma: settings.letterhead_name || org.name, monat: U.fmtMonth(ym), anzahl: String(people.length) };
  const subjectTpl = settings.mail_subject || DEFAULT_SUBJECT;
  const bodyTpl = settings.mail_body || DEFAULT_BODY;
  const line = (p) => `- ${p.name}: ${U.hm(p.totals.netMin)} h (${p.totals.days} Tage)`;
  const jobs = settings.send_mode === 'einzeln'
    ? people.map((p) => ({ personId: p.personId, people: [p], vars: { ...vars, name: p.name, liste: line(p) } }))
    : [{ personId: null, people, vars: { ...vars, name: '', liste: people.map(line).join('\n') } }];
  const sent = []; const errors = [];
  for (const job of jobs) {
    const attachments = job.people.map((p) => ({ filename: pdfName(p, ym), type: 'application/pdf', content: pdfFor(org, settings, p, ym) }));
    try {
      await smtp.send(acc, { to: chk.recipients, subject: fill(subjectTpl, job.vars), text: fill(bodyTpl, job.vars), attachments });
      logSend(orgId, ym, job.personId, origin, 'ok', chk.recipients.join(', '), job.people.map((p) => p.name).join(', '));
      job.people.forEach((p) => sent.push(p.name));
    } catch (e) {
      logSend(orgId, ym, job.personId, origin, 'fehler', chk.recipients.join(', '), e.message);
      errors.push(e.message);
    }
  }
  return { ok: !errors.length, sent, problems: [], error: errors[0] };
}

function zipForMonth(orgId, ym) {
  const org = db.prepare('SELECT * FROM orgs WHERE id=?').get(orgId);
  const settings = orgSettings(orgId);
  const people = monthPeople(orgId, ym);
  return zip(people.map((p) => ({ name: pdfName(p, ym), data: pdfFor(org, settings, p, ym) })));
}
function pdfForPerson(orgId, ym, personId) {
  const org = db.prepare('SELECT * FROM orgs WHERE id=?').get(orgId);
  const settings = orgSettings(orgId);
  const p = db.prepare('SELECT id,name FROM persons WHERE id=?').get(personId);
  if (!p) return null;
  const entries = T.listEntries(orgId, ym, personId);
  const person = { personId, name: p.name, entries, totals: T.totals(entries) };
  return { buf: pdfFor(org, settings, person, ym), name: pdfName(person, ym) };
}

/* ---------- Monatsversand-Planer ---------- */
/** Läuft regelmäßig: sendet den Vormonat, sobald Tag/Uhrzeit erreicht sind und noch nichts gesendet wurde. */
async function autoSendTick() {
  const lp = U.localParts(new Date().toISOString());
  const day = Number(lp.date.slice(8, 10)); const hour = Number(lp.time.slice(0, 2));
  const prev = U.addMonths(U.monthOf(lp.date), -1);
  for (const o of db.prepare("SELECT id FROM orgs WHERE active=1").all()) {
    const s = orgSettings(o.id);
    if (s.auto_send !== '1') continue;
    const due = day > Number(s.send_day) || (day === Number(s.send_day) && hour >= Number(s.send_hour));
    if (!due) continue;
    const people = monthPeople(o.id, prev);
    if (!people.length) continue;
    if (s.send_mode === 'einzeln') {
      const okIds = new Set(db.prepare("SELECT person_id FROM sends WHERE org_id=? AND month=? AND status='ok' AND person_id IS NOT NULL").all(o.id, prev).map((r) => r.person_id));
      if (people.every((p) => okIds.has(p.personId))) continue;
    } else if (db.prepare("SELECT 1 FROM sends WHERE org_id=? AND month=? AND status='ok' LIMIT 1").get(o.id, prev)) continue;
    // Blockierte Versuche höchstens alle 6 Stunden wiederholen, damit das Protokoll nicht überläuft.
    const lastTry = db.prepare("SELECT ts FROM sends WHERE org_id=? AND month=? AND origin='auto' ORDER BY id DESC LIMIT 1").get(o.id, prev);
    if (lastTry && Date.now() - Date.parse(lastTry.ts) < 6 * 3600 * 1000) continue;
    try { await sendMonth(o.id, prev, 'auto'); } catch (e) { console.error('Auto-Versand', o.id, e.message); }
  }
}

module.exports = {
  publicAccount, loadAccount, excludedIds, checkMonth, sendMonth, zipForMonth, pdfForPerson, monthPeople, autoSendTick, recipients,
  DEFAULT_SUBJECT, DEFAULT_BODY, fileSafe,
};

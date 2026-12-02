'use strict';
/* Monatsdaten für die Lohnbuchhaltung: CSV (Buchungen, Summen) und DATEV LODAS (ASCII-Import, Stunden je Person). */
const { db, orgSettings } = require('./db');
const U = require('./util');
const T = require('./time');
const E = require('./earn');

const q = (v) => { const s = String(v == null ? '' : v); return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows) => Buffer.from('﻿' + rows.map((r) => r.map(q).join(';')).join('\r\n') + '\r\n', 'utf8');
const dec = (min) => U.dec(min);
const SRC = { live: 'gestempelt', offline: 'offline gestempelt', nachtrag: 'nachgetragen', plan: 'aus Dienstplan', admin: 'Verwaltung', kimai: 'Kimai' };

function base(orgId, ym) {
  const people = new Map(db.prepare('SELECT p.id, p.name, m.pnr, m.minijob FROM members m JOIN persons p ON p.id=m.person_id WHERE m.org_id=?').all(orgId).map((r) => [r.id, r]));
  const areas = new Map(db.prepare('SELECT id, name, cost_center FROM areas WHERE org_id=?').all(orgId).map((r) => [r.id, r]));
  const skip = new Set(db.prepare('SELECT person_id FROM members WHERE org_id=? AND no_export=1').all(orgId).map((r) => r.person_id));
  const entries = T.listEntries(orgId, ym, null).filter((e) => !e.open && !skip.has(e.personId))
    .sort((a, b) => ((people.get(a.personId) || {}).name || '').localeCompare((people.get(b.personId) || {}).name || '', 'de') || (a.date + a.start).localeCompare(b.date + b.start));
  return { people, areas, entries };
}

function entriesCsv(orgId, ym) {
  const { people, areas, entries } = base(orgId, ym);
  return csv([['Personalnummer', 'Name', 'Datum', 'Beginn', 'Ende', 'Pause (Min)', 'Arbeitszeit (Std:Min)', 'Arbeitszeit (Stunden)', 'Bereich', 'Erfassung', 'Erfasst am', 'Bemerkung']]
    .concat(entries.map((e) => { const p = people.get(e.personId) || {}; return [p.pnr || '', p.name || '', U.fmtDate(e.date), e.start, e.end, e.pauseMin, U.hm(e.netMin), dec(e.netMin),
      e.areaId ? (areas.get(e.areaId) || {}).name || '' : '', SRC[e.source] || e.source, U.fmtDate(U.localParts(e.recordedAt).date), e.note || '']; })));
}

function totalsCsv(orgId, ym) {
  const { people, areas, entries } = base(orgId, ym);
  const earn = E.statusMap(orgId, ym);
  const sums = new Map();
  for (const e of entries) {
    const s = sums.get(e.personId) || { min: 0, days: new Set(), area: new Map() };
    s.min += e.netMin; s.days.add(e.date);
    const an = e.areaId ? (areas.get(e.areaId) || {}).name || '' : 'ohne Bereich';
    s.area.set(an, (s.area.get(an) || 0) + e.netMin);
    sums.set(e.personId, s);
  }
  const areaNames = [...new Set([...sums.values()].flatMap((s) => [...s.area.keys()]))].sort((a, b) => a.localeCompare(b, 'de'));
  const head = ['Personalnummer', 'Name', 'Monat', 'Tage', 'Stunden (Std:Min)', 'Stunden (dezimal)'].concat(areaNames.length > 1 ? areaNames.map((a) => `davon ${a}`) : [], ['Stundenlohn', 'Verdienst', 'Minijob']);
  const rows = [...sums].map(([pid, s]) => {
    const p = people.get(pid) || {}; const r = earn.get(pid);
    return [p.pnr || '', p.name || '', U.fmtMonth(ym), s.days.size, U.hm(s.min), dec(s.min)]
      .concat(areaNames.length > 1 ? areaNames.map((a) => dec(s.area.get(a) || 0)) : [],
        [r ? (r.wage / 100).toFixed(2).replace('.', ',') : '', r ? (r.monthCents / 100).toFixed(2).replace('.', ',') : '', p.minijob ? 'ja' : 'nein']);
  }).sort((a, b) => a[1].localeCompare(b[1], 'de'));
  return csv([head].concat(rows));
}

/** Was für DATEV fehlt (leer = alles da). */
function datevProblems(orgId, ym) {
  const s = orgSettings(orgId); const out = [];
  if (!/^\d{4,7}$/.test(s.datev_berater)) out.push('Beraternummer fehlt (Einstellungen → Export für die Lohnbuchhaltung).');
  if (!/^\d{1,5}$/.test(s.datev_mandant)) out.push('Mandantennummer fehlt.');
  if (!/^\d{1,4}$/.test(s.datev_lohnart)) out.push('Lohnart für die Stunden fehlt.');
  const { people, entries } = base(orgId, ym);
  const missing = [...new Set(entries.map((e) => e.personId))].map((id) => people.get(id)).filter((p) => !p || !/^\d{1,5}$/.test(p.pnr));
  if (missing.length) out.push('Ohne Personalnummer (im Team eintragen): ' + missing.map((p) => (p ? p.name : '?')).join(', ') + '.');
  return out;
}

/**
 * DATEV LODAS, ASCII-Import in die Erfassungstabelle „Standard“:
 * je Person (und Kostenstelle des Bereichs) eine Zeile mit den Stunden des Monats (Bezugsschlüssel 1 = Stunden).
 * Nur Ziffern und Kennungen, keine Namen – damit ist die Datei reines ASCII.
 */
function datevLodas(orgId, ym) {
  const s = orgSettings(orgId);
  const { people, areas, entries } = base(orgId, ym);
  const sums = new Map();
  for (const e of entries) {
    const cc = e.areaId ? ((areas.get(e.areaId) || {}).cost_center || '') : '';
    const k = `${e.personId}|${cc}`;
    sums.set(k, (sums.get(k) || 0) + e.netMin);
  }
  const period = `01.${ym.slice(5, 7)}.${ym.slice(0, 4)}`;
  const lines = [
    '[Allgemein]', 'Ziel=LODAS', 'Version_SST=1.0', `BeraterNr=${s.datev_berater}`, `MandantenNr=${s.datev_mandant}`,
    'Feldtrennzeichen=;', 'Zahlenkomma=,', 'Datumsformat=TT.MM.JJJJ', 'Stringbegrenzer="', '',
    '[Satzbeschreibung]', '10;u_lod_bwd_buchung_standard;pnr#bwd;abrechnung_zeitraum#bwd;bs_wert_butab#bwd;bs_nr#bwd;la_eigene#bwd;kostenstelle#bwd;bemerkung#bwd;', '',
    '[Bewegungsdaten]',
  ];
  for (const [k, min] of [...sums].sort((a, b) => Number((people.get(Number(a[0].split('|')[0])) || {}).pnr) - Number((people.get(Number(b[0].split('|')[0])) || {}).pnr))) {
    const [pid, cc] = k.split('|');
    const pnr = (people.get(Number(pid)) || {}).pnr;
    lines.push(`10;${pnr};${period};${dec(min)};1;${s.datev_lohnart};${cc ? `"${cc.replace(/[^\x20-\x7e]/g, '').replace(/"/g, '')}"` : ''};"Zeiterfassung";`);
  }
  return Buffer.from(lines.join('\r\n') + '\r\n', 'latin1');
}

module.exports = { entriesCsv, totalsCsv, datevLodas, datevProblems };

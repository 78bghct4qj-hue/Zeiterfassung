'use strict';
/* Stundenlohn, Verdienst und Minijob-Verdienstgrenze.
 * Die Grenze ist seit 10/2022 an den Mindestlohn gekoppelt (§ 8 Abs. 1a SGB IV):
 * Mindestlohn × 130 / 3, auf volle Euro aufgerundet. Der Mindestlohn je Jahr ist einstellbar. */
const { db, getSetting, setSetting, audit } = require('./db');
const U = require('./util');

const DEFAULT_MINDESTLOHN = '2024:12.41,2025:12.82,2026:13.90,2027:14.60';

function mlTable() {
  return String(getSetting('mindestlohn', DEFAULT_MINDESTLOHN)).split(',').map((x) => x.split(':'))
    .map(([y, v]) => [Number(y), Math.round(Number(v) * 100)]).filter(([y, c]) => y > 2000 && c > 0).sort((a, b) => a[0] - b[0]);
}
/** Mindestlohn in Cent für ein Jahr (letzter bekannter Wert, falls das Jahr fehlt). */
function minWage(year) {
  let c = 0;
  for (const [y, v] of mlTable()) if (y <= year) c = v;
  return c || (mlTable()[0] || [0, 0])[1];
}
/** Monatliche Minijob-Grenze in Cent. */
function limitCents(year) { return Math.ceil(minWage(year) * 130 / 3 / 100) * 100; }

function saveMindestlohn(ctx, list) {
  if (!Array.isArray(list) || !list.length || list.length > 30) throw new Error('Ungültige Liste');
  const clean = list.map((r) => {
    const y = Number(r.year); const v = Number(String(r.value).replace(',', '.'));
    if (!Number.isInteger(y) || y < 2015 || y > 2100 || !(v >= 5 && v <= 100)) throw new Error('Bitte Jahr und Betrag in Euro angeben, z. B. 2026 und 13,90.');
    return `${y}:${v.toFixed(2)}`;
  });
  const old = getSetting('mindestlohn', DEFAULT_MINDESTLOHN);
  setSetting('mindestlohn', [...new Set(clean)].sort().join(','));
  audit(ctx, 'mindestlohn', { old: { value: old }, next: { value: getSetting('mindestlohn') } });
}

/* ---------- Stundenlöhne (mit Gültigkeit ab Monat) ---------- */
function wageAt(orgId, personId, ym) {
  const r = db.prepare('SELECT cents FROM wages WHERE org_id=? AND person_id=? AND from_month<=? ORDER BY from_month DESC LIMIT 1').get(orgId, personId, ym);
  return r ? r.cents : null;
}
function wageHistory(orgId, personId) {
  return db.prepare('SELECT from_month AS fromMonth, cents FROM wages WHERE org_id=? AND person_id=? ORDER BY from_month DESC').all(orgId, personId);
}
/** cents = null entfernt alle Lohnangaben der Person. */
function setWage(ctx, orgId, personId, cents, fromMonth) {
  const old = wageHistory(orgId, personId);
  if (cents === null) db.prepare('DELETE FROM wages WHERE org_id=? AND person_id=?').run(orgId, personId);
  else db.prepare('INSERT INTO wages(org_id,person_id,from_month,cents) VALUES(?,?,?,?) ON CONFLICT(org_id,person_id,from_month) DO UPDATE SET cents=excluded.cents').run(orgId, personId, fromMonth, cents);
  audit(ctx, 'wage', { orgId, subjectPersonId: personId, old: { wages: old }, next: { wages: wageHistory(orgId, personId) } });
}

/* ---------- Verdienst ---------- */
/** Netto-Minuten je Person und Monat (lokale Zeit) für ein Kalenderjahr, nur beendete Buchungen. */
function yearMinutes(orgId, year, personId) {
  const a = U.localToIso(`${year}-01-01`, '00:00'); const b = U.localToIso(`${year + 1}-01-01`, '00:00');
  const rows = personId
    ? db.prepare('SELECT person_id, start_ts, end_ts, pause_min FROM time_entries WHERE org_id=? AND person_id=? AND start_ts>=? AND start_ts<? AND end_ts IS NOT NULL').all(orgId, personId, a, b)
    : db.prepare('SELECT person_id, start_ts, end_ts, pause_min FROM time_entries WHERE org_id=? AND start_ts>=? AND start_ts<? AND end_ts IS NOT NULL').all(orgId, a, b);
  const out = new Map();
  for (const r of rows) {
    const m = Number(U.localParts(r.start_ts).date.slice(5, 7)) - 1;
    const net = Math.max(0, Math.round((Date.parse(r.end_ts) - Date.parse(r.start_ts)) / 60000) - r.pause_min);
    if (!out.has(r.person_id)) out.set(r.person_id, new Array(12).fill(0));
    out.get(r.person_id)[m] += net;
  }
  return out;
}

const euro = (c) => (c / 100).toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: 0 }) + ' €';

/**
 * Stand je Person für einen Monat: Verdienst, Jahressumme, Grenze, Ampel und ein kurzer Hinweistext.
 * planned: Map personId -> geplante Minuten im Monat (noch nicht gebucht), optional.
 * Rückgabe: Map personId -> { wage, minijob, monthCents, planCents, yearCents, limit, level: ok|warn|over, text, belowMin }
 */
function statusMap(orgId, ym, planned, onlyPersonId) {
  const year = Number(ym.slice(0, 4)); const mi = Number(ym.slice(5, 7)) - 1;
  const limit = limitCents(year); const ml = minWage(year);
  const members = onlyPersonId
    ? db.prepare('SELECT person_id, minijob FROM members WHERE org_id=? AND person_id=?').all(orgId, onlyPersonId)
    : db.prepare('SELECT person_id, minijob FROM members WHERE org_id=?').all(orgId);
  const minutes = yearMinutes(orgId, year, onlyPersonId);
  const out = new Map();
  for (const m of members) {
    const wage = wageAt(orgId, m.person_id, ym);
    if (wage == null) continue;
    const mins = minutes.get(m.person_id) || new Array(12).fill(0);
    const monthly = mins.map((n, i) => Math.round(n / 60 * (wageAt(orgId, m.person_id, `${year}-${String(i + 1).padStart(2, '0')}`) || 0)));
    const monthCents = monthly[mi];
    const planCents = Math.round(((planned && planned.get(m.person_id)) || 0) / 60 * wage);
    const first = monthly.findIndex((c, i) => c > 0 || i === mi);
    const upTo = monthly.slice(0, mi + 1).reduce((a, c) => a + c, 0) + planCents;
    const months = mi - first + 1;
    const avg = Math.round(upTo / months);
    const cur = monthCents + planCents;
    const r = { wage, minijob: !!m.minijob, monthCents, planCents, yearCents: upTo, limit, yearLimit: limit * 12, avgCents: avg, level: 'ok', text: '', belowMin: wage < ml, minWage: ml };
    if (m.minijob) {
      const plan = planCents ? ' inkl. Plan' : '';
      const since = months > 1 ? ` seit ${U.fmtMonth(`${year}-${String(first + 1).padStart(2, '0')}`).split(' ')[0]}` : '';
      if (upTo > limit * 12) { r.level = 'over'; r.text = `${year} bisher ${euro(upTo)}${plan} – über der Jahresgrenze von ${euro(limit * 12)}.`; }
      else if (cur > 2 * limit) { r.level = 'over'; r.text = `Diesen Monat ${euro(cur)}${plan} – mehr als das Doppelte der Grenze (${euro(limit)}).`; }
      else if (avg > limit) { r.level = 'over'; r.text = `Durchschnitt${since}: ${euro(avg)} pro Monat${plan} – über der Grenze von ${euro(limit)}.`; }
      else if (cur > limit) { r.level = 'warn'; r.text = `Diesen Monat ${euro(cur)}${plan} – über ${euro(limit)}. Zulässig nur, wenn der Jahresdurchschnitt darunter bleibt.`; }
      else if (cur > limit * 0.85) { r.level = 'warn'; r.text = `Diesen Monat ${euro(cur)} von ${euro(limit)}${plan} – knapp.`; }
      else if (avg > limit * 0.9) { r.level = 'warn'; r.text = `Diesen Monat ${euro(cur)}${plan}, Durchschnitt${since} ${euro(avg)} – knapp unter ${euro(limit)}.`; }
      else r.text = `Diesen Monat ${euro(cur)} von ${euro(limit)}${plan}`;
    } else r.text = euro(cur) + (planCents ? ' (mit Plan)' : '');
    if (r.belowMin) r.text += ` Stundenlohn unter dem Mindestlohn (${(ml / 100).toFixed(2).replace('.', ',')} €)!`;
    out.set(m.person_id, r);
  }
  return out;
}

module.exports = { DEFAULT_MINDESTLOHN, mlTable, minWage, limitCents, saveMindestlohn, wageAt, wageHistory, setWage, statusMap, euro };

'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TZ = process.env.TIMEZONE || 'Europe/Berlin';

/* ---------- Datum und Zeit (Zeitzone fest, unabhängig vom Systemzeitgeber) ---------- */
const dtfCache = new Map();
function dtf(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    dtfCache.set(tz, f);
  }
  return f;
}
function partsAt(ms, tz = TZ) {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(ms))) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return o;
}
/* Der Versatz ändert sich nur bei Zeitumstellungen, und die liegen weltweit auf vollen Viertelstunden.
 * Daher wird er je Viertelstunde einmal mit Intl berechnet und gemerkt (Intl ist vergleichsweise langsam). */
const Q = 15 * 60000;
const offCache = new Map();
function offsetAt(ms, tz = TZ) {
  const k = tz + '|' + Math.floor(ms / Q);
  let off = offCache.get(k);
  if (off === undefined) {
    const p = partsAt(ms, tz);
    off = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
    if (offCache.size > 50000) offCache.clear();
    offCache.set(k, off);
  }
  return off;
}
const pad = (n) => (n < 10 ? '0' + n : String(n));
/** UTC-ISO -> { date:'YYYY-MM-DD', time:'HH:MM' } in lokaler Zeit. */
function localParts(iso, tz = TZ) {
  const ms = Date.parse(iso);
  const d = new Date(ms + offsetAt(ms, tz));
  return { date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
}
/** Lokales Datum + Uhrzeit -> UTC-ISO (Sekunden = 0). Nicht existierende Zeiten (Sommerzeit-Lücke) rutschen nach vorn. */
function localToIso(date, time, tz = TZ) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const naive = Date.UTC(y, m - 1, d, hh, mm, 0);
  let guess = naive - offsetAt(naive, tz);
  guess = naive - offsetAt(guess, tz);
  return new Date(guess).toISOString();
}
function today(tz = TZ) { return localParts(new Date().toISOString(), tz).date; }
function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n, 12)).toISOString().slice(0, 10);
}
function weekday(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}
function monthOf(date) { return date.slice(0, 7); }
function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1, 12));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}`;
}
/** [von, bis) als lokale Datumsstrings für einen Monat. */
function monthRange(ym) { return [ym + '-01', addMonths(ym, 1) + '-01']; }
function daysInMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T12:00:00Z'))
  && new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s;
const isTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const isMonth = (s) => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const WD_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
function fmtDate(iso) { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y}`; }
function fmtMonth(ym) { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; }
/** Minuten -> "7:30" */
function hm(min) { const s = min < 0 ? '-' : ''; const a = Math.abs(Math.round(min)); return `${s}${Math.floor(a / 60)}:${pad(a % 60)}`; }
/** Minuten -> "7,50" Dezimalstunden */
function dec(min) { return (Math.round(min / 60 * 100) / 100).toFixed(2).replace('.', ','); }

/* ---------- Verschlüsselung ruhender Geheimnisse (SMTP-/Kimai-Zugang) ---------- */
let KEY = null;
function loadKey(dataDir) {
  if (process.env.SECRET_KEY) {
    KEY = crypto.createHash('sha256').update(process.env.SECRET_KEY).digest();
    return;
  }
  const file = path.join(dataDir, 'app.key');
  if (fs.existsSync(file)) KEY = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
  else {
    KEY = crypto.randomBytes(32);
    fs.writeFileSync(file, KEY.toString('hex') + '\n', { mode: 0o600 });
  }
  if (KEY.length !== 32) throw new Error('app.key ist ungültig');
}
function seal(plain) {
  if (!KEY) throw new Error('Schlüssel nicht geladen');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function unseal(blob) {
  if (!blob) return '';
  if (!KEY) throw new Error('Schlüssel nicht geladen');
  if (!blob.startsWith('v1:')) throw new Error('Unbekanntes Format');
  const raw = Buffer.from(blob.slice(3), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

const cleanText = (s, max = 200) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const isEmail = (s) => typeof s === 'string' && s.length <= 254 && /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(s);

module.exports = {
  TZ, partsAt, offsetAt, localParts, localToIso, today, addDays, weekday, monthOf, addMonths, monthRange, daysInMonth,
  isDate, isTime, isMonth, WD, WD_LONG, MONTHS, fmtDate, fmtMonth, hm, dec, pad,
  loadKey, seal, unseal, cleanText, isEmail,
};

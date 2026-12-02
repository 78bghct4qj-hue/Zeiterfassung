'use strict';
const { Pdf, fit, textWidth, W } = require('./pdf');
const U = require('./util');

const MARGIN = 56;
const INK = [0.12, 0.12, 0.11];
const GREY = [0.42, 0.41, 0.38];
const RULE = [0.78, 0.77, 0.74];
const HAIR = [0.88, 0.87, 0.85];

function sourceLabel(e) {
  if (e.source === 'live') return 'gestempelt';
  if (e.source === 'offline') return 'offline gest.';
  if (e.source === 'kimai') return 'Kimai';
  if (e.source === 'plan') return 'aus Plan';
  if (e.source === 'admin') return 'Verwaltung';
  const rec = U.localParts(e.recordedAt).date;
  return 'nachgetr. ' + U.fmtDate(rec).slice(0, 6);
}
function lastDay(ym) { return new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate(); }

/**
 * Monatsnachweis als PDF. entries: Ansichten aus time.view(), nur abgeschlossene werden gelistet.
 * opts: { employer, address, logo, person, month, entries, kind: 'firma'|'privat' }
 * Bei privaten Bereichen erscheinen weder Firmenname noch Anschrift, nur ein ggf. hinterlegtes Logo.
 */
function monthPdf(opts) {
  const firm = opts.kind !== 'privat';
  const pdf = new Pdf({ title: `Arbeitszeitnachweis ${opts.person} ${U.fmtMonth(opts.month)}`, author: firm ? opts.employer : opts.person });
  const entries = opts.entries.filter((e) => !e.open).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const R = W - MARGIN;
  const areaName = (e) => (e.areaId && opts.areas ? opts.areas.get(e.areaId) || '' : '');
  const withArea = entries.some((e) => areaName(e));
  const cols = [
    { k: 'date', t: 'Datum', x: MARGIN, w: 76, a: 'left' },
    { k: 'start', t: 'Beginn', x: MARGIN + 80, w: 38, a: 'right' },
    { k: 'end', t: 'Ende', x: MARGIN + 124, w: 46, a: 'right' },
    { k: 'pause', t: 'Pause', x: MARGIN + 176, w: 40, a: 'right' },
    { k: 'net', t: 'Arbeitszeit', x: MARGIN + 222, w: 52, a: 'right' },
  ].concat(withArea ? [
    { k: 'area', t: 'Bereich', x: MARGIN + 284, w: 70, a: 'left' },
    { k: 'src', t: 'Erfassung', x: MARGIN + 358, w: 72, a: 'left' },
    { k: 'note', t: 'Bemerkung', x: MARGIN + 434, w: R - MARGIN - 434, a: 'left' },
  ] : [
    { k: 'src', t: 'Erfassung', x: MARGIN + 290, w: 86, a: 'left' },
    { k: 'note', t: 'Bemerkung', x: MARGIN + 380, w: R - MARGIN - 380, a: 'left' },
  ]);
  const perArea = new Map();
  const ROW = 17;
  let page = 0; let y = 0;
  const cellX = (c) => (c.a === 'right' ? c.x + c.w : c.x);

  function letterhead() {
    const top = 44;
    let bottom = top;
    const addr = firm ? String(opts.address || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 4) : [];
    const name = firm ? (opts.employer || '') : '';
    if (opts.logo) {
      const maxW = 160; const maxH = 52;
      const sc = Math.min(maxW / opts.logo.w, maxH / opts.logo.h);
      const lw = opts.logo.w * sc; const lh = opts.logo.h * sc;
      pdf.image(opts.logo, MARGIN, top, lw, lh);
      bottom = top + lh;
      // Firmenname und Anschrift rechtsbündig neben dem Logo
      let ty = top + 9;
      if (name) { pdf.text(R, ty, fit(name, 220, 9.5, true), { size: 9.5, bold: true, align: 'right', color: INK }); ty += 12.5; }
      addr.forEach((l) => { pdf.text(R, ty, fit(l, 220, 8.5), { size: 8.5, align: 'right', color: GREY }); ty += 11; });
      bottom = Math.max(bottom, ty - 8);
    } else if (name || addr.length) {
      let ty = top + 10;
      if (name) { pdf.text(MARGIN, ty, fit(name, R - MARGIN, 12, true), { size: 12, bold: true, color: INK }); ty += 14; }
      addr.forEach((l) => { pdf.text(MARGIN, ty, l, { size: 8.5, color: GREY }); ty += 11; });
      bottom = ty - 8;
    }
    return bottom === top ? top - 8 : bottom;
  }

  function header() {
    page++; pdf.addPage();
    y = letterhead() + 34;
    pdf.text(MARGIN, y, 'Arbeitszeitnachweis', { size: 17, bold: true, color: INK });
    pdf.text(R, y, U.fmtMonth(opts.month), { size: 12, align: 'right', color: INK });
    y += 24;
    const meta = [['Name', opts.person], ['Zeitraum', `01.${opts.month.slice(5, 7)}. – ${lastDay(opts.month)}.${opts.month.slice(5, 7)}.${opts.month.slice(0, 4)}`]];
    if (firm && opts.employer) meta.push(['Arbeitgeber', opts.employer]);
    const colW = (R - MARGIN) / meta.length;
    meta.forEach(([k, v], i) => {
      const x = MARGIN + i * colW;
      pdf.text(x, y, k, { size: 7.5, color: GREY });
      pdf.text(x, y + 13, fit(v, colW - 12, 10, false), { size: 10, color: INK });
    });
    y += 40;
    tableHead();
  }
  function tableHead() {
    cols.forEach((c) => pdf.text(cellX(c), y, c.t, { size: 8, bold: true, align: c.a, color: GREY }));
    y += 6;
    pdf.line(MARGIN, y, R, y, { width: 0.8, color: INK });
    y += ROW - 4;
  }
  function footer(total) {
    const fy = 841.89 - 34;
    pdf.line(MARGIN, fy - 12, R, fy - 12, { width: 0.4, color: RULE });
    pdf.text(MARGIN, fy, `Aufzeichnung nach § 17 Abs. 1 MiLoG, erstellt am ${U.fmtDate(U.today())}`, { size: 7, color: GREY });
    pdf.text(R, fy, `Seite ${page} von ${total}`, { size: 7, color: GREY, align: 'right' });
  }

  header();
  const limit = 841.89 - 120;
  let lastDate = '';
  let net = 0; const days = new Set(); let autoUsed = false; let lateUsed = false;
  for (const e of entries) {
    if (y > limit) { header(); lastDate = ''; }
    const d = e.date.split('-');
    const wd = U.WD[U.weekday(e.date)];
    const endTxt = e.endDate !== e.date ? e.end + ' +1' : e.end;
    const pauseTxt = e.pauseMin ? `${e.pauseMin} min${e.pauseAuto ? '*' : ''}` : '–';
    if (e.pauseMin && e.pauseAuto) autoUsed = true;
    if (e.late) lateUsed = true;
    const cells = {
      date: e.date === lastDate ? '' : `${wd}  ${d[2]}.${d[1]}.${d[0]}`,
      start: e.start, end: endTxt, pause: pauseTxt, net: U.hm(e.netMin),
      src: sourceLabel(e) + (e.late ? ' !' : ''), note: e.note || '', area: areaName(e),
    };
    if (withArea) { const k = areaName(e) || 'ohne Bereich'; perArea.set(k, (perArea.get(k) || 0) + e.netMin); }
    cols.forEach((c) => {
      const dim = c.k === 'src' || c.k === 'pause';
      pdf.text(cellX(c), y, fit(cells[c.k], c.w - 2, 9, c.k === 'net'), { size: 9, bold: c.k === 'net', align: c.a, color: dim ? GREY : INK });
    });
    pdf.line(MARGIN, y + 6, R, y + 6, { width: 0.3, color: HAIR });
    lastDate = e.date; net += e.netMin; days.add(e.date);
    y += ROW;
  }
  if (!entries.length) { pdf.text(MARGIN, y, 'In diesem Monat wurden keine Arbeitszeiten erfasst.', { size: 9.5, color: GREY }); y += ROW; }

  if (y > limit - 30) header();
  y += 2;
  pdf.line(MARGIN, y - 8, R, y - 8, { width: 0.8, color: INK });
  y += 6;
  const netCol = cols.find((c) => c.k === 'net');
  pdf.text(MARGIN, y, 'Summe', { size: 10, bold: true, color: INK });
  pdf.text(MARGIN + 44, y, `${days.size} ${days.size === 1 ? 'Arbeitstag' : 'Arbeitstage'}`, { size: 9, color: GREY });
  pdf.text(netCol.x + netCol.w, y, U.hm(net) + ' h', { size: 10.5, bold: true, align: 'right', color: INK });
  pdf.text(netCol.x + netCol.w + 12, y, `= ${U.dec(net)} Stunden`, { size: 9, color: GREY });
  y += 16;
  if (perArea.size > 1) {
    for (const [k, v] of [...perArea].sort((a, b) => a[0].localeCompare(b[0], 'de'))) {
      if (y > 841.89 - 64) header();
      pdf.text(MARGIN + 44, y, fit(k, 150, 9), { size: 9, color: GREY });
      pdf.text(netCol.x + netCol.w, y, U.hm(v) + ' h', { size: 9, align: 'right', color: INK });
      y += 13;
    }
  }
  y += 14;

  const notes = [];
  if (autoUsed) notes.push('* Pause nach der Pausenregelung automatisch abgezogen; die Arbeitszeit ist ohne Pause angegeben.');
  if (lateUsed) notes.push('! Mehr als 7 Tage nach dem Arbeitstag erfasst.');
  notes.forEach((n) => { if (y > 841.89 - 64) header(); pdf.text(MARGIN, y, n, { size: 7.5, color: GREY }); y += 11; });

  // Fußzeilen mit Gesamtseitenzahl nachtragen
  const total = pdf.pages.length;
  for (let i = 0; i < total; i++) { pdf.cur = pdf.pages[i]; page = i + 1; footer(total); }
  return pdf.build();
}

module.exports = { monthPdf, textWidth };

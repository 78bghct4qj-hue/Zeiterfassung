'use strict';
const fs = require('node:fs');
const { monthPdf } = require('../lib/report');
const entries = [];
for (let d = 1; d <= 30; d++) {
  if (d % 3 === 0) continue;
  const date = `2026-11-${String(d).padStart(2, '0')}`;
  entries.push({ id: d, date, start: '06:30', end: '14:' + (d % 2 ? '00' : '15'), endDate: date, pauseMin: d % 4 ? 30 : 45, pauseAuto: d % 5 !== 0, source: d % 7 === 0 ? 'nachtrag' : d % 11 === 0 ? 'plan' : 'live', note: d === 8 ? 'Markt Ingolstadt, Hänger gefahren – Überstunden äöüß' : '', open: false, netMin: 450 - (d % 4 ? 0 : 15) + (d % 2 ? 0 : 15), recordedAt: `2026-11-${String(Math.min(30, d + (d % 7 === 0 ? 10 : 0))).padStart(2, '0')}T10:00:00.000Z`, late: d % 7 === 0 && d > 20 });
}
fs.writeFileSync('/tmp/demo.pdf', monthPdf({ employer: 'Biohof Mayer', address: 'Musterweg 1\n85055 Ingolstadt', person: 'Mutlu Üngör', month: '2026-11', entries, kind: 'privat' }));
console.log('ok');

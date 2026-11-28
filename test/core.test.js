'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../lib/util');
const { breakFor, DEFAULT_RULES } = require('../lib/breaks');
const { Pdf, textWidth, toWinAnsi } = require('../lib/pdf');
const { buildMessage } = require('../lib/smtp');

test('Pausenregel: gesetzlicher Standard mit "mehr als"-Schwellen', () => {
  assert.equal(breakFor(360, DEFAULT_RULES), 0);
  assert.equal(breakFor(361, DEFAULT_RULES), 30);
  assert.equal(breakFor(540, DEFAULT_RULES), 30);
  assert.equal(breakFor(541, DEFAULT_RULES), 45);
  assert.equal(breakFor(120, DEFAULT_RULES), 0);
  assert.equal(breakFor(100, [{ threshold_min: 60, break_min: 600 }]), 100);
});

test('Zeitzone: Sommer- und Winterzeit', () => {
  assert.equal(U.localToIso('2026-07-01', '08:00'), '2026-07-01T06:00:00.000Z');
  assert.equal(U.localToIso('2026-12-01', '08:00'), '2026-12-01T07:00:00.000Z');
  // Umstellung 25.10.2026: 02:00-03:00 doppelt, danach UTC+1
  assert.equal(U.localToIso('2026-10-25', '04:00'), '2026-10-25T03:00:00.000Z');
  assert.deepEqual(U.localParts('2026-03-29T00:30:00.000Z'), { date: '2026-03-29', time: '01:30' });
  assert.deepEqual(U.localParts('2026-03-29T01:30:00.000Z'), { date: '2026-03-29', time: '03:30' });
  // Lücke 29.03.2026 02:30 gibt es nicht
  assert.equal(U.localParts(U.localToIso('2026-03-29', '02:30')).time, '03:30');
});

test('Datum- und Zeitprüfung', () => {
  assert.ok(U.isDate('2026-02-28')); assert.ok(!U.isDate('2026-02-30')); assert.ok(!U.isDate('26-1-1'));
  assert.ok(U.isTime('23:59')); assert.ok(!U.isTime('24:00')); assert.ok(!U.isTime('7:5'));
  assert.equal(U.hm(450), '7:30'); assert.equal(U.dec(450), '7,50');
  assert.equal(U.addMonths('2026-01', -1), '2025-12'); assert.equal(U.daysInMonth('2028-02'), 29);
});

test('Geheimnisse werden verschlüsselt und wieder lesbar', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  U.loadKey(fs.mkdtempSync(path.join(os.tmpdir(), 'key-')));
  const s = U.seal('mein-smtp-passwort');
  assert.ok(!s.includes('smtp')); assert.equal(U.unseal(s), 'mein-smtp-passwort');
  assert.notEqual(U.seal('x'), U.seal('x'));
  assert.throws(() => U.unseal(s.slice(0, -4) + 'AAAA'));
});

test('PDF: Umlaute, Seitenstruktur, gültiger Aufbau', () => {
  const p = new Pdf({ title: 'Test Ü' }); p.addPage(); p.text(50, 50, 'Größe (äöü) € – "Test"', { bold: true });
  const buf = p.build();
  assert.equal(buf.subarray(0, 8).toString('latin1'), '%PDF-1.4');
  assert.ok(buf.toString('latin1').includes('%%EOF'));
  assert.ok(textWidth('Mi', 10, false) > 0);
  assert.deepEqual([...toWinAnsi('ä€')], [0xE4, 0x80]);
});

test('Mailaufbau: Header-Injection wird verhindert, Anhang kodiert', () => {
  const raw = buildMessage({ from: 'a@b.de', fromName: 'Zeit\r\nBcc: x@y.de', to: ['l@b.de'], subject: 'Hallo\r\nBcc: evil@x.de äöü', text: 'Text\n.Punkt', attachments: [{ filename: 'Üb"er.pdf', type: 'application/pdf', content: Buffer.from('%PDF') }] });
  assert.ok(!/\r\nBcc:/i.test(raw));
  assert.ok(/Subject: =\?UTF-8\?B\?/.test(raw));
  assert.ok(/filename\*=UTF-8''%C3%9Cb_er\.pdf/.test(raw));
  assert.ok(/Content-Type: multipart\/mixed; boundary=/.test(raw));
});

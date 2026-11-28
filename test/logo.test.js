'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./helpers');

const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f));

test('Bilder werden gelesen und abgelehnt', () => {
  const IMG = require('../lib/image');
  const a = IMG.prepare(fx('logo_rgba.png'));
  assert.equal(a.w, 600); assert.equal(a.h, 180); assert.ok(a.smask, 'Transparenz erwartet');
  const p = IMG.prepare(fx('logo_pal.png'));
  assert.equal(p.colorSpace, 'DeviceRGB');
  assert.throws(() => IMG.prepare(Buffer.from('GIF89a' + 'x'.repeat(40))), /PNG oder JPEG/);
});

test('Logo hochladen, im PDF verwenden, entfernen', async () => {
  const t = await boot();
  try {
    const login = await t.call('POST', '/api/login', { login: 'lorenz', password: 'test-passwort-123' });
    const auth = { cookie: login.cookie };
    const priv = await t.call('POST', '/api/me/private-orgs', { name: 'Nebenjob' }, auth);
    const id = priv.data.id;
    const dataUrl = 'data:image/png;base64,' + fx('logo_rgba.png').toString('base64');
    const up = await t.call('PUT', `/api/o/${id}/admin/logo`, { dataUrl }, auth);
    assert.equal(up.status, 200); assert.ok(up.data.logo.dataUrl.startsWith('data:image/png'));
    const bad = await t.call('PUT', `/api/o/${id}/admin/logo`, { dataUrl: 'data:image/png;base64,AAAA' }, auth);
    assert.equal(bad.status, 400);
    await t.call('POST', `/api/o/${id}/time/entries`, { date: '2026-11-03', start: '08:00', end: '12:00' }, auth);
    const pdf = await t.call('GET', `/api/o/${id}/time/export/pdf?month=2026-11`, undefined, auth);
    assert.equal(pdf.status, 200);
    const txt = pdf.data.toString('latin1');
    assert.match(txt, /\/Subtype \/Image/); assert.match(txt, /\/SMask/);
    assert.doesNotMatch(txt, /Unterschrift/);
    const del = await t.call('DELETE', `/api/o/${id}/admin/logo`, undefined, auth);
    assert.equal(del.data.logo, null);
  } finally { t.close(); }
});

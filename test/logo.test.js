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

test('Logo der Firma für Anmeldeseite und Favicon, private Bereiche bleiben verborgen', async () => {
  const t = await boot();
  try {
    const auth = { cookie: (await t.call('POST', '/api/login', { login: 'lorenz', password: 'test-passwort-123' })).cookie };
    const dataUrl = 'data:image/png;base64,' + fx('logo_rgba.png').toString('base64');
    assert.equal((await t.call('GET', '/api/auth-config')).data.brand, null);
    const firma = (await t.call('POST', '/api/super/orgs', { name: 'Hof GmbH' }, auth)).data.id;
    const priv = (await t.call('POST', '/api/me/private-orgs', { name: 'Nebenjob' }, auth)).data.id;
    await t.call('PUT', `/api/o/${firma}/admin/logo`, { dataUrl }, auth);
    await t.call('PUT', `/api/o/${priv}/admin/logo`, { dataUrl }, auth);
    const cfg = (await t.call('GET', `/api/auth-config?org=${priv}`)).data;
    assert.equal(cfg.brand.id, firma); // privat wird nie gezeigt, Rückfall auf Firma mit Logo
    const img = await fetch(`${t.base}/brand/${firma}`);
    assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
    assert.equal((await fetch(`${t.base}/brand/${priv}`)).status, 404);
    const me = (await t.call('GET', '/api/me', undefined, auth)).data;
    assert.ok(me.orgs.find((o) => o.id === firma).logoV);
  } finally { t.close(); }
});

test('Installierbare Web-App: Manifest, Dienst-Skript und Symbole', async () => {
  const t = await boot();
  try {
    const m = await fetch(`${t.base}/manifest.webmanifest`);
    assert.equal(m.status, 200); assert.equal((await m.json()).display, 'standalone');
    assert.equal((await fetch(`${t.base}/sw.js`)).status, 200);
    for (const n of [180, 192, 512]) { const r = await fetch(`${t.base}/static/icon-${n}.png`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png'); }
    assert.match(await (await fetch(`${t.base}/`)).text(), /rel="manifest"/);
  } finally { t.close(); }
});

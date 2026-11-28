'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');

test('Heimnetz-Erkennung', () => {
  const A = require('../lib/auth');
  for (const ip of ['10.10.132.100', '192.168.210.5', '172.17.0.1', '127.0.0.1', '::1', '::ffff:192.168.1.7', 'fd12::1']) assert.ok(A.isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '193.168.0.1', '2a01:4f8::1', '', undefined]) assert.ok(!A.isPrivateIp(ip), String(ip));
  const req = (headers, addr) => ({ headers, socket: { remoteAddress: addr } });
  assert.ok(A.isLocal(req({}, '192.168.1.20')));
  assert.ok(!A.isLocal(req({ 'cf-connecting-ip': '192.168.1.20' }, '192.168.1.20')), 'über Cloudflare = extern');
  assert.ok(!A.isLocal(req({ 'cf-ray': 'x' }, '10.0.0.5')));
  assert.ok(!A.isLocal(req({}, '203.0.113.9')));
});

test('Passwort nur im Heimnetz', async () => {
  const t = await boot();
  try {
    const cred = { login: 'lorenz', password: 'test-passwort-123' };
    const ok = await t.call('POST', '/api/login', cred);
    assert.equal(ok.status, 200);
    const auth = { cookie: ok.cookie };
    // Über Cloudflare darf man die Einstellung nicht einschalten (Aussperrschutz)
    const cf = { cookie: ok.cookie, headers: { 'CF-Connecting-IP': '203.0.113.9' } };
    const denied = await t.call('PUT', '/api/super/auth', { passwordScope: 'local' }, cf);
    assert.equal(denied.status, 400);
    const on = await t.call('PUT', '/api/super/auth', { passwordScope: 'local' }, auth);
    assert.equal(on.status, 200); assert.equal(on.data.config.passwordScope, 'local');
    // lokal: weiter möglich; über Cloudflare gesperrt, Login-Seite blendet das Formular aus
    assert.equal((await t.call('POST', '/api/login', cred)).status, 200);
    const out = await t.call('POST', '/api/login', cred, { headers: { 'CF-Connecting-IP': '203.0.113.9' } });
    assert.equal(out.status, 403);
    assert.equal((await t.call('GET', '/api/auth-config', undefined, { headers: { 'CF-Ray': 'abc' } })).data.passwordHere, false);
    assert.equal((await t.call('GET', '/api/auth-config')).data.passwordHere, true);
    await t.call('PUT', '/api/super/auth', { passwordScope: 'all' }, auth);
    assert.equal((await t.call('POST', '/api/login', cred, { headers: { 'CF-Connecting-IP': '203.0.113.9' } })).status, 200);
  } finally { t.close(); }
});

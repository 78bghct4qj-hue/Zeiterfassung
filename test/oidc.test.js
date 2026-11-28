'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { boot } = require('./helpers');

/* Nachbildung von Pocket ID: Discovery, JWKS, Token-Endpunkt mit PKCE-Prüfung, RS256-signierte ID-Token. */
function provider() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map(); const st = { base: '', badSig: false, tokenCalls: 0 };
  const signJwt = (claims) => {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const data = enc({ alg: 'RS256', kid: 'k1', typ: 'JWT' }) + '.' + enc(claims);
    let sig = crypto.sign('sha256', Buffer.from(data), privateKey);
    if (st.badSig) sig = Buffer.alloc(sig.length, 1);
    return data + '.' + sig.toString('base64url');
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, st.base);
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/.well-known/openid-configuration') return send(200, {
      issuer: st.base, authorization_endpoint: st.base + '/authorize', token_endpoint: st.base + '/token', jwks_uri: st.base + '/jwks', userinfo_endpoint: st.base + '/userinfo',
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
    });
    if (u.pathname === '/jwks') return send(200, { keys: [jwk] });
    if (u.pathname === '/token' && req.method === 'POST') {
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
        st.tokenCalls++;
        const p = new URLSearchParams(b); const c = codes.get(p.get('code'));
        const auth = Buffer.from(String(req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
        if (auth !== 'zeit:geheim') return send(401, { error: 'invalid_client' });
        if (!c) return send(400, { error: 'invalid_grant' });
        const ch = crypto.createHash('sha256').update(p.get('code_verifier') || '').digest('base64url');
        if (ch !== c.challenge) return send(400, { error: 'invalid_grant', error_description: 'PKCE' });
        codes.delete(p.get('code'));
        const now = Math.floor(Date.now() / 1000);
        send(200, { access_token: 'at', token_type: 'Bearer', id_token: signJwt({ iss: st.base, aud: 'zeit', sub: c.sub, name: c.name, email: c.email, nonce: c.nonce, iat: now, exp: now + 300 }) });
      });
      return;
    }
    send(404, { error: 'not found' });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    st.base = `http://127.0.0.1:${server.address().port}`;
    resolve({ st, codes, close: () => server.close() });
  }));
}

let S; let P; let admin; let org;
const cookieOf = (r, name) => (r.headers.getSetCookie() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith(name + '='));

/** Kompletter Anmeldeablauf. Rückgabe: { location, session } */
async function loginAs(ident, opts = {}) {
  const start = await fetch(S.base + '/api/oidc/start' + (opts.link ? '?link=1' : ''), { redirect: 'manual', headers: opts.cookie ? { Cookie: opts.cookie } : {} });
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('location'));
  if (!loc.pathname.endsWith('/authorize')) return { location: start.headers.get('location') };
  const flow = cookieOf(start, 'ze_oidc');
  const code = crypto.randomBytes(8).toString('hex');
  P.codes.set(code, { ...ident, nonce: opts.nonce || loc.searchParams.get('nonce'), challenge: loc.searchParams.get('code_challenge') });
  const cb = await fetch(`${S.base}/api/oidc/callback?code=${code}&state=${opts.state || loc.searchParams.get('state')}`, { redirect: 'manual', headers: { Cookie: flow } });
  assert.equal(cb.status, 302);
  return { location: cb.headers.get('location'), session: cookieOf(cb, 'ze_session') };
}
const msg = (location) => decodeURIComponent((location.split('anmeldung=')[1] || '').replace(/\+/g, ' '));

test.before(async () => {
  S = await boot();
  P = await provider();
  const r = await S.call('POST', '/api/login', { login: 'lorenz', password: 'test-passwort-123' });
  admin = { cookie: r.cookie };
  org = (await S.call('GET', '/api/me', undefined, admin)).data.orgs[0].id;
  await S.call('POST', `/api/o/${org}/admin/members`, { names: ['Anna Müller', 'Max Muster', 'Max Muster', 'Ben Bauer'] }, admin);
});
test.after(() => { S.close(); P.close(); setImmediate(() => process.exit(0)); });

test('Einrichtung: Pflichtfelder, Geheimnis wird nicht ausgegeben', async () => {
  assert.equal((await S.call('PUT', '/api/super/auth', { enabled: true }, admin)).status, 400);
  assert.equal((await S.call('PUT', '/api/super/auth', { links: false }, admin)).status, 400);
  const r = await S.call('PUT', '/api/super/auth', { issuer: P.st.base, clientId: 'zeit', secret: 'geheim', publicUrl: S.base, enabled: true }, admin);
  assert.equal(r.status, 200);
  assert.equal(r.data.callbackUrl, S.base + '/api/oidc/callback');
  assert.ok(!JSON.stringify(r.data).includes('geheim'));
  assert.equal((await S.call('POST', '/api/super/auth/test', {}, admin)).data.ok, true);
  const cfg = await S.call('GET', '/api/auth-config');
  assert.equal(cfg.data.oidc, true);
});

test('Erstanmeldung: Zuordnung über den Namen, danach über die Kennung', async () => {
  const a = await loginAs({ sub: 'u-anna', name: 'ANNA  Müller', email: 'anna@x.de' });
  assert.equal(a.location, '/'); assert.ok(a.session);
  const me = await S.call('GET', '/api/me', undefined, { cookie: a.session });
  assert.equal(me.data.person.name, 'Anna Müller'); assert.equal(me.data.person.oidc, true);
  assert.equal(me.data.orgs[0].role, 'mitarbeiter');
  // Name in Pocket ID geändert: bleibt dieselbe Person
  const b = await loginAs({ sub: 'u-anna', name: 'Anna Schmidt', email: 'anna@x.de' });
  assert.equal((await S.call('GET', '/api/me', undefined, { cookie: b.session })).data.person.name, 'Anna Müller');
  // Ein anderes Konto mit demselben Namen bekommt die Person nicht
  const c = await loginAs({ sub: 'u-fremd', name: 'Anna Müller', email: 'boese@x.de' });
  assert.match(msg(c.location), /noch keiner Person zugeordnet/);
});

test('Kein oder mehrdeutiger Treffer und Betreiber: offene Anmeldung, Zuordnung durch den Betreiber', async () => {
  assert.match(msg((await loginAs({ sub: 'u-max', name: 'Max Muster' })).location), /noch keiner Person/);
  assert.match(msg((await loginAs({ sub: 'u-lorenz', name: 'Lorenz Test' })).location), /noch keiner Person/);
  const d = (await S.call('GET', '/api/super/auth', undefined, admin)).data;
  const byS = Object.fromEntries(d.pending.map((p) => [p.sub, p]));
  assert.equal(byS['u-max'].reason, 'Mehrere Personen heißen so');
  assert.equal(byS['u-lorenz'].reason, 'Betreiberkonto: bitte selbst verknüpfen');
  const max = d.persons.find((p) => p.name === 'Max Muster');
  assert.equal((await S.call('POST', '/api/super/auth/pending/assign', { sub: 'u-max', personId: max.id }, admin)).status, 200);
  const m = await loginAs({ sub: 'u-max', name: 'Max Muster' });
  assert.equal(m.location, '/');
  // Neue Person aus offener Anmeldung
  await loginAs({ sub: 'u-neu', name: 'Clara Neu' });
  const r = await S.call('POST', '/api/super/auth/pending/assign', { sub: 'u-neu', create: true }, admin);
  assert.ok(r.data.persons.some((p) => p.name === 'Clara Neu' && p.oidc));
});

test('Betreiber verknüpft sein Konto selbst', async () => {
  const r = await loginAs({ sub: 'u-lorenz', name: 'Lorenz Test' }, { link: true, cookie: admin.cookie });
  assert.equal(r.location, '/');
  const me = await S.call('GET', '/api/me', undefined, { cookie: r.session });
  assert.equal(me.data.person.isSuper, true); assert.equal(me.data.person.oidc, true);
  // Verknüpfen ohne Anmeldung ist nicht möglich
  const x = await fetch(S.base + '/api/oidc/start?link=1', { redirect: 'manual' });
  assert.match(msg(x.headers.get('location')), /zuerst anmelden/);
});

test('Manipulation: falscher state, falsche nonce, falsche Signatur, fremdes Cookie', async () => {
  assert.match(msg((await loginAs({ sub: 'u-anna', name: 'Anna' }, { state: 'falsch' })).location), /Ungültiger Anmeldevorgang/);
  assert.match(msg((await loginAs({ sub: 'u-anna', name: 'Anna' }, { nonce: 'falsch' })).location), /passt nicht/);
  P.st.badSig = true;
  assert.match(msg((await loginAs({ sub: 'u-anna', name: 'Anna' })).location), /Signatur/);
  P.st.badSig = false;
  const cb = await fetch(`${S.base}/api/oidc/callback?code=x&state=y`, { redirect: 'manual', headers: { Cookie: 'ze_oidc=abc.def' } });
  assert.match(msg(cb.headers.get('location')), /Ungültiger Anmeldevorgang/);
});

test('Nur Pocket ID: Links aus, Passwort nur für Betreiber, Lösen beendet Sitzungen', async () => {
  const people = (await S.call('GET', `/api/o/${org}/admin/members`, undefined, admin)).data.people;
  const ben = people.find((p) => p.name === 'Ben Bauer');
  const tok = (await S.call('POST', `/api/o/${org}/admin/members/${ben.id}/link`, {}, admin)).data.token;
  assert.equal((await S.call('GET', '/api/me', undefined, { token: tok })).status, 200);
  await S.call('PATCH', `/api/super/persons/${ben.id}`, { login: 'ben', password: 'ben-passwort-123' }, admin);
  assert.equal((await S.call('POST', '/api/login', { login: 'ben', password: 'ben-passwort-123' })).status, 200);

  assert.equal((await S.call('PUT', '/api/super/auth', { links: false, password: 'super' }, admin)).status, 200);
  const t = await S.call('GET', '/api/me', undefined, { token: tok });
  assert.equal(t.status, 401); assert.match(t.data.error, /Links sind abgeschaltet/);
  assert.equal((await S.call('POST', '/api/login', { login: 'ben', password: 'ben-passwort-123' })).status, 403);
  assert.equal((await S.call('POST', '/api/login', { login: 'lorenz', password: 'test-passwort-123' })).status, 200);

  const a = await loginAs({ sub: 'u-anna', name: 'Anna Müller' });
  assert.equal((await S.call('GET', '/api/me', undefined, { cookie: a.session })).status, 200);
  const anna = (await S.call('GET', '/api/super/persons', undefined, admin)).data.find((p) => p.name === 'Anna Müller');
  await S.call('DELETE', `/api/super/persons/${anna.id}/oidc`, undefined, admin);
  assert.equal((await S.call('GET', '/api/me', undefined, { cookie: a.session })).status, 401);
});

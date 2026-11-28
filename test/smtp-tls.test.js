'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const tls = require('node:tls');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, execFile } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ze-tls-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost',
  '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
const key = fs.readFileSync(path.join(dir, 'k.pem')); const cert = fs.readFileSync(path.join(dir, 'c.pem'));

/** Mock-Server mit AUTH (PLAIN oder LOGIN), wahlweise implizites TLS oder STARTTLS. */
function mock({ mode, mech }) {
  const got = { auth: [], messages: [], tlsBeforeAuth: null };
  function session(sock, isTls, greet = true) {
    let buf = ''; let inData = false; let msg = ''; let loginStep = 0; let user = '';
    if (greet) sock.write('220 mock\r\n');
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      for (;;) {
        if (inData) { const i = buf.indexOf('\r\n.\r\n'); if (i < 0) return; msg = buf.slice(0, i); buf = buf.slice(i + 5); inData = false; got.messages.push(msg); sock.write('250 ok\r\n'); continue; }
        const i = buf.indexOf('\r\n'); if (i < 0) return;
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (loginStep === 1) { user = Buffer.from(line, 'base64').toString(); loginStep = 2; sock.write('334 UGFzc3dvcmQ6\r\n'); continue; }
        if (loginStep === 2) { loginStep = 0; const pw = Buffer.from(line, 'base64').toString(); got.auth.push([user, pw]); sock.write(pw === 'geheim' ? '235 ok\r\n' : '535 Authentication failed\r\n'); continue; }
        if (/^EHLO/i.test(line)) sock.write('250-mock\r\n' + (mode === 'starttls' && !isTls ? '250-STARTTLS\r\n' : '') + (mode === 'starttls' && !isTls ? '' : `250 AUTH ${mech}\r\n`).replace(/^$/, '250 OK\r\n'));
        else if (/^STARTTLS/i.test(line)) {
          sock.write('220 go\r\n'); sock.removeAllListeners('data');
          const t = new tls.TLSSocket(sock, { isServer: true, key, cert }); session2(t); return;
        } else if (/^AUTH PLAIN/i.test(line)) {
          got.tlsBeforeAuth = isTls;
          const [, u, p] = Buffer.from(line.slice(11), 'base64').toString().split('\0'); got.auth.push([u, p]);
          sock.write(p === 'geheim' ? '235 ok\r\n' : '535 Authentication failed\r\n');
        } else if (/^AUTH LOGIN/i.test(line)) { got.tlsBeforeAuth = isTls; loginStep = 1; sock.write('334 VXNlcm5hbWU6\r\n'); }
        else if (/^MAIL FROM/i.test(line) || /^RCPT TO/i.test(line)) sock.write('250 ok\r\n');
        else if (/^DATA/i.test(line)) { inData = true; sock.write('354 go\r\n'); }
        else if (/^QUIT/i.test(line)) { sock.end('221 bye\r\n'); return; }
        else sock.write('250 ok\r\n');
      }
    });
    sock.on('error', () => {});
  }
  const session2 = (t) => session(t, true, false);
  const server = mode === 'ssl' ? tls.createServer({ key, cert }, (s) => session(s, true)) : net.createServer((s) => session(s, false));
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ port: server.address().port, got, close: () => server.close() })));
}

function run(acc, withCa) {
  const script = `const smtp=require(${JSON.stringify(path.resolve(__dirname, '../lib/smtp'))});
    smtp.send(${JSON.stringify(acc)}, {to:['lohn@x.test'], subject:'Betreff ä', text:'Hallo', attachments:[{filename:'a.pdf',type:'application/pdf',content:Buffer.from('%PDF-test')}]})
      .then(()=>console.log(JSON.stringify({ok:true}))).catch(e=>console.log(JSON.stringify({ok:false,error:e.message})));`;
  const env = { ...process.env }; delete env.NODE_EXTRA_CA_CERTS;
  if (withCa) env.NODE_EXTRA_CA_CERTS = path.join(dir, 'c.pem');
  return new Promise((resolve, reject) => execFile(process.execPath, ['-e', script], { env }, (err, out) => (err ? reject(err) : resolve(JSON.parse(out.trim().split('\n').pop())))));
}

const base = { host: 'localhost', username: 'info@biohof.test', password: 'geheim', from_addr: 'info@biohof.test', from_name: 'Hof' };

test('SSL (Port 465): Anmeldung mit PLAIN, Nachricht kommt an', async () => {
  const m = await mock({ mode: 'ssl', mech: 'PLAIN LOGIN' });
  const r = await run({ ...base, port: m.port, security: 'ssl' }, true);
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(m.got.auth[0], ['info@biohof.test', 'geheim']); assert.equal(m.got.messages.length, 1);
  assert.match(m.got.messages[0], /application\/pdf/); m.close();
});

test('STARTTLS (Port 587): Anmeldung erst nach Verschlüsselung, LOGIN-Verfahren', async () => {
  const m = await mock({ mode: 'starttls', mech: 'LOGIN' });
  const r = await run({ ...base, port: m.port, security: 'starttls' }, true);
  assert.equal(r.ok, true, r.error);
  assert.equal(m.got.tlsBeforeAuth, true); assert.deepEqual(m.got.auth[0], ['info@biohof.test', 'geheim']); m.close();
});

test('Falsches Passwort: klare Fehlermeldung ohne das Passwort', async () => {
  const m = await mock({ mode: 'ssl', mech: 'PLAIN' });
  const r = await run({ ...base, port: m.port, security: 'ssl', password: 'falsch' }, true);
  assert.equal(r.ok, false); assert.match(r.error, /535/); assert.ok(!r.error.includes('falsch')); assert.equal(m.got.messages.length, 0); m.close();
});

test('Unbekanntes Zertifikat wird nicht akzeptiert', async () => {
  const m = await mock({ mode: 'ssl', mech: 'PLAIN' });
  const r = await run({ ...base, port: m.port, security: 'ssl' }, false);
  assert.equal(r.ok, false); assert.match(r.error, /TLS|Verbindung|fehlgeschlagen|SELF|CERT/i); assert.equal(m.got.auth.length, 0); m.close();
});

test('STARTTLS wird verlangt: Server ohne STARTTLS bricht ab, Passwort wird nicht gesendet', async () => {
  const m = await mock({ mode: 'plain', mech: 'PLAIN' });
  const r = await run({ ...base, port: m.port, security: 'starttls' }, true);
  assert.equal(r.ok, false); assert.match(r.error, /STARTTLS/); assert.equal(m.got.auth.length, 0); m.close();
});

test('Unverschlüsselt mit Anmeldung wird nie gesendet', async () => {
  const m = await mock({ mode: 'plain', mech: 'PLAIN' });
  const r = await run({ ...base, port: m.port, security: 'none' }, true);
  assert.equal(r.ok, false); assert.equal(m.got.auth.length, 0); m.close();
});

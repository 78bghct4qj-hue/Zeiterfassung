'use strict';
const net = require('node:net');
const http = require('node:http');

/** Einfacher SMTP-Server (unverschlüsselt, ohne Anmeldung) zum Mitschneiden von Nachrichten. */
function smtpServer() {
  const messages = [];
  const server = net.createServer((sock) => {
    let buf = ''; let inData = false; let cur = { rcpt: [], from: '', data: '' };
    sock.write('220 mock ESMTP\r\n');
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      for (;;) {
        if (inData) {
          const i = buf.indexOf('\r\n.\r\n');
          if (i < 0) return;
          cur.data = buf.slice(0, i); buf = buf.slice(i + 5); inData = false;
          messages.push(cur); cur = { rcpt: [], from: '', data: '' };
          sock.write('250 queued\r\n');
          continue;
        }
        const i = buf.indexOf('\r\n');
        if (i < 0) return;
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (/^EHLO/i.test(line)) sock.write('250-mock\r\n250 8BITMIME\r\n');
        else if (/^MAIL FROM:/i.test(line)) { cur.from = line.slice(10); sock.write('250 ok\r\n'); }
        else if (/^RCPT TO:/i.test(line)) { cur.rcpt.push(line.slice(8)); sock.write('250 ok\r\n'); }
        else if (/^DATA/i.test(line)) { inData = true; sock.write('354 go\r\n'); }
        else if (/^QUIT/i.test(line)) { sock.end('221 bye\r\n'); return; }
        else sock.write('250 ok\r\n');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, messages, close: () => server.close() })));
}

/** Mock der Kimai-API: Benutzer, Zeiten, Seitenzählung. */
function kimaiServer(state) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (req.headers.authorization !== 'Bearer testtoken') { res.writeHead(401); return res.end('{}'); }
    const send = (o, h) => { res.writeHead(200, { 'Content-Type': 'application/json', ...(h || {}) }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/api/users/me') return send({ id: 1, username: 'admin', alias: 'Admin' });
    if (u.pathname === '/api/version') return send({ version: '2.99.0' });
    if (u.pathname === '/api/users') return send(state.users);
    if (u.pathname === '/api/projects') return send(state.projects || []);
    if (u.pathname === '/api/timesheets') {
      state.lastQuery = Object.fromEntries(u.searchParams);
      const size = Number(u.searchParams.get('size')); const page = Number(u.searchParams.get('page'));
      const all = state.timesheets;
      return send(all.slice((page - 1) * size, page * size), { 'X-Total-Pages': String(Math.max(1, Math.ceil(all.length / size))) });
    }
    res.writeHead(404); res.end('{}');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, close: () => server.close() })));
}
module.exports = { smtpServer, kimaiServer };

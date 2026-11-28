'use strict';
/** SMTP-Client ohne Abhängigkeiten: SSL (465), STARTTLS (587) oder unverschlüsselt, AUTH PLAIN/LOGIN, MIME mit Anhängen. */
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const os = require('node:os');

const TIMEOUT_MS = 30000;
const noCrlf = (s) => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').trim();
const isAscii = (s) => /^[\x20-\x7E]*$/.test(s);

function encodeWord(s) {
  s = noCrlf(s);
  return isAscii(s) ? s : '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
}
function formatAddress(name, addr) {
  addr = noCrlf(addr);
  if (!name) return addr;
  const n = noCrlf(name);
  return (isAscii(n) ? '"' + n.replace(/["\\]/g, '\\$&') + '"' : encodeWord(n)) + ' <' + addr + '>';
}
const wrap76 = (b64) => b64.replace(/.{1,76}/g, '$&\r\n');

function buildMessage({ from, fromName, to, subject, text, attachments, domain }) {
  const boundary = '=_ze_' + crypto.randomBytes(12).toString('hex');
  const headers = [
    'From: ' + formatAddress(fromName, from),
    'To: ' + to.map(noCrlf).join(', '),
    'Subject: ' + encodeWord(subject),
    'Date: ' + new Date().toUTCString().replace('GMT', '+0000'),
    'Message-ID: <' + crypto.randomBytes(12).toString('hex') + '@' + (domain || 'localhost') + '>',
    'MIME-Version: 1.0',
    'X-Mailer: Zeiterfassung',
  ];
  const parts = [];
  parts.push(`--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n` + wrap76(Buffer.from(text, 'utf8').toString('base64')));
  for (const a of attachments || []) {
    const fn = noCrlf(a.filename).replace(/["\\]/g, '_');
    const ascii = fn.replace(/[^\x20-\x7E]/g, '_');
    parts.push(`--${boundary}\r\nContent-Type: ${a.type || 'application/octet-stream'}; name="${ascii}"\r\n`
      + `Content-Disposition: attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fn)}\r\n`
      + 'Content-Transfer-Encoding: base64\r\n\r\n' + wrap76(a.content.toString('base64')));
  }
  const body = parts.join('') + `--${boundary}--\r\n`;
  return headers.join('\r\n') + `\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n` + body;
}

class Conn {
  constructor(sock) { this.attach(sock); this.buf = ''; this.waiters = []; this.error = null; }
  attach(sock) {
    this.sock = sock; this.buf = '';
    sock.setTimeout(TIMEOUT_MS, () => this.fail(new Error('Zeitüberschreitung bei der Verbindung zum Mailserver')));
    sock.on('data', (d) => { this.buf += d.toString('latin1'); this.flush(); });
    sock.on('error', (e) => this.fail(e));
    sock.on('close', () => this.fail(new Error('Verbindung vom Mailserver beendet')));
  }
  fail(e) {
    if (!this.error) this.error = e;
    const w = this.waiters.splice(0);
    w.forEach((x) => x.reject(e));
  }
  /** Liest eine vollständige (ggf. mehrzeilige) Antwort. */
  flush() {
    while (this.waiters.length) {
      const lines = this.buf.split('\r\n');
      let end = -1;
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i]) || /^\d{3}$/.test(lines[i])) { end = i; break; }
      }
      if (end < 0) return;
      const resp = lines.slice(0, end + 1);
      this.buf = lines.slice(end + 1).join('\r\n');
      this.waiters.shift().resolve({ code: Number(resp[end].slice(0, 3)), lines: resp.map((l) => l.slice(4)), text: resp.map((l) => l.slice(4)).join('\n') });
    }
  }
  read() {
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => { this.waiters.push({ resolve, reject }); this.flush(); });
  }
  write(s) { this.sock.write(s); }
  async cmd(line, okCodes, hide) {
    if (this.error) throw this.error;
    this.write(line + '\r\n');
    const r = await this.read();
    if (!okCodes.includes(r.code)) throw new Error(`Mailserver antwortet auf ${hide || line.split(' ')[0]} mit ${r.code}: ${r.text.slice(0, 200)}`);
    return r;
  }
}

function connect(acc) {
  return new Promise((resolve, reject) => {
    const opts = { host: acc.host, port: acc.port };
    let sock;
    const onErr = (e) => reject(new Error(`Verbindung zu ${acc.host}:${acc.port} fehlgeschlagen: ${e.code || e.message}`));
    if (acc.security === 'ssl') sock = tls.connect({ ...opts, servername: acc.host, rejectUnauthorized: true }, () => { sock.removeListener('error', onErr); resolve(sock); });
    else sock = net.connect(opts, () => { sock.removeListener('error', onErr); resolve(sock); });
    sock.once('error', onErr);
    sock.setTimeout(TIMEOUT_MS, () => { sock.destroy(); reject(new Error('Zeitüberschreitung beim Verbindungsaufbau')); });
  });
}

async function open(acc) {
  const sock = await connect(acc);
  try { return await handshake(acc, sock); } catch (e) { sock.destroy(); throw e; }
}

async function handshake(acc, sock) {
  sock.setTimeout(0);
  const c = new Conn(sock);
  const greet = await c.read();
  if (greet.code !== 220) throw new Error('Unerwartete Begrüßung des Mailservers: ' + greet.text.slice(0, 120));
  const ehloName = noCrlf(process.env.SMTP_EHLO_NAME || os.hostname() || 'localhost').replace(/[^A-Za-z0-9.-]/g, '') || 'localhost';
  let caps = await c.cmd('EHLO ' + ehloName, [250]);
  if (acc.security === 'starttls') {
    if (!caps.lines.some((l) => /^STARTTLS$/i.test(l))) throw new Error('Der Mailserver bietet kein STARTTLS an. Bitte Verschlüsselung "SSL" wählen oder Port prüfen.');
    await c.cmd('STARTTLS', [220]);
    ['data', 'close', 'error', 'timeout'].forEach((ev) => sock.removeAllListeners(ev));
    sock.setTimeout(0); sock.on('error', () => {});
    const secure = tls.connect({ socket: sock, servername: acc.host, rejectUnauthorized: true });
    await new Promise((res, rej) => { secure.once('secureConnect', res); secure.once('error', (e) => rej(new Error('TLS-Fehler: ' + (e.code || e.message)))); });
    c.attach(secure);
    caps = await c.cmd('EHLO ' + ehloName, [250]);
  }
  if (acc.username) {
    const mech = (caps.lines.find((l) => /^AUTH\s/i.test(l)) || '').toUpperCase();
    if (acc.security === 'none') throw new Error('Anmeldung ohne Verschlüsselung wird nicht gesendet. Bitte SSL oder STARTTLS wählen.');
    if (/\bPLAIN\b/.test(mech) || !mech) {
      await c.cmd('AUTH PLAIN ' + Buffer.from('\0' + acc.username + '\0' + acc.password, 'utf8').toString('base64'), [235], 'AUTH');
    } else if (/\bLOGIN\b/.test(mech)) {
      await c.cmd('AUTH LOGIN', [334]);
      await c.cmd(Buffer.from(acc.username, 'utf8').toString('base64'), [334], 'AUTH');
      await c.cmd(Buffer.from(acc.password, 'utf8').toString('base64'), [235], 'AUTH');
    } else throw new Error('Der Mailserver bietet keine unterstützte Anmeldeart an (' + mech + ').');
  }
  return c;
}

/** Verbindung, Verschlüsselung und Anmeldung prüfen, ohne eine Mail zu senden. */
async function test(acc) {
  const c = await open(acc);
  try { await c.cmd('QUIT', [221]); } catch { /* egal */ }
  c.sock.destroy();
  return true;
}

async function send(acc, msg) {
  const to = [].concat(msg.to).map(noCrlf).filter(Boolean);
  if (!to.length) throw new Error('Kein Empfänger angegeben');
  const from = noCrlf(msg.from || acc.from_addr);
  const domain = from.split('@')[1] || 'localhost';
  const raw = buildMessage({ from, fromName: msg.fromName === undefined ? acc.from_name : msg.fromName, to, subject: msg.subject, text: msg.text, attachments: msg.attachments, domain });
  const c = await open(acc);
  try {
    await c.cmd(`MAIL FROM:<${from}>`, [250]);
    for (const r of to) await c.cmd(`RCPT TO:<${r.replace(/^.*<|>$/g, '')}>`, [250, 251]);
    await c.cmd('DATA', [354]);
    const stuffed = raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    c.write(stuffed + (stuffed.endsWith('\r\n') ? '' : '\r\n') + '.\r\n');
    const r = await c.read();
    if (r.code !== 250) throw new Error(`Mailserver hat die Nachricht abgelehnt (${r.code}): ${r.text.slice(0, 200)}`);
    try { await c.cmd('QUIT', [221]); } catch { /* egal */ }
    return { messageId: (raw.match(/^Message-ID: (.*)$/m) || [])[1] || '' };
  } finally { c.sock.destroy(); }
}

module.exports = { send, test, buildMessage };

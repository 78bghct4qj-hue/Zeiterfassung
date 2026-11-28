'use strict';

const SEC_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function send(res, code, body, type, extra) {
  res.writeHead(code, Object.assign({ 'Content-Type': type }, SEC_HEADERS, extra || {}));
  res.end(body);
}
function json(res, code, obj, extra) {
  send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8', Object.assign({ 'Cache-Control': 'no-store' }, extra || {}));
}
function redirect(res, location, cookies) {
  const head = Object.assign({ Location: location, 'Cache-Control': 'no-store' }, SEC_HEADERS);
  if (cookies && cookies.length) head['Set-Cookie'] = cookies;
  res.writeHead(302, head); res.end();
}
function fail(res, code, msg) { json(res, code, { error: msg }); }
function file(res, name, buf, type) {
  const safe = String(name).replace(/[^A-Za-z0-9._-]/g, '_');
  send(res, 200, buf, type, { 'Content-Disposition': `attachment; filename="${safe}"`, 'Cache-Control': 'no-store' });
}

function readBody(req, max = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch (e) { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

function query(req) {
  const i = req.url.indexOf('?');
  return Object.fromEntries(new URLSearchParams(i < 0 ? '' : req.url.slice(i + 1)));
}

module.exports = { SEC_HEADERS, send, json, fail, file, readBody, query, redirect };

'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function boot(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ze-test-'));
  Object.assign(process.env, { DATA_DIR: dir, ADMIN_PASSWORD: 'test-passwort-123', ADMIN_NAME: 'Lorenz Test', ADMIN_LOGIN: 'lorenz', TIMEZONE: 'Europe/Berlin' }, extraEnv);
  const { server } = require('../server');
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      async function call(method, url, body, auth = {}) {
        const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'zeiterfassung' };
        if (auth.cookie) headers.Cookie = auth.cookie;
        if (auth.token) headers['X-Helper-Token'] = auth.token;
        if (auth.headers) Object.assign(headers, auth.headers);
        const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const ct = r.headers.get('content-type') || '';
        const data = ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
        return { status: r.status, data, cookie: (r.headers.get('set-cookie') || '').split(';')[0], headers: r.headers };
      }
      resolve({ server, call, base, dir, close: () => server.close() });
    });
  });
}
module.exports = { boot };

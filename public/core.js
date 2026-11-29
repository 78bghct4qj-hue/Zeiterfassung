'use strict';
/* Zeiterfassung – Kern: DOM-Helfer, API, Anmeldung, Rahmen. Keine externen Skripte, kein innerHTML mit Daten. */
(function () {
  const Z = (window.Z = { views: {} });

  /* ---------- DOM ---------- */
  Z.h = function (tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    const add = (c) => {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) return c.forEach(add);
      el.append(c.nodeType ? c : document.createTextNode(String(c)));
    };
    kids.forEach(add);
    return el;
  };
  const h = Z.h;
  Z.clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
  Z.mount = (el, ...kids) => { Z.clear(el); kids.flat().forEach((k) => k && el.append(k)); return el; };

  let toastTimer;
  Z.toast = (msg, bad) => {
    const t = document.getElementById('toast');
    t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500);
  };

  /* ---------- Formate ---------- */
  const pad = (n) => String(n).padStart(2, '0');
  Z.hm = (min) => (min == null ? '–' : `${Math.floor(min / 60)}:${pad(Math.round(min % 60))}`);
  Z.dec = (min) => (min == null ? '–' : (min / 60).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  Z.wd = (d) => WD[new Date(d + 'T12:00:00').getDay()];
  Z.dateDE = (d) => { const [y, m, dd] = d.split('-'); return `${dd}.${m}.${y}`; };
  Z.dayShort = (d) => `${Z.wd(d)} ${d.slice(8, 10)}.${d.slice(5, 7)}.`;
  const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  Z.monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
  Z.addMonth = (ym, n) => { const d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  Z.stamp = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  Z.nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  /* ---------- API ---------- */
  Z.token = null;
  Z.api = async function (method, url, body) {
    const headers = { 'X-Requested-With': 'zeiterfassung' };
    if (Z.token) headers['X-Helper-Token'] = Z.token;
    const opt = { method, headers, credentials: 'same-origin' };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(url, opt); } catch (e) { throw new Error('Keine Verbindung zum Server.'); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Fehler ${res.status}`);
      err.status = res.status;
      if (res.status === 401 && !Z.token && url !== '/api/login') Z.showLogin();
      throw err;
    }
    return data;
  };
  Z.get = (u) => Z.api('GET', u);
  Z.post = (u, b) => Z.api('POST', u, b || {});
  Z.put = (u, b) => Z.api('PUT', u, b || {});
  Z.patch = (u, b) => Z.api('PATCH', u, b || {});
  Z.del = (u) => Z.api('DELETE', u);

  /** Datei laden (Header nötig, daher fetch + Blob statt Link). */
  Z.download = async function (url) {
    const headers = { 'X-Requested-With': 'zeiterfassung' };
    if (Z.token) headers['X-Helper-Token'] = Z.token;
    const res = await fetch(url, { headers, credentials: 'same-origin' });
    if (!res.ok) {
      let msg = `Fehler ${res.status}`;
      try { msg = (await res.json()).error || msg; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    let name = 'datei';
    const cd = res.headers.get('Content-Disposition') || '';
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
    if (m) { try { name = decodeURIComponent(m[1]); } catch (e) { name = m[1]; } }
    const blob = await res.blob();
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  };

  /** Knopf mit Wartezustand und Fehleranzeige. */
  Z.act = (fn) => async (ev) => {
    const b = ev.currentTarget; if (b.disabled) return;
    b.disabled = true;
    try { await fn(ev); } catch (e) { Z.toast(e.message, true); } finally { b.disabled = false; }
  };
  Z.confirm = (msg) => window.confirm(msg);

  /* ---------- Zustand und Rahmen ---------- */
  Z.me = null; Z.orgId = null; Z.tab = null; Z.month = null;
  const root = () => document.getElementById('app');

  /* Favicon und Logo der aktuellen Firma */
  Z.setBrand = function (b) {
    let link = document.querySelector('link[rel="icon"]');
    if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
    if (b && b.v) { link.removeAttribute('type'); link.href = `/brand/${b.id}?v=${b.v}`; } else link.href = 'data:,';
  };
  Z.brandImg = (b, cls) => (b && b.v ? h('img', { class: cls, src: `/brand/${b.id}?v=${b.v}`, alt: '' }) : null);
  const lastFirma = () => { try { return window.localStorage.getItem('ze_firma') || ''; } catch (e) { return ''; } };
  Z.rememberFirma = (o) => { try { if (o && o.kind === 'firma') window.localStorage.setItem('ze_firma', String(o.id)); } catch (e) { /* ignore */ } };

  /* App installieren */
  let installEvt = null;
  const standalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
  window.addEventListener('appinstalled', () => { installEvt = null; document.querySelectorAll('.install-btn').forEach((b) => b.remove()); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  Z.installButton = function () {
    if (standalone()) return null;
    return h('button', { class: 'btn ghost small install-btn', type: 'button', onclick: async () => {
      if (installEvt) { installEvt.prompt(); try { await installEvt.userChoice; } catch (e) { /* ignore */ } installEvt = null; return; }
      const ua = navigator.userAgent || '';
      const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
      const steps = ios
        ? ['Unten (oder oben) auf das Teilen-Symbol tippen.', '„Zum Home-Bildschirm“ wählen.', 'Mit „Hinzufügen“ bestätigen.', 'Wichtig: in Safari öffnen, in anderen Apps geht es nicht.']
        : ['Oben rechts das Browser-Menü (drei Punkte) öffnen.', '„App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.', 'Bestätigen.'];
      const dlg = h('dialog', { class: 'install-dlg' }, h('h2', {}, 'App installieren'),
        h('ol', {}, steps.map((t) => h('li', {}, t))),
        h('button', { class: 'btn', type: 'button', onclick: () => { dlg.close(); dlg.remove(); } }, 'Verstanden'));
      document.body.appendChild(dlg); dlg.showModal();
    } }, 'App installieren');
  };

  Z.loginMsg = '';
  Z.showLogin = async function (msg) {
    Z.me = null;
    let cfg = { oidc: false, password: 'all', label: 'Pocket ID', passwordHere: true };
    try { cfg = await (await fetch('/api/auth-config?org=' + encodeURIComponent(lastFirma()), { headers: { 'X-Requested-With': 'zeiterfassung' } })).json(); } catch (e) { /* Standard */ }
    const note = msg || Z.loginMsg; Z.loginMsg = '';
    const login = h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'none', required: true });
    const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const err = h('p', { class: 'err', hidden: true });
    const go = async (ev) => {
      ev.preventDefault(); err.hidden = true;
      try { Z.token = null; Z.me = await Z.post('/api/login', { login: login.value, password: pw.value }); if (location.pathname !== '/') history.replaceState(null, '', '/'); Z.start(); } catch (e) { err.textContent = e.message; err.hidden = false; }
    };
    const form = h('form', { class: 'sect', onsubmit: go },
      h('label', {}, 'Benutzername', login),
      h('label', {}, 'Passwort', pw),
      err, h('button', { class: cfg.oidc ? 'btn ghost' : 'btn', type: 'submit' }, 'Mit Passwort anmelden'));
    Z.setBrand(cfg.brand);
    Z.mount(root(), h('div', { class: 'login card sect' },
      Z.brandImg(cfg.brand, 'login-logo'),
      h('h1', {}, 'Zeiterfassung'),
      note ? h('div', { class: 'warnbox' }, note) : null,
      cfg.oidc ? h('a', { class: 'btn big', href: '/api/oidc/start', role: 'button' }, `Mit ${cfg.label} anmelden`) : null,
      Z.installButton(),
      !cfg.passwordHere ? (cfg.oidc ? null : h('div', { class: 'warnbox' }, 'Mit Passwort kann man sich nur im Heimnetz anmelden.')) : !cfg.oidc ? form : cfg.password === 'all' ? h('details', {}, h('summary', {}, 'Mit Benutzername und Passwort'), form)
        : h('details', {}, h('summary', { class: 'small' }, 'Notfall-Anmeldung (nur Betreiber)'), form)));
    if (!cfg.oidc && cfg.passwordHere) login.focus();
  };

  const visibleTabs = () => {
    const o = Z.org();
    const t = [];
    if (o && o.member) { t.push(['stempeln', 'Stempeln'], ['zeiten', 'Meine Zeiten']); }
    if (o && o.kind === 'firma' && o.planner) t.push(['planer', 'Planer']);
    if (o && o.role === 'admin') t.push(['verwaltung', 'Verwaltung']);
    if (Z.me.person.isSuper && Z.me.via === 'session') t.push(['betreiber', 'Betreiber']);
    if (Z.me.via === 'session') t.push(['konto', 'Konto']);
    return t;
  };
  Z.org = () => (Z.me && Z.me.orgs.find((o) => o.id === Z.orgId)) || null;

  function pickOrg() {
    const saved = Number(sessionStorageGet('ze_org'));
    if (Z.me.orgs.some((o) => o.id === saved)) Z.orgId = saved;
    else if (!Z.me.orgs.some((o) => o.id === Z.orgId)) Z.orgId = Z.me.orgs.length ? (Z.me.orgs.find((o) => o.member) || Z.me.orgs[0]).id : null;
  }
  function sessionStorageGet(k) { try { return window.sessionStorage.getItem(k); } catch (e) { return null; } }
  function sessionStorageSet(k, v) { try { window.sessionStorage.setItem(k, v); } catch (e) { /* ignore */ } }

  Z.refreshMe = async () => { Z.me = await Z.get('/api/me'); pickOrg(); };

  Z.start = function () {
    pickOrg();
    Z.month = Z.month || Z.me.today.slice(0, 7);
    const tabs = visibleTabs();
    if (!tabs.some((t) => t[0] === Z.tab)) Z.tab = tabs.length ? tabs[0][0] : null;
    Z.render();
  };

  Z.render = function () {
    const me = Z.me; const o = Z.org();
    const sel = h('select', { 'aria-label': 'Firma oder privater Bereich', onchange: (ev) => {
      if (ev.target.value === 'new') { newPrivate(); return; }
      if (!ev.target.value) return;
      Z.orgId = Number(ev.target.value); sessionStorageSet('ze_org', Z.orgId); Z.tab = null; Z.start();
    } },
      !o ? h('option', { value: '', selected: true, disabled: true }, me.orgs.length ? 'Bereich wählen …' : 'Kein Bereich') : null,
      me.orgs.filter((x) => x.kind === 'firma').length ? h('optgroup', { label: 'Firmen' }, me.orgs.filter((x) => x.kind === 'firma').map((x) => h('option', { value: x.id, selected: x.id === Z.orgId }, x.name))) : null,
      me.orgs.filter((x) => x.kind === 'privat').length ? h('optgroup', { label: 'Privat (nur für mich)' }, me.orgs.filter((x) => x.kind === 'privat').map((x) => h('option', { value: x.id, selected: x.id === Z.orgId }, x.name))) : null,
      me.canPrivate ? h('option', { value: 'new' }, '+ Neue private Zeiterfassung …') : null);
    const tabs = visibleTabs();
    const body = h('div', { class: 'sect', id: 'view' });
    Z.rememberFirma(o);
    Z.setBrand(o && o.kind === 'firma' && o.logoV ? { id: o.id, v: o.logoV } : null);
    Z.mount(root(),
      h('div', { class: 'hdr' },
        h('div', { class: 'brandrow' },
          o && o.kind === 'firma' && o.logoV ? Z.brandImg({ id: o.id, v: o.logoV }, 'hdr-logo') : null,
          h('div', { class: 'brand' }, h('small', {}, 'Zeiterfassung'), h('h1', {}, o ? o.name : me.person.name), o ? h('span', { class: 'sub small' }, me.person.name, o.kind === 'privat' ? ' · privat' : '') : null)),
        h('div', { class: 'who' }, Z.installButton(), me.orgs.length || me.canPrivate ? sel : null,
          me.via === 'session' ? h('button', { class: 'btn link', onclick: Z.act(async () => { await Z.post('/api/logout'); Z.me = null; Z.showLogin(); }) }, 'Abmelden') : null)),
      tabs.length > 1 ? h('nav', { role: 'tablist' }, tabs.map(([k, label]) => h('button', { role: 'tab', 'aria-selected': k === Z.tab ? 'true' : 'false', onclick: () => { Z.tab = k; Z.render(); } }, label))) : null,
      body);
    if (!tabs.length) {
      Z.mount(body, h('div', { class: 'card' }, h('p', {}, 'Für dich ist noch keine Firma freigeschaltet.'),
        me.canPrivate ? h('p', { class: 'sub' }, 'Du kannst oben eine private Zeiterfassung anlegen.') : h('p', { class: 'sub' }, 'Bitte melde dich bei der Betriebsleitung.')));
      return;
    }
    const view = Z.views[Z.tab];
    if (view) Promise.resolve(view(body)).catch((e) => Z.mount(body, h('div', { class: 'badbox' }, e.message)));
  };

  async function newPrivate() {
    const name = window.prompt('Name der privaten Zeiterfassung (z. B. der Arbeitgeber):');
    if (!name || !name.trim()) { Z.render(); return; }
    try {
      const r = await Z.post('/api/me/private-orgs', { name });
      Z.me = r.me; Z.orgId = r.id; sessionStorageSet('ze_org', r.id); Z.tab = 'stempeln'; Z.start();
    } catch (e) { Z.toast(e.message, true); Z.render(); }
  }

  /* ---------- Start ---------- */
  window.addEventListener('DOMContentLoaded', async () => {
    const m = /^\/h\/([A-Za-z0-9_-]{16,128})\/?$/.exec(location.pathname);
    if (m) Z.token = m[1];
    const q = new URLSearchParams(location.search);
    if (q.has('anmeldung')) { Z.loginMsg = q.get('anmeldung'); history.replaceState(null, '', location.pathname); }
    if (Z.loginMsg && !Z.token) { Z.showLogin(); return; }
    try {
      Z.me = await Z.get('/api/me');
      Z.start();
    } catch (e) {
      if (Z.token && e.status === 401) { Z.token = null; Z.showLogin(e.message); }
      else if (Z.token) Z.mount(root(), h('div', { class: 'card' }, h('h1', {}, 'Zeiterfassung'), h('p', { class: 'err' }, e.message)));
      else if (e.status !== 401) Z.mount(root(), h('div', { class: 'badbox' }, e.message));
    }
  });
})();

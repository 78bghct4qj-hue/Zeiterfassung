'use strict';
/* Zeiterfassung – Kern: DOM-Helfer, API, Anmeldung, Rahmen und Navigation. Keine externen Skripte, kein innerHTML mit Daten. */
(function () {
  const Z = (window.Z = { views: {}, sections: [] });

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
  Z.clear = (el) => { el.replaceChildren(); return el; };
  Z.mount = (el, ...kids) => { el.replaceChildren(...kids.flat(Infinity).filter(Boolean)); return el; };

  let toastTimer;
  Z.toast = (msg, bad) => {
    const t = document.getElementById('toast');
    t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500);
  };

  /** Modales Fenster. build(close) liefert den Inhalt. */
  Z.dialog = function (title, build) {
    const dlg = h('dialog', {});
    const close = () => { if (dlg.open) dlg.close(); dlg.remove(); };
    dlg.addEventListener('close', () => dlg.remove());
    dlg.append(h('h3', {}, title), ...[].concat(build(close)).filter(Boolean));
    document.body.append(dlg); dlg.showModal();
    return close;
  };

  /** Umschalter mit wenigen Optionen (statt verschachtelter Reiter). */
  Z.seg = (opts, cur, pick) => h('div', { class: 'seg', role: 'group' },
    opts.map(([k, l]) => h('button', { type: 'button', 'aria-pressed': k === cur ? 'true' : 'false', onclick: () => pick(k) }, l)));

  Z.chk = (checked, label, onchange) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked, onchange }), label);

  /* ---------- Formate ---------- */
  const pad = (n) => String(n).padStart(2, '0');
  Z.hm = (min) => (min == null ? '–' : `${Math.floor(min / 60)}:${pad(Math.round(min % 60))}`);
  Z.dec = (min) => (min == null ? '–' : (min / 60).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  Z.WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  Z.wd = (d) => Z.WD[new Date(d + 'T12:00:00').getDay()];
  Z.dateDE = (d) => { const [y, m, dd] = d.split('-'); return `${dd}.${m}.${y}`; };
  Z.dayShort = (d) => `${Z.wd(d)} ${d.slice(8, 10)}.${d.slice(5, 7)}.`;
  const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  Z.monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
  Z.addMonth = (ym, n) => { const d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  Z.euro0 = (c) => (c == null ? '–' : Math.round(c / 100).toLocaleString('de-DE') + ' €');
  Z.euro = (c) => (c == null ? '–' : (c / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €');
  /** Ampel zur Minijob-Grenze als kleines Etikett. */
  Z.earnPill = (e) => (e && e.level !== 'none' && e.level !== 'ok' ? h('span', { class: 'pill inline ' + (e.level === 'over' ? 'bad' : 'warn'), title: e.text }, e.level === 'over' ? 'über Grenze' : 'prüfen') : null);
  Z.areaName = (id) => { const a = (Z.org() && Z.org().areas || []).find((x) => x.id === id); return a ? a.name : ''; };
  Z.stamp = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  Z.nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  Z.monthNav = (onChange) => h('div', { class: 'monthnav' },
    h('button', { class: 'btn ghost small', 'aria-label': 'Vorheriger Monat', onclick: () => { Z.month = Z.addMonth(Z.month, -1); onChange(); } }, '‹'),
    h('b', {}, Z.monthName(Z.month)),
    h('button', { class: 'btn ghost small', 'aria-label': 'Nächster Monat', onclick: () => { Z.month = Z.addMonth(Z.month, 1); onChange(); } }, '›'));

  /* ---------- API ---------- */
  const HDR = { 'X-Requested-With': 'zeiterfassung' };
  Z.api = async function (method, url, body) {
    const opt = { method, headers: { ...HDR }, credentials: 'same-origin' };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(url, opt); } catch (e) { const err = new Error('Keine Verbindung zum Server.'); err.offline = true; throw err; }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Fehler ${res.status}`);
      err.status = res.status;
      if (res.status === 401 && url !== '/api/login') Z.showLogin();
      throw err;
    }
    return data;
  };
  Z.get = (u) => Z.api('GET', u);
  Z.post = (u, b) => Z.api('POST', u, b || {});
  Z.put = (u, b) => Z.api('PUT', u, b || {});
  Z.patch = (u, b) => Z.api('PATCH', u, b || {});
  Z.del = (u) => Z.api('DELETE', u);

  /** Datei laden (Kopfzeile nötig, daher fetch + Blob statt Link). */
  Z.download = async function (url) {
    const res = await fetch(url, { headers: HDR, credentials: 'same-origin' });
    if (!res.ok) {
      let msg = `Fehler ${res.status}`;
      try { msg = (await res.json()).error || msg; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    let name = 'datei';
    const cd = res.headers.get('Content-Disposition') || '';
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
    if (m) { try { name = decodeURIComponent(m[1]); } catch (e) { name = m[1]; } }
    const a = h('a', { href: URL.createObjectURL(await res.blob()), download: name });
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

  /* ---------- Speicher im Browser ---------- */
  const store = (area) => ({
    get: (k) => { try { return window[area].getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { window[area].setItem(k, v); } catch (e) { /* ignore */ } },
  });
  const SS = store('sessionStorage'); const LS = store('localStorage');
  Z.LS = LS; Z.SS = SS;
  const getJ = (k, d) => { try { return JSON.parse(LS.get(k)) || d; } catch (e) { return d; } };
  const setJ = (k, v) => LS.set(k, JSON.stringify(v));

  /* ---------- Ohne Netz: Anzeige merken, Stempel sammeln und später senden ----------
   * Jeder Stempel geht zuerst in die Warteschlange und wird sofort gesendet. Klappt das nicht, bleibt er mit der
   * echten Uhrzeit liegen und wird nachgereicht; der Server kennzeichnet ihn dann als „offline gestempelt“. */
  Z.cacheGet = (k) => getJ('ze_c_' + k, null);
  Z.cachePut = (k, v) => setJ('ze_c_' + k, { at: new Date().toISOString(), v });
  Z.queue = () => getJ('ze_queue', []);
  const saveQueue = (q) => setJ('ze_queue', q);
  Z.forget = () => { try { Object.keys(localStorage).filter((k) => k.startsWith('ze_c_') || k === 'ze_queue' || k === 'ze_me').forEach((k) => localStorage.removeItem(k)); } catch (e) { /* egal */ } };
  let flushing = null; const failedNow = new Map();
  Z.flush = function () {
    if (flushing) return flushing;
    flushing = (async () => {
      let sent = 0;
      for (;;) {
        const q = Z.queue(); const it = q[0]; if (!it) break;
        const late = it.failed || Date.now() - Date.parse(it.at) > 60000;
        try {
          await Z.post(`/api/o/${it.org}/time/${it.act}`, { areaId: it.areaId, ...(late ? { at: it.at } : {}) });
          sent++;
        } catch (e) {
          if (e.offline || e.status === 401) { if (e.offline) saveQueue(Z.queue().map((x) => (x.id === it.id ? { ...x, failed: true } : x))); break; }
          if (late) { const errs = getJ('ze_queue_err', []); errs.push({ ...it, error: e.message }); setJ('ze_queue_err', errs.slice(-10)); }
          if (late) Z.toast(`Offline-Stempel von ${Z.stamp(it.at)} nicht angenommen: ${e.message}`, true);
          else failedNow.set(it.id, e.message);
        }
        saveQueue(Z.queue().filter((x) => x.id !== it.id));
      }
      return sent;
    })().finally(() => { flushing = null; });
    return flushing;
  };
  /** Ein- oder Ausstempeln (act: 'start' | 'stop'). Rückgabe: { sent, offline } */
  Z.stampNow = async function (act, areaId) {
    const it = { id: Math.random().toString(36).slice(2), org: Z.orgId, act, at: new Date().toISOString(), areaId: areaId || null };
    saveQueue(Z.queue().concat(it));
    await Z.flush();
    const err = failedNow.get(it.id); failedNow.delete(it.id);
    if (err) throw new Error(err);
    return { offline: Z.queue().some((x) => x.id === it.id) };
  };
  Z.queueErrors = () => getJ('ze_queue_err', []);
  Z.clearQueueErrors = () => LS.set('ze_queue_err', '[]');
  window.addEventListener('online', async () => {
    if (!Z.me) return;
    if (Z.offline) { try { await Z.refreshMe(); Z.offline = false; } catch (e) { return; } }
    const n = await Z.flush(); if (n) Z.toast(`${n} Offline-Stempel gesendet`);
    Z.render();
  });
  setInterval(() => { if (Z.me && Z.queue().length && navigator.onLine !== false) Z.flush().then((n) => { if (n) Z.render(); }); }, 60000);

  /* ---------- Logo und Favicon der aktuellen Firma ---------- */
  Z.setBrand = function (b) {
    let link = document.querySelector('link[rel="icon"]');
    if (!link) { link = h('link', { rel: 'icon' }); document.head.append(link); }
    link.href = b && b.v ? `/brand/${b.id}?v=${b.v}` : '/static/icon-192.png';
  };
  Z.brandImg = (b, cls) => (b && b.v ? h('img', { class: cls, src: `/brand/${b.id}?v=${b.v}`, alt: '' }) : null);

  /* ---------- App installieren ---------- */
  let installEvt = null;
  Z.standalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
  window.addEventListener('appinstalled', () => { installEvt = null; document.querySelectorAll('.install-btn,.install-hint').forEach((b) => b.remove()); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  Z.installButton = function (cls) {
    if (Z.standalone()) return null;
    return h('button', { class: (cls || 'btn ghost') + ' install-btn', type: 'button', onclick: async () => {
      if (installEvt) { installEvt.prompt(); try { await installEvt.userChoice; } catch (e) { /* ignore */ } installEvt = null; return; }
      const ua = navigator.userAgent || '';
      const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
      const steps = ios
        ? ['In Safari auf das Teilen-Symbol tippen.', '„Zum Home-Bildschirm“ wählen.', 'Mit „Hinzufügen“ bestätigen.']
        : ['Das Browser-Menü (drei Punkte) öffnen.', '„App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.', 'Bestätigen.'];
      Z.dialog('App installieren', (close) => [h('ol', { class: 'steps' }, steps.map((t) => h('li', {}, t))), h('button', { class: 'btn', type: 'button', onclick: close }, 'Verstanden')]);
    } }, 'App installieren');
  };

  /** Push einschalten: Erlaubnis holen, beim Benachrichtigungsdienst anmelden, beim Server hinterlegen. */
  Z.enablePush = async function () {
    if (await Notification.requestPermission() !== 'granted') throw new Error('Benachrichtigungen wurden nicht erlaubt.');
    const { publicKey } = await Z.get('/api/me/push');
    const reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await Z.post('/api/me/push', { subscription: sub.toJSON() });
  };
  /** Einmaliger Hinweis in der installierten App, Benachrichtigungen einzuschalten. */
  Z.pushHint = function () {
    if (!Z.standalone() || !('PushManager' in window) || !('Notification' in window) || Notification.permission !== 'default' || LS.get('ze_push_hidden')) return null;
    const box = h('div', { class: 'note row spread install-hint' },
      h('span', { class: 'small' }, 'Erinnerungen ans Stempeln und an neue Schichten bekommen?'),
      h('span', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: Z.act(async () => { await Z.enablePush(); box.remove(); Z.toast('Benachrichtigungen eingeschaltet'); }) }, 'Einschalten'),
        h('button', { class: 'btn link', type: 'button', onclick: () => { LS.set('ze_push_hidden', '1'); box.remove(); } }, 'Nein danke')));
    return box;
  };

  /** Hinweis oben auf dem Handy, solange die App nicht installiert ist. Lässt sich ausblenden. */
  Z.installHint = function () {
    const mobile = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (!mobile || Z.standalone() || LS.get('ze_install_hidden')) return null;
    const box = h('div', { class: 'note row spread install-hint' },
      h('span', { class: 'small' }, 'Als App auf den Startbildschirm legen?'),
      h('span', { class: 'row' }, Z.installButton('btn small'),
        h('button', { class: 'btn link', type: 'button', onclick: () => { LS.set('ze_install_hidden', '1'); box.remove(); } }, 'Nein danke')));
    return box;
  };

  /* ---------- Anmeldung ---------- */
  Z.me = null; Z.orgId = null; Z.month = null;
  const root = () => document.getElementById('app');
  Z.loginMsg = '';
  Z.showLogin = async function (msg) {
    Z.me = null;
    let cfg = { oidc: false, password: 'all', label: 'Pocket ID', passwordHere: true };
    try { cfg = await (await fetch('/api/auth-config?org=' + encodeURIComponent(LS.get('ze_firma') || ''), { headers: HDR })).json(); } catch (e) { /* Standard */ }
    const note = msg || Z.loginMsg; Z.loginMsg = '';
    const login = h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'none', required: true });
    const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const err = h('p', { class: 'err', hidden: true });
    const form = h('form', { class: 'sect', onsubmit: async (ev) => {
      ev.preventDefault(); err.hidden = true;
      try { Z.me = await Z.post('/api/login', { login: login.value, password: pw.value }); Z.start(); } catch (e) { err.textContent = e.message; err.hidden = false; }
    } },
      h('label', {}, 'Benutzername', login), h('label', {}, 'Passwort', pw),
      err, h('button', { class: cfg.oidc ? 'btn ghost' : 'btn', type: 'submit' }, 'Mit Passwort anmelden'));
    let pwPart = null;
    if (!cfg.passwordHere) pwPart = cfg.oidc ? null : h('div', { class: 'warnbox' }, 'Mit Passwort kann man sich nur im Heimnetz anmelden.');
    else if (!cfg.oidc) pwPart = form;
    else pwPart = h('details', {}, h('summary', { class: 'small' }, cfg.password === 'all' ? 'Mit Benutzername und Passwort' : 'Notfall-Anmeldung (nur Betreiber)'), form);
    Z.setBrand(cfg.brand);
    Z.mount(root(), h('div', { class: 'login card sect' },
      Z.brandImg(cfg.brand, 'login-logo'),
      h('h1', {}, 'Zeiterfassung'),
      note ? h('div', { class: 'warnbox' }, note) : null,
      cfg.oidc ? h('a', { class: 'btn big', href: '/api/oidc/start', role: 'button' }, `Mit ${cfg.label} anmelden`) : null,
      pwPart,
      Z.installButton('btn ghost')));
    if (!cfg.oidc && cfg.passwordHere) login.focus();
  };

  /* ---------- Navigation ----------
   * Eine Ebene Reiter, Adresse im Hash (#zeit, #einstellungen/pausen), damit „Zurück“ am Handy funktioniert. */
  Z.org = () => (Z.me && Z.me.orgs.find((o) => o.id === Z.orgId)) || null;
  Z.tabs = function () {
    const o = Z.org(); const t = [];
    if (o && o.member) t.push(['zeit', 'Zeit']);
    if (o && o.kind === 'firma' && o.planner) t.push(['plan', 'Plan']);
    if (o && o.kind === 'firma' && o.role === 'admin') t.push(['monat', 'Monat'], ['team', 'Team']);
    t.push(['einstellungen', 'Einstellungen']);
    return t;
  };
  const route = () => { let [tab, sub] = location.hash.replace(/^#/, '').split('/'); if (tab === 'markt') tab = 'plan'; return { tab: tab || '', sub: sub || '' }; };
  Z.go = function (tab, sub) {
    const want = '#' + tab + (sub ? '/' + sub : '');
    if (location.hash === want) Z.render(); else location.hash = want;
  };
  window.addEventListener('hashchange', () => { if (Z.me) Z.render(); });

  function pickOrg() {
    const saved = Number(SS.get('ze_org'));
    if (Z.me.orgs.some((o) => o.id === saved)) Z.orgId = saved;
    else if (!Z.me.orgs.some((o) => o.id === Z.orgId)) Z.orgId = Z.me.orgs.length ? (Z.me.orgs.find((o) => o.member) || Z.me.orgs[0]).id : null;
  }
  Z.switchOrg = (id) => { Z.orgId = id; SS.set('ze_org', id); Z.start(); };
  Z.refreshMe = async () => { Z.me = await Z.get('/api/me'); pickOrg(); };
  const rememberMe = () => { if (Z.me) setJ('ze_me', Z.me); };

  Z.start = function () {
    rememberMe();
    pickOrg();
    Z.month = Z.month || Z.me.today.slice(0, 7);
    if (location.pathname !== '/') history.replaceState(null, '', '/' + location.hash);
    const tabs = Z.tabs();
    if (!tabs.some((t) => t[0] === route().tab)) { history.replaceState(null, '', '#' + tabs[0][0]); }
    const nfc = Number(SS.get('ze_nfc'));
    if (nfc) {
      SS.set('ze_nfc', '');
      const org = Z.me.orgs.find((x) => (x.areas || []).some((a) => a.id === nfc));
      if (org && org.id !== Z.orgId) { Z.orgId = org.id; SS.set('ze_org', org.id); }
      history.replaceState(null, '', '#zeit');
      Z.render();
      if (org && Z.nfcStamp) setTimeout(() => Z.nfcStamp(nfc), 50);
      else if (!org) Z.toast('Dieser NFC-Tag gehört zu keinem deiner Bereiche.', true);
      return;
    }
    if (Z.queue().length) Z.flush().then((n) => { if (n) { Z.toast(`${n} Offline-Stempel gesendet`); Z.render(); } });
    Z.render();
  };

  Z.render = function () {
    const me = Z.me; const o = Z.org();
    const tabs = Z.tabs();
    let { tab, sub } = route();
    if (!tabs.some((t) => t[0] === tab)) { tab = tabs[0][0]; sub = ''; }
    const brand = o && o.kind === 'firma' && o.logoV ? { id: o.id, v: o.logoV } : null;
    if (o && o.kind === 'firma') LS.set('ze_firma', String(o.id));
    Z.setBrand(brand);
    const firms = me.orgs.filter((x) => x.kind === 'firma'); const priv = me.orgs.filter((x) => x.kind === 'privat');
    const sel = me.orgs.length > 1 ? h('select', { class: 'orgsel', 'aria-label': 'Firma oder privater Bereich', onchange: (ev) => Z.switchOrg(Number(ev.target.value)) },
      firms.length ? h('optgroup', { label: 'Firmen' }, firms.map((x) => h('option', { value: x.id, selected: x.id === Z.orgId }, x.name))) : null,
      priv.length ? h('optgroup', { label: 'Privat (nur für mich)' }, priv.map((x) => h('option', { value: x.id, selected: x.id === Z.orgId }, x.name))) : null) : null;
    const body = h('main', { class: 'sect', id: 'view' });
    Z.mount(root(),
      h('header', { class: 'hdr' },
        h('div', { class: 'brandrow' }, Z.brandImg(brand, 'hdr-logo'),
          h('div', { class: 'brand' }, h('h1', {}, o ? o.name : 'Zeiterfassung'), h('span', { class: 'sub small' }, me.person.name, o && o.kind === 'privat' ? ' · privat' : ''))),
        sel),
      tabs.length > 1 ? h('nav', { class: 'main' }, tabs.map(([k, label]) => h('a', { href: '#' + k, 'aria-current': k === tab ? 'page' : null }, label))) : null,
      body);
    if (!o && tab !== 'einstellungen') return;
    const view = Z.views[tab];
    const notice = !o ? h('div', { class: 'note' }, 'Für dich ist noch keine Firma freigeschaltet. Bitte melde dich bei der Betriebsleitung – oder lege unter „Mein Konto“ eine private Zeiterfassung an.') : null;
    const hint = tab === 'zeit' || !o ? Z.installHint() || Z.pushHint() : null;
    const off = Z.offline || navigator.onLine === false || Z.queue().length
      ? h('div', { class: 'warnbox small' }, Z.queue().length ? `Ohne Netz: ${Z.queue().length} Stempel gespeichert – werden automatisch gesendet, sobald wieder Netz da ist.` : 'Ohne Netz – Anzeige vom letzten Stand. Stempeln geht trotzdem.') : null;
    Promise.resolve(view(body, sub)).then(() => { if (notice) body.prepend(notice); if (hint) body.prepend(hint); if (off) body.prepend(off); })
      .catch((e) => Z.mount(body, h('div', { class: 'badbox' }, e.message)));
  };

  /* ---------- Start ---------- */
  window.addEventListener('DOMContentLoaded', async () => {
    const q = new URLSearchParams(location.search);
    if (q.has('anmeldung')) { Z.loginMsg = q.get('anmeldung'); history.replaceState(null, '', '/'); }
    if (q.has('stempel')) { SS.set('ze_nfc', q.get('stempel')); history.replaceState(null, '', '/'); }
    if (Z.loginMsg) { Z.showLogin(); return; }
    try { Z.me = await Z.get('/api/me'); Z.offline = false; Z.start(); } catch (e) {
      const cached = getJ('ze_me', null);
      if (e.offline && cached) { Z.me = cached; Z.offline = true; Z.start(); return; }
      if (e.status !== 401) Z.mount(root(), h('div', { class: 'badbox' }, e.message));
    }
  });
})();

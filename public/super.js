'use strict';
/* Betreiber (Firmen, Personen, Mailkonten, Kimai) und Konto */
(function () {
  const { h } = Z;
  let sub = 'firmen';

  Z.views.betreiber = async function (body) {
    const tabs = [['firmen', 'Firmen'], ['personen', 'Personen'], ['anmeldung', 'Anmeldung'], ['mail', 'Mailkonten'], ['kimai', 'Kimai']];
    const inner = h('div', { class: 'sect' });
    Z.mount(body, h('nav', {}, tabs.map(([k, l]) => h('button', { 'aria-selected': k === sub ? 'true' : 'false', onclick: () => { sub = k; Z.views.betreiber(body); } }, l))), inner);
    const fn = { firmen, personen, anmeldung, mail, kimai }[sub];
    try { await fn(inner); } catch (e) { Z.mount(inner, h('div', { class: 'badbox' }, e.message)); }
  };

  /* ---------- Firmen ---------- */
  async function firmen(inner) {
    const list = await Z.get('/api/super/orgs');
    const name = h('input', { type: 'text', class: 'wide', placeholder: 'Name der neuen Firma', maxlength: 80 });
    Z.mount(inner, h('div', { class: 'card sect' }, h('h2', {}, 'Firmen'),
      h('p', { class: 'sub' }, 'Jede Firma hat eigene Mitarbeiter, Pausenregeln, Empfänger und Planung. Zwischen den Firmen schaltest du oben um.'),
      list.map((o) => h('div', { class: 'row' }, h('b', {}, o.name), h('span', { class: 'sub' }, o.active ? '' : 'inaktiv'))),
      name, h('button', { class: 'btn', onclick: Z.act(async () => { if (!name.value.trim()) return; const r = await Z.post('/api/super/orgs', { name: name.value }); Z.me = r.me; Z.orgId = r.id; Z.toast('Firma angelegt'); Z.render(); }) }, 'Firma anlegen')));
  }

  /* ---------- Personen ---------- */
  async function personen(inner) {
    const list = await Z.get('/api/super/persons');
    const redraw = () => personen(inner);
    Z.mount(inner, h('div', { class: 'card sect' }, h('h2', {}, 'Personen & Logins'),
      h('p', { class: 'sub' }, 'Angemeldet wird über Pocket ID. Benutzername und Passwort sind nur noch als Notfallzugang für den Betreiber nötig.'),
      h('div', { class: 'warnbox' }, 'Hinweis: Als Betreiber kannst du Passwörter setzen. Private Bereiche kannst du in der App trotzdem nicht öffnen; sie sind nur nach Anmeldung des Inhabers erreichbar. Wer direkt Zugriff auf Server und Datenbank hat, kann Daten allerdings technisch lesen.'),
      list.map((p) => h('div', { class: 'person' },
        h('div', { class: 'row' }, h('b', {}, p.name), h('span', { class: 'sub small' }, [p.isSuper ? 'Betreiber' : '', p.oidc ? 'Pocket ID' + (p.oidcEmail ? ': ' + p.oidcEmail : '') : 'Pocket ID fehlt', p.login ? 'Login: ' + p.login : '', p.hasPassword ? '' : (p.login ? 'ohne Passwort' : ''), p.active ? '' : 'inaktiv'].filter(Boolean).join(' · '))),
        h('div', { class: 'form' },
          h('button', { class: 'btn link', onclick: Z.act(async () => { const l = window.prompt('Benutzername (3–40 Zeichen: Buchstaben, Ziffern, . _ -):', p.login || ''); if (l === null) return; await Z.patch(`/api/super/persons/${p.id}`, { login: l }); redraw(); }) }, 'Benutzername'),
          h('button', { class: 'btn link', onclick: Z.act(async () => { const pw = window.prompt('Neues Passwort (mindestens 10 Zeichen):'); if (!pw) return; await Z.patch(`/api/super/persons/${p.id}`, { password: pw }); Z.toast('Passwort gesetzt'); redraw(); }) }, 'Passwort setzen'),
          p.oidc ? h('button', { class: 'btn link', onclick: Z.act(async () => { if (!Z.confirm(`Pocket-ID-Verknüpfung von ${p.name} lösen? Beim nächsten Login wird wieder über den Namen zugeordnet.`)) return; await Z.del(`/api/super/persons/${p.id}/oidc`); redraw(); }) }, 'Pocket ID lösen') : null,
          p.id !== Z.me.person.id ? h('button', { class: 'btn link', onclick: Z.act(async () => { await Z.patch(`/api/super/persons/${p.id}`, { active: !p.active }); redraw(); }) }, p.active ? 'Deaktivieren' : 'Aktivieren') : null)))));
  }

  /* ---------- Anmeldung (Pocket ID) ---------- */
  async function anmeldung(inner, pre) {
    const d = pre || await Z.get('/api/super/auth');
    const c = d.config; const redraw = (r) => anmeldung(inner, r);
    const f = { issuer: c.issuer, clientId: c.clientId, secret: '', publicUrl: c.publicUrl || location.origin, label: c.label, enabled: c.enabled, links: c.links, password: c.password, passwordScope: c.passwordScope };
    const inp = (k, label, type, extra) => h('label', {}, label, h('input', { type: type || 'text', value: f[k], oninput: (e) => { f[k] = e.target.value; }, ...(extra || {}) }));
    const pend = d.pending.map((p) => {
      const sel = h('select', {}, h('option', { value: '' }, '– Person wählen –'), d.persons.filter((x) => !x.oidc).map((x) => h('option', { value: x.id }, x.name)));
      return h('div', { class: 'person' },
        h('div', { class: 'row' }, h('b', {}, p.name || p.username || p.email), h('span', { class: 'sub small' }, [p.email, p.reason, Z.stamp(p.ts)].filter(Boolean).join(' · '))),
        h('div', { class: 'form' }, sel,
          h('button', { class: 'btn small', onclick: Z.act(async () => { if (!sel.value) { Z.toast('Bitte eine Person wählen', true); return; } redraw(await Z.post('/api/super/auth/pending/assign', { sub: p.sub, personId: Number(sel.value) })); Z.toast('Zugeordnet'); }) }, 'Zuordnen'),
          h('button', { class: 'btn ghost small', onclick: Z.act(async () => { redraw(await Z.post('/api/super/auth/pending/assign', { sub: p.sub, create: true })); Z.toast('Person angelegt und zugeordnet. Jetzt noch der Firma zuweisen (Verwaltung → Team).'); }) }, 'Als neue Person anlegen'),
          h('button', { class: 'btn link', onclick: Z.act(async () => { redraw(await Z.post('/api/super/auth/pending/dismiss', { sub: p.sub })); }) }, 'Verwerfen')));
    });
    const missing = d.persons.filter((x) => !x.oidc);
    Z.mount(inner,
      d.pending.length ? h('div', { class: 'card sect' }, h('h2', {}, `Offene Anmeldungen (${d.pending.length})`),
        h('p', { class: 'sub' }, 'Diese Pocket-ID-Konten konnten keiner Person automatisch zugeordnet werden (Name nicht gefunden oder nicht eindeutig).'), pend) : null,
      h('div', { class: 'card sect' }, h('h2', {}, 'Anmeldung über Pocket ID'),
        h('p', { class: 'sub' }, 'Beim ersten Login wird jedes Pocket-ID-Konto über den Namen der passenden Person zugeordnet und danach fest verknüpft. Betreiberkonten verknüpfst du selbst unter „Konto“.'),
        d.callbackUrl ? h('div', { class: 'okbox small' }, 'In Pocket ID als Callback-URL eintragen: ', h('span', { class: 'mono' }, d.callbackUrl)) : null,
        h('div', { class: 'grid2' },
          inp('issuer', 'Pocket-ID-Adresse', 'url', { placeholder: 'https://id.biohofmayer.cloud' }),
          inp('publicUrl', 'Adresse dieser Zeiterfassung', 'url'),
          inp('clientId', 'Client-ID'),
          h('label', {}, c.hasSecret ? 'Client-Secret (leer = unverändert)' : 'Client-Secret', h('input', { type: 'password', autocomplete: 'new-password', oninput: (e) => { f.secret = e.target.value; } })),
          inp('label', 'Name auf dem Anmeldeknopf')),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.enabled, onchange: (e) => { f.enabled = e.target.checked; } }), 'Anmeldung über Pocket ID einschalten'),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !f.links, onchange: (e) => { f.links = !e.target.checked; } }), 'Persönliche Links abschalten (alle melden sich über Pocket ID an)'),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.password === 'super', onchange: (e) => { f.password = e.target.checked ? 'super' : 'all'; } }), 'Passwort-Anmeldung nur noch für den Betreiber (Notfallzugang)'),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.passwordScope === 'local', onchange: (e) => { f.passwordScope = e.target.checked ? 'local' : 'all'; } }), 'Passwort-Anmeldung nur im Heimnetz'),
        h('p', { class: 'field-note' }, d.localNow ? 'Du bist gerade direkt im Heimnetz verbunden (erkannt: ' + d.seenIp + '). Nur dann lässt sich das einschalten.' : 'Du bist gerade über das Internet bzw. Cloudflare verbunden (erkannt: ' + d.seenIp + '). Im Heimnetz geht der Zugriff nur über die interne Adresse, nicht über time.biohofmayer.cloud.'),
        h('p', { class: 'field-note' }, `${d.linked} Personen verknüpft, ${missing.length} noch nicht${missing.length && missing.length <= 12 ? ': ' + missing.map((x) => x.name).join(', ') : ''}. Schalte Links erst ab, wenn alle verknüpft sind.`),
        h('div', { class: 'form' },
          h('button', { class: 'btn', onclick: Z.act(async () => { const b = { ...f }; if (!b.secret) delete b.secret; redraw(await Z.put('/api/super/auth', b)); Z.toast('Gespeichert'); }) }, 'Speichern'),
          h('button', { class: 'btn ghost', onclick: Z.act(async () => { const r = await Z.post('/api/super/auth/test'); Z.toast(r.message); }) }, 'Verbindung testen'))));
  }

  /* ---------- Mailkonten ---------- */
  async function mail(inner) {
    const accounts = await Z.get('/api/super/mail');
    const redraw = () => mail(inner);
    const edit = (a) => {
      const f = { name: a ? a.name : '', host: a ? a.host : '', port: a ? a.port : 587, security: a ? a.security : 'starttls', username: a ? a.username : '', password: '', fromName: a ? a.fromName || '' : '', fromAddr: a ? a.fromAddr : '' };
      const inp = (k, label, type, extra) => h('label', {}, label, h('input', { type: type || 'text', value: f[k], oninput: (ev) => { f[k] = type === 'number' ? Number(ev.target.value) : ev.target.value; }, autocomplete: k === 'password' ? 'new-password' : 'off', ...(extra || {}) }));
      const sec = h('select', { onchange: (ev) => { f.security = ev.target.value; if (ev.target.value === 'ssl' && f.port === 587) { f.port = 465; portIn.value = 465; } if (ev.target.value === 'starttls' && f.port === 465) { f.port = 587; portIn.value = 587; } } },
        h('option', { value: 'starttls', selected: f.security === 'starttls' }, 'STARTTLS (Port 587)'), h('option', { value: 'ssl', selected: f.security === 'ssl' }, 'SSL/TLS (Port 465)'), h('option', { value: 'none', selected: f.security === 'none' }, 'Unverschlüsselt (ohne Anmeldung)'));
      const portIn = h('input', { type: 'number', min: 1, max: 65535, value: f.port, oninput: (ev) => { f.port = Number(ev.target.value); } });
      return h('form', { class: 'card sect', onsubmit: Z.act(async (ev) => {
        ev.preventDefault();
        const payload = { ...f }; if (a && !payload.password) delete payload.password;
        if (a) await Z.patch(`/api/super/mail/${a.id}`, payload); else await Z.post('/api/super/mail', payload);
        Z.toast('Gespeichert'); redraw();
      }) },
        h('h3', {}, a ? 'Mailkonto bearbeiten' : 'Neues Mailkonto'),
        h('div', { class: 'grid2' }, inp('name', 'Bezeichnung (z. B. Hof-Postfach)'), inp('host', 'SMTP-Server', 'text', { placeholder: 'smtp.example.de' }),
          h('label', {}, 'Verschlüsselung', sec), h('label', {}, 'Port', portIn),
          inp('username', 'Benutzername (meist die Mailadresse)'),
          h('label', {}, a && a.hasPassword ? 'Passwort (leer = unverändert)' : 'Passwort', h('input', { type: 'password', autocomplete: 'new-password', oninput: (ev) => { f.password = ev.target.value; } })),
          inp('fromName', 'Absendername'), inp('fromAddr', 'Absenderadresse', 'email')),
        h('p', { class: 'field-note' }, 'Das Passwort wird verschlüsselt gespeichert und nie wieder angezeigt. Das Serverzertifikat wird immer geprüft.'),
        h('div', { class: 'form' }, h('button', { class: 'btn', type: 'submit' }, 'Speichern'), a ? h('button', { class: 'btn ghost', type: 'button', onclick: redraw }, 'Abbrechen') : null));
    };
    const test = (a) => Z.act(async () => {
      const to = window.prompt('Testmail an (leer lassen = nur Verbindung und Anmeldung prüfen):', '');
      if (to === null) return;
      const r = await Z.post(`/api/super/mail/${a.id}/test`, { to: to.trim() });
      Z.toast(r.message, !r.ok); redraw();
    });
    Z.mount(inner, h('div', { class: 'card sect' }, h('h2', {}, 'Mailkonten (SMTP)'),
      h('p', { class: 'sub' }, 'Über diese Konten verschickt die App die Monatsnachweise. Jede Firma wählt in ihren Einstellungen ein Konto aus.'),
      accounts.length ? accounts.map((a) => h('div', { class: 'person' },
        h('div', { class: 'row' }, h('b', {}, a.name), h('span', { class: 'sub small' }, `${a.host}:${a.port} · ${a.security.toUpperCase()} · ${a.username || 'ohne Anmeldung'}`)),
        a.lastTestTs ? h('div', { class: a.lastTestOk ? 'okbox small' : 'badbox small' }, `Letzter Test ${Z.stamp(a.lastTestTs)}: ${a.lastTestOk ? 'erfolgreich' : 'fehlgeschlagen'}`) : null,
        h('div', { class: 'form' },
          h('button', { class: 'btn small', onclick: test(a) }, 'Verbindung testen'),
          h('button', { class: 'btn link', onclick: () => Z.mount(inner, edit(a)) }, 'Bearbeiten'),
          h('button', { class: 'btn link', onclick: Z.act(async () => { if (!Z.confirm(`Mailkonto „${a.name}“ löschen? Firmen, die es nutzen, verlieren den automatischen Versand.`)) return; await Z.del(`/api/super/mail/${a.id}`); redraw(); }) }, 'Löschen')))) : h('p', { class: 'sub' }, 'Noch kein Mailkonto.'),
      h('button', { class: 'btn', onclick: () => Z.mount(inner, edit(null)) }, 'Mailkonto hinzufügen')));
  }

  /* ---------- Kimai ---------- */
  async function kimai(inner) {
    const { config: c, orgs } = await Z.get('/api/super/kimai');
    const redraw = () => kimai(inner);
    const f = { url: c.url, token: '', enabled: c.enabled, defaultOrg: c.defaultOrg || '', applyBreaks: c.applyBreaks, localTime: c.localTime, since: c.since, intervalMin: c.intervalMin };
    const usersBox = h('div', { class: 'sect' });
    Z.mount(inner,
      h('div', { class: 'card sect' }, h('h2', {}, 'Kimai-Verbindung (nur lesend)'),
        h('p', { class: 'sub' }, 'Die App liest Zeiten aus Kimai und zeigt sie hier an. Es wird nichts in Kimai verändert. Solange die Verbindung aktiv ist, sind die importierten Buchungen hier nur lesbar.'),
        h('div', { class: 'grid2' },
          h('label', {}, 'Kimai-Adresse', h('input', { type: 'url', value: f.url, placeholder: 'http://192.168.x.x:8001', oninput: (e) => { f.url = e.target.value; } })),
          h('label', {}, c.hasToken ? 'API-Token (leer = unverändert)' : 'API-Token', h('input', { type: 'password', autocomplete: 'new-password', oninput: (e) => { f.token = e.target.value; } })),
          h('label', {}, 'Neue Firma für importierte Zeiten', h('select', { onchange: (e) => { f.defaultOrg = e.target.value; } }, h('option', { value: '' }, '– wählen –'), orgs.map((o) => h('option', { value: o.id, selected: o.id === c.defaultOrg }, o.name)))),
          h('label', {}, 'Importieren ab Datum', h('input', { type: 'date', value: f.since, oninput: (e) => { f.since = e.target.value; } })),
          h('label', {}, 'Abgleich alle (Min, mind. 5)', h('input', { type: 'number', min: 5, max: 1440, value: f.intervalMin, oninput: (e) => { f.intervalMin = Number(e.target.value); } }))),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.enabled, onchange: (e) => { f.enabled = e.target.checked; } }), 'Automatischen Abgleich einschalten'),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.applyBreaks, onchange: (e) => { f.applyBreaks = e.target.checked; } }), 'Pausen nach meinen Regeln berechnen, wenn Kimai keine Pause liefert'),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.localTime, onchange: (e) => { f.localTime = e.target.checked; } }), 'Kimai-Zeiten als Ortszeit lesen (Zeitzonenangabe ignorieren)'),
        h('p', { class: 'field-note' }, 'Liefert Kimai bei jeder Zeit +0000, obwohl in Kimai die Ortszeit steht (z. B. 05:30), muss das eingeschaltet sein. Nach einer Änderung „Jetzt abgleichen“ drücken, damit bestehende Buchungen korrigiert werden.'),
        h('p', { class: 'field-note' }, 'Der Token braucht Administrator-Rechte in Kimai (Profil → API), damit die Zeiten aller Mitarbeiter gelesen werden können. Der Token wird verschlüsselt gespeichert.'),
        c.lastSync ? h('div', { class: 'okbox small' }, `Letzter Abgleich ${Z.stamp(c.lastSync)}: ${c.lastStatus || ''}`) : null,
        h('div', { class: 'form' },
          h('button', { class: 'btn', onclick: Z.act(async () => { const p = { ...f, defaultOrg: f.defaultOrg ? Number(f.defaultOrg) : 0 }; if (!p.token) delete p.token; await Z.put('/api/super/kimai', p); Z.toast('Gespeichert'); redraw(); }) }, 'Speichern'),
          h('button', { class: 'btn ghost', onclick: Z.act(async () => { const r = await Z.post('/api/super/kimai/test'); Z.toast(`Verbindung erfolgreich (Benutzer ${r.user}${r.version ? ', Kimai ' + r.version : ''})`); }) }, 'Verbindung testen'),
          h('button', { class: 'btn ghost', onclick: Z.act(async () => { const r = await Z.post('/api/super/kimai/sync'); Z.toast(r.message || `Abgleich fertig: ${r.added} neu, ${r.updated} geändert, ${r.removed} entfernt`); redraw(); }) }, 'Jetzt abgleichen'))),
      h('div', { class: 'card sect' }, h('h3', {}, 'Zuordnung der Kimai-Benutzer'),
        h('p', { class: 'sub' }, 'Ordne jeden Kimai-Benutzer einer Person hier zu. Namensgleiche Personen werden vorgeschlagen.'),
        h('button', { class: 'btn ghost', onclick: Z.act(async () => { await loadUsers(usersBox); }) }, 'Kimai-Benutzer laden'), usersBox));
  }

  async function loadUsers(box) {
    const { users, persons } = await Z.get('/api/super/kimai/users');
    Z.mount(box, users.map((u) => {
      const sel = h('select', {}, h('option', { value: '' }, '– nicht zuordnen –'),
        persons.map((p) => h('option', { value: p.id, selected: (u.personId || u.suggestedPersonId) === p.id }, p.name)));
      sel.addEventListener('change', Z.act(async () => { await Z.put('/api/super/kimai/mapping', { kimaiUserId: u.id, personId: sel.value ? Number(sel.value) : null }); Z.toast('Zuordnung gespeichert'); }));
      return h('div', { class: 'row' }, h('div', {}, h('b', {}, u.alias || u.username), h('span', { class: 'sub small' }, ` ${u.username}${u.enabled ? '' : ' · deaktiviert'}${u.personId ? '' : u.suggestedPersonId ? ' · Vorschlag, noch nicht gespeichert' : ''}`)), sel,
        !u.personId && u.suggestedPersonId ? h('button', { class: 'btn small', onclick: Z.act(async () => { await Z.put('/api/super/kimai/mapping', { kimaiUserId: u.id, personId: u.suggestedPersonId }); Z.toast('Zuordnung gespeichert'); await loadUsers(box); }) }, 'Vorschlag übernehmen') : null);
    }));
  }

  /* ---------- Konto ---------- */
  Z.views.konto = async function (body) {
    const me = Z.me.person;
    const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const nw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 10, required: true });
    Z.mount(body,
      Z.me.oidcReady ? h('div', { class: 'card sect' }, h('h2', {}, Z.me.oidcLabel),
        me.oidc ? h('div', { class: 'okbox' }, `Dein Zugang ist mit ${Z.me.oidcLabel} verknüpft.`)
          : h('div', { class: 'sect' }, h('p', { class: 'sub' }, `Verknüpfe deinen Zugang mit deinem ${Z.me.oidcLabel}-Konto. Danach meldest du dich nur noch darüber an.`),
            h('a', { class: 'btn', href: '/api/oidc/start?link=1', role: 'button' }, `Mein ${Z.me.oidcLabel}-Konto verknüpfen`))) : null,
      me.hasPassword ? h('form', { class: 'card sect', onsubmit: Z.act(async (ev) => {
        ev.preventDefault();
        await Z.post('/api/me/password', { current: cur.value, next: nw.value }); cur.value = ''; nw.value = ''; Z.toast('Passwort geändert');
      }) }, h('h2', {}, 'Passwort ändern'),
      h('div', { class: 'grid2' }, h('label', {}, 'Aktuelles Passwort', cur), h('label', {}, 'Neues Passwort (mind. 10 Zeichen)', nw)),
      h('button', { class: 'btn', type: 'submit' }, 'Ändern')) : null);
  };
})();

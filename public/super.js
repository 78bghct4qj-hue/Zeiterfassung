'use strict';
/* Einstellungen: Mein Konto und – nur für den Betreiber – Firmen, Personen, Anmeldung, Mailkonten, Kimai */
(function () {
  const { h } = Z;
  const sup = () => Z.me.person.isSuper;
  const sys = (key, label, hint, render) => Z.section({ key, group: 'system', label, hint, show: sup, render });
  /* ---------- Firmen ---------- */
  sys('firmen', 'Firmen', 'neue Firma anlegen', async function firmen(inner) {
    const list = await Z.get('/api/super/orgs');
    const name = h('input', { type: 'text', class: 'wide', placeholder: 'Name der neuen Firma', maxlength: 80 });
    Z.mount(inner, h('section', { class: 'card sect' },
      h('p', { class: 'sub small' }, 'Jede Firma hat eigene Mitarbeiter, Pausenregeln, Empfänger und Planung. Zwischen den Firmen schaltest du oben rechts um.'),
      h('div', { class: 'list' }, list.map((o) => h('div', { class: 'row spread item' }, h('b', {}, o.name), h('span', { class: 'sub small' }, o.active ? '' : 'inaktiv')))),
      h('div', { class: 'row nowrap' }, name, h('button', { class: 'btn', onclick: Z.act(async () => { if (!name.value.trim()) return; const r = await Z.post('/api/super/orgs', { name: name.value }); Z.me = r.me; Z.toast('Firma angelegt'); Z.switchOrg(r.id); }) }, 'Anlegen'))));
  });

  /* ---------- Personen ---------- */
  sys('personen', 'Personen und Zugänge', 'Pocket-ID-Verknüpfung, Notfall-Passwort', async function personen(inner) {
    const list = await Z.get('/api/super/persons');
    const redraw = () => personen(inner);
    Z.mount(inner, h('section', { class: 'card sect' },
      h('p', { class: 'sub small' }, 'Angemeldet wird über Pocket ID. Benutzername und Passwort brauchst du nur als Notfallzugang. Private Bereiche anderer kannst du auch als Betreiber nicht öffnen.'),
      list.map((p) => h('div', { class: 'person' },
        h('div', { class: 'row' }, h('b', {}, p.name), h('span', { class: 'sub small' }, [p.isSuper ? 'Betreiber' : '', p.oidc ? 'Pocket ID' + (p.oidcEmail ? ': ' + p.oidcEmail : '') : 'Pocket ID fehlt', p.login ? 'Login: ' + p.login : '', p.hasPassword ? '' : (p.login ? 'ohne Passwort' : ''), p.active ? '' : 'inaktiv'].filter(Boolean).join(' · '))),
        h('div', { class: 'form' },
          h('button', { class: 'btn link', onclick: Z.act(async () => { const l = window.prompt('Benutzername (3–40 Zeichen: Buchstaben, Ziffern, . _ -):', p.login || ''); if (l === null) return; await Z.patch(`/api/super/persons/${p.id}`, { login: l }); redraw(); }) }, 'Benutzername'),
          h('button', { class: 'btn link', onclick: Z.act(async () => { const pw = window.prompt('Neues Passwort (mindestens 10 Zeichen):'); if (!pw) return; await Z.patch(`/api/super/persons/${p.id}`, { password: pw }); Z.toast('Passwort gesetzt'); redraw(); }) }, 'Passwort setzen'),
          p.oidc ? h('button', { class: 'btn link', onclick: Z.act(async () => { if (!Z.confirm(`Pocket-ID-Verknüpfung von ${p.name} lösen? Beim nächsten Login wird wieder über den Namen zugeordnet.`)) return; await Z.del(`/api/super/persons/${p.id}/oidc`); redraw(); }) }, 'Pocket ID lösen') : null,
          p.id !== Z.me.person.id ? h('button', { class: 'btn link', onclick: Z.act(async () => { await Z.patch(`/api/super/persons/${p.id}`, { active: !p.active }); redraw(); }) }, p.active ? 'Deaktivieren' : 'Aktivieren') : null)))));
  });

  /* ---------- Anmeldung (Pocket ID) ---------- */
  sys('anmeldung', 'Anmeldung (Pocket ID)', 'Verbindung, offene Anmeldungen, Passwort-Regeln', async function anmeldung(inner, pre) {
    const d = pre || await Z.get('/api/super/auth');
    const c = d.config; const redraw = (r) => anmeldung(inner, r);
    const f = { issuer: c.issuer, clientId: c.clientId, secret: '', publicUrl: c.publicUrl || location.origin, label: c.label, enabled: c.enabled, password: c.password, passwordScope: c.passwordScope };
    const inp = (k, label, type, extra) => h('label', {}, label, h('input', { type: type || 'text', value: f[k], oninput: (e) => { f[k] = e.target.value; }, ...(extra || {}) }));
    const pend = d.pending.map((p) => {
      const sel = h('select', {}, h('option', { value: '' }, '– Person wählen –'), d.persons.filter((x) => !x.oidc).map((x) => h('option', { value: x.id }, x.name)));
      return h('div', { class: 'person' },
        h('div', { class: 'row' }, h('b', {}, p.name || p.username || p.email), h('span', { class: 'sub small' }, [p.email, p.reason, Z.stamp(p.ts)].filter(Boolean).join(' · '))),
        h('div', { class: 'form' }, sel,
          h('button', { class: 'btn small', onclick: Z.act(async () => { if (!sel.value) { Z.toast('Bitte eine Person wählen', true); return; } redraw(await Z.post('/api/super/auth/pending/assign', { sub: p.sub, personId: Number(sel.value) })); Z.toast('Zugeordnet'); }) }, 'Zuordnen'),
          h('button', { class: 'btn ghost small', onclick: Z.act(async () => { redraw(await Z.post('/api/super/auth/pending/assign', { sub: p.sub, create: true })); Z.toast('Person angelegt und zugeordnet. Jetzt noch im Team der Firma aufnehmen.'); }) }, 'Als neue Person anlegen'),
          h('button', { class: 'btn link', onclick: Z.act(async () => { redraw(await Z.post('/api/super/auth/pending/dismiss', { sub: p.sub })); }) }, 'Verwerfen')));
    });
    const missing = d.persons.filter((x) => !x.oidc);
    Z.mount(inner,
      d.pending.length ? h('div', { class: 'card sect' }, h('h2', {}, `Offene Anmeldungen (${d.pending.length})`),
        h('p', { class: 'sub' }, 'Diese Pocket-ID-Konten konnten keiner Person automatisch zugeordnet werden (Name nicht gefunden oder nicht eindeutig).'), pend) : null,
      h('div', { class: 'card sect' }, h('h2', {}, 'Anmeldung über Pocket ID'),
        h('p', { class: 'sub' }, 'Beim ersten Login wird jedes Pocket-ID-Konto über den Namen der passenden Person zugeordnet und danach fest verknüpft. Dein eigenes Betreiberkonto verknüpfst du unter „Mein Konto“.'),
        d.callbackUrl ? h('div', { class: 'okbox small' }, 'In Pocket ID als Callback-URL eintragen: ', h('span', { class: 'mono' }, d.callbackUrl)) : null,
        h('div', { class: 'grid2' },
          inp('issuer', 'Pocket-ID-Adresse', 'url', { placeholder: 'https://id.example.com' }),
          inp('publicUrl', 'Adresse dieser Zeiterfassung', 'url'),
          inp('clientId', 'Client-ID'),
          h('label', {}, c.hasSecret ? 'Client-Secret (leer = unverändert)' : 'Client-Secret', h('input', { type: 'password', autocomplete: 'new-password', oninput: (e) => { f.secret = e.target.value; } })),
          inp('label', 'Name auf dem Anmeldeknopf')),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.enabled, onchange: (e) => { f.enabled = e.target.checked; } }), 'Anmeldung über Pocket ID einschalten'),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.password === 'super', onchange: (e) => { f.password = e.target.checked ? 'super' : 'all'; } }), 'Passwort-Anmeldung nur noch für den Betreiber (Notfallzugang)'),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.passwordScope === 'local', onchange: (e) => { f.passwordScope = e.target.checked ? 'local' : 'all'; } }), 'Passwort-Anmeldung nur im Heimnetz'),
        h('p', { class: 'field-note' }, d.localNow ? 'Du bist gerade direkt im Heimnetz verbunden (erkannt: ' + d.seenIp + '). Nur dann lässt sich das einschalten.' : 'Du bist gerade über das Internet bzw. Cloudflare verbunden (erkannt: ' + d.seenIp + '). Im Heimnetz geht der Zugriff nur über die interne Adresse, nicht über die öffentliche Adresse.'),
        h('p', { class: 'field-note' }, `${d.linked} Personen verknüpft, ${missing.length} noch nicht${missing.length && missing.length <= 12 ? ': ' + missing.map((x) => x.name).join(', ') : ''}.`),
        h('div', { class: 'form' },
          h('button', { class: 'btn', onclick: Z.act(async () => { const b = { ...f }; if (!b.secret) delete b.secret; redraw(await Z.put('/api/super/auth', b)); Z.toast('Gespeichert'); }) }, 'Speichern'),
          h('button', { class: 'btn ghost', onclick: Z.act(async () => { const r = await Z.post('/api/super/auth/test'); Z.toast(r.message); }) }, 'Verbindung testen'))));
  });

  /* ---------- Mailkonten ---------- */
  sys('mail', 'Mailkonten', 'SMTP für den Versand der Nachweise', async function mail(inner) {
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
  });

  /* ---------- Kimai ---------- */
  /* ---------- Mindestlohn ---------- */
  sys('mindestlohn', 'Mindestlohn', 'daraus folgt die Minijob-Grenze', async function ml(inner, pre) {
    const d = pre || await Z.get('/api/super/mindestlohn');
    const rows = d.rows.map((r) => ({ ...r }));
    const box = h('div', { class: 'sect tight' });
    const draw = () => Z.mount(box, rows.map((r, i) => h('div', { class: 'row nowrap' },
      h('input', { type: 'number', min: 2015, max: 2100, class: 'narrow', value: r.year, 'aria-label': 'Jahr', oninput: (ev) => { r.year = Number(ev.target.value); } }),
      h('input', { type: 'text', inputmode: 'decimal', class: 'narrow', value: String(r.value.toFixed(2)).replace('.', ','), 'aria-label': 'Mindestlohn in Euro', oninput: (ev) => { r.value = ev.target.value; } }),
      h('span', { class: 'sub small' }, r.limit ? `→ Grenze ${Z.euro(r.limit * 100).replace(',00', '')}` : ''),
      h('button', { class: 'btn link', type: 'button', onclick: () => { rows.splice(i, 1); draw(); } }, '✕'))));
    draw();
    Z.mount(inner, h('section', { class: 'card sect' },
      h('p', { class: 'sub small' }, 'Gesetzlicher Mindestlohn je Jahr (brutto pro Stunde). Daraus berechnet die App die Minijob-Verdienstgrenze: Mindestlohn × 130 ÷ 3, auf volle Euro aufgerundet. Wenn die Bundesregierung einen neuen Mindestlohn beschließt, hier eine Zeile ergänzen.'),
      box,
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => { const y = Math.max(...rows.map((r) => r.year), new Date().getFullYear()) + 1; rows.push({ year: y, value: '' }); draw(); } }, '+ Jahr'),
        h('button', { class: 'btn', type: 'button', onclick: Z.act(async () => { ml(inner, await Z.put('/api/super/mindestlohn', { rows })); Z.toast('Gespeichert'); }) }, 'Speichern'))));
  });

  sys('kimai', 'Kimai', 'Zeiten aus Kimai übernehmen', async function kimai(inner) {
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
        h('p', { class: 'sub' }, 'Ordne jeden Kimai-Benutzer einer Person hier zu. Namensgleiche Personen werden vorgeschlagen. Ohne Zuordnung werden die Zeiten nicht übernommen.'),
        h('button', { class: 'btn ghost', onclick: Z.act(async () => { await loadUsers(usersBox); }) }, 'Kimai-Benutzer laden'), usersBox));
  });

  async function loadUsers(box) {
    const [{ users, persons }, { config: c }] = await Promise.all([Z.get('/api/super/kimai/users'), Z.get('/api/super/kimai')]);
    // Nach einer Zuordnung gleich abgleichen, damit die Zeiten sofort da sind – aber nur bei aktiver Anbindung:
    // nach dem Umstieg würde ein Abgleich hier bearbeitete Buchungen überschreiben.
    const done = async (text) => {
      try {
        if (c.enabled) { const r = await Z.post('/api/super/kimai/sync'); Z.toast(`${text}. ${r.message}`); } else Z.toast(`${text}. Zeiten kommen mit „Jetzt abgleichen“.`);
      } catch (e) { Z.toast(`${text}, aber der Abgleich ist fehlgeschlagen: ${e.message}`, true); }
      await loadUsers(box);
    };
    const map = async (u, personId) => { await Z.put('/api/super/kimai/mapping', { kimaiUserId: u.id, personId }); await done('Zuordnung gespeichert'); };
    const create = async (list) => {
      const r = await Z.post('/api/super/kimai/persons', { kimaiUserIds: list.map((u) => u.id) });
      if (!r.created.length) { Z.toast(`Nicht angelegt, Name ist schon vorhanden: ${r.skipped.join(', ')}. Bitte oben zuordnen.`, true); return; }
      await done(`Angelegt: ${r.created.join(', ')}${r.skipped.length ? ` (schon vorhanden: ${r.skipped.join(', ')})` : ''}`);
    };
    const missing = users.filter((u) => !u.personId && !u.suggestedPersonId && u.hasUnmappedTimes);
    Z.mount(box,
      missing.length ? h('div', { class: 'warnbox small' }, `Mit Zeiten in Kimai, aber hier nicht vorhanden: ${missing.map((u) => u.alias || u.username).join(', ')}. `,
        h('button', { class: 'btn small', onclick: Z.act(async () => {
          if (!Z.confirm(`Diese Personen neu anlegen und zuordnen?\n\n${missing.map((u) => u.alias || u.username).join('\n')}`)) return;
          await create(missing);
        }) }, 'Fehlende Personen aus Kimai anlegen')) : null,
      users.map((u) => {
        // Nur die gespeicherte Zuordnung vorauswählen. Ein Vorschlag steht auf dem Knopf, sonst sieht er schon erledigt aus.
        const sel = h('select', {}, h('option', { value: '' }, '– nicht zugeordnet –'),
          persons.map((p) => h('option', { value: p.id, selected: u.personId === p.id }, p.name)));
        sel.addEventListener('change', Z.act(async () => { await map(u, sel.value ? Number(sel.value) : null); }));
        const guess = !u.personId && persons.find((p) => p.id === u.suggestedPersonId);
        return h('div', { class: 'row' }, h('div', {}, h('b', {}, u.alias || u.username),
          h('span', { class: 'sub small' }, ` ${u.username}${u.enabled ? '' : ' · deaktiviert'}`),
          u.hasUnmappedTimes ? h('span', { class: 'pill warn inline' }, 'Zeiten fehlen') : null), sel,
        guess ? h('button', { class: 'btn small', onclick: Z.act(async () => { await map(u, guess.id); }) }, `Mit „${guess.name}“ verknüpfen`) : null);
      }));
  }

  /* ---------- Benachrichtigungen ---------- */
  function pushCard() {
    const box = h('section', { class: 'card sect' }, h('h3', {}, 'Benachrichtigungen'));
    const draw = async () => {
      const ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
      const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
      const intro = h('p', { class: 'sub small' }, 'Erinnert dich an neue Einteilungen, an Schichten, zu denen du noch nicht eingestempelt bist, und ans Ausstempeln. Admins erfahren, wenn jemand über die Minijob-Grenze kommt.');
      if (!ok) { Z.mount(box, h('h3', {}, 'Benachrichtigungen'), intro, h('div', { class: 'note small' }, ios && !Z.standalone() ? 'Auf dem iPhone gehen Benachrichtigungen nur in der installierten App (ab iOS 16.4): erst „App installieren“, dann hier einschalten.' : 'Dieser Browser kann keine Benachrichtigungen empfangen.')); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      const on = !!sub && Notification.permission === 'granted';
      const prefs = await Z.get('/api/me/push');
      const isAdmin = Z.me.orgs.some((x) => x.kind === 'firma' && x.role === 'admin');
      const KINDS = [['plan', 'Neue Einteilung im Dienstplan'], ['missed', 'Schicht hat begonnen, aber noch nicht eingestempelt'], ['forgot', 'Vergessen auszustempeln'], isAdmin ? ['limit', 'Jemand kommt über die Minijob-Grenze (Verwaltung)'] : null].filter(Boolean);
      const off = new Set(prefs.off);
      const choose = h('div', { class: 'sect tight' }, h('h4', {}, 'Was möchtest du bekommen?'),
        KINDS.map(([k, label]) => Z.chk(!off.has(k), label, Z.act(async (ev) => {
          if (ev.target.checked) off.delete(k); else off.add(k);
          await Z.put('/api/me/push/prefs', { off: [...off] }); Z.toast('Gespeichert');
        }))),
        h('p', { class: 'field-note' }, 'Gilt für alle deine Geräte.'));
      Z.mount(box, h('h3', {}, 'Benachrichtigungen'), intro,
        Notification.permission === 'denied' ? h('div', { class: 'warnbox small' }, 'Benachrichtigungen sind für diese Seite blockiert. Erlaube sie in den Browser- bzw. App-Einstellungen und lade die Seite neu.') : null,
        on ? h('div', { class: 'okbox small' }, 'Auf diesem Gerät eingeschaltet.') : null,
        h('div', { class: 'row' },
          on ? h('button', { class: 'btn ghost', onclick: Z.act(async () => { await Z.post('/api/me/push/test'); Z.toast('Test gesendet – kommt in ein paar Sekunden.'); }) }, 'Test senden') : null,
          on ? h('button', { class: 'btn link', onclick: Z.act(async () => { await Z.api('DELETE', '/api/me/push?endpoint=' + encodeURIComponent(sub.endpoint)); await sub.unsubscribe(); draw(); }) }, 'Ausschalten')
            : h('button', { class: 'btn', disabled: Notification.permission === 'denied', onclick: Z.act(async () => { await Z.enablePush(); Z.toast('Benachrichtigungen eingeschaltet'); draw(); }) }, 'Einschalten')),
        on ? choose : null);
    };
    draw().catch((e) => Z.mount(box, h('h3', {}, 'Benachrichtigungen'), h('div', { class: 'note small' }, e.message)));
    return box;
  }

  /* ---------- Mein Konto ---------- */
  Z.section({ key: 'konto', group: 'konto', label: 'Anmeldung, Benachrichtigungen', hint: () => Z.me.person.name, show: () => true, async render(inner) {
    const me = Z.me.person;
    const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const nw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 10, required: true });
    Z.mount(inner,
      Z.me.oidcReady ? h('section', { class: 'card sect' }, h('h3', {}, Z.me.oidcLabel),
        me.oidc ? h('div', { class: 'okbox small' }, `Dein Zugang ist mit ${Z.me.oidcLabel} verknüpft.`)
          : h('div', { class: 'sect' }, h('p', { class: 'sub small' }, `Verknüpfe deinen Zugang mit deinem ${Z.me.oidcLabel}-Konto. Danach meldest du dich nur noch darüber an.`),
            h('a', { class: 'btn', href: '/api/oidc/start?link=1', role: 'button' }, `Mit ${Z.me.oidcLabel} verknüpfen`))) : null,
      me.hasPassword ? h('form', { class: 'card sect', onsubmit: Z.act(async (ev) => {
        ev.preventDefault();
        await Z.post('/api/me/password', { current: cur.value, next: nw.value }); cur.value = ''; nw.value = ''; Z.toast('Passwort geändert');
      }) }, h('h3', {}, 'Passwort ändern'),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Aktuelles Passwort', cur), h('label', { class: 'field' }, 'Neues Passwort (mind. 10 Zeichen)', nw)),
      h('button', { class: 'btn save', type: 'submit' }, 'Ändern')) : null,
      pushCard(),
      h('section', { class: 'card sect' }, h('h3', {}, 'Auf diesem Gerät'),
        Z.standalone() ? h('p', { class: 'sub small' }, 'Die App ist installiert.') : h('p', { class: 'sub small' }, 'Lege die Zeiterfassung als App auf den Startbildschirm. Sie öffnet sich dann ohne Browserleiste.'),
        h('div', { class: 'row' }, Z.installButton(),
          h('button', { class: 'btn ghost', onclick: Z.act(async () => { await Z.post('/api/logout'); Z.forget(); Z.me = null; history.replaceState(null, '', '/'); Z.showLogin(); }) }, 'Abmelden'))));
  } });

  Z.section({ key: 'privat', group: 'konto', label: 'Private Zeiterfassung', hint: 'eigene Nachweise, z. B. für einen Nebenjob', show: () => true, async render(inner) {
    const own = Z.me.orgs.filter((x) => x.kind === 'privat');
    const name = h('input', { type: 'text', class: 'wide', maxlength: 80, placeholder: 'z. B. Name des Arbeitgebers' });
    Z.mount(inner, h('section', { class: 'card sect' },
      h('p', { class: 'sub small' }, 'Nur du siehst diese Zeiten – auch der Betreiber und die Firmen-Admins nicht. Umschalten kannst du oben rechts.'),
      own.length ? h('div', { class: 'list' }, own.map((x) => h('button', { class: 'navrow', type: 'button', onclick: () => { Z.switchOrg(x.id); Z.go('zeit'); } }, h('b', {}, x.name), h('span', { class: 'chev' }, '›')))) : null,
      h('div', { class: 'row nowrap' }, name, h('button', { class: 'btn', onclick: Z.act(async () => {
        if (!name.value.trim()) { Z.toast('Bitte einen Namen eingeben', true); return; }
        const r = await Z.post('/api/me/private-orgs', { name: name.value });
        Z.me = r.me; Z.switchOrg(r.id); Z.go('zeit');
      }) }, 'Anlegen'))));
  } });
})();

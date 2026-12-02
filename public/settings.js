'use strict';
/* Einstellungen: eine Liste, jeder Punkt öffnet eine eigene Seite mit eigenem Speichern. */
(function () {
  const { h } = Z;
  const o = () => `/api/o/${Z.orgId}`;

  /** Bereich anmelden: { key, group: 'konto'|'org'|'system', label, hint, show(org), render(inner) } */
  Z.section = (def) => Z.sections.push(def);

  Z.views.einstellungen = async function (body, sub) {
    const org = Z.org();
    const list = Z.sections.filter((s) => s.show(org));
    const cur = list.find((s) => s.key === sub);
    if (cur) {
      const inner = h('div', { class: 'sect' });
      Z.mount(body, h('a', { class: 'btn link back', href: '#einstellungen' }, '‹ Einstellungen'), h('h2', { class: 'pagetitle' }, cur.label), inner);
      await cur.render(inner);
      return;
    }
    const groups = [['konto', 'Mein Konto'], ['org', org ? org.name : ''], ['system', 'Betrieb der App (nur Betreiber)']];
    Z.mount(body, groups.map(([g, title]) => {
      const items = list.filter((s) => s.group === g);
      if (!items.length) return null;
      return h('section', { class: 'card menu' }, h('h3', {}, title),
        items.map((s) => h('a', { class: 'navrow', href: `#einstellungen/${s.key}` },
          h('span', {}, h('b', {}, s.label), s.hint ? h('span', { class: 'sub small' }, typeof s.hint === 'function' ? s.hint(org) : s.hint) : null),
          h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'))));
    }), h('p', { class: 'field-note center' }, h('a', { href: 'https://github.com/78bghct4qj-hue/Zeiterfassung/blob/main/CHANGELOG.md', target: '_blank', rel: 'noopener' }, `Zeiterfassung ${Z.me.version || ''}`), ' · Open Source (AGPL-3.0)'));
  };

  /* ---------- Hilfen für die Firmen-Einstellungen ---------- */
  const isAdmin = (org) => !!org && org.role === 'admin';
  const isFirm = (org) => isAdmin(org) && org.kind === 'firma';

  /** Lädt die Einstellungen, sammelt Änderungen und speichert nur diesen Bereich. */
  async function form(inner, build) {
    const data = await Z.get(`${o()}/admin/settings`);
    const s = data.settings; const val = {}; const extra = {};
    const put = (k) => (ev) => { val[k] = ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value; };
    const f = {
      data, s, val, extra,
      txt: (k, label, attrs) => h('label', { class: 'field' }, label, h('input', { type: 'text', value: s[k] || '', oninput: put(k), ...(attrs || {}) })),
      num: (k, label, min, max) => h('label', { class: 'field' }, label, h('input', { type: 'number', min, max, value: s[k], oninput: put(k) })),
      tim: (k, label) => h('label', { class: 'field' }, label, h('input', { type: 'time', value: s[k], oninput: put(k) })),
      area: (k, label, rows, ph) => h('label', { class: 'field' }, label, h('textarea', { rows, placeholder: ph || '', oninput: put(k) }, s[k] || '')),
      flag: (k, label) => Z.chk(s[k] === '1', label, put(k)),
    };
    const parts = build(f);
    const save = Z.act(async () => {
      const r = await Z.put(`${o()}/admin/settings`, { settings: { ...val }, ...extra });
      Z.me = r.me; Z.toast('Gespeichert');
    });
    Z.mount(inner, parts, h('button', { class: 'btn save', onclick: save }, 'Speichern'));
  }

  /* ---------- Allgemein ---------- */
  Z.section({ key: 'allgemein', group: 'org', label: 'Name, Briefkopf und Logo', hint: 'erscheint auf den PDFs', show: isAdmin, async render(inner) {
    const top = h('div', { class: 'sect' }); const logo = h('div', {});
    Z.mount(inner, top, logo);
    await form(top, (f) => {
      const firm = f.data.kind === 'firma';
      f.extra.name = f.data.name;
      return h('section', { class: 'card sect' },
        h('label', { class: 'field' }, firm ? 'Name der Firma' : 'Name', h('input', { type: 'text', value: f.data.name, oninput: (ev) => { f.extra.name = ev.target.value; } })),
        firm ? f.txt('letterhead_name', 'Name im Briefkopf') : null,
        firm ? f.area('letterhead_address', 'Anschrift im Briefkopf', 3) : null,
        f.num('time_retention_months', 'Zeiten aufbewahren (Monate, mindestens 24)', 24, 120),
        !firm ? h('p', { class: 'field-note' }, 'Private Nachweise enthalten keinen Firmennamen und keine Anschrift, nur deinen Namen und – falls hinterlegt – das Logo.') : null);
    });
    const data = await Z.get(`${o()}/admin/settings`);
    logoCard(logo, data);
  } });

  function logoCard(box, data) {
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg', hidden: true });
    const done = (d) => logoCard(box, d);
    file.addEventListener('change', async () => {
      const f = file.files[0]; file.value = '';
      if (!f) return;
      if (f.size > 1024 * 1024) { Z.toast('Das Logo darf höchstens 1 MB groß sein.', true); return; }
      try {
        const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Datei konnte nicht gelesen werden.')); r.readAsDataURL(f); });
        done(await Z.put(`${o()}/admin/logo`, { dataUrl })); await Z.refreshMe(); Z.toast('Logo gespeichert');
      } catch (e) { Z.toast(e.message, true); }
    });
    Z.mount(box, h('section', { class: 'card sect' }, h('h3', {}, 'Logo'),
      data.logo ? h('div', { class: 'logo-prev' }, h('img', { src: data.logo.dataUrl, alt: 'Aktuelles Logo' })) : h('p', { class: 'sub' }, 'Noch kein Logo hinterlegt.'),
      h('p', { class: 'field-note' }, 'PNG (gern mit transparentem Hintergrund) oder JPEG, höchstens 1 MB. Erscheint auf jedem Nachweis' + (data.kind === 'firma' ? ', auf der Anmeldeseite und als Symbol im Browser-Tab.' : '.')),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => file.click() }, data.logo ? 'Anderes Logo wählen' : 'Logo hochladen'),
        data.logo ? h('button', { class: 'btn link', type: 'button', onclick: Z.act(async () => { if (!Z.confirm('Logo entfernen?')) return; done(await Z.del(`${o()}/admin/logo`)); await Z.refreshMe(); }) }, 'Entfernen') : null,
        Z.org().member ? h('button', { class: 'btn link', type: 'button', onclick: Z.act(() => Z.download(`/api/o/${Z.orgId}/time/export/pdf?month=${Z.month}`)) }, 'Beispiel-PDF') : null,
        file)));
  }

  /* ---------- Pausen ---------- */
  Z.section({ key: 'pausen', group: 'org', label: 'Pausenregeln', hint: 'automatische Pause je nach Arbeitszeit', show: isAdmin, render: (inner) => form(inner, (f) => {
    const firm = f.data.kind === 'firma';
    const rules = f.data.breakRules.map((r) => ({ ...r }));
    f.extra.breakRules = rules;
    const box = h('div', { class: 'sect' });
    const draw = () => Z.mount(box, rules.map((r, i) => h('div', { class: 'rule' },
      firm ? h('label', { class: 'field who' }, 'Gilt für', h('select', { onchange: (ev) => { r.personId = ev.target.value ? Number(ev.target.value) : null; } },
        h('option', { value: '' }, 'Alle'), f.data.members.map((m) => h('option', { value: m.id, selected: r.personId === m.id }, m.name)))) : null,
      h('label', { class: 'field' }, 'ab mehr als (Std)', h('input', { type: 'number', min: 0, max: 24, step: 0.25, value: r.thresholdMin / 60, oninput: (ev) => { r.thresholdMin = Math.round(Number(ev.target.value) * 60); } })),
      h('label', { class: 'field' }, 'Pause (Min)', h('input', { type: 'number', min: 1, max: 240, value: r.breakMin, oninput: (ev) => { r.breakMin = Number(ev.target.value); } })),
      h('button', { class: 'btn link', type: 'button', 'aria-label': 'Regel löschen', onclick: () => { rules.splice(i, 1); draw(); } }, '✕'))),
    h('button', { class: 'btn ghost small', type: 'button', onclick: () => { rules.push({ personId: null, thresholdMin: 360, breakMin: 30 }); draw(); } }, '+ Regel'));
    draw();
    return h('section', { class: 'card sect' },
      h('p', { class: 'sub small' }, 'Beispiel: ab mehr als 6 Std 30 Min Pause, ab mehr als 9 Std 45 Min. Es gilt die höchste passende Stufe. Eine Regel für eine einzelne Person ersetzt für sie die allgemeinen Regeln. Eine Buchung mit eingetragener Pause behält ihre Pause.'),
      box);
  }) });

  /* ---------- Versand ---------- */
  Z.section({ key: 'versand', group: 'org', label: 'Versand an die Lohnbuchhaltung', hint: 'Empfänger, Mailkonto, automatischer Versand', show: isFirm, render: (inner) => form(inner, (f) => {
    const s = f.s;
    return [
      h('section', { class: 'card sect' },
        f.txt('lohn_mail', 'Empfänger (mehrere mit Komma)', { placeholder: 'lohn@kanzlei.de', inputmode: 'email' }),
        h('label', { class: 'field' }, 'Mailkonto', h('select', { onchange: (ev) => { f.val.smtp_account_id = ev.target.value; } },
          h('option', { value: '' }, '– kein Konto –'), f.data.mailAccounts.map((a) => h('option', { value: a.id, selected: String(a.id) === s.smtp_account_id }, `${a.name} (${a.from_addr})`)))),
        h('label', { class: 'field' }, 'Versandart', h('select', { onchange: (ev) => { f.val.send_mode = ev.target.value; } },
          h('option', { value: 'einzeln', selected: s.send_mode === 'einzeln' }, 'Eine Mail pro Mitarbeiter'), h('option', { value: 'sammel', selected: s.send_mode === 'sammel' }, 'Eine Sammelmail mit allen PDFs'))),
        f.flag('auto_send', 'Vormonat automatisch senden'),
        h('div', { class: 'grid2' }, f.num('send_day', 'am Tag (1–28)', 1, 28), f.num('send_hour', 'um (Stunde, 0–23)', 0, 23)),
        h('p', { class: 'field-note' }, 'Gesendet wird nur, wenn alle Buchungen des Monats beendet sind. Mailkonten richtet der Betreiber ein.')),
      h('details', { class: 'card' }, h('summary', {}, 'Betreff und Mailtext anpassen'),
        h('div', { class: 'sect' },
          f.txt('mail_subject', 'Betreff', { placeholder: f.data.defaults.subject }),
          f.area('mail_body', 'Mailtext', 6, f.data.defaults.body),
          h('p', { class: 'field-note' }, 'Platzhalter: {monat}, {firma}, {liste}. Leer lassen für den Standardtext.'))),
    ];
  }) });

  /* ---------- Bereiche und Schichten ---------- */
  const WDS = [1, 2, 3, 4, 5, 6, 0];
  Z.section({ key: 'bereiche', group: 'org', label: 'Bereiche und Schichten', hint: (org) => (org && org.areas && org.areas.length ? org.areas.map((a) => a.name).join(', ') : 'z. B. Hofladen, Markt'), show: isFirm, async render(inner) {
    const draw = (d) => {
      if (d.me) { Z.me = d.me; }
      const planner = Z.org().planner;
      const nameIn = h('input', { type: 'text', maxlength: 80, placeholder: 'z. B. Hofladen' });
      const add = Z.act(async () => { if (!nameIn.value.trim()) return; draw(await Z.post(`${o()}/admin/areas`, { name: nameIn.value })); Z.toast('Bereich angelegt'); });
      Z.mount(inner,
        h('section', { class: 'card sect' },
          h('p', { class: 'sub small' }, 'Ein Bereich ist ein Ort oder eine Tätigkeit, z. B. Hofladen, Markt oder Ernte. Beim Stempeln wählt man ihn aus, auf dem Nachweis steht er bei jeder Buchung, und die Stunden werden je Bereich zusammengezählt.'),
          h('div', { class: 'row nowrap' }, nameIn, h('button', { class: 'btn', onclick: add }, 'Bereich anlegen'))),
        d.areas.map((a) => areaCard(a, d.templates.filter((t) => t.areaId === a.id), planner, draw)));
    };
    draw(await Z.get(`${o()}/admin/areas`));
  } });

  function areaCard(a, tpls, planner, draw) {
    const rows = tpls.map((t) => ({ ...t }));
    const v = { name: a.name, need: a.need, earlyMin: a.earlyMin, leadRequired: a.leadRequired, active: a.active, costCenter: a.costCenter };
    const list = h('div', { class: 'tpl-list' });
    const drawRows = () => Z.mount(list, rows.map((r, i) => h('div', { class: 'tpl' },
      h('select', { 'aria-label': 'Wochentag', onchange: (ev) => { r.weekday = Number(ev.target.value); } }, WDS.map((d) => h('option', { value: d, selected: r.weekday === d }, Z.WD[d]))),
      h('input', { type: 'time', value: r.start, 'aria-label': 'Beginn', oninput: (ev) => { r.start = ev.target.value; } }),
      h('input', { type: 'time', value: r.end, 'aria-label': 'Ende', oninput: (ev) => { r.end = ev.target.value; } }),
      h('input', { type: 'number', min: 1, max: 50, class: 'tiny', value: r.need, 'aria-label': 'Personen', oninput: (ev) => { r.need = Number(ev.target.value); } }),
      h('button', { class: 'btn link', type: 'button', 'aria-label': 'Schicht entfernen', onclick: () => { rows.splice(i, 1); drawRows(); } }, '✕'))),
    rows.length ? null : h('p', { class: 'sub small' }, 'Noch keine wiederkehrenden Schichten.'));
    drawRows();
    return h('section', { class: 'card sect area-card' + (a.active ? '' : ' off') },
      h('div', { class: 'grid2' },
        h('label', { class: 'field' }, 'Name', h('input', { type: 'text', value: a.name, maxlength: 80, oninput: (ev) => { v.name = ev.target.value; } })),
        h('label', { class: 'field' }, 'Personen pro Schicht', h('input', { type: 'number', min: 1, max: 50, value: a.need, oninput: (ev) => { v.need = Number(ev.target.value); } }))),
      Z.chk(a.active, 'Aktiv (beim Stempeln und im Plan wählbar)', (ev) => { v.active = ev.target.checked; }),
      h('label', { class: 'field' }, 'Kostenstelle für DATEV (optional)', h('input', { type: 'text', maxlength: 20, class: 'narrow', value: a.costCenter || '', oninput: (ev) => { v.costCenter = ev.target.value; } })),
      planner ? [
        h('h4', {}, 'Wiederkehrende Schichten'),
        h('p', { class: 'field-note' }, 'Daraus entstehen die Schichten im Dienstplan, so viele Wochen im Voraus wie unter „Dienstplan“ eingestellt. Wochentag, Beginn, Ende, Personen.'),
        list,
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => { rows.push({ weekday: 6, start: '08:00', end: '12:00', need: v.need }); drawRows(); } }, '+ Schicht'),
        h('details', {}, h('summary', { class: 'small' }, 'Weitere Einstellungen'),
          h('div', { class: 'sect tight' },
            Z.chk(a.leadRequired, 'In jeder Schicht mindestens eine Person mit Leitungs-Merkmal (z. B. Hänger-Fahrer) einteilen', (ev) => { v.leadRequired = ev.target.checked; }),
            h('label', { class: 'field' }, 'Wer am Betrieb startet, beginnt so viele Minuten früher', h('input', { type: 'number', min: 0, max: 240, step: 5, class: 'narrow', value: a.earlyMin, oninput: (ev) => { v.earlyMin = Number(ev.target.value); } })))),
      ] : h('p', { class: 'field-note' }, 'Wiederkehrende Schichten gibt es, sobald unter „Dienstplan“ der Plan eingeschaltet ist.'),
      nfcBox(a),
      h('div', { class: 'row spread' },
        h('button', { class: 'btn link danger-text', type: 'button', onclick: Z.act(async () => {
          if (!Z.confirm(`Bereich „${a.name}“ löschen? Seine Schichten und Zusagen entfallen.`)) return;
          draw(await Z.del(`${o()}/admin/areas/${a.id}`)); Z.toast('Gelöscht');
        }) }, 'Löschen'),
        h('button', { class: 'btn', type: 'button', onclick: Z.act(async () => {
          const body = { ...v };
          if (planner) body.templates = rows;
          draw(await Z.patch(`${o()}/admin/areas/${a.id}`, body)); Z.toast('Gespeichert');
        }) }, 'Speichern')));
  }

  /** NFC-Tag: enthält nur einen Link auf die App mit dem Bereich. Antippen = ein- bzw. ausstempeln. */
  function nfcBox(a) {
    const url = `${location.origin}/?stempel=${a.id}`;
    const canWrite = 'NDEFReader' in window;
    return h('details', {}, h('summary', { class: 'small' }, 'NFC-Tag zum Stempeln'),
      h('div', { class: 'sect tight' },
        h('p', { class: 'field-note' }, `Klebe einen NFC-Tag an den Eingang von „${a.name}“. Wer ihn mit dem Handy antippt, wird hier ein- oder ausgestempelt – oder wechselt aus einem anderen Bereich hierher. Angemeldet sein muss man trotzdem; ohne Netz wird der Stempel gespeichert und nachgereicht.`),
        h('code', { class: 'small mono wrap' }, url),
        h('div', { class: 'row' },
          h('button', { class: 'btn ghost small', type: 'button', onclick: Z.act(async () => { try { await navigator.clipboard.writeText(url); Z.toast('Link kopiert'); } catch (e) { window.prompt('Link:', url); } }) }, 'Link kopieren'),
          canWrite ? h('button', { class: 'btn ghost small', type: 'button', onclick: Z.act(async () => {
            Z.toast('Jetzt den leeren NFC-Tag an die Rückseite des Handys halten …');
            await new window.NDEFReader().write({ records: [{ recordType: 'url', data: url }] });
            Z.toast('NFC-Tag beschrieben');
          }) }, 'Auf NFC-Tag schreiben') : null),
        h('p', { class: 'field-note' }, canWrite ? 'Beschreiben geht direkt hier (Chrome auf Android). Leere Tags vom Typ NTAG213/215 reichen.'
          : 'Zum Beschreiben z. B. die kostenlose App „NFC Tools“ nutzen: Datensatz „URL“ mit diesem Link. Leere Tags vom Typ NTAG213/215 reichen. iPhones lesen solche Tags ohne Zusatz-App.')));
  }

  /* ---------- Dienstplan ---------- */
  Z.section({ key: 'plan', group: 'org', label: 'Dienstplan', hint: (org) => (org && org.planner ? 'eingeschaltet' : 'ausgeschaltet'), show: isFirm, render: (inner) => form(inner, (f) => [
    h('section', { class: 'card sect' },
      f.flag('planner_enabled', 'Dienstplan einschalten'),
      h('p', { class: 'field-note' }, 'Dann sehen alle Mitarbeiter den Reiter „Plan“ und tippen dort an, wann sie können. Die Schichten kommen aus Einstellungen → Bereiche und Schichten.')),
    h('section', { class: 'card sect' },
      h('div', { class: 'grid2' }, f.num('weeks_ahead', 'Wochen im Voraus planen', 1, 12), f.num('retentionDays', 'Planungsdaten behalten (Tage)', 14, 730)),
      f.txt('lead_label', 'Name des Leitungs-Merkmals', { maxlength: 40, placeholder: 'z. B. Hänger-Fahrer, Schichtleitung' }),
      f.flag('fromHof', 'Leitung bevorzugt aus denen, die am Betrieb starten')),
  ]) });

  /* ---------- Export ---------- */
  Z.section({ key: 'export', group: 'org', label: 'Export für die Lohnbuchhaltung', hint: 'CSV und DATEV LODAS', show: isFirm, render: (inner) => form(inner, (f) => [
    h('section', { class: 'card sect' },
      h('p', { class: 'sub small' }, 'Unter „Monat“ gibt es neben den PDFs zwei CSV-Dateien (Buchungen und Summen je Person, für Excel) und – wenn hier eingerichtet – eine Importdatei für DATEV LODAS mit den Stunden je Person.'),
      h('h4', {}, 'DATEV LODAS'),
      h('div', { class: 'grid2' }, f.txt('datev_berater', 'Beraternummer', { inputmode: 'numeric', maxlength: 7 }), f.txt('datev_mandant', 'Mandantennummer', { inputmode: 'numeric', maxlength: 5 })),
      f.txt('datev_lohnart', 'Lohnart für Arbeitsstunden', { inputmode: 'numeric', maxlength: 4, placeholder: 'z. B. 100' }),
      h('p', { class: 'field-note' }, 'Die Nummern und die Lohnart bekommst du von deiner Lohnbuchhaltung. Die Personalnummern trägst du im Team bei jeder Person ein, Kostenstellen optional je Bereich. Bitte die erste Datei von der Lohnbuchhaltung testweise einlesen lassen.')),
  ]) });

  /* ---------- Lohn ---------- */
  Z.section({ key: 'lohn', group: 'org', label: 'Lohn und Minijob-Grenze', hint: 'Verdienst anzeigen, Warnungen', show: isFirm, render: (inner) => form(inner, (f) => [
    h('section', { class: 'card sect' },
      h('p', { class: 'sub small' }, 'Den Stundenlohn trägst du im Team bei jeder Person ein. Die App rechnet daraus den Verdienst (Arbeitszeit × Stundenlohn) und warnt, wenn ein Minijobber an die Verdienstgrenze kommt – im Monat, im Jahresdurchschnitt und schon beim Einteilen.'),
      f.flag('show_earn_self', 'Mitarbeiter sehen ihren eigenen Verdienst und Stand zur Grenze'),
      h('p', { class: 'field-note' }, 'Die Grenze folgt dem Mindestlohn (Mindestlohn × 130 ÷ 3, aufgerundet). Zuschläge, Einmalzahlungen und Minijobs bei anderen Arbeitgebern kennt die App nicht – die verbindliche Prüfung bleibt bei der Lohnbuchhaltung.')),
  ]) });

  /* ---------- Protokoll ---------- */
  const ACTION = { start_offline: 'Offline eingestempelt', stop_offline: 'Offline ausgestempelt', area: 'Bereich geändert', area_remove: 'Bereich gelöscht', wage: 'Stundenlohn', mindestlohn: 'Mindestlohn', edit: 'Buchung geändert', delete: 'Buchung gelöscht', add: 'Buchung angelegt', edit_after_send: 'Nach Versand geändert', delete_after_send: 'Nach Versand gelöscht', send: 'Versand', settings: 'Einstellungen', breakrules: 'Pausenregeln', link_issue: 'Link erstellt (alt)', link_revoke: 'Link gesperrt (alt)', members_add: 'Mitarbeiter hinzugefügt', member_remove: 'Mitarbeiter entfernt', member_role: 'Rolle geändert', oidc_link: 'Pocket ID verknüpft', oidc_unlink: 'Pocket ID gelöst' };
  const fmt = (x) => (x ? (x.date ? `${x.date} ${x.start}–${x.end || ''} P${x.pauseMin}${x.areaId ? ' ' + (Z.areaName(x.areaId) || 'B' + x.areaId) : ''}` : x.wages ? x.wages.map((w) => `${Z.euro(w.cents)} ab ${w.fromMonth}`).join(', ') || 'kein Lohn' : JSON.stringify(x)) : '');
  Z.section({ key: 'protokoll', group: 'org', label: 'Änderungsprotokoll', hint: 'wer hat wann was geändert', show: isAdmin, async render(inner) {
    const rows = await Z.get(`${o()}/admin/audit?limit=200`);
    Z.mount(inner, h('section', { class: 'card sect' },
      h('p', { class: 'sub small' }, 'Dieses Protokoll kann nicht verändert oder gelöscht werden.'),
      h('div', { class: 'scroll' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Zeit', 'Aktion', 'Von', 'Betrifft', 'Details'].map((x) => h('th', {}, x)))),
        h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, Z.stamp(r.ts)), h('td', {}, ACTION[r.action] || r.action), h('td', {}, r.actor || ''), h('td', {}, r.subject),
          h('td', { class: 'small mono' }, r.old && r.next ? `${fmt(r.old)} → ${fmt(r.next)}` : fmt(r.old) || fmt(r.next)))))))));
  } });
})();

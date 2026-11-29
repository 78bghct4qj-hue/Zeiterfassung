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
    }));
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

  /* ---------- Markt ---------- */
  Z.section({ key: 'markt', group: 'org', label: 'Markt-Planer', hint: (org) => (org && org.planner ? 'eingeschaltet' : 'ausgeschaltet'), show: isFirm, render: (inner) => form(inner, (f) => {
    const days = new Set(String(f.s.market_days || '').split(',').filter(Boolean).map(Number));
    const dayBox = h('div', { class: 'days' }, [1, 2, 3, 4, 5, 6, 0].map((d) => Z.chk(days.has(d), Z.WD[d], (ev) => {
      if (ev.target.checked) days.add(d); else days.delete(d);
      f.val.market_days = [...days].join(',');
    })));
    return [
      h('section', { class: 'card sect' },
        f.flag('planner_enabled', 'Markt-Planer einschalten'),
        h('p', { class: 'field-note' }, 'Dann sehen alle Mitarbeiter den Reiter „Markt“ und tragen dort ein, wann sie können.')),
      h('section', { class: 'card sect' }, h('h3', {}, 'Termine'),
        h('div', { class: 'field' }, 'Markttage', dayBox),
        h('div', { class: 'grid2' }, f.num('weeks_ahead', 'Wochen im Voraus planen', 1, 12), f.num('need', 'Personen pro Markttag', 1, 20))),
      h('section', { class: 'card sect' }, h('h3', {}, 'Arbeitszeit für „Als Arbeitszeit buchen“'),
        h('div', { class: 'grid2' }, f.tim('plan_start_hof', 'Beginn bei Start am Hof'), f.tim('plan_start_direkt', 'Beginn direkt am Markt'), f.tim('plan_end', 'Ende'))),
      h('section', { class: 'card sect' }, h('h3', {}, 'Einteilung'),
        f.flag('hangerRequired', 'An jedem Markttag mindestens einen Hänger-Fahrer einteilen'),
        f.flag('fromHof', 'Hänger-Fahrer bevorzugt aus denen mit Start am Hof'),
        f.num('retentionDays', 'Planungsdaten behalten (Tage)', 14, 730)),
    ];
  }) });

  /* ---------- Protokoll ---------- */
  const ACTION = { edit: 'Buchung geändert', delete: 'Buchung gelöscht', add: 'Buchung angelegt', edit_after_send: 'Nach Versand geändert', delete_after_send: 'Nach Versand gelöscht', send: 'Versand', settings: 'Einstellungen', breakrules: 'Pausenregeln', link_issue: 'Link erstellt (alt)', link_revoke: 'Link gesperrt (alt)', members_add: 'Mitarbeiter hinzugefügt', member_remove: 'Mitarbeiter entfernt', member_role: 'Rolle geändert', oidc_link: 'Pocket ID verknüpft', oidc_unlink: 'Pocket ID gelöst' };
  const fmt = (x) => (x ? (x.date ? `${x.date} ${x.start}–${x.end || ''} P${x.pauseMin}` : JSON.stringify(x)) : '');
  Z.section({ key: 'protokoll', group: 'org', label: 'Änderungsprotokoll', hint: 'wer hat wann was geändert', show: isAdmin, async render(inner) {
    const rows = await Z.get(`${o()}/admin/audit?limit=200`);
    Z.mount(inner, h('section', { class: 'card sect' },
      h('p', { class: 'sub small' }, 'Dieses Protokoll kann nicht verändert oder gelöscht werden.'),
      h('div', { class: 'scroll' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Zeit', 'Aktion', 'Von', 'Betrifft', 'Details'].map((x) => h('th', {}, x)))),
        h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, Z.stamp(r.ts)), h('td', {}, ACTION[r.action] || r.action), h('td', {}, r.actor || ''), h('td', {}, r.subject),
          h('td', { class: 'small mono' }, r.old && r.next ? `${fmt(r.old)} → ${fmt(r.next)}` : fmt(r.old) || fmt(r.next)))))))));
  } });
})();

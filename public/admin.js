'use strict';
/* Planer (Wochenmarkt) und Verwaltung einer Firma bzw. eines privaten Bereichs */
(function () {
  const { h } = Z;
  const o = () => `/api/o/${Z.orgId}`;
  const cb = (checked, label, onchange) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked, onchange }), label);
  const shortWd = (d) => Z.dayShort(d);

  /* ================= Planer ================= */
  Z.views.planer = async function (body) {
    if (Z.org().role === 'admin') return planAdmin(body);
    return planHelper(body);
  };

  async function planHelper(body) {
    const st = await Z.get(`${o()}/planner/me`);
    const redraw = () => planHelper(body);
    Z.mount(body, h('div', { class: 'card sect' },
      h('h2', {}, 'Wochenmarkt'),
      h('p', { class: 'sub' }, 'Sag bitte für jeden Termin, ob du kannst. Eingeteilt wirst du von der Betriebsleitung.'),
      st.days.length ? st.days.map((d) => {
        const v = st.avail[d]; const mine = st.assigned.includes(d);
        const set = (val) => Z.act(async () => { await Z.put(`${o()}/planner/me/availability`, { date: d, ok: val }); redraw(); });
        return h('div', { class: 'ask' + (mine ? ' mine' : '') },
          h('div', {}, h('b', {}, shortWd(d)), mine ? h('span', { class: 'pill ok inline' }, 'eingeteilt') : null),
          h('div', { class: 'opts' },
            h('button', { class: 'opt yes', 'aria-pressed': v === true ? 'true' : 'false', onclick: set(v === true ? null : true) }, 'Kann'),
            h('button', { class: 'opt no', 'aria-pressed': v === false ? 'true' : 'false', onclick: set(v === false ? null : false) }, 'Kann nicht')));
      }) : h('p', { class: 'sub' }, 'Es sind keine Termine geplant.')));
  }

  let matrixOpen = false;
  async function planAdmin(body, pre) {
    const st = pre || await Z.get(`${o()}/planner/state`);
    const redraw = (next) => planAdmin(body, next);
    const byId = new Map(st.people.map((p) => [p.id, p]));
    const active = st.people.filter((p) => p.active);

    const dayCard = (d) => {
      const ids = st.plan[d] || []; const need = st.need[d] || st.settings.need;
      const avail = st.avail[d] || {};
      const yes = active.filter((p) => avail[p.id] === true).length;
      const hangerOk = !st.settings.hangerRequired || ids.some((i) => byId.get(i) && byId.get(i).hanger);
      const save = async (list) => redraw(await Z.put(`${o()}/planner/plan`, { date: d, personIds: list }));
      const addSel = h('select', { 'aria-label': 'Person hinzufügen' }, h('option', { value: '' }, '+ Person'),
        active.filter((p) => !ids.includes(p.id)).sort((a, b) => (avail[b.id] === true) - (avail[a.id] === true))
          .map((p) => h('option', { value: p.id }, `${p.name}${avail[p.id] === true ? ' ✓' : avail[p.id] === false ? ' ✗' : ''}`)));
      addSel.addEventListener('change', Z.act(async () => { if (addSel.value) await save([...ids, Number(addSel.value)]); }));
      const needIn = h('input', { type: 'number', min: 1, max: 20, value: need, class: 'narrow', 'aria-label': 'Benötigte Personen' });
      needIn.addEventListener('change', Z.act(async () => { redraw(await Z.put(`${o()}/planner/need`, { date: d, n: Number(needIn.value) })); }));
      return h('div', { class: 'card sect' },
        h('div', { class: 'row' }, h('h3', {}, shortWd(d)), h('span', { class: 'sub' }, `${ids.length}/${need} eingeteilt · ${yes} Zusagen`)),
        !hangerOk ? h('div', { class: 'warnbox' }, 'Es ist noch niemand für den Hänger eingeteilt.') : null,
        h('div', { class: 'chips' }, ids.map((i) => { const p = byId.get(i); return h('button', { class: 'chip', title: 'Entfernen', onclick: Z.act(() => save(ids.filter((x) => x !== i))) }, p ? p.name : '?', p && p.hanger ? h('small', {}, 'Hänger') : null, ' ×'); })),
        h('div', { class: 'form' }, addSel, h('label', {}, 'Benötigt', needIn),
          Z.me.today >= d ? h('button', { class: 'btn ghost small', onclick: Z.act(async () => { const r = await Z.post(`${o()}/admin/day-from-plan`, { date: d }); Z.toast(`${r.created} Buchungen angelegt${r.skipped ? ', ' + r.skipped + ' übersprungen (hatten schon eine)' : ''}`); }) }, 'Als Arbeitszeit buchen') : null));
    };

    const matrix = h('div', { class: 'scroll' }, h('table', { class: 'matrix' },
      h('thead', {}, h('tr', {}, h('th', { class: 'name' }, ''), st.days.map((d) => h('th', {}, shortWd(d))))),
      h('tbody', {}, active.map((p) => h('tr', {}, h('th', { class: 'name' }, p.name),
        st.days.map((d) => {
          const v = (st.avail[d] || {})[p.id];
          const next = v === undefined ? true : v === true ? false : null;
          return h('td', {}, h('button', { class: v === true ? 'y' : v === false ? 'n' : 'o', 'aria-label': `${p.name} ${d}`, onclick: Z.act(async () => redraw(await Z.put(`${o()}/planner/availability`, { personId: p.id, date: d, ok: next }))) }, v === true ? '✓' : v === false ? '✗' : '·'));
        }))))));

    const waText = () => {
      const lines = ['*Einteilung Wochenmarkt*', ''];
      st.days.forEach((d) => { const ids = st.plan[d] || []; if (ids.length) lines.push(`${shortWd(d)}: ${ids.map((i) => (byId.get(i) || {}).name).filter(Boolean).join(', ')}`); });
      return lines.join('\n');
    };
    Z.mount(body,
      h('div', { class: 'card sect' },
        h('h2', {}, 'Wochenmarkt-Planung'),
        h('div', { class: 'form' },
          h('button', { class: 'btn', onclick: Z.act(async () => { if (Object.keys(st.plan).length && !Z.confirm('Der bestehende Plan wird neu berechnet. Fortfahren?')) return; redraw(await Z.post(`${o()}/planner/generate`)); }) }, 'Plan automatisch erstellen'),
          h('button', { class: 'btn ghost', onclick: Z.act(async () => { if (!Z.confirm('Alle künftigen Einteilungen löschen?')) return; redraw(await Z.del(`${o()}/planner/plan`)); }) }, 'Plan löschen'),
          h('button', { class: 'btn ghost', onclick: Z.act(async () => { try { await navigator.clipboard.writeText(waText()); Z.toast('Text kopiert'); } catch (e) { window.prompt('Text zum Kopieren:', waText()); } }) }, 'WhatsApp-Text kopieren'))),
      st.days.length ? st.days.map(dayCard) : h('p', { class: 'sub' }, 'Keine Markttage im Zeitraum. Prüfe die Einstellungen unter Verwaltung.'),
      h('details', { class: 'card', open: matrixOpen, ontoggle: (ev) => { matrixOpen = ev.target.open; } }, h('summary', {}, 'Zusagen im Überblick (antippen zum Ändern)'), matrix));
  }

  /* ================= Verwaltung ================= */
  let sub = 'uebersicht';
  Z.views.verwaltung = async function (body) {
    const org = Z.org();
    const tabs = org.kind === 'firma'
      ? [['uebersicht', 'Monat & Versand'], ['team', 'Team'], ['einstellungen', 'Einstellungen'], ['protokoll', 'Protokoll']]
      : [['einstellungen', 'Einstellungen'], ['protokoll', 'Protokoll']];
    if (!tabs.some((t) => t[0] === sub)) sub = tabs[0][0];
    const inner = h('div', { class: 'sect' });
    Z.mount(body,
      h('nav', {}, tabs.map(([k, l]) => h('button', { 'aria-selected': k === sub ? 'true' : 'false', onclick: () => { sub = k; Z.views.verwaltung(body); } }, l))),
      inner);
    const fn = { uebersicht: overview, team, einstellungen: settings, protokoll: audit }[sub];
    try { await fn(inner); } catch (e) { Z.mount(inner, h('div', { class: 'badbox' }, e.message)); }
  };

  /* ---------- Monat & Versand ---------- */
  async function overview(inner) {
    const ov = await Z.get(`${o()}/admin/overview?month=${Z.month}`);
    const redraw = () => overview(inner);
    const nav = h('div', { class: 'monthnav' },
      h('button', { class: 'btn ghost small', onclick: () => { Z.month = Z.addMonth(Z.month, -1); redraw(); } }, '‹'),
      h('b', {}, Z.monthName(ov.month)),
      h('button', { class: 'btn ghost small', onclick: () => { Z.month = Z.addMonth(Z.month, 1); redraw(); } }, '›'));
    const openPerson = (p) => {
      Z.timesFor(inner, p.id, p.name, { go: redraw, reload: () => openPerson(p) }).catch((e) => Z.toast(e.message, true));
    };
    const rows = ov.people.map((p) => h('tr', {},
      h('td', {}, h('button', { class: 'btn link', onclick: () => openPerson(p) }, p.name)),
      h('td', { class: 'r' }, Z.hm(p.totals.netMin)), h('td', { class: 'r' }, Z.dec(p.totals.netMin)), h('td', { class: 'r' }, p.totals.days),
      h('td', {}, p.totals.open ? h('span', { class: 'src warn' }, 'offen') : p.sentAt ? h('span', { class: 'src' }, 'gesendet') : ''),
      h('td', {}, h('button', { class: 'btn ghost small', onclick: Z.act(() => Z.download(`${o()}/time/export/pdf?month=${ov.month}&person=${p.id}`)) }, 'PDF'))));
    const sendNow = (only) => Z.act(async () => {
      const who = only ? 'für diese Person' : 'für alle';
      if (!Z.confirm(`Die Arbeitszeitnachweise für ${Z.monthName(ov.month)} jetzt ${who} an ${ov.recipients.join(', ')} senden?\n\nDanach ist der Monat für die Mitarbeiter gesperrt.`)) return;
      const r = await Z.post(`${o()}/admin/send`, { month: ov.month, onlyPersonId: only || undefined });
      if (r.ok) Z.toast(`Gesendet: ${r.sent.length} Nachweis(e)`); else Z.toast(r.problems && r.problems.length ? r.problems.join(' ') : (r.error || 'Senden fehlgeschlagen'), true);
      redraw();
    });
    Z.mount(inner,
      h('div', { class: 'card sect' },
        h('div', { class: 'row' }, h('h2', {}, 'Monat'), nav),
        ov.problems.length ? h('div', { class: 'warnbox' }, ov.problems.map((p) => h('div', {}, p))) : h('div', { class: 'okbox' }, `Bereit zum Versand an ${ov.recipients.join(', ')}.`),
        ov.open.length ? h('div', { class: 'badbox' }, 'Offene Buchungen: ', ov.open.map((e) => `${e.name} (${Z.dayShort(e.date)} ab ${e.start})`).join(', ')) : null,
        h('div', { class: 'scroll' }, h('table', { class: 't' },
          h('thead', {}, h('tr', {}, ['Person', 'Std:Min', 'Dezimal', 'Tage', '', ''].map((x, i) => h('th', { class: i > 0 && i < 4 ? 'r' : '' }, x)))),
          h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: 6, class: 'sub' }, 'Keine Buchungen in diesem Monat.'))),
          rows.length ? h('tfoot', {}, h('tr', {}, h('td', {}, h('b', {}, 'Summe')), h('td', { class: 'r' }, h('b', {}, Z.hm(ov.totalMin))), h('td', { class: 'r' }, h('b', {}, Z.dec(ov.totalMin))), h('td', {}), h('td', {}), h('td', {}))) : null)),
        h('div', { class: 'form' },
          h('button', { class: 'btn', disabled: !!ov.problems.length, onclick: sendNow(null) }, 'Jetzt an Lohnbuchhaltung senden'),
          h('button', { class: 'btn ghost', onclick: Z.act(() => Z.download(`${o()}/admin/export/zip?month=${ov.month}`)) }, 'ZIP mit allen PDFs'),
          h('button', { class: 'btn ghost', onclick: Z.act(async () => { const r = await Z.post(`${o()}/admin/recompute-breaks`, { month: ov.month }); Z.toast(`${r.changed} automatische Pausen neu berechnet`); redraw(); }) }, 'Pausen neu berechnen')),
        h('p', { class: 'field-note' }, 'Der automatische Versand verschickt den Vormonat zum eingestellten Tag. Hier kannst du ihn jederzeit selbst auslösen.')),
      ov.sends.length ? h('div', { class: 'card sect' }, h('h3', {}, 'Versandprotokoll'),
        h('div', { class: 'scroll' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Zeit', 'Monat', 'Art', 'Person', 'Status', 'Hinweis'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ov.sends.map((s) => h('tr', {}, h('td', {}, Z.stamp(s.ts)), h('td', {}, s.month), h('td', {}, s.origin), h('td', {}, s.person || 'alle'), h('td', {}, s.status), h('td', { class: 'small' }, s.detail || '')))))))
        : null);
  }

  /* ---------- Team ---------- */
  async function team(inner, pre) {
    const people = pre || (await Z.get(`${o()}/admin/members`)).people;
    const plannerOn = Z.org().planner;
    const redraw = (r) => team(inner, r && r.people);
    const names = h('textarea', { class: 'wide', placeholder: 'Ein Name pro Zeile', rows: 3 });
    const linkUrl = (t) => `${location.origin}/h/${t}`;
    const rows = people.map((p) => {
      const box = h('div', { class: 'linkbox', hidden: true });
      const issue = Z.act(async () => {
        if (p.hasLink && !Z.confirm(`Für ${p.name} gibt es schon einen Link. Ein neuer Link macht den alten ungültig. Fortfahren?`)) return;
        const r = await Z.post(`${o()}/admin/members/${p.id}/link`);
        const url = linkUrl(r.token);
        Z.clear(box); box.hidden = false;
        const inp = h('input', { type: 'text', readonly: true, value: url, class: 'wide' });
        box.append(h('p', { class: 'small' }, 'Dieser Link wird nur jetzt angezeigt. Bitte direkt weitergeben:'), inp,
          h('button', { class: 'btn small', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(url); Z.toast('Link kopiert'); } catch (e) { inp.select(); } } }, 'Kopieren'));
        inp.select();
      });
      return h('div', { class: 'person' },
        h('div', { class: 'row' },
          h('b', {}, p.name), h('span', { class: 'sub small' }, [p.role === 'admin' ? 'Verwaltung' : '', p.hasLogin ? 'Login' : '', p.hasLink ? (p.lastSeen ? 'Link, zuletzt ' + Z.stamp(p.lastSeen) : 'Link noch nie benutzt') : 'kein Link'].filter(Boolean).join(' · '))),
        h('div', { class: 'form' },
          cb(p.active, 'aktiv', Z.act(async (ev) => { redraw(await Z.patch(`${o()}/admin/members/${p.id}`, { active: ev.target.checked })); })),
          Z.me.person.isSuper ? h('button', { class: 'btn ghost small', onclick: Z.act(async () => {
            const to = p.role === 'admin' ? 'mitarbeiter' : 'admin';
            if (!Z.confirm(to === 'admin' ? `${p.name} zum Admin dieser Firma machen?` : `${p.name} die Admin-Rechte entziehen?`)) return;
            redraw(await Z.patch(`${o()}/admin/members/${p.id}`, { role: to }));
            Z.toast(to === 'admin' ? 'Ist jetzt Admin' : 'Admin-Rechte entzogen');
          }) }, p.role === 'admin' ? 'Admin entziehen' : 'Zum Admin machen') : null,
          plannerOn ? cb(p.hanger, 'kann Hänger', Z.act(async (ev) => { await Z.patch(`${o()}/admin/members/${p.id}`, { hanger: ev.target.checked }); })) : null,
          plannerOn ? h('select', { 'aria-label': 'Anreise', onchange: Z.act(async (ev) => { await Z.patch(`${o()}/admin/members/${p.id}`, { anreise: ev.target.value }); }) },
            h('option', { value: 'hof', selected: p.anreise === 'hof' }, 'Start am Hof'), h('option', { value: 'direkt', selected: p.anreise !== 'hof' }, 'Direkt am Markt')) : null,
          h('button', { class: 'btn ghost small', onclick: issue }, p.hasLink ? 'Neuer Link' : 'Link erstellen'),
          p.hasLink ? h('button', { class: 'btn link', onclick: Z.act(async () => { if (!Z.confirm(`Link von ${p.name} sperren?`)) return; redraw(await Z.del(`${o()}/admin/members/${p.id}/link`)); }) }, 'Link sperren') : null,
          h('button', { class: 'btn link', onclick: Z.act(async () => { const n = window.prompt('Neuer Name:', p.name); if (!n || n === p.name) return; redraw(await Z.patch(`${o()}/admin/members/${p.id}`, { name: n })); }) }, 'Umbenennen'),
          h('button', { class: 'btn link', onclick: Z.act(async () => { if (!Z.confirm(`${p.name} entfernen?`)) return; redraw(await Z.del(`${o()}/admin/members/${p.id}`)); }) }, 'Entfernen')),
        box);
    });
    const mine = people.some((p) => p.id === Z.me.person.id);
    Z.mount(inner,
      h('div', { class: 'card sect' }, h('h2', {}, 'Team'),
        h('p', { class: 'sub' }, 'Mitarbeiter melden sich über Pocket ID an oder bekommen einen persönlichen Link. Damit können sie stempeln und ihre eigenen Zeiten sehen. Admins verwalten zusätzlich die Firma.'),
        rows.length ? rows : h('p', { class: 'sub' }, 'Noch keine Mitarbeiter.'),
        h('div', { class: 'form' },
          h('button', { class: 'btn ghost', onclick: Z.act(async () => {
            const r = await Z.post(`${o()}/admin/links/missing`);
            if (!r.created.length) { Z.toast('Alle haben schon einen Link'); return; }
            const text = r.created.map((c) => `${c.name}: ${linkUrl(c.token)}`).join('\n');
            try { await navigator.clipboard.writeText(text); Z.toast(`${r.created.length} Links erstellt und kopiert`); } catch (e) { window.prompt('Links (jetzt kopieren, werden nicht erneut angezeigt):', text); }
            redraw(r);
          }) }, 'Links für alle ohne Link erstellen'),
          !mine ? h('button', { class: 'btn ghost', onclick: Z.act(async () => { await Z.post(`${o()}/admin/members`, { self: true }); await Z.refreshMe(); redraw(); }) }, 'Mich selbst als Mitarbeiter eintragen') : null)),
      Z.me.person.isSuper ? h('div', { class: 'card sect' }, h('h3', {}, 'Bestehende Person hinzufügen'),
        h('p', { class: 'sub' }, 'Nur für den Betreiber: z. B. ein Pocket-ID-Konto, das schon angelegt ist. Admin-Rechte vergibst du danach in der Liste oben.'),
        await (async () => {
          const all = await Z.get('/api/super/persons');
          const free = all.filter((x) => x.active && !people.some((m) => m.id === x.id));
          const sel = h('select', {}, h('option', { value: '' }, 'Person wählen …'), free.map((x) => h('option', { value: x.id }, x.name + (x.isSuper ? ' (Betreiber)' : ''))));
          return h('div', { class: 'form' }, sel, h('button', { class: 'btn', onclick: Z.act(async () => { if (!sel.value) { Z.toast('Bitte eine Person wählen', true); return; } redraw(await Z.post(`${o()}/admin/members`, { personId: Number(sel.value) })); }) }, 'Hinzufügen'));
        })()) : null,
      h('div', { class: 'card sect' }, h('h3', {}, 'Mitarbeiter hinzufügen'), names,
        h('button', { class: 'btn', onclick: Z.act(async () => {
          const list = names.value.split('\n').map((x) => x.trim()).filter(Boolean);
          if (!list.length) { Z.toast('Bitte Namen eingeben', true); return; }
          names.value = ''; redraw(await Z.post(`${o()}/admin/members`, { names: list }));
        }) }, 'Hinzufügen')));
  }

  /* ---------- Einstellungen ---------- */
  async function settings(inner) {
    const data = await Z.get(`${o()}/admin/settings`);
    const s = data.settings; const firm = data.kind === 'firma';
    const val = {}; const put = (k) => (ev) => { val[k] = ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value; };
    const txt = (k, label, attrs) => h('label', {}, label, h('input', { type: 'text', value: s[k] || '', oninput: put(k), ...(attrs || {}) }));
    const num = (k, label, min, max) => h('label', {}, label, h('input', { type: 'number', min, max, value: s[k], oninput: put(k) }));
    const tim = (k, label) => h('label', {}, label, h('input', { type: 'time', value: s[k], oninput: put(k) }));
    const flag = (k, label) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: s[k] === '1', onchange: put(k) }), label);
    let nameVal = data.name;
    let rules = data.breakRules.map((r) => ({ ...r }));
    const rulesBox = h('div', { class: 'sect' });
    const drawRules = () => {
      Z.mount(rulesBox, rules.map((r, i) => h('div', { class: 'rule' },
        firm ? h('label', { class: 'who' }, 'Gilt für', h('select', { onchange: (ev) => { r.personId = ev.target.value ? Number(ev.target.value) : null; } },
          h('option', { value: '' }, 'Alle (Standard)'), data.members.map((m) => h('option', { value: m.id, selected: r.personId === m.id }, m.name)))) : h('span', {}),
        h('label', {}, 'Bei mehr als (Min)', h('input', { type: 'number', min: 0, max: 1440, value: r.thresholdMin, oninput: (ev) => { r.thresholdMin = Number(ev.target.value); } })),
        h('label', {}, 'Pause (Min)', h('input', { type: 'number', min: 1, max: 240, value: r.breakMin, oninput: (ev) => { r.breakMin = Number(ev.target.value); } })),
        h('button', { class: 'btn link', type: 'button', onclick: () => { rules.splice(i, 1); drawRules(); } }, '✕'))),
      h('div', { class: 'form' }, h('button', { class: 'btn ghost small', type: 'button', onclick: () => { rules.push({ personId: null, thresholdMin: 360, breakMin: 30 }); drawRules(); } }, '+ Regel')));
    };
    drawRules();

    const accSel = h('select', { onchange: put('smtp_account_id') },
      h('option', { value: '' }, '– kein Konto –'), data.mailAccounts.map((a) => h('option', { value: a.id, selected: String(a.id) === s.smtp_account_id }, `${a.name} (${a.from_addr})`)));
    const save = Z.act(async () => {
      const payload = { settings: { ...val }, breakRules: rules };
      if (nameVal !== data.name) payload.name = nameVal;
      const r = await Z.put(`${o()}/admin/settings`, payload);
      Z.me = r.me; Z.toast('Gespeichert'); Z.render();
    });
    Z.mount(inner,
      h('div', { class: 'card sect' }, h('h2', {}, 'Allgemein'),
        h('div', { class: 'grid2' },
          h('label', {}, firm ? 'Name der Firma' : 'Name', h('input', { type: 'text', value: data.name, oninput: (ev) => { nameVal = ev.target.value; } })),
          firm ? txt('letterhead_name', 'Name im Briefkopf der PDFs') : null,
          firm ? h('label', {}, 'Adresse im Briefkopf', h('textarea', { rows: 3, oninput: put('letterhead_address') }, s.letterhead_address || '')) : null,
          num('time_retention_months', 'Aufbewahrung der Zeiten (Monate, mind. 24)', 24, 120)),
        !firm ? h('p', { class: 'field-note' }, 'Private Nachweise enthalten keinen Firmennamen und keine Anschrift, nur deinen Namen und – falls hinterlegt – das Logo.') : null),
      logoCard(data, (fresh) => { Object.assign(data, fresh); settings(inner); }),
      h('div', { class: 'card sect' }, h('h2', {}, 'Pausen'),
        h('p', { class: 'sub' }, 'Die Pause wird abgezogen, wenn die Anwesenheit länger als die Schwelle ist; es gilt die höchste passende Stufe. Eine Regel für eine einzelne Person ersetzt die Standardregeln für diese Person. Beispiel: bei mehr als 360 Min (6 h) 30 Min Pause. Eine einzelne Buchung kann die Pause trotzdem selbst festlegen.'),
        rulesBox),
      firm ? h('div', { class: 'card sect' }, h('h2', {}, 'Versand an die Lohnbuchhaltung'),
        h('div', { class: 'grid2' },
          txt('lohn_mail', 'Empfänger (mehrere mit Komma)', { placeholder: 'lohn@kanzlei.de' }),
          h('label', {}, 'Mailkonto', accSel),
          h('label', {}, 'Versandart', h('select', { onchange: put('send_mode') },
            h('option', { value: 'einzeln', selected: s.send_mode === 'einzeln' }, 'Eine Mail pro Mitarbeiter'), h('option', { value: 'sammel', selected: s.send_mode === 'sammel' }, 'Eine Sammelmail mit allen PDFs'))),
          num('send_day', 'Versandtag im Folgemonat (1–28)', 1, 28), num('send_hour', 'Uhrzeit (Stunde)', 0, 23)),
        flag('auto_send', 'Vormonat automatisch senden'),
        h('p', { class: 'field-note' }, 'Das Mailkonto (Server, Benutzer, Passwort) richtet der Betreiber unter „Betreiber → Mailkonten“ ein. Es wird nur gesendet, wenn alle Buchungen des Monats abgeschlossen sind.'),
        h('div', { class: 'grid2' },
          txt('mail_subject', 'Betreff', { placeholder: data.defaults.subject }),
          h('label', {}, 'Mailtext', h('textarea', { rows: 6, placeholder: data.defaults.body, oninput: put('mail_body') }, s.mail_body || ''))),
        h('p', { class: 'field-note' }, 'Platzhalter: {monat}, {firma}, {liste}. Leer lassen für den Standardtext.')) : null,
      firm ? h('div', { class: 'card sect' }, h('h2', {}, 'Wochenmarkt-Planer'),
        flag('planner_enabled', 'Planer einschalten'),
        h('div', { class: 'grid2' },
          txt('market_days', 'Markttage (0 = So … 6 = Sa)', { placeholder: '3,6' }), num('weeks_ahead', 'Wochen im Voraus', 1, 12), num('need', 'Personen pro Markttag', 1, 20), num('retentionDays', 'Planungsdaten behalten (Tage)', 14, 730),
          tim('plan_start_hof', 'Beginn mit Start am Hof'), tim('plan_start_direkt', 'Beginn direkt am Markt'), tim('plan_end', 'Ende')),
        flag('hangerRequired', 'Pro Tag mindestens ein Hänger-Fahrer nötig'), flag('fromHof', 'Fahrgemeinschaft ab Hof berücksichtigen')) : null,
      h('button', { class: 'btn', onclick: save }, 'Einstellungen speichern'));
  }

  function logoCard(data, done) {
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg', hidden: true });
    file.addEventListener('change', async () => {
      const f = file.files[0]; file.value = '';
      if (!f) return;
      if (f.size > 1024 * 1024) { Z.toast('Das Logo darf höchstens 1 MB groß sein.', true); return; }
      try {
        const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Datei konnte nicht gelesen werden.')); r.readAsDataURL(f); });
        done(await Z.put(`${o()}/admin/logo`, { dataUrl })); Z.toast('Logo gespeichert');
      } catch (e) { Z.toast(e.message, true); }
    });
    return h('div', { class: 'card sect' }, h('h2', {}, 'Logo für die PDFs'),
      data.logo ? h('div', { class: 'logo-prev' }, h('img', { src: data.logo.dataUrl, alt: 'Aktuelles Logo' })) : h('p', { class: 'sub' }, 'Noch kein Logo hinterlegt.'),
      h('p', { class: 'field-note' }, 'PNG (gern mit transparentem Hintergrund) oder JPEG, höchstens 1 MB. Es erscheint oben links auf jedem Nachweis.'),
      h('div', { class: 'form' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => file.click() }, data.logo ? 'Anderes Logo wählen' : 'Logo hochladen'),
        data.logo ? h('button', { class: 'btn link', type: 'button', onclick: Z.act(async () => { if (!Z.confirm('Logo entfernen?')) return; done(await Z.del(`${o()}/admin/logo`)); }) }, 'Entfernen') : null,
        Z.org().member ? h('button', { class: 'btn link', type: 'button', onclick: Z.act(() => Z.download(`${o()}/time/export/pdf?month=${Z.month}`)) }, 'Beispiel-PDF ansehen') : null,
        file));
  }

  /* ---------- Protokoll ---------- */
  const ACTION = { edit: 'Buchung geändert', delete: 'Buchung gelöscht', add: 'Buchung angelegt', edit_after_send: 'Nach Versand geändert', delete_after_send: 'Nach Versand gelöscht', send: 'Versand', settings: 'Einstellungen', breakrules: 'Pausenregeln', link_issue: 'Link erstellt', link_revoke: 'Link gesperrt', members_add: 'Mitarbeiter hinzugefügt', member_remove: 'Mitarbeiter entfernt', member_role: 'Rolle geändert', oidc_link: 'Pocket ID verknüpft', oidc_unlink: 'Pocket ID gelöst' };
  async function audit(inner) {
    const rows = await Z.get(`${o()}/admin/audit?limit=200`);
    Z.mount(inner, h('div', { class: 'card sect' }, h('h2', {}, 'Änderungsprotokoll'),
      h('p', { class: 'sub' }, 'Dieses Protokoll kann nicht verändert oder gelöscht werden.'),
      h('div', { class: 'scroll' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Zeit', 'Aktion', 'Von', 'Betrifft', 'Details'].map((x) => h('th', {}, x)))),
        h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, Z.stamp(r.ts)), h('td', {}, ACTION[r.action] || r.action), h('td', {}, r.actor || '', r.via === 'token' ? ' (Link)' : ''), h('td', {}, r.subject),
          h('td', { class: 'small mono' }, summarize(r)))))))));
  }
  function summarize(r) {
    const f = (x) => (x ? (x.date ? `${x.date} ${x.start}–${x.end || ''} P${x.pauseMin}` : JSON.stringify(x)) : '');
    if (r.old && r.next) return `${f(r.old)} → ${f(r.next)}`;
    return f(r.old) || f(r.next);
  }
})();

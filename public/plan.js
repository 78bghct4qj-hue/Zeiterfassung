'use strict';
/* Dienstplan: Mitarbeiter sagen zu, die Verwaltung teilt ein. Schichten gehören zu einem Bereich (z. B. Hofladen, Markt). */
(function () {
  const { h } = Z;
  const o = () => `/api/o/${Z.orgId}/planner`;
  let mode = 'plan'; let areaFilter = 0;
  const when = (s) => `${s.start}–${s.end}`;
  /** Schichten nach Tag gruppieren: [[datum, [schichten]]] */
  const byDay = (list) => { const m = new Map(); list.forEach((s) => { if (!m.has(s.date)) m.set(s.date, []); m.get(s.date).push(s); }); return [...m]; };

  Z.views.plan = async function (body) {
    const org = Z.org();
    if (org.role !== 'admin') return mine(body, true);
    const modes = [['plan', 'Einteilung'], ['zusagen', 'Zusagen']];
    if (org.member) modes.push(['ich', 'Meine Zusagen']);
    if (!modes.some((m) => m[0] === mode)) mode = 'plan';
    const inner = h('div', { class: 'sect' });
    Z.mount(body, Z.seg(modes, mode, (k) => { mode = k; Z.views.plan(body); }), inner);
    await (mode === 'ich' ? mine(inner, false) : planAdmin(inner));
  };

  /* ---------- Eigene Zusagen ---------- */
  async function mine(body, intro) {
    const st = await Z.get(`${o()}/me`);
    const redraw = () => mine(body, intro);
    const mineList = st.shifts.filter((s) => s.assigned);
    Z.mount(body, h('section', { class: 'card sect' },
      h('h2', {}, 'Wann kannst du?'),
      intro ? h('p', { class: 'sub' }, 'Tippe bei jeder Schicht an, ob du kannst. Die Betriebsleitung teilt danach ein – hier siehst du, wann du dran bist.') : null,
      mineList.length ? h('div', { class: 'okbox' }, h('b', {}, 'Deine nächsten Schichten: '), mineList.slice(0, 3).map((s) => `${Z.dayShort(s.date)} ${s.area} ab ${s.start}`).join(' · '),
        mineList.length > 3 ? ` (+${mineList.length - 3} weitere, unten grün markiert)` : '') : null,
      st.shifts.length ? byDay(st.shifts).map(([d, list]) => [
        h('div', { class: 'shift-h' }, Z.dayShort(d)),
        list.map((s) => {
          const v = st.avail[s.id];
          const set = (val) => Z.act(async () => { await Z.put(`${o()}/me/availability`, { shiftId: s.id, ok: val }); redraw(); });
          return h('div', { class: 'ask' + (s.assigned ? ' mine' : '') },
            h('div', {}, h('b', {}, s.area), ' ', h('span', { class: 'sub' }, when(s)), s.assigned ? h('span', { class: 'pill ok inline' }, 'eingeteilt') : null,
              s.note ? h('div', { class: 'sub small' }, s.note) : null),
            h('div', { class: 'opts' },
              h('button', { class: 'opt yes', 'aria-pressed': v === true ? 'true' : 'false', onclick: set(v === true ? null : true) }, 'Kann'),
              h('button', { class: 'opt no', 'aria-pressed': v === false ? 'true' : 'false', onclick: set(v === false ? null : false) }, 'Kann nicht')));
        }),
      ]) : h('p', { class: 'sub' }, 'Im Moment sind keine Schichten geplant.')));
  }

  /* ---------- Schicht anlegen oder ändern ---------- */
  function shiftDialog(st, s, done) {
    const area = h('select', { disabled: !!s }, st.areas.map((a) => h('option', { value: a.id, selected: s ? a.id === s.areaId : a.id === areaFilter }, a.name)));
    const date = h('input', { type: 'date', value: s ? s.date : Z.me.today, disabled: !!s });
    const start = h('input', { type: 'time', value: s ? s.start : '08:00' });
    const end = h('input', { type: 'time', value: s ? s.end : '12:00' });
    const need = h('input', { type: 'number', min: 1, max: 50, value: s ? s.need : (st.areas.find((a) => a.id === Number(area.value)) || {}).need || 2, class: 'narrow' });
    const note = h('input', { type: 'text', maxlength: 120, class: 'wide', value: s ? s.note : '', placeholder: 'Hinweis (optional), z. B. Inventur' });
    Z.dialog(s ? `${Z.dayShort(s.date)} · ${s.area}` : 'Einzelne Schicht', (close) => h('form', { class: 'sect', onsubmit: Z.act(async (ev) => {
      ev.preventDefault();
      const b = { start: start.value, end: end.value, need: Number(need.value), note: note.value };
      done(s ? await Z.patch(`${o()}/shifts/${s.id}`, b) : await Z.post(`${o()}/shifts`, { ...b, areaId: Number(area.value), date: date.value }));
      close();
    }) },
      h('div', { class: 'form' }, h('label', {}, 'Bereich', area), h('label', {}, 'Datum', date), h('label', {}, 'Von', start), h('label', {}, 'Bis', end), h('label', {}, 'Personen', need)),
      note,
      s && s.repeat ? h('p', { class: 'field-note' }, 'Gilt nur für diesen Tag. Die wiederkehrende Schicht änderst du unter Einstellungen → Bereiche und Schichten.') : null,
      h('div', { class: 'row spread' },
        s ? h('button', { class: 'btn link danger-text', type: 'button', onclick: Z.act(async () => {
          if (!Z.confirm(`Schicht am ${Z.dateDE(s.date)} absagen? Einteilungen dafür entfallen.`)) return;
          done(await Z.del(`${o()}/shifts/${s.id}`)); close();
        }) }, 'Schicht absagen') : h('span'),
        h('div', { class: 'row' }, h('button', { class: 'btn ghost', type: 'button', onclick: close }, 'Abbrechen'), h('button', { class: 'btn', type: 'submit' }, 'Speichern')))));
  }

  /* ---------- Verwaltung ---------- */
  async function planAdmin(body, pre) {
    const st = pre || await Z.get(`${o()}/state`);
    const redraw = (next) => planAdmin(body, next);
    const byId = new Map(st.people.map((p) => [p.id, p]));
    const active = st.people.filter((p) => p.active);
    if (!st.areas.some((a) => a.id === areaFilter)) areaFilter = 0;
    const shifts = st.shifts.filter((s) => !areaFilter || s.areaId === areaFilter);
    const lead = st.settings.leadLabel;
    const empty = !shifts.some((s) => (st.plan[s.id] || []).length);
    const filter = st.areas.length > 1 ? Z.seg([[0, 'Alle']].concat(st.areas.map((a) => [a.id, a.name])), areaFilter, (k) => { areaFilter = k; redraw(st); }) : null;
    const limitOf = (s, pid) => ((st.limits[s.date.slice(0, 7)] || {})[pid]) || null;

    if (!st.areas.length) {
      Z.mount(body, h('section', { class: 'card sect' }, h('h2', {}, 'Dienstplan einrichten'),
        h('ol', { class: 'steps' },
          h('li', {}, 'Unter Einstellungen → Bereiche und Schichten einen Bereich anlegen, z. B. „Hofladen“ oder „Markt“.'),
          h('li', {}, 'Beim Bereich die wiederkehrenden Schichten eintragen, z. B. Mi und Sa 06:30–14:00 mit 3 Personen.'),
          h('li', {}, 'Danach erscheinen die Schichten hier. Die Mitarbeiter sagen unter „Plan“ zu, du teilst ein.')),
        h('a', { class: 'btn', href: '#einstellungen/bereiche' }, 'Bereiche einrichten')));
      return;
    }

    if (mode === 'zusagen') {
      Z.mount(body, filter, h('section', { class: 'card sect' },
        h('h2', {}, 'Zusagen aller Mitarbeiter'),
        h('p', { class: 'sub small' }, 'Antippen wechselt: ✓ kann · ✗ kann nicht · leer = keine Angabe. Normalerweise tragen das die Mitarbeiter selbst ein.'),
        active.length && shifts.length ? h('div', { class: 'scroll' }, h('table', { class: 'matrix' },
          h('thead', {}, h('tr', {}, h('th', { class: 'name' }, ''), shifts.map((s) => h('th', {}, Z.dayShort(s.date), h('br'), h('small', {}, st.areas.length > 1 ? s.area : s.start))))),
          h('tbody', {}, active.map((p) => h('tr', {}, h('th', { class: 'name' }, p.name),
            shifts.map((s) => {
              if (p.areas.length && !p.areas.includes(s.areaId)) return h('td', { class: 'sub', title: 'anderes Team' }, '–');
              const v = (st.avail[s.id] || {})[p.id];
              const nx = v === undefined ? true : v === true ? false : null;
              return h('td', {}, h('button', { class: v === true ? 'y' : v === false ? 'n' : 'o', 'aria-label': `${p.name} ${s.date} ${s.area}`, onclick: Z.act(async () => redraw(await Z.put(`${o()}/availability`, { personId: p.id, shiftId: s.id, ok: nx }))) }, v === true ? '✓' : v === false ? '✗' : '·'));
            })))))) : h('p', { class: 'sub' }, 'Keine Schichten oder keine aktiven Mitarbeiter.')));
      return;
    }

    const waText = () => ['*Dienstplan*', ''].concat(shifts.filter((s) => (st.plan[s.id] || []).length)
      .map((s) => `${Z.dayShort(s.date)} ${s.area} (${when(s)}): ${st.plan[s.id].map((i) => (byId.get(i) || {}).name).filter(Boolean).join(', ')}`)).join('\n');

    const shiftCard = (s) => {
      const ids = st.plan[s.id] || []; const avail = st.avail[s.id] || {};
      const yes = active.filter((p) => avail[p.id] === true).length;
      const leadOk = !s.lead || !ids.length || ids.some((i) => byId.get(i) && byId.get(i).hanger);
      const save = async (list) => redraw(await Z.put(`${o()}/shifts/${s.id}/assign`, { personIds: list }));
      const inTeam = (p) => !p.areas.length || p.areas.includes(s.areaId);
      const addSel = h('select', { 'aria-label': 'Person einteilen' }, h('option', { value: '' }, '+ einteilen'),
        active.filter((p) => !ids.includes(p.id)).sort((a, b) => inTeam(b) - inTeam(a) || (avail[b.id] === true) - (avail[a.id] === true))
          .map((p) => h('option', { value: p.id }, `${p.name}${avail[p.id] === true ? ' ✓' : avail[p.id] === false ? ' ✗' : ''}${limitOf(s, p.id) ? ' ⚠' : ''}${inTeam(p) ? '' : ' (anderes Team)'}`)));
      addSel.addEventListener('change', Z.act(async () => { if (addSel.value) await save([...ids, Number(addSel.value)]); }));
      return h('section', { class: 'card sect day' },
        h('div', { class: 'row spread' },
          h('h3', {}, s.area, ' ', h('span', { class: 'sub' }, when(s))),
          h('span', { class: 'row' }, h('span', { class: 'small ' + (ids.length < s.need ? 'warn' : 'sub') }, `${ids.length} von ${s.need} · ${yes} können`),
            h('button', { class: 'btn link small', onclick: () => shiftDialog(st, s, redraw), 'aria-label': 'Schicht ändern' }, 'Ändern'))),
        s.note ? h('p', { class: 'sub small' }, s.note) : null,
        !leadOk ? h('div', { class: 'warnbox small' }, `Noch niemand als ${lead} eingeteilt.`) : null,
        h('div', { class: 'chips' }, ids.map((i) => {
          const p = byId.get(i);
          return h('button', { class: 'chip', title: 'Austragen', onclick: Z.act(() => save(ids.filter((x) => x !== i))) }, p ? p.name : '?',
            p && s.lead && p.hanger ? h('small', {}, lead) : null, limitOf(s, i) ? h('small', { class: 'warn', title: limitOf(s, i).text }, '⚠') : null, ' ×');
        }), addSel));
    };

    const limitRows = Object.entries(st.limits || {}).flatMap(([ym, m]) => Object.entries(m).map(([pid, r]) => ({ ym, name: (byId.get(Number(pid)) || {}).name, ...r })));
    const unbooked = (st.unbooked || []).filter((s) => !areaFilter || s.areaId === areaFilter);
    Z.mount(body,
      filter,
      limitRows.length ? h('section', { class: 'card sect' }, h('h3', {}, '⚠ Minijob-Verdienstgrenze'),
        limitRows.map((r) => h('div', { class: r.level === 'over' ? 'badbox small' : 'warnbox small' }, h('b', {}, `${r.name} (${Z.monthName(r.ym)}): `), r.text)),
        h('p', { class: 'field-note' }, 'Gerechnet mit gebuchten und eingeteilten Schichten. Bei ⚠ markierten Einteilungen prüfen, ob jemand anderes kann.')) : null,
      unbooked.length ? h('section', { class: 'card sect' }, h('h3', {}, 'Vergangene Schichten ohne Buchung'),
        h('p', { class: 'sub small' }, 'Wer eingeteilt war und nicht gestempelt hat, bekommt hier mit einem Tipp die geplante Zeit gebucht. Weicht die echte Zeit ab, danach in „Monat“ korrigieren.'),
        unbooked.map((s) => h('div', { class: 'row spread' },
          h('span', {}, h('b', {}, Z.dayShort(s.date)), ` ${s.area} ${when(s)} · `, h('span', { class: 'sub' }, `${s.missing} offen: ${(st.plan[s.id] || []).map((i) => (byId.get(i) || {}).name).join(', ')}`)),
          h('button', { class: 'btn small', onclick: Z.act(async () => {
            const r = await Z.post(`${o()}/shifts/${s.id}/book`);
            Z.toast(`${r.created} Arbeitszeiten gebucht${r.problems.length ? ' – ' + r.problems.join(' ') : ''}`, !!r.problems.length && !r.created);
            redraw();
          }) }, 'Als Arbeitszeit buchen')))) : null,
      h('section', { class: 'card sect' },
        h('details', { open: empty },
          h('summary', {}, 'So funktioniert der Dienstplan'),
          h('ol', { class: 'steps' },
            h('li', {}, 'Jeder Mitarbeiter meldet sich mit seinem eigenen Zugang an und tippt unter „Plan“ an, wann er kann.'),
            h('li', {}, '„Plan erstellen“ verteilt die Schichten fair auf alle, die können. Minijobber, die damit über ihre Verdienstgrenze kämen, kommen zuletzt dran (⚠).'),
            h('li', {}, 'Den Plan als Text in die WhatsApp-Gruppe kopieren. Jeder sieht seine Schichten auch selbst in der App.'),
            h('li', {}, 'Wer eingeteilt war und nicht stempelt, übernimmt die geplante Zeit unter „Zeit“ – oder du buchst sie oben für alle.')),
          h('p', { class: 'field-note' }, `Bereiche und wiederkehrende Schichten stellst du unter Einstellungen → Bereiche und Schichten ein. Wer „${lead}“ ist, legst du im Team fest.`)),
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: Z.act(async () => { if (!empty && !Z.confirm('Alle künftigen Einteilungen werden neu berechnet. Fortfahren?')) return; redraw(await Z.post(`${o()}/generate`)); Z.toast('Plan erstellt'); }) }, empty ? 'Plan erstellen' : 'Plan neu erstellen'),
          !empty ? h('button', { class: 'btn ghost', onclick: Z.act(async () => { try { await navigator.clipboard.writeText(waText()); Z.toast('Text kopiert'); } catch (e) { window.prompt('Text zum Kopieren:', waText()); } }) }, 'Text für WhatsApp') : null,
          h('button', { class: 'btn ghost', onclick: () => shiftDialog(st, null, redraw) }, '+ Einzelne Schicht'),
          !empty ? h('button', { class: 'btn link', onclick: Z.act(async () => { if (!Z.confirm('Alle künftigen Einteilungen löschen?')) return; redraw(await Z.del(`${o()}/plan`)); }) }, 'Plan löschen') : null)),
      shifts.length ? byDay(shifts).map(([d, list]) => [h('div', { class: 'shift-h' }, Z.dayShort(d)), list.map(shiftCard)])
        : h('p', { class: 'note' }, 'Keine Schichten im Zeitraum. Trage unter Einstellungen → Bereiche und Schichten wiederkehrende Schichten ein oder lege eine einzelne Schicht an.'));
  }
})();

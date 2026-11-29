'use strict';
/* Markt: Mitarbeiter sagen zu, die Verwaltung teilt ein. Alle melden sich mit ihrem eigenen Zugang an. */
(function () {
  const { h } = Z;
  const o = () => `/api/o/${Z.orgId}/planner`;
  let mode = 'plan';

  Z.views.markt = async function (body) {
    const org = Z.org();
    if (org.role !== 'admin') return mine(body, true);
    const modes = [['plan', 'Einteilung'], ['zusagen', 'Zusagen']];
    if (org.member) modes.push(['ich', 'Meine Zusagen']);
    if (!modes.some((m) => m[0] === mode)) mode = 'plan';
    const inner = h('div', { class: 'sect' });
    Z.mount(body, Z.seg(modes, mode, (k) => { mode = k; Z.views.markt(body); }), inner);
    await (mode === 'ich' ? mine(inner, false) : planAdmin(inner));
  };

  /* ---------- Eigene Zusagen ---------- */
  async function mine(body, intro) {
    const st = await Z.get(`${o()}/me`);
    const redraw = () => mine(body, intro);
    const next = st.days.find((d) => st.assigned.includes(d));
    Z.mount(body, h('section', { class: 'card sect' },
      h('h2', {}, 'Wann kannst du?'),
      intro ? h('p', { class: 'sub' }, 'Tippe bei jedem Markttag an, ob du kannst. Die Betriebsleitung teilt danach ein – hier siehst du, wann du dran bist.') : null,
      next ? h('div', { class: 'okbox' }, `Eingeteilt: ${st.assigned.filter((d) => st.days.includes(d)).map(Z.dayShort).join(', ')}`) : null,
      st.days.length ? st.days.map((d) => {
        const v = st.avail[d]; const on = st.assigned.includes(d);
        const set = (val) => Z.act(async () => { await Z.put(`${o()}/me/availability`, { date: d, ok: val }); redraw(); });
        return h('div', { class: 'ask' + (on ? ' mine' : '') },
          h('div', {}, h('b', {}, Z.dayShort(d)), on ? h('span', { class: 'pill ok inline' }, 'eingeteilt') : null),
          h('div', { class: 'opts' },
            h('button', { class: 'opt yes', 'aria-pressed': v === true ? 'true' : 'false', onclick: set(v === true ? null : true) }, 'Kann'),
            h('button', { class: 'opt no', 'aria-pressed': v === false ? 'true' : 'false', onclick: set(v === false ? null : false) }, 'Kann nicht')));
      }) : h('p', { class: 'sub' }, 'Im Moment sind keine Markttage geplant.')));
  }

  /* ---------- Verwaltung ---------- */
  async function planAdmin(body, pre) {
    const st = pre || await Z.get(`${o()}/state`);
    const redraw = (next) => planAdmin(body, next);
    const byId = new Map(st.people.map((p) => [p.id, p]));
    const active = st.people.filter((p) => p.active);
    const empty = !Object.keys(st.plan).length;

    if (mode === 'zusagen') {
      Z.mount(body, h('section', { class: 'card sect' },
        h('h2', {}, 'Zusagen aller Mitarbeiter'),
        h('p', { class: 'sub small' }, 'Antippen wechselt: ✓ kann · ✗ kann nicht · leer = keine Angabe. Normalerweise tragen das die Mitarbeiter selbst ein.'),
        active.length && st.days.length ? h('div', { class: 'scroll' }, h('table', { class: 'matrix' },
          h('thead', {}, h('tr', {}, h('th', { class: 'name' }, ''), st.days.map((d) => h('th', {}, Z.dayShort(d))))),
          h('tbody', {}, active.map((p) => h('tr', {}, h('th', { class: 'name' }, p.name),
            st.days.map((d) => {
              const v = (st.avail[d] || {})[p.id];
              const nx = v === undefined ? true : v === true ? false : null;
              return h('td', {}, h('button', { class: v === true ? 'y' : v === false ? 'n' : 'o', 'aria-label': `${p.name} ${d}`, onclick: Z.act(async () => redraw(await Z.put(`${o()}/availability`, { personId: p.id, date: d, ok: nx }))) }, v === true ? '✓' : v === false ? '✗' : '·'));
            })))))) : h('p', { class: 'sub' }, 'Keine Markttage oder keine aktiven Mitarbeiter.')));
      return;
    }

    const waText = () => ['*Einteilung Wochenmarkt*', ''].concat(st.days.filter((d) => (st.plan[d] || []).length)
      .map((d) => `${Z.dayShort(d)}: ${st.plan[d].map((i) => (byId.get(i) || {}).name).filter(Boolean).join(', ')}`)).join('\n');

    const dayCard = (d) => {
      const ids = st.plan[d] || []; const need = st.need[d] || st.settings.need;
      const avail = st.avail[d] || {};
      const yes = active.filter((p) => avail[p.id] === true).length;
      const hangerOk = !st.settings.hangerRequired || !ids.length || ids.some((i) => byId.get(i) && byId.get(i).hanger);
      const save = async (list) => redraw(await Z.put(`${o()}/plan`, { date: d, personIds: list }));
      const addSel = h('select', { 'aria-label': 'Person einteilen' }, h('option', { value: '' }, '+ einteilen'),
        active.filter((p) => !ids.includes(p.id)).sort((a, b) => (avail[b.id] === true) - (avail[a.id] === true))
          .map((p) => h('option', { value: p.id }, `${p.name}${avail[p.id] === true ? ' ✓' : avail[p.id] === false ? ' ✗' : ''}`)));
      addSel.addEventListener('change', Z.act(async () => { if (addSel.value) await save([...ids, Number(addSel.value)]); }));
      const needIn = h('input', { type: 'number', min: 1, max: 20, value: need, class: 'tiny', 'aria-label': 'Benötigte Personen' });
      needIn.addEventListener('change', Z.act(async () => { redraw(await Z.put(`${o()}/need`, { date: d, n: Number(needIn.value) })); }));
      const short = ids.length < need;
      return h('section', { class: 'card sect day' },
        h('div', { class: 'row spread' }, h('h3', {}, Z.dayShort(d)),
          h('span', { class: 'small ' + (short ? 'warn' : 'sub') }, `${ids.length} von `, needIn, ` · ${yes} können`)),
        !hangerOk ? h('div', { class: 'warnbox small' }, 'Noch niemand für den Hänger eingeteilt.') : null,
        h('div', { class: 'chips' }, ids.map((i) => { const p = byId.get(i); return h('button', { class: 'chip', title: 'Austragen', onclick: Z.act(() => save(ids.filter((x) => x !== i))) }, p ? p.name : '?', p && p.hanger ? h('small', {}, 'Hänger') : null, ' ×'); }), addSel),
        Z.me.today >= d && ids.length ? h('button', { class: 'btn ghost small', onclick: Z.act(async () => { const r = await Z.post(`/api/o/${Z.orgId}/admin/day-from-plan`, { date: d }); Z.toast(`${r.created} Arbeitszeiten gebucht${r.skipped ? `, ${r.skipped} hatten schon eine` : ''}`); }) }, 'Als Arbeitszeit buchen') : null);
    };

    Z.mount(body,
      h('section', { class: 'card sect' },
        h('details', { open: empty },
          h('summary', {}, 'So funktioniert der Markt-Planer'),
          h('ol', { class: 'steps' },
            h('li', {}, 'Jeder Mitarbeiter meldet sich mit seinem eigenen Zugang an und trägt unter „Markt“ ein, wann er kann.'),
            h('li', {}, '„Plan erstellen“ verteilt die Termine fair auf alle, die können. Einzelne Personen kannst du danach ein- und austragen.'),
            h('li', {}, 'Den Plan als Text in die WhatsApp-Gruppe kopieren. Jeder sieht seine Termine auch selbst in der App.'),
            h('li', {}, 'Nach dem Markt: „Als Arbeitszeit buchen“ – oder jeder übernimmt seine Zeit selbst unter „Zeit“.')),
          h('p', { class: 'field-note' }, 'Markttage, Uhrzeiten und Personen pro Tag stellst du unter Einstellungen → Markt ein. Wer den Hänger fahren kann, legst du im Team fest.')),
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: Z.act(async () => { if (!empty && !Z.confirm('Der bestehende Plan wird neu berechnet. Fortfahren?')) return; redraw(await Z.post(`${o()}/generate`)); Z.toast('Plan erstellt'); }) }, empty ? 'Plan erstellen' : 'Plan neu erstellen'),
          !empty ? h('button', { class: 'btn ghost', onclick: Z.act(async () => { try { await navigator.clipboard.writeText(waText()); Z.toast('Text kopiert'); } catch (e) { window.prompt('Text zum Kopieren:', waText()); } }) }, 'Text für WhatsApp kopieren') : null,
          !empty ? h('button', { class: 'btn link', onclick: Z.act(async () => { if (!Z.confirm('Alle künftigen Einteilungen löschen?')) return; redraw(await Z.del(`${o()}/plan`)); }) }, 'Plan löschen') : null)),
      st.days.length ? st.days.map(dayCard) : h('p', { class: 'note' }, 'Keine Markttage im Zeitraum. Prüfe die Markttage unter Einstellungen → Markt.'));
  }
})();

'use strict';
/* Stempeln und Zeiten (Mitarbeiter, private Bereiche, Admin für andere Personen) */
(function () {
  const { h } = Z;
  const SRC = { live: 'live', nachtrag: 'nachgetragen', plan: 'aus Planer', admin: 'durch Verwaltung', kimai: 'Kimai' };
  const base = () => `/api/o/${Z.orgId}/time`;

  function monthNav(onChange) {
    return h('div', { class: 'monthnav' },
      h('button', { class: 'btn ghost small', 'aria-label': 'Vorheriger Monat', onclick: () => { Z.month = Z.addMonth(Z.month, -1); onChange(); } }, '‹'),
      h('b', {}, Z.monthName(Z.month)),
      h('button', { class: 'btn ghost small', 'aria-label': 'Nächster Monat', onclick: () => { Z.month = Z.addMonth(Z.month, 1); onChange(); } }, '›'));
  }

  /* ---------- Stempeln ---------- */
  Z.views.stempeln = async function (body) {
    const q = `?month=${Z.me.today.slice(0, 7)}`;
    const st = await Z.get(`${base()}/state${q}`);
    const clock = h('div', { class: 'clock' }, Z.nowHM());
    const tick = setInterval(() => { if (!clock.isConnected) { clearInterval(tick); return; } clock.textContent = Z.nowHM(); }, 15000);
    const run = st.running;
    const todayList = st.entries.filter((e) => e.date === Z.me.today);
    const todayNet = todayList.reduce((a, e) => a + (e.netMin || 0), 0);
    const reload = () => Z.render();
    const main = h('div', { class: 'card sect' },
      clock,
      run
        ? h('div', { class: 'sect' },
          h('div', { class: 'okbox' }, `Läuft seit ${run.start} Uhr${run.date !== Z.me.today ? ' (' + Z.dateDE(run.date) + ')' : ''}.`),
          h('button', { class: 'btn big stop', onclick: Z.act(async () => { const r = await Z.post(`${base()}/stop`); Z.toast(`Gebucht: ${Z.hm(r.entry.netMin)} h netto${r.entry.pauseMin ? ', Pause ' + r.entry.pauseMin + ' Min' : ''}`); reload(); }) }, 'Arbeit beenden'))
        : h('button', { class: 'btn big', onclick: Z.act(async () => { await Z.post(`${base()}/start`); reload(); }) }, 'Arbeit beginnen'),
      h('div', { class: 'stat' },
        h('div', {}, h('span', { class: 'sub' }, 'Heute'), h('b', {}, Z.hm(todayNet) + ' h')),
        h('div', {}, h('span', { class: 'sub' }, Z.monthName(st.month)), h('b', {}, Z.hm(st.totals.netMin) + ' h'))),
      h('p', { class: 'field-note' }, 'Die Pause wird beim Beenden automatisch nach den Regeln berechnet. Vergessen? Unter „Meine Zeiten“ nachtragen.'));
    const plan = planBox(st, reload);
    Z.mount(body, main, plan);
  };

  function planBox(st, reload) {
    if (!st.pendingPlan || !st.pendingPlan.length) return null;
    return h('div', { class: 'card sect' },
      h('h3', {}, 'Eingeteilt, noch nicht gebucht'),
      h('p', { class: 'sub' }, 'Du warst an diesen Markttagen eingeplant. Mit einem Tipp übernimmst du die geplanten Zeiten; später kannst du sie ändern.'),
      st.pendingPlan.map((p) => h('div', { class: 'row' },
        h('div', {}, h('b', {}, Z.dayShort(p.date)), ' ', `${p.start}–${p.end}`),
        h('button', { class: 'btn small', onclick: Z.act(async () => { await Z.post(`${base()}/from-plan`, { date: p.date, start: p.start, end: p.end }); Z.toast('Übernommen'); reload(); }) }, 'Übernehmen'))));
  }

  /* ---------- Zeiten eines Monats ---------- */
  /** personId: Admin kann für andere Personen öffnen. */
  async function timesInto(body, personId, title, onBack) {
    const person = personId && personId !== Z.me.person.id ? `&person=${personId}` : '';
    const st = await Z.get(`${base()}/state?month=${Z.month}${person}`);
    const reload = () => (onBack ? onBack.reload() : Z.render());
    const locked = !!st.sentAt && Z.org().role !== 'admin';
    const kimaiOnly = st.entries.some((e) => e.locked);
    const subj = person ? { person: personId } : {};

    const list = st.entries.length
      ? st.entries.map((e) => entryRow(e, st, locked, subj, reload))
      : [h('p', { class: 'sub' }, 'In diesem Monat gibt es noch keine Buchungen.')];

    const dateIn = h('input', { type: 'date', value: Z.me.today, max: Z.me.today, required: true });
    const sIn = h('input', { type: 'time', required: true });
    const eIn = h('input', { type: 'time', required: true });
    const pIn = h('input', { type: 'number', min: 0, max: 240, step: 5, placeholder: 'auto', class: 'narrow' });
    const noteIn = h('input', { type: 'text', class: 'wide', maxlength: 200, placeholder: 'Notiz (optional)' });
    const add = h('form', { class: 'card sect', onsubmit: async (ev) => {
      ev.preventDefault();
      const b = ev.submitter; b.disabled = true;
      try {
        const payload = { ...subj, date: dateIn.value, start: sIn.value, end: eIn.value, note: noteIn.value };
        if (pIn.value !== '') payload.pause = Number(pIn.value);
        const r = await Z.post(`${base()}/entries`, payload);
        Z.toast(`Gespeichert: ${Z.hm(r.entry.netMin)} h netto, Pause ${r.entry.pauseMin} Min`);
        Z.month = r.entry.date.slice(0, 7); reload();
      } catch (e) { Z.toast(e.message, true); } finally { b.disabled = false; }
    } },
      h('h3', {}, 'Nachtragen'),
      h('div', { class: 'form' },
        h('label', {}, 'Datum', dateIn), h('label', {}, 'Von', sIn), h('label', {}, 'Bis', eIn),
        h('label', {}, 'Pause (Min)', pIn)),
      noteIn,
      h('p', { class: 'field-note' }, 'Pause leer lassen = automatisch nach den Regeln. Mit einer Zahl legst du die Pause selbst fest (0 = keine Pause).'),
      h('button', { class: 'btn', type: 'submit', disabled: locked || kimaiOnly }, 'Speichern'));

    const pdfBtn = h('button', { class: 'btn ghost small', onclick: Z.act(() => Z.download(`${base()}/export/pdf?month=${Z.month}${person}`)) }, 'PDF dieses Monats');
    const t = st.totals;
    Z.mount(body,
      onBack ? h('button', { class: 'btn ghost small', onclick: onBack.go }, '‹ Zurück zur Übersicht') : null,
      h('div', { class: 'card sect' },
        h('div', { class: 'row' }, h('h2', {}, title), monthNav(reload)),
        h('div', { class: 'stat' },
          h('div', {}, h('span', { class: 'sub' }, 'Netto'), h('b', {}, Z.hm(t.netMin) + ' h')),
          h('div', {}, h('span', { class: 'sub' }, 'Dezimal'), h('b', {}, Z.dec(t.netMin))),
          h('div', {}, h('span', { class: 'sub' }, 'Tage'), h('b', {}, t.days))),
        st.sentAt ? h('div', { class: 'okbox' }, `Am ${Z.stamp(st.sentAt)} an die Lohnbuchhaltung gesendet.${locked ? ' Änderungen sind jetzt nur noch über die Verwaltung möglich.' : ' Änderungen werden protokolliert.'}`) : null,
        kimaiOnly ? h('div', { class: 'warnbox' }, 'Diese Zeiten kommen aus Kimai und sind hier nur lesbar, solange die Kimai-Verbindung aktiv ist.') : null,
        pdfBtn),
      planBox(st, reload),
      h('div', { class: 'card' }, list),
      add);
  }

  function entryRow(e, st, locked, subj, reload) {
    const sub = [];
    if (e.endDate && e.endDate !== e.date) sub.push('endet am ' + Z.dateDE(e.endDate));
    if (e.open) sub.push('läuft noch');
    else sub.push(`Brutto ${Z.hm(e.grossMin)} · Pause ${e.pauseMin} Min${e.pauseAuto ? ' (automatisch)' : ''}`);
    if (e.note) sub.push(e.note);
    const acts = [];
    if (!locked && !e.locked) {
      acts.push(h('button', { class: 'btn link', onclick: () => editDialog(e, subj, reload) }, 'Ändern'));
      acts.push(h('button', { class: 'btn link', onclick: Z.act(async () => {
        if (!Z.confirm(`Buchung vom ${Z.dateDE(e.date)} wirklich löschen?`)) return;
        await Z.del(`${base()}/entries/${e.id}`); reload();
      }) }, 'Löschen'));
    }
    return h('div', { class: 'entry' },
      h('span', { class: 'd' }, Z.dayShort(e.date)),
      h('span', { class: 't' }, `${e.start}–${e.end || '…'}`, '  ', h('b', {}, e.open ? '' : Z.hm(e.netMin) + ' h'), '  ',
        h('span', { class: 'src' + (e.late ? ' warn' : '') }, SRC[e.source] || e.source, e.late ? ` · ${e.lateDays} Tage später` : '')),
      h('span', { class: 'acts' }, acts),
      h('span', { class: 'sub' }, sub.join(' · ')));
  }

  function editDialog(e, subj, reload) {
    const dlg = h('dialog', { class: 'card' });
    const dIn = h('input', { type: 'date', value: e.date, required: true });
    const sIn = h('input', { type: 'time', value: e.start, required: true });
    const eIn = h('input', { type: 'time', value: e.end || '' });
    const pIn = h('input', { type: 'number', min: 0, max: 240, step: 5, value: e.pauseAuto ? '' : String(e.pauseMin), placeholder: 'auto', class: 'narrow' });
    const nIn = h('input', { type: 'text', class: 'wide', maxlength: 200, value: e.note || '' });
    const close = () => { dlg.close(); dlg.remove(); };
    dlg.append(h('form', { class: 'sect', method: 'dialog', onsubmit: async (ev) => {
      ev.preventDefault();
      try {
        const payload = { date: dIn.value, start: sIn.value, end: eIn.value || null, note: nIn.value, pause: pIn.value === '' ? '' : Number(pIn.value) };
        await Z.patch(`${base()}/entries/${e.id}`, payload);
        close(); reload();
      } catch (err) { Z.toast(err.message, true); }
    } },
      h('h3', {}, 'Buchung ändern'),
      h('div', { class: 'form' }, h('label', {}, 'Datum', dIn), h('label', {}, 'Von', sIn), h('label', {}, 'Bis', eIn), h('label', {}, 'Pause (Min)', pIn)),
      nIn,
      h('p', { class: 'field-note' }, 'Pause leer = automatisch neu berechnen.'),
      h('div', { class: 'row' }, h('button', { class: 'btn ghost', type: 'button', onclick: close }, 'Abbrechen'), h('button', { class: 'btn', type: 'submit' }, 'Speichern'))));
    document.body.append(dlg);
    dlg.addEventListener('cancel', () => dlg.remove());
    dlg.showModal();
  }

  Z.views.zeiten = (body) => timesInto(body, null, 'Meine Zeiten', null);
  /** Von der Verwaltung genutzt. */
  Z.timesFor = timesInto;
})();

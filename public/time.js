'use strict';
/* Zeit: Stempeln, Monatsliste, Nachtragen – für sich selbst und (Verwaltung) für andere Personen. */
(function () {
  const { h } = Z;
  const SRC = { live: 'gestempelt', offline: 'offline gestempelt', nachtrag: 'nachgetragen', plan: 'aus Dienstplan', admin: 'durch Verwaltung', kimai: 'Kimai' };
  const base = () => `/api/o/${Z.orgId}/time`;

  /** Bereiche zum Stempeln: nur die eigenen Teams (keine Zuordnung = alle). */
  const areas = () => { const o = Z.org(); if (!o) return []; const my = o.myAreas || []; return (o.areas || []).filter((a) => !my.length || my.includes(a.id)); };
  const LAST = () => 'ze_area_' + Z.orgId;
  const lastArea = () => { try { return Number(localStorage.getItem(LAST())) || null; } catch (e) { return null; } };
  const rememberArea = (id) => { try { localStorage.setItem(LAST(), String(id || '')); } catch (e) { /* egal */ } };
  /** Auswahl des Bereichs: heutige Schicht laut Plan, sonst zuletzt benutzt, bei nur einem Bereich dieser. */
  function defaultArea(st) {
    const list = areas(); if (!list.length) return null;
    const today = (st.pendingPlan || []).find((p) => p.date === Z.me.today);
    if (today && list.some((a) => a.id === today.areaId)) return today.areaId;
    const last = lastArea(); if (list.some((a) => a.id === last)) return last;
    return list.length === 1 ? list[0].id : null;
  }
  function areaSelect(cur) {
    if (!areas().length) return null;
    return h('label', { class: 'field' }, 'Bereich', h('select', { name: 'area' }, h('option', { value: '' }, '– ohne –'),
      areas().map((a) => h('option', { value: a.id, selected: a.id === cur }, a.name))));
  }

  /* ---------- Ohne Netz ---------- */
  const cacheKey = () => `state_${Z.orgId}_${Z.month}`;
  async function loadState(url, own) {
    try {
      const st = await Z.get(url);
      if (own) Z.cachePut(cacheKey(), st);
      return st;
    } catch (e) {
      const c = own && e.offline ? Z.cacheGet(cacheKey()) : null;
      if (!c) throw e.offline ? new Error('Ohne Netz und für diesen Monat ist noch nichts gespeichert. Stempeln geht trotzdem über „Zeit“ im aktuellen Monat.') : e;
      return { ...c.v, cachedAt: c.at };
    }
  }
  /** Noch nicht gesendete Stempel in die Anzeige einrechnen. */
  function withQueue(st) {
    const q = Z.queue().filter((x) => x.org === Z.orgId);
    if (!q.length) return st;
    const last = q[q.length - 1]; const d = new Date(last.at);
    const pad = (n) => String(n).padStart(2, '0');
    return { ...st, running: last.act === 'start'
      ? { start: `${pad(d.getHours())}:${pad(d.getMinutes())}`, date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, areaId: last.areaId, pending: true }
      : null };
  }
  const runningSince = (run) => (Date.now() - new Date(`${run.date}T${run.start}:00`).getTime()) / 60000;

  /** Ergebnis groß anzeigen (NFC: das Handy liegt meist gerade in der Hand). */
  function result(title, line, offline) {
    Z.dialog(title, (close) => [h('p', { class: 'clock' }, Z.nowHM()), line ? h('p', {}, line) : null,
      offline ? h('div', { class: 'warnbox small' }, 'Ohne Netz gespeichert – wird automatisch gesendet, sobald wieder Netz da ist.') : null,
      h('button', { class: 'btn big', type: 'button', onclick: close }, 'OK')]);
  }

  /** Stempeln per NFC-Tag (Link ?stempel=<Bereich>): ein-, aus- oder in einen anderen Bereich wechseln. */
  Z.nfcStamp = async function (areaId) {
    try {
      Z.month = Z.me.today.slice(0, 7);
      let st;
      try { st = await loadState(`${base()}/state?month=${Z.month}`, true); } catch (e) { st = { running: null }; }
      const run = withQueue(st).running; const name = Z.areaName(areaId);
      if (run && run.areaId && run.areaId !== areaId) {
        rememberArea(areaId);
        if (runningSince(run) < 5 && !run.pending) { // gerade erst eingestempelt: nur den Bereich korrigieren
          await Z.post(`${base()}/running-area`, { areaId });
          result('Bereich geändert', `Du bist jetzt bei ${name} eingestempelt (seit ${run.start} Uhr).`);
          Z.render(); return;
        }
        await Z.stampNow('stop'); const r = await Z.stampNow('start', areaId);
        result('Bereich gewechselt', `${Z.areaName(run.areaId)} beendet, ${name} begonnen.`, r.offline);
      } else if (run) {
        if (runningSince(run) < 2 && !Z.confirm('Du hast gerade erst eingestempelt. Trotzdem ausstempeln?')) return;
        const r = await Z.stampNow('stop'); result('Ausgestempelt', name ? `${name} – bis zum nächsten Mal!` : '', r.offline);
      } else {
        const r = await Z.stampNow('start', areaId); rememberArea(areaId); result('Eingestempelt', name, r.offline);
      }
    } catch (e) { Z.toast(e.message, true); }
    Z.render();
  };

  /* ---------- Stempeln ---------- */
  function clockCard(st, reload) {
    const clock = h('div', { class: 'clock' }, Z.nowHM());
    const tick = setInterval(() => { if (!clock.isConnected) { clearInterval(tick); return; } clock.textContent = Z.nowHM(); }, 15000);
    const run = st.running;
    const thisMonth = Z.month === Z.me.today.slice(0, 7);
    const todayNet = thisMonth ? st.entries.filter((e) => e.date === Z.me.today).reduce((a, e) => a + (e.netMin || 0), 0) : null;
    let area = defaultArea(st);
    const startBtn = h('button', { class: 'btn big', onclick: Z.act(async () => {
      if (areas().length && !area) { Z.toast('Bitte zuerst den Bereich wählen.', true); return; }
      rememberArea(area); const r = await Z.stampNow('start', area);
      Z.toast(r.offline ? 'Ohne Netz gespeichert – wird nachgereicht.' : 'Eingestempelt'); reload();
    }) }, 'Arbeit beginnen');
    const picker = !run && areas().length > 1 ? h('div', { class: 'areas', role: 'group', 'aria-label': 'Bereich' }, areas().map((a) => h('button', { type: 'button', 'aria-pressed': a.id === area ? 'true' : 'false',
      onclick: (ev) => { area = a.id; ev.currentTarget.parentNode.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === ev.currentTarget ? 'true' : 'false')); } }, a.name))) : null;
    const e = st.earn;
    return h('section', { class: 'card sect now' + (run ? ' running' : '') },
      h('div', { class: 'row spread' }, clock,
        h('div', { class: 'stat' },
          todayNet !== null ? h('div', {}, h('span', { class: 'sub' }, 'Heute'), h('b', {}, Z.hm(todayNet) + ' h')) : null,
          h('div', {}, h('span', { class: 'sub' }, thisMonth ? 'Diesen Monat' : Z.monthName(Z.month)), h('b', {}, Z.hm(st.totals.netMin) + ' h')),
          e ? h('div', { title: e.text }, h('span', { class: 'sub' }, e.limit ? 'Verdienst / Grenze' : 'Verdienst'), h('b', { class: e.level === 'over' ? 'bad-text' : e.level === 'warn' ? 'warn' : '' }, Z.euro(e.cents).replace(',00', ''), e.limit ? h('small', { class: 'sub' }, ' / ' + Z.euro(e.limit).replace(',00', '')) : null)) : null)),
      e && e.level !== 'ok' && e.level !== 'none' ? h('div', { class: e.level === 'over' ? 'badbox small' : 'warnbox small' }, e.text) : null,
      run ? h('p', { class: run.pending ? 'warnbox' : 'okbox' }, `${run.pending ? 'Ohne Netz gestempelt, läuft' : 'Läuft'} seit ${run.start} Uhr${run.date !== Z.me.today ? ' (' + Z.dateDE(run.date) + ')' : ''}${run.areaId ? ' · ' + Z.areaName(run.areaId) : ''}`) : null,
      picker,
      run
        ? h('button', { class: 'btn big stop', onclick: Z.act(async () => { const r = await Z.stampNow('stop'); Z.toast(r.offline ? 'Ohne Netz gespeichert – wird nachgereicht.' : 'Ausgestempelt'); reload(); }) }, 'Arbeit beenden')
        : startBtn);
  }

  function planBox(st, reload) {
    if (!st.pendingPlan || !st.pendingPlan.length) return null;
    return h('section', { class: 'card sect' },
      h('h3', {}, 'Laut Dienstplan eingeteilt'),
      h('p', { class: 'sub small' }, 'Nicht gestempelt? Mit einem Tipp übernimmst du die geplanten Zeiten. Ändern kannst du sie danach jederzeit.'),
      st.pendingPlan.map((p) => h('div', { class: 'row spread' },
        h('span', {}, h('b', {}, Z.dayShort(p.date)), ` ${p.start}–${p.end} · ${p.area}`),
        p.date === Z.me.today ? h('span', { class: 'sub small' }, 'heute') : h('button', { class: 'btn small', onclick: Z.act(async () => { await Z.post(`${base()}/from-plan`, { shiftId: p.shiftId }); Z.toast('Übernommen'); reload(); }) }, 'Übernehmen'))));
  }

  /* ---------- Buchung anlegen oder ändern ---------- */
  function entryDialog(e, subj, reload) {
    const dIn = h('input', { type: 'date', value: e ? e.date : Z.me.today, max: e ? null : Z.me.today, required: true });
    const sIn = h('input', { type: 'time', value: e ? e.start : '', required: true });
    const eIn = h('input', { type: 'time', value: e ? e.end || '' : '', required: !e });
    const pIn = h('input', { type: 'number', min: 0, max: 240, step: 5, value: e && !e.pauseAuto ? String(e.pauseMin) : '', placeholder: 'auto', class: 'narrow' });
    const nIn = h('input', { type: 'text', class: 'wide', maxlength: 200, value: e ? e.note || '' : '', placeholder: 'Notiz (optional)' });
    const aSel = areaSelect(e ? e.areaId : lastArea());
    const aVal = () => { const v = aSel && aSel.querySelector('select').value; return v ? Number(v) : null; };
    Z.dialog(e ? 'Buchung ändern' : 'Zeit nachtragen', (close) => h('form', { class: 'sect', onsubmit: async (ev) => {
      ev.preventDefault();
      const b = ev.submitter; if (b) b.disabled = true;
      try {
        if (e) {
          await Z.patch(`${base()}/entries/${e.id}`, { date: dIn.value, start: sIn.value, end: eIn.value || null, note: nIn.value, pause: pIn.value === '' ? '' : Number(pIn.value), ...(aSel ? { areaId: aVal() } : {}) });
        } else {
          const payload = { ...subj, date: dIn.value, start: sIn.value, end: eIn.value, note: nIn.value, areaId: aVal() };
          if (pIn.value !== '') payload.pause = Number(pIn.value);
          const r = await Z.post(`${base()}/entries`, payload);
          Z.toast(`Gespeichert: ${Z.hm(r.entry.netMin)} h, Pause ${r.entry.pauseMin} Min`);
          Z.month = r.entry.date.slice(0, 7);
        }
        close(); reload();
      } catch (err) { Z.toast(err.message, true); } finally { if (b) b.disabled = false; }
    } },
      h('div', { class: 'form' }, h('label', {}, 'Datum', dIn), h('label', {}, 'Von', sIn), h('label', {}, 'Bis', eIn), h('label', {}, 'Pause (Min)', pIn)),
      aSel, nIn,
      h('p', { class: 'field-note' }, 'Pause leer lassen = automatisch nach den Regeln, 0 = keine Pause.'),
      h('div', { class: 'row end' }, h('button', { class: 'btn ghost', type: 'button', onclick: close }, 'Abbrechen'), h('button', { class: 'btn', type: 'submit' }, 'Speichern'))));
  }

  function entryRow(e, canEdit, subj, reload) {
    const info = [];
    if (e.endDate && e.endDate !== e.date) info.push('endet am ' + Z.dateDE(e.endDate));
    if (e.open) info.push('läuft noch');
    else info.push(`Pause ${e.pauseMin} Min${e.pauseAuto ? ' (auto)' : ''}`);
    if (e.areaId) info.push(Z.areaName(e.areaId) || 'Bereich');
    info.push(SRC[e.source] || e.source);
    if (e.late) info.push(`${e.lateDays} Tage später erfasst`);
    if (e.note) info.push(e.note);
    const edit = canEdit && !e.locked;
    return h(edit ? 'button' : 'div', { class: 'entry' + (edit ? ' tap' : '') + (e.late ? ' late' : ''), type: edit ? 'button' : null, onclick: edit ? () => entryMenu(e, subj, reload) : null },
      h('span', { class: 'd' }, Z.dayShort(e.date)),
      h('span', { class: 't' }, `${e.start}–${e.end || '…'}`),
      h('b', { class: 'n' }, e.open ? '' : Z.hm(e.netMin)),
      h('span', { class: 'sub i' }, info.join(' · ')));
  }

  function entryMenu(e, subj, reload) {
    Z.dialog(`${Z.dayShort(e.date)} ${e.start}–${e.end || '…'}`, (close) => h('div', { class: 'sect' },
      h('button', { class: 'btn', type: 'button', onclick: () => { close(); entryDialog(e, subj, reload); } }, 'Ändern'),
      h('button', { class: 'btn ghost danger-text', type: 'button', onclick: Z.act(async () => {
        if (!Z.confirm(`Buchung vom ${Z.dateDE(e.date)} wirklich löschen?`)) return;
        await Z.del(`${base()}/entries/${e.id}`); close(); reload();
      }) }, 'Löschen'),
      h('button', { class: 'btn link', type: 'button', onclick: close }, 'Abbrechen')));
  }

  /* ---------- Monat ---------- */
  /** opts: { personId, title, back } – mit personId sieht die Verwaltung die Zeiten einer anderen Person. */
  async function monthInto(body, opts) {
    const other = opts.personId && opts.personId !== Z.me.person.id;
    const person = other ? `&person=${opts.personId}` : '';
    const raw = await loadState(`${base()}/state?month=${Z.month}${person}`, !other);
    const st = other ? raw : withQueue(raw);
    const reload = () => monthInto(body, opts);
    const locked = !!st.sentAt && Z.org().role !== 'admin';
    const kimai = st.entries.some((e) => e.locked);
    const subj = other ? { person: opts.personId } : {};
    const t = st.totals;
    Z.mount(body,
      opts.back ? h('button', { class: 'btn link back', onclick: opts.back }, '‹ Zurück') : null,
      other ? null : clockCard(st, reload),
      other ? null : planBox(st, reload),
      h('section', { class: 'card sect' },
        h('div', { class: 'row spread' }, h('h2', {}, opts.title || 'Meine Zeiten'), Z.monthNav(reload)),
        h('div', { class: 'stat' },
          h('div', {}, h('span', { class: 'sub' }, 'Netto'), h('b', {}, Z.hm(t.netMin) + ' h')),
          h('div', {}, h('span', { class: 'sub' }, 'Dezimal'), h('b', {}, Z.dec(t.netMin))),
          h('div', {}, h('span', { class: 'sub' }, 'Tage'), h('b', {}, t.days))),
        st.sentAt ? h('div', { class: 'okbox small' }, `Am ${Z.stamp(st.sentAt)} an die Lohnbuchhaltung gesendet.${locked ? ' Änderungen nur noch über die Verwaltung.' : ' Änderungen werden protokolliert.'}`) : null,
        kimai ? h('div', { class: 'warnbox small' }, 'Diese Zeiten kommen aus Kimai und sind hier nur lesbar.') : null,
        h('div', { class: 'list' }, st.entries.length ? st.entries.map((e) => entryRow(e, !locked, subj, reload)) : h('p', { class: 'sub' }, 'Noch keine Buchungen in diesem Monat.')),
        h('div', { class: 'row' },
          h('button', { class: 'btn ghost', disabled: locked || kimai, onclick: () => entryDialog(null, subj, reload) }, '+ Zeit nachtragen'),
          h('button', { class: 'btn ghost', onclick: Z.act(() => Z.download(`${base()}/export/pdf?month=${Z.month}${person}`)) }, 'PDF'))));
  }

  Z.views.zeit = (body) => monthInto(body, {});
  Z.timesFor = monthInto;
})();

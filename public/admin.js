'use strict';
/* Verwaltung einer Firma: Monat & Versand, Team. */
(function () {
  const { h } = Z;
  const o = () => `/api/o/${Z.orgId}`;

  /* ================= Monat ================= */
  Z.views.monat = async function overview(body) {
    const ov = await Z.get(`${o()}/admin/overview?month=${Z.month}`);
    const redraw = () => overview(body);
    const openPerson = (p) => Z.timesFor(body, { personId: p.id, title: p.name, back: redraw }).catch((e) => Z.toast(e.message, true));
    const sendNow = Z.act(async () => {
      if (!Z.confirm(`Die Nachweise für ${Z.monthName(ov.month)} jetzt an ${ov.recipients.join(', ')} senden?\n\nDanach ist der Monat für die Mitarbeiter gesperrt.`)) return;
      const r = await Z.post(`${o()}/admin/send`, { month: ov.month });
      if (r.ok) Z.toast(`Gesendet: ${r.sent.length} Nachweis(e)`); else Z.toast(r.problems && r.problems.length ? r.problems.join(' ') : (r.error || 'Senden fehlgeschlagen'), true);
      redraw();
    });
    const rows = ov.people.map((p) => h('tr', { class: 'tap', onclick: () => openPerson(p) },
      h('td', {}, h('b', {}, p.name), p.noExport ? h('span', { class: 'pill inline', title: 'Nicht an die Lohnbuchhaltung' }, 'kein Versand') : p.totals.open ? h('span', { class: 'pill warn inline' }, 'offen') : p.sentAt ? h('span', { class: 'pill inline' }, 'gesendet') : null,
        p.earn ? h('div', { class: 'small ' + (p.earn.level === 'over' ? 'bad-text' : p.earn.level === 'warn' ? 'warn' : 'sub'), title: p.earn.text },
          Z.euro0(p.earn.cents), p.earn.planCents ? ` (+${Z.euro0(p.earn.planCents)} Plan)` : '', Z.earnPill(p.earn)) : null),
      h('td', { class: 'r' }, Z.hm(p.totals.netMin)), h('td', { class: 'r' }, Z.dec(p.totals.netMin)), h('td', { class: 'r' }, p.totals.days),
      h('td', { class: 'r' }, h('button', { class: 'btn ghost small', onclick: Z.act(async (ev) => { ev.stopPropagation(); await Z.download(`${o()}/time/export/pdf?month=${ov.month}&person=${p.id}`); }) }, 'PDF'))));
    Z.mount(body,
      h('section', { class: 'card sect' },
        h('div', { class: 'row spread' }, h('h2', {}, 'Monatsübersicht'), Z.monthNav(redraw)),
        ov.problems.length ? h('div', { class: 'warnbox' }, ov.problems.map((p) => h('div', {}, p))) : h('div', { class: 'okbox small' }, `Bereit zum Versand an ${ov.recipients.join(', ')}.`),
        ov.kimaiMissing.length ? h('div', { class: 'warnbox small' }, h('b', {}, 'In Kimai gibt es Zeiten, die hier fehlen: '), ov.kimaiMissing.join(', '), '. Zuordnen unter Einstellungen → Kimai → „Kimai-Benutzer laden“.') : null,
        ov.open.length ? h('div', { class: 'badbox small' }, 'Noch nicht beendet: ', ov.open.map((e) => `${e.name} (${Z.dayShort(e.date)} ab ${e.start})`).join(', ')) : null,
        h('div', { class: 'scroll' }, h('table', { class: 't' },
          h('thead', {}, h('tr', {}, ['Person', 'Std:Min', 'Dezimal', 'Tage', ''].map((x, i) => h('th', { class: i ? 'r' : '' }, x)))),
          h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: 5, class: 'sub' }, 'Keine Buchungen in diesem Monat.'))),
          rows.length ? h('tfoot', {}, h('tr', {}, h('td', {}, h('b', {}, 'Summe')), h('td', { class: 'r' }, h('b', {}, Z.hm(ov.totalMin))), h('td', { class: 'r' }, h('b', {}, Z.dec(ov.totalMin))), h('td', {}), h('td', {}))) : null)),
        h('p', { class: 'field-note' }, 'Auf eine Person tippen, um ihre Zeiten anzusehen oder zu korrigieren.',
          ov.people.some((p) => p.earn) ? ' Verdienst = Arbeitszeit × Stundenlohn (ohne Zuschläge und Einmalzahlungen).' : ''),
        ov.people.filter((p) => p.earn && p.earn.level !== 'ok' && p.earn.level !== 'none').map((p) => h('div', { class: p.earn.level === 'over' ? 'badbox small' : 'warnbox small' }, h('b', {}, p.name + ': '), p.earn.text)),
        h('div', { class: 'row' },
          h('button', { class: 'btn', disabled: !!ov.problems.length, onclick: sendNow }, 'An Lohnbuchhaltung senden'),
          h('button', { class: 'btn ghost', onclick: Z.act(() => Z.download(`${o()}/admin/export/zip?month=${ov.month}`)) }, 'Alle PDFs (ZIP)'),
          h('button', { class: 'btn ghost', onclick: Z.act(() => Z.download(`${o()}/admin/export/summen?month=${ov.month}`)) }, 'Summen (CSV)'),
          h('button', { class: 'btn ghost', onclick: Z.act(() => Z.download(`${o()}/admin/export/csv?month=${ov.month}`)) }, 'Buchungen (CSV)'),
          ov.datev ? h('button', { class: 'btn ghost', onclick: Z.act(() => Z.download(`${o()}/admin/export/datev?month=${ov.month}`)) }, 'DATEV') : null,
          h('button', { class: 'btn link', onclick: Z.act(async () => { const r = await Z.post(`${o()}/admin/recompute-breaks`, { month: ov.month }); Z.toast(`${r.changed} automatische Pausen neu berechnet`); redraw(); }) }, 'Pausen neu berechnen'))),
      ov.sends.length ? h('details', { class: 'card' }, h('summary', {}, `Versandprotokoll (${ov.sends.length})`),
        h('div', { class: 'scroll' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Zeit', 'Monat', 'Art', 'Person', 'Status', 'Hinweis'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ov.sends.map((s) => h('tr', {}, h('td', {}, Z.stamp(s.ts)), h('td', {}, s.month), h('td', {}, s.origin), h('td', {}, s.person || 'alle'), h('td', {}, s.status), h('td', { class: 'small' }, s.detail || ''))))))) : null);
  };

  /* ================= Team ================= */
  let meta = {}; let teamFilter = 0;
  Z.views.team = async function team(body, sub, pre) {
    if (!pre) meta = await Z.get(`${o()}/admin/members`);
    const people = pre || meta.people;
    const redraw = (r) => team(body, sub, r && r.people);
    const lead = meta.leadLabel || 'Schichtleitung';
    const org = Z.org(); const isSuper = Z.me.person.isSuper;
    const status = (p) => [
      p.oidc ? 'Pocket ID verknüpft' : 'noch nie mit Pocket ID angemeldet',
      p.lastSeen ? 'zuletzt ' + Z.stamp(p.lastSeen) : '',
    ].filter(Boolean).join(' · ');

    const editPerson = (p) => Z.dialog(p.name, (close) => {
      const nameIn = h('input', { type: 'text', value: p.name, maxlength: 80, class: 'wide' });
      const patch = async (b) => { const r = await Z.patch(`${o()}/admin/members/${p.id}`, b); redraw(r); return r; };
      const cur = p.wages.find((w) => w.fromMonth <= Z.me.today.slice(0, 7)) || p.wages[p.wages.length - 1];
      const wageIn = h('input', { type: 'text', inputmode: 'decimal', class: 'narrow', value: cur ? (cur.cents / 100).toFixed(2).replace('.', ',') : '', placeholder: 'z. B. 15,00' });
      const fromIn = h('input', { type: 'month', value: Z.me.today.slice(0, 7) });
      const pnrIn = h('input', { type: 'text', inputmode: 'numeric', maxlength: 5, class: 'narrow', value: p.pnr || '', placeholder: 'z. B. 1001' });
      const wageCard = h('div', { class: 'sect tight' },
        h('h4', {}, 'Lohn'),
        h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Stundenlohn (€)', wageIn), h('label', { class: 'field' }, 'gilt ab', fromIn)),
        h('label', { class: 'field' }, 'Personalnummer (für DATEV, optional)', pnrIn),
        Z.chk(p.minijob, `Minijob – Verdienstgrenze überwachen (${Z.euro(meta.limit).replace(',00', '')} im Monat)`, Z.act(async (ev) => { await patch({ minijob: ev.target.checked }); })),
        p.earn ? h('div', { class: p.earn.level === 'over' || p.earn.belowMin ? 'badbox small' : p.earn.level === 'warn' ? 'warnbox small' : 'note small' }, p.earn.text) : null,
        p.wages.length > 1 ? h('p', { class: 'field-note' }, 'Bisher: ', p.wages.map((w) => `${Z.euro(w.cents)} ab ${Z.monthName(w.fromMonth)}`).join(' · ')) : null,
        h('p', { class: 'field-note' }, 'Freiwillig. Mit Stundenlohn zeigt die App den Verdienst und warnt vor der Minijob-Grenze – auch schon beim Einteilen. Leer lassen = keine Lohnangabe.'));
      return h('div', { class: 'sect' },
        h('label', { class: 'field' }, 'Name (genau wie in Pocket ID)', nameIn),
        h('div', { class: 'sect tight' },
          Z.chk(p.active, 'Aktiv (kann sich anmelden und stempeln)', Z.act(async (ev) => { await patch({ active: ev.target.checked }); })),
          org.planner ? Z.chk(p.hanger, `${lead} (kann eine Schicht leiten)`, Z.act(async (ev) => { await patch({ hanger: ev.target.checked }); })) : null,
          org.planner ? Z.chk(p.anreise === 'hof', 'Startet am Betrieb (beginnt bei Bereichen mit Vorlauf früher)', Z.act(async (ev) => { await patch({ anreise: ev.target.checked ? 'hof' : 'direkt' }); })) : null,
          isSuper ? Z.chk(p.role === 'admin', 'Admin dieser Firma (Monat, Team, Einstellungen)', Z.act(async (ev) => { await patch({ role: ev.target.checked ? 'admin' : 'mitarbeiter' }); })) : null,
          Z.chk(p.noExport, 'Nicht an die Lohnbuchhaltung (z. B. Inhaber, Familie) – fehlt in Versand, ZIP, CSV und DATEV', Z.act(async (ev) => { await patch({ noExport: ev.target.checked }); }))),
        org.areas.length ? h('div', { class: 'sect tight' },
          h('h4', {}, 'Teams'),
          h('p', { class: 'field-note' }, 'In welchen Bereichen arbeitet die Person? Sie sieht im Plan nur deren Schichten, wählt beim Stempeln nur diese Bereiche und wird nur dort eingeteilt. Nichts angehakt = alle Bereiche.'),
          h('div', { class: 'chips' }, org.areas.map((a) => Z.chk(p.areas.includes(a.id), a.name, Z.act(async (ev) => {
            const next = ev.target.checked ? [...p.areas, a.id] : p.areas.filter((x) => x !== a.id);
            p.areas = next; await patch({ areas: next });
          }))))) : null,
        wageCard,
        h('div', { class: 'row spread' },
          h('button', { class: 'btn link danger-text', type: 'button', onclick: Z.act(async () => { if (!Z.confirm(`${p.name} aus der Firma entfernen?`)) return; redraw(await Z.del(`${o()}/admin/members/${p.id}`)); close(); }) }, 'Entfernen'),
          h('div', { class: 'row' },
            h('button', { class: 'btn ghost', type: 'button', onclick: close }, 'Schließen'),
            h('button', { class: 'btn', type: 'button', onclick: Z.act(async () => {
              const b = {};
              if (nameIn.value.trim() !== p.name) b.name = nameIn.value;
              if (pnrIn.value.trim() !== (p.pnr || '')) b.pnr = pnrIn.value.trim();
              const w = wageIn.value.trim(); const old = cur ? (cur.cents / 100).toFixed(2).replace('.', ',') : '';
              if (w !== old || (w && fromIn.value !== Z.me.today.slice(0, 7))) { b.wage = w || null; b.wageFrom = fromIn.value; }
              if (Object.keys(b).length) await patch(b);
              close();
            }) }, 'Speichern'))));
    });

    const nameIn = h('input', { type: 'text', class: 'wide', maxlength: 80, placeholder: 'Vor- und Nachname, wie in Pocket ID' });
    const add = Z.act(async () => {
      const list = nameIn.value.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
      if (!list.length) { Z.toast('Bitte einen Namen eingeben', true); return; }
      nameIn.value = ''; redraw(await Z.post(`${o()}/admin/members`, { names: list })); Z.toast('Hinzugefügt');
    });
    nameIn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); add({ currentTarget: addBtn }); } });
    const addBtn = h('button', { class: 'btn', onclick: add }, 'Hinzufügen');
    const mine = people.some((p) => p.id === Z.me.person.id);
    if (!org.areas.some((a) => a.id === teamFilter)) teamFilter = 0;
    const list = people.filter((p) => !teamFilter || !p.areas.length || p.areas.includes(teamFilter)).sort((a, b) => b.active - a.active);
    const areaNames = (p) => (p.areas.length && org.areas.length > 1 ? p.areas.map((id) => Z.areaName(id)).filter(Boolean).join(', ') : '');

    let existing = null;
    if (isSuper) {
      const all = await Z.get('/api/super/persons');
      const free = all.filter((x) => x.active && !people.some((m) => m.id === x.id));
      if (free.length) {
        const sel = h('select', {}, h('option', { value: '' }, 'Vorhandene Person wählen …'), free.map((x) => h('option', { value: x.id }, x.name)));
        existing = h('div', { class: 'row' }, sel, h('button', { class: 'btn ghost', onclick: Z.act(async () => { if (!sel.value) return; redraw(await Z.post(`${o()}/admin/members`, { personId: Number(sel.value) })); }) }, 'Aufnehmen'));
      }
    }

    Z.mount(body,
      h('section', { class: 'card sect' },
        h('div', { class: 'row spread' }, h('h2', {}, `Team (${list.filter((p) => p.active).length})`)),
        org.areas.length > 1 ? Z.seg([[0, 'Alle']].concat(org.areas.map((a) => [a.id, a.name])), teamFilter, (k) => { teamFilter = k; redraw({ people }); }) : null,
        list.length ? h('div', { class: 'list' }, list.map((p) => h('button', { class: 'person tap' + (p.active ? '' : ' off'), type: 'button', onclick: () => editPerson(p) },
          h('span', { class: 'nm' }, h('b', {}, p.name),
            p.role === 'admin' ? h('span', { class: 'pill inline' }, 'Admin') : null,
            !p.active ? h('span', { class: 'pill inline' }, 'inaktiv') : null,
            org.planner && p.hanger ? h('span', { class: 'pill inline' }, lead) : null,
            p.noExport ? h('span', { class: 'pill inline' }, 'kein Versand') : null,
            p.earn && p.earn.belowMin ? h('span', { class: 'pill bad inline' }, 'unter Mindestlohn') : Z.earnPill(p.earn)),
          h('span', { class: 'sub small' }, areaNames(p) ? areaNames(p) + ' · ' : '', status(p), p.earn ? ` · ${Z.euro(p.earn.cents)} diesen Monat` : ''),
          h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')))) : h('p', { class: 'sub' }, 'Noch keine Mitarbeiter.')),
      h('section', { class: 'card sect' },
        h('h3', {}, 'Mitarbeiter hinzufügen'),
        h('p', { class: 'sub small' }, 'Lege den Namen hier an. Meldet sich die Person zum ersten Mal mit Pocket ID an, wird sie über den Namen zugeordnet. Klappt das nicht, erscheint sie beim Betreiber unter Einstellungen → Anmeldung.'),
        h('div', { class: 'row nowrap' }, nameIn, addBtn),
        existing,
        !mine ? h('button', { class: 'btn link', onclick: Z.act(async () => { await Z.post(`${o()}/admin/members`, { self: true }); await Z.refreshMe(); Z.render(); }) }, 'Mich selbst als Mitarbeiter eintragen (um selbst zu stempeln)') : null));
  };
})();

import {
  h, api, fmtDate, fullName, personLink, today, toast, field, input, dateInput, select, checkbox, values,
  dialog, confirmDialog, personPicker, table, row, card,
} from './lib.js';

/** Encodes a holder as "p:<id>" or "i:<id>" for use in a select. */
const holderKey = (s) => (s.inhaber_person_id ? `p:${s.inhaber_person_id}` : `i:${s.inhaber_institution_id}`);
const holderBody = (key) => {
  const [type, id] = key.split(':');
  return { [type === 'p' ? 'inhaber_person_id' : 'inhaber_institution_id']: Number(id) };
};

/** Select with parents and institutions, plus a search for any other person. */
function holderPicker(kind, parents, institutions) {
  const picker = personPicker('Andere Person suchen', [kind.id]);
  const control = h('select', { required: true },
    h('option', { value: '' }, 'Bitte wählen'),
    parents.length > 0 && h('optgroup', { label: 'Eltern' },
      parents.map((p) => h('option', { value: `p:${p.id}` }, fullName(p)))),
    institutions.length > 0 && h('optgroup', { label: 'Institutionen' },
      institutions.map((i) => h('option', { value: `i:${i.id}` }, i.name))),
    h('option', { value: 'other' }, 'Andere Person …'));
  const update = () => { picker.style.display = control.value === 'other' ? '' : 'none'; };
  control.addEventListener('change', update);
  update();
  return {
    el: h('div', { class: 'grid' }, field('Inhaber', control), picker),
    body() {
      if (control.value !== 'other') return holderBody(control.value);
      if (!picker.selected) throw new Error('Bitte eine Person aus der Trefferliste auswählen.');
      return { inhaber_person_id: picker.selected };
    },
  };
}

export async function custodyTab(data, lookup, refresh) {
  const { person, verwandte, sorge_fuer: caresFor, inhaber_von: holds } = data;
  const base = `/personen/${person.id}/sorgerecht`;
  const { heute, historie, fehlend } = await api('GET', base);
  const done = (message) => async () => { toast(message); await refresh(); };
  const kind_id = person.id;
  const parents = verwandte.filter((v) => v.beziehung === 'Elternteil');
  const minor = person.alter_jahre === null || person.alter_jahre < 18;

  const areas = (value) => select('bereich_code', 'Bereich',
    lookup.bereiche.map((b) => [b.code, b.bezeichnung]), value ?? 'SORGE');
  const grounds = (value) => select('rechtsgrundlage_code', 'Rechtsgrundlage',
    [['', 'Bitte wählen'], ...lookup.rechtsgrundlagen.map((r) => [r.code, `${r.bezeichnung} (${r.norm})`])],
    value ?? '', { required: true });
  const fileNumber = (value) => input('aktenzeichen', 'Aktenzeichen', value);
  const currentHolders = [...new Map(historie.map((s) => [holderKey(s), s.inhaber]))];

  const fromBirth = () => dialog({
    title: 'Gemeinsames Sorgerecht ab Geburt',
    onsubmit: (f) => api('POST', '/sorgerecht/eltern', { kind_id, ...values(f) }),
    done: done('Sorgerecht eingetragen.'),
  }, h('p', {}, `${parents.map(fullName).join(' und ')} erhalten ab ${fmtDate(person.geburtsdatum)} die gesamte elterliche Sorge.`),
  h('div', { class: 'grid' }, grounds('EHE_GEBURT')));

  const grant = () => {
    const who = holderPicker(person, parents, lookup.institutionen);
    dialog({
      title: 'Sorgerecht eintragen',
      onsubmit: (f) => api('POST', '/sorgerecht', { kind_id, ...values(f), ...who.body(), ruht: f.elements.ruht.checked }),
      done: done('Sorgerecht eingetragen.'),
    }, h('p', { class: 'notice' }, 'Fügt einen Eintrag hinzu. Bestehendes Sorgerecht anderer bleibt unverändert.'),
    who.el, h('div', { class: 'grid' }, areas(), grounds()),
    h('div', { class: 'grid' }, dateInput('gueltig_ab', 'Gültig ab', person.geburtsdatum, { required: true }),
      dateInput('gueltig_bis', 'Letzter Tag (leer = unbefristet)')),
    h('div', { class: 'grid' }, fileNumber()), h('fieldset', {}, checkbox('ruht', 'Ruht')));
  };

  const transfer = () => {
    const who = holderPicker(person, parents, lookup.institutionen);
    dialog({
      title: 'Bereich übertragen',
      submit: 'Übertragen',
      onsubmit: (f) => api('POST', '/sorgerecht/uebertragen', { kind_id, ...values(f), ...who.body() }),
      done: done('Bereich übertragen.'),
    }, h('p', { class: 'notice' }, 'Der neue Inhaber hat den Bereich ab dem Stichtag allein. Alle anderen verlieren ihn, ihre übrigen Bereiche bleiben.'),
    who.el, h('div', { class: 'grid' }, areas('AUFENTHALT'), grounds()),
    h('div', { class: 'grid' }, dateInput('ab', 'Ab', today(), { required: true }), fileNumber()));
  };

  const withdraw = () => dialog({
    title: 'Bereich entziehen',
    submit: 'Entziehen',
    danger: true,
    onsubmit: (f) => {
      const { inhaber, ...rest } = values(f);
      return api('POST', '/sorgerecht/entziehen',
        { kind_id, ...rest, ...(inhaber === 'alle' ? { alle: true } : holderBody(inhaber)) });
    },
    done: done('Bereich entzogen.'),
  }, h('div', { class: 'grid' },
    select('inhaber', 'Inhaber', [['', 'Bitte wählen'], ...currentHolders, ['alle', 'Alle Inhaber']], '', { required: true }),
    areas('GESUNDHEIT'), dateInput('ab', 'Ab', today(), { required: true })),
  h('p', { class: 'notice' }, 'Die übrigen Bereiche bleiben beim Inhaber, der bisherige Stand bleibt in der Historie. Einträge, die erst ab dem Stichtag beginnen, werden ersetzt.'));

  const suspend = () => dialog({
    title: 'Ruhen des Sorgerechts',
    onsubmit: (f) => {
      const { inhaber, ab, ruht } = values(f);
      return api('POST', '/sorgerecht/ruhen', { kind_id, ab, ruht: ruht === 'ja', ...holderBody(inhaber) });
    },
    done: done('Gespeichert.'),
  }, h('div', { class: 'grid' },
    select('inhaber', 'Inhaber', [['', 'Bitte wählen'], ...currentHolders], '', { required: true }),
    select('ruht', 'Ab dem Stichtag', [['ja', 'ruht das Sorgerecht'], ['nein', 'lebt es wieder auf']]),
    dateInput('ab', 'Stichtag', today(), { required: true })),
  h('p', { class: 'notice' }, 'Gilt für alle Bereiche dieses Inhabers beim Kind.'));

  const edit = (s) => dialog({
    title: `Eintrag berichtigen: ${s.inhaber}`,
    onsubmit: (f) => api('PUT', `/sorgerecht/${s.id}`, { ...values(f), ruht: f.elements.ruht.checked }),
    done: done('Eintrag berichtigt.'),
  }, h('p', { class: 'notice' }, 'Nur für Eingabefehler. Bei neuer Rechtslage bitte übertragen, entziehen oder ruhen lassen, damit die Historie stimmt.'),
  h('div', { class: 'grid' }, areas(s.bereich_code), grounds(s.rechtsgrundlage_code)),
  h('div', { class: 'grid' }, dateInput('gueltig_ab', 'Gültig ab', s.gueltig_ab, { required: true }),
    dateInput('gueltig_bis', 'Letzter Tag (leer = unbefristet)', s.gueltig_bis)),
  h('div', { class: 'grid' }, fileNumber(s.aktenzeichen)), h('fieldset', {}, checkbox('ruht', 'Ruht', s.ruht)));

  const remove = (s) => confirmDialog('Eintrag löschen?', h('p', {},
    `${s.bereich} bei ${s.inhaber}, ab ${fmtDate(s.gueltig_ab)}. Der Eintrag verschwindet auch aus der Historie.`),
  () => api('DELETE', `/sorgerecht/${s.id}`), done('Eintrag gelöscht.'));

  // Custody on a chosen date
  const onDate = h('div');
  const picked = h('input', { type: 'date', value: today(), required: true, max: '9999-12-31' });
  let run = 0;
  const loadDate = async () => {
    if (!picked.value) return;
    const current = ++run;
    let content;
    try {
      const { stichtag } = await api('GET', `${base}?tag=${picked.value}`);
      content = stichtag.length
        ? table(['Inhaber', 'Bereich', 'Ausübung'], stichtag.map((s) => row(s.inhaber, s.bereich, s.ausuebung)))
        : h('p', { class: 'muted' }, 'An diesem Tag übt niemand Sorgerecht aus.');
    } catch (err) {
      content = h('p', { class: 'error', role: 'alert' }, err.message);
    }
    if (current === run) onDate.replaceChildren(content);
  };
  picked.addEventListener('change', loadDate);

  const holderCell = (s) => (s.inhaber_person_id
    ? h('a', { href: `#/person/${s.inhaber_person_id}/sorgerecht` }, s.inhaber) : s.inhaber);

  const asChild = [
    card(`Sorgerecht für ${fullName(person)} heute`, [
      parents.length === 2 && person.geburtsdatum && !historie.length
        && h('button', { class: 'primary', onclick: fromBirth }, 'Beide Eltern ab Geburt'),
      h('button', { onclick: grant }, 'Eintragen'),
      h('button', { onclick: transfer }, 'Übertragen'),
      historie.length > 0 && [h('button', { onclick: withdraw }, 'Entziehen'), h('button', { onclick: suspend }, 'Ruhen')],
    ],
    fehlend && h('p', { class: 'error' }, `Heute übt niemand aus: ${fehlend}.`),
    heute.length
      ? table(['Inhaber', 'Umfang', 'Allein', 'Gemeinsam'], heute.map((s) =>
        row(holderCell(s), s.umfang, s.allein ?? '', s.gemeinsam ?? '')))
      : h('p', { class: 'muted' }, minor ? 'Kein aktuelles Sorgerecht.' : 'Volljährig, daher kein aktuelles Sorgerecht.')),
    historie.length > 0 && card('Stand an einem Stichtag', null,
      h('div', { class: 'grid search' }, field('Stichtag', picked)), onDate),
    historie.length > 0 && card('Historie', null,
      table(['Inhaber', 'Bereich', 'Zeitraum', 'Rechtsgrundlage', 'Aktenzeichen', ''], historie.map((s) => row(
        holderCell(s), [s.bereich, s.ruht && [' ', h('span', { class: 'tag' }, 'ruht')]].filter(Boolean),
        h('td', { class: 'nowrap' }, `${fmtDate(s.gueltig_ab)} – ${s.gueltig_bis ? fmtDate(s.gueltig_bis) : 'unbefristet'}`),
        h('span', { title: s.rechtsgrundlage }, s.norm), s.aktenzeichen ?? '',
        h('div', { class: 'actions' },
          h('button', { class: 'small', onclick: () => edit(s) }, 'Berichtigen'),
          h('button', { class: 'small danger', onclick: () => remove(s) }, 'Löschen')))))),
  ];

  const asHolder = holds.length > 0 && card(`${fullName(person)} als Inhaber`, null,
    caresFor.length
      ? table(['Kind', 'Umfang heute', 'Allein', 'Gemeinsam'], caresFor.map((k) =>
        row(personLink(k, 'sorgerecht'), k.umfang, k.allein ?? '', k.gemeinsam ?? '')))
      : h('p', { class: 'muted' }, 'Heute für kein Kind sorgeberechtigt.'),
    h('details', {}, h('summary', {}, `Alle Einträge (${holds.length})`),
      table(['Kind', 'Bereich', 'Zeitraum'], holds.map((s) => row(
        h('a', { href: `#/person/${s.kind_id}/sorgerecht` }, s.kind),
        [s.bereich, s.ruht && [' ', h('span', { class: 'tag' }, 'ruht')]].filter(Boolean),
        h('td', { class: 'nowrap' }, `${fmtDate(s.gueltig_ab)} – ${s.gueltig_bis ? fmtDate(s.gueltig_bis) : 'unbefristet'}`))))));

  if (historie.length) await loadDate();
  // For adults the role as holder matters more, so it comes first.
  return (minor ? [...asChild, asHolder] : [asHolder, ...asChild]).filter(Boolean);
}

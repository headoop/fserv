import {
  h, api, fmtDate, fullName, fmtAddress, fmtLife, personLink, toast, field, input, dateInput, select, checkbox,
  addressFields, readAddress, form, dialog, confirmDialog, personPicker, table, row, card, departmentSelect,
} from './lib.js';
import { custodyTab } from './custody.js';

// --- List ------------------------------------------------------------------

let lastSearch = '';

export async function peoplePage() {
  const result = h('div');
  let run = 0;
  async function load() {
    const current = ++run;
    let content;
    try {
      const people = await api('GET', `/personen?q=${encodeURIComponent(lastSearch)}`);
      if (people.length) {
        content = [
          table(['Name', 'Geboren', 'Alter', 'Anschrift', 'Staatsangehörigkeit'], people.map((p) => row(
            h('a', { href: `#/person/${p.id}` }, `${p.nachname}, ${p.vorname}`),
            h('td', { class: 'nowrap' }, fmtDate(p.geburtsdatum)),
            h('td', { class: 'nowrap' }, p.sterbedatum ? `† ${fmtDate(p.sterbedatum)}` : p.alter_jahre ?? ''),
            fmtAddress(p), p.staatsangehoerigkeiten ?? '')), 'list'),
          people.length === 500 && h('p', { class: 'muted' }, 'Nur die ersten 500 Treffer. Bitte Suche eingrenzen.'),
        ];
      } else {
        content = [h('p', { class: 'muted' }, lastSearch.trim()
          ? 'Keine Person gefunden.' : 'Noch keine Personen erfasst. Lege die erste mit „Neue Person“ an.')];
      }
    } catch (err) {
      content = [h('p', { class: 'error', role: 'alert' }, err.message)];
    }
    if (current === run) result.replaceChildren(...content.filter(Boolean));
  }
  const search = h('input', {
    type: 'search', value: lastSearch, placeholder: 'Vor- oder Nachname',
    oninput: (e) => { lastSearch = e.target.value; load(); },
  });
  await load();
  return [
    h('div', { class: 'head' }, h('h1', {}, 'Personen'),
      h('a', { class: 'button primary', href: '#/person/neu' }, 'Neue Person')),
    h('div', { class: 'card' }, h('div', { class: 'grid search' }, field('Suche', search)), result),
  ];
}

// --- Person form -----------------------------------------------------------

const MIG = { true: true, false: false };

const personFields = (p, staaten) => [
  h('div', { class: 'grid' },
    input('vorname', 'Vorname', p.vorname, { required: true }),
    input('weitere_vornamen', 'Weitere Vornamen', p.weitere_vornamen),
    input('nachname', 'Nachname', p.nachname, { required: true })),
  h('div', { class: 'grid' },
    dateInput('geburtsdatum', 'Geburtsdatum (leer = unbekannt)', p.geburtsdatum),
    dateInput('sterbedatum', 'Sterbedatum', p.sterbedatum)),
  h('div', { class: 'grid' },
    select('geschlecht', 'Geschlecht',
      [['', 'keine Angabe'], ['w', 'weiblich'], ['m', 'männlich'], ['d', 'divers']], p.geschlecht ?? ''),
    select('migrationshintergrund', 'Migrationshintergrund',
      [['', 'nicht erhoben'], ['true', 'ja'], ['false', 'nein']], String(p.migrationshintergrund ?? ''))),
  h('fieldset', {}, h('legend', {}, 'Staatsangehörigkeiten'),
    h('div', { class: 'checks' }, staaten.map((s) =>
      checkbox('staaten', s.name, p.staaten?.includes(s.code), { value: s.code })))),
];

/** Fields for a person that does not exist yet, including the address. */
export const newPersonFields = (staaten) => [
  personFields({}, staaten),
  h('fieldset', {}, h('legend', {}, 'Anschrift (kann leer bleiben)'), addressFields({}, false)),
];

export function readPerson(f) {
  const data = new FormData(f);
  const get = (k) => data.get(k);
  return {
    vorname: get('vorname'), weitere_vornamen: get('weitere_vornamen'), nachname: get('nachname'),
    geburtsdatum: get('geburtsdatum'), sterbedatum: get('sterbedatum'), geschlecht: get('geschlecht'),
    migrationshintergrund: MIG[get('migrationshintergrund')] ?? null, staaten: data.getAll('staaten'),
  };
}

export const guarded = (el) => { el.setAttribute('data-guard', ''); return el; };
export const saved = (el) => el.dispatchEvent(new CustomEvent('saved', { bubbles: true }));

export async function newPersonPage() {
  const { staaten } = await api('GET', '/stammdaten');
  return [
    h('div', { class: 'head' }, h('h1', {}, 'Neue Person')),
    h('div', { class: 'card' }, guarded(form({
      submit: 'Person anlegen',
      extra: h('a', { class: 'button', href: '#/personen' }, 'Abbrechen'),
      onsubmit: async (f) => {
        const { id } = await api('POST', '/personen', { ...readPerson(f), anschrift: readAddress(f) });
        saved(f);
        toast('Person angelegt.');
        location.hash = `#/person/${id}`;
      },
    }, newPersonFields(staaten)))),
  ];
}

// --- Person page -----------------------------------------------------------

const TABS = { daten: 'Daten', verwandte: 'Verwandte', sorgerecht: 'Sorgerecht' };

export async function personPage(id, tab, refresh) {
  const [data, lookup] = await Promise.all([api('GET', `/personen/${id}`), api('GET', '/stammdaten')]);
  const { person } = data;
  const content = {
    verwandte: () => relativesTab(data, refresh),
    sorgerecht: () => custodyTab(data, lookup, refresh),
  }[tab] ?? (() => dataTab(data, lookup, refresh));
  return [
    h('div', { class: 'head' }, h('div', {}, h('h1', {}, fullName(person)),
      h('p', { class: 'sub' }, [fmtLife(person), person.alter_jahre !== null
        && `${person.alter_jahre} ${person.alter_jahre === 1 ? 'Jahr' : 'Jahre'}`, `Nr. ${id}`].filter(Boolean).join(' · ')))),
    h('nav', { class: 'tabs', 'aria-label': 'Bereiche der Person' }, Object.entries(TABS).map(([key, label]) =>
      h('a', { href: `#/person/${id}/${key}`, 'aria-current': (TABS[tab] ? tab : 'daten') === key && 'page' }, label))),
    ...[await content()].flat(),
  ];
}

function dataTab({ person, bewohner, institutionen, akten }, { staaten, abteilungen }, refresh) {
  const done = (message) => async () => { toast(message); await refresh(); };
  const others = [...bewohner.map((b) => personLink(b)), ...institutionen.map((i) => i.name)];

  const move = () => dialog({
    title: person.anschrift_id ? 'Umzug' : 'Anschrift eintragen',
    onsubmit: (f) => {
      const a = readAddress(f);
      if (!a) throw new Error('Bitte eine Anschrift eingeben.');
      const people = new FormData(f).getAll('personen').map(Number);
      return api('POST', '/umzug', { personen: [person.id, ...people], anschrift: a });
    },
    done: done('Anschrift gespeichert.'),
  }, addressFields(), bewohner.length > 0 && h('fieldset', {}, h('legend', {}, 'Wer zieht mit?'),
    h('div', { class: 'checks stack' }, bewohner.map((b) =>
      checkbox('personen', fullName(b), false, { value: b.id })))));

  const correct = () => dialog({
    title: 'Schreibfehler berichtigen',
    onsubmit: (f) => api('PUT', `/anschriften/${person.anschrift_id}`, readAddress(f) ?? {}),
    done: done('Anschrift berichtigt.'),
  }, h('p', { class: 'notice' }, others.length
    ? `Die Änderung gilt auch für: ${[...bewohner.map(fullName), ...institutionen.map((i) => i.name)].join(', ')}.`
    : 'Nur für Schreibfehler. Bei einem Umzug bitte „Umzug“ verwenden.'), addressFields(person));

  const detach = () => confirmDialog('Anschrift entfernen',
    h('p', {}, `${fullName(person)} hat danach keine Anschrift mehr. Andere Bewohner sind nicht betroffen.`),
    () => api('POST', '/umzug', { personen: [person.id], anschrift: null }), done('Anschrift entfernt.'), 'Entfernen');

  const createFile = () => dialog({
    title: 'Akte anlegen',
    submit: 'Akte anlegen',
    onsubmit: async (f) => {
      const { aktenzeichen } = await api('POST', '/akten',
        { person_id: person.id, abteilung_code: f.elements.abteilung_code.value });
      toast(`Akte ${aktenzeichen} angelegt.`);
      location.hash = `#/akte/${aktenzeichen}`;
    },
  }, h('p', {}, `${fullName(person)} wird hauptbeteiligte Person der neuen Akte. Das lässt sich später nicht ändern.`),
  h('div', { class: 'grid' }, departmentSelect(abteilungen)));

  return [
    card('Akten', !akten.some((a) => a.rolle === null) && h('button', { onclick: createFile }, 'Akte anlegen'),
      akten.length ? fileList(akten) : h('p', { class: 'muted' }, 'An keiner Akte beteiligt.')),
    card('Personendaten', null, guarded(form({
      onsubmit: async (f) => {
        await api('PUT', `/personen/${person.id}`, readPerson(f));
        saved(f);
        toast('Gespeichert.');
        await refresh();
      },
    }, personFields(person, staaten)))),
    card('Anschrift', person.anschrift_id
      ? [h('button', { onclick: move }, 'Umzug'), h('button', { onclick: correct }, 'Schreibfehler berichtigen'),
        h('button', { onclick: detach }, 'Entfernen')]
      : h('button', { onclick: move }, 'Anschrift eintragen'),
    h('p', {}, fmtAddress(person) || h('span', { class: 'muted' }, 'Keine Anschrift erfasst.')),
    others.length > 0 && h('p', {}, 'Ebenfalls dort: ', others.flatMap((o, i) => (i ? [', ', o] : [o])))),
    card('Person löschen', h('button', { class: 'danger', onclick: () => deletePerson(person) }, 'Löschen …'),
      h('p', { class: 'muted' }, 'Vor dem Löschen siehst du, was mit entfernt wird.')),
  ];
}

const fileList = (akten) => h('ul', {}, akten.map((a) => h('li', {},
  h('a', { href: `#/akte/${a.aktenzeichen}` }, a.aktenzeichen),
  `: ${a.rolle ?? 'Hauptbeteiligte Person'}${a.geschlossen ? ' (geschlossen)' : ''}`)));

async function deletePerson(person) {
  let p;
  try {
    p = await api('GET', `/personen/${person.id}/loeschvorschau`);
  } catch (err) {
    return toast(err.message);
  }
  if (p.akten.length) {
    return dialog({ title: 'Löschen nicht möglich', submit: 'Verstanden', onsubmit: () => {} },
      h('p', {}, `${fullName(person)} gehört noch zu diesen Akten. Bitte dort zuerst entfernen bzw. die eigene Akte löschen:`),
      fileList(p.akten));
  }
  if (p.blockiert.length) {
    const el = dialog({
      title: 'Löschen nicht möglich', submit: 'Verstanden', onsubmit: () => {},
    }, h('p', {}, `${fullName(person)} ist noch als Inhaber von Sorgerecht eingetragen. Diese Einträge zuerst beim Kind löschen:`),
    h('ul', {}, p.blockiert.map((s) => h('li', {}, h('a', { href: `#/person/${s.kind_id}/sorgerecht` }, s.kind),
      `: ${s.bereich}, ab ${fmtDate(s.gueltig_ab)}`))));
    return el;
  }
  const lost = [
    p.staaten.length > 0 && `Staatsangehörigkeiten: ${p.staaten.join(', ')}`,
    ...p.verwandte.map((v) => `Verwandtschaft: ${v.rolle} ${fullName(v)}`),
    ...p.sorge.map((s) => `Sorgerecht: ${s.bereich} bei ${s.inhaber}, ab ${fmtDate(s.gueltig_ab)}`),
  ].filter(Boolean);
  return confirmDialog(`${fullName(person)} löschen?`, [
    h('p', {}, 'Das lässt sich nicht rückgängig machen.'),
    lost.length > 0 && [h('p', {}, 'Ebenfalls gelöscht wird:'), h('ul', {}, lost.map((l) => h('li', {}, l)))],
  ], () => api('DELETE', `/personen/${person.id}`), () => {
    toast('Person gelöscht.');
    location.hash = '#/personen';
  }, 'Endgültig löschen');
}

// --- Relatives -------------------------------------------------------------

function relativesTab({ person, verwandte }, refresh) {
  const done = (message) => async () => { toast(message); await refresh(); };

  function add() {
    const picker = personPicker('Person', [person.id]);
    const art = select('art', 'Art der Elternschaft', [['abstammung', 'Abstammung'], ['adoption', 'Adoption']]);
    const hint = h('p', { class: 'notice' });
    const role = select('rolle', `Die Person ist von ${fullName(person)}`,
      ['Elternteil', 'Kind', 'Geschwister', 'Großelternteil', 'Enkelkind'].map((r) => [r, r]));
    const control = role.querySelector('select');
    const update = () => {
      const direct = !['Elternteil', 'Kind'].includes(control.value);
      art.hidden = direct;
      art.style.display = direct ? 'none' : '';
      hint.textContent = direct
        ? 'Nur eintragen, wenn die verbindenden Eltern nicht erfasst sind. Sonst ergibt sich diese Beziehung von selbst.'
        : 'Geschwister, Großeltern und Enkel ergeben sich aus der Elternschaft von selbst.';
    };
    control.addEventListener('change', update);
    update();
    dialog({
      title: 'Verwandtschaft hinzufügen',
      submit: 'Hinzufügen',
      onsubmit: (f) => {
        const other = picker.selected;
        if (!other) throw new Error('Bitte eine Person aus der Trefferliste auswählen.');
        const { rolle, art: kind } = Object.fromEntries(new FormData(f));
        switch (rolle) {
          case 'Elternteil': return api('POST', '/elternschaft', { kind_id: person.id, elternteil_id: other, art: kind });
          case 'Kind': return api('POST', '/elternschaft', { kind_id: other, elternteil_id: person.id, art: kind });
          case 'Enkelkind': return api('POST', '/verwandtschaft', { person_id: other, verwandt_id: person.id, art: 'Großelternteil' });
          default: return api('POST', '/verwandtschaft', { person_id: person.id, verwandt_id: other, art: rolle });
        }
      },
      done: done('Verwandtschaft hinzugefügt.'),
    }, h('div', { class: 'grid' }, role, art), hint, picker, h('br'));
  }

  const removal = (v) => {
    const path = v.kind_id ? `/elternschaft/${v.kind_id}/${v.elternteil_id}`
      : v.direkt_person_id && `/verwandtschaft/${v.direkt_person_id}/${v.direkt_verwandt_id}`;
    if (!path) return h('span', { class: 'muted' }, 'abgeleitet');
    return h('button', {
      class: 'small danger',
      'aria-label': `${v.beziehung} ${fullName(v)} entfernen`,
      onclick: () => confirmDialog('Verwandtschaft entfernen?', h('p', {},
        `${fullName(v)} ist dann nicht mehr als ${v.beziehung} von ${fullName(person)} eingetragen. Beide Personen bleiben erhalten.`),
      () => api('DELETE', path), done('Verwandtschaft entfernt.'), 'Entfernen'),
    }, 'Entfernen');
  };

  return card('Verwandte ersten und zweiten Grades', h('button', { class: 'primary', onclick: add }, 'Hinzufügen'),
    verwandte.length
      ? table(['Beziehung', 'Name', 'Lebensdaten', 'Hinweis', ''], verwandte.map((v) => row(
        v.beziehung, personLink(v, 'verwandte'), h('td', { class: 'nowrap' }, fmtLife(v)),
        v.zusatz ?? (v.art === 'adoption' ? 'Adoption' : ''), removal(v))))
      : h('p', { class: 'muted' }, 'Noch keine Verwandten erfasst.'));
}

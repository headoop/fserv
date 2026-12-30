// Files (Akten): list, creation and the page of a single file.
import {
  h, api, fmtDate, fmtAddress, fmtLife, fullName, personLink, toast, field, input, select, form, dialog,
  confirmDialog, personPicker, readAddress, table, row, card, departmentSelect,
} from './lib.js';
import { guarded, newPersonFields, readPerson, saved } from './people.js';

const status = (a) => h('span', { class: 'tag' }, a.geschlossen ? 'geschlossen' : 'offen');
const fileLink = (az) => h('a', { href: `#/akte/${az}` }, az);

// --- List ------------------------------------------------------------------

let lastSearch = '';

export async function filesPage() {
  const result = h('div');
  let run = 0;
  async function load() {
    const current = ++run;
    let content;
    try {
      const files = await api('GET', `/akten?q=${encodeURIComponent(lastSearch)}`);
      if (files.length) {
        content = [
          table(['Aktenzeichen', 'Abteilung', 'Hauptbeteiligte Person', 'Geboren', 'Weitere Beteiligte', 'Status'], files.map((a) => row(
            h('td', { class: 'nowrap' }, fileLink(a.aktenzeichen)),
            h('td', { class: 'nowrap' }, a.abteilung_code ?? ''), `${a.nachname}, ${a.vorname}`,
            h('td', { class: 'nowrap' }, fmtDate(a.geburtsdatum)), a.beteiligte ?? '', status(a))), 'list'),
          files.length === 500 && h('p', { class: 'muted' }, 'Nur die ersten 500 Treffer. Bitte Suche eingrenzen.'),
        ];
      } else {
        content = [h('p', { class: 'muted' }, lastSearch.trim()
          ? 'Keine Akte gefunden.' : 'Noch keine Akten angelegt. Lege die erste mit „Neue Akte“ an.')];
      }
    } catch (err) {
      content = [h('p', { class: 'error', role: 'alert' }, err.message)];
    }
    if (current === run) result.replaceChildren(...content.filter(Boolean));
  }
  const search = h('input', {
    type: 'search', value: lastSearch, placeholder: 'Aktenzeichen oder Name',
    oninput: (e) => { lastSearch = e.target.value; load(); },
  });
  await load();
  return [
    h('div', { class: 'head' }, h('h1', {}, 'Akten'),
      h('a', { class: 'button primary', href: '#/akte/neu' }, 'Neue Akte')),
    h('div', { class: 'card' }, h('div', { class: 'grid search' }, field('Suche', search)), result),
  ];
}

// --- New file --------------------------------------------------------------

export async function newFilePage() {
  const { staaten, abteilungen } = await api('GET', '/stammdaten');
  const picker = personPicker('Hauptbeteiligte Person');
  const create = async (f, body) => {
    const { aktenzeichen } = await api('POST', '/akten',
      { ...body, abteilung_code: f.elements.abteilung_code.value });
    saved(f);
    toast(`Akte ${aktenzeichen} angelegt.`);
    location.hash = `#/akte/${aktenzeichen}`;
  };
  const department = () => h('div', { class: 'grid' }, departmentSelect(abteilungen));
  const cancel = () => h('a', { class: 'button', href: '#/akten' }, 'Abbrechen');
  return [
    h('div', { class: 'head' }, h('div', {}, h('h1', {}, 'Neue Akte'),
      h('p', { class: 'sub' }, 'Die hauptbeteiligte Person lässt sich später nicht austauschen. Das Aktenzeichen wird automatisch vergeben.'))),
    card('Person ist bereits erfasst', null, guarded(form({
      submit: 'Akte anlegen',
      extra: cancel(),
      onsubmit: (f) => {
        if (!picker.selected) throw new Error('Bitte eine Person aus der Trefferliste auswählen.');
        return create(f, { person_id: picker.selected });
      },
    }, picker, department()))),
    card('Person neu erfassen', null, guarded(form({
      submit: 'Person und Akte anlegen',
      extra: cancel(),
      onsubmit: (f) => create(f, { person: { ...readPerson(f), anschrift: readAddress(f) } }),
    }, department(), newPersonFields(staaten)))),
  ];
}

// --- File page -------------------------------------------------------------

export async function filePage(az, refresh) {
  const [{ akte, hauptperson, beteiligte, vorschlaege, verlauf }, { akte_rollen: roles }] = await Promise.all([
    api('GET', `/akten/${encodeURIComponent(az)}`), api('GET', '/stammdaten')]);
  const path = `/akten/${akte.aktenzeichen}`;
  const open = !akte.geschlossen;
  const done = (message) => async () => { toast(message); await refresh(); };

  const details = (role, note) => h('div', { class: 'grid' },
    select('rolle_code', 'Rolle in der Akte', roles.map((r) => [r.code, r.bezeichnung]), role),
    input('bemerkung', 'Bemerkung', note));
  const readDetails = (f) => ({ rolle_code: f.elements.rolle_code.value, bemerkung: f.elements.bemerkung.value });

  /** Adds a suggested person, or one picked in the dialog. */
  function add(person) {
    const picker = person ? null : personPicker('Person', [hauptperson.id, ...beteiligte.map((b) => b.id)]);
    dialog({
      title: person ? `${fullName(person)} hinzufügen` : 'Beteiligte Person hinzufügen',
      submit: 'Hinzufügen',
      onsubmit: (f) => {
        const id = person?.id ?? picker.selected;
        if (!id) throw new Error('Bitte eine Person aus der Trefferliste auswählen.');
        return api('POST', `${path}/beteiligte`, { person_id: id, ...readDetails(f) });
      },
      done: done('Beteiligte Person hinzugefügt.'),
    }, picker && [picker, h('p', { class: 'muted' }, 'Noch nicht erfasste Personen bitte zuerst unter „Personen“ anlegen.')],
    details(person?.rolle_code ?? 'SONSTIGE'));
  }

  const edit = (b) => dialog({
    title: `${fullName(b)} bearbeiten`,
    onsubmit: (f) => api('PUT', `${path}/beteiligte/${b.id}`, readDetails(f)),
    done: done('Gespeichert.'),
  }, details(b.rolle_code, b.bemerkung));

  const remove = (b) => confirmDialog('Aus der Akte entfernen?',
    h('p', {}, `${fullName(b)} ist dann nicht mehr an dieser Akte beteiligt. Die Person selbst bleibt erhalten.`),
    () => api('DELETE', `${path}/beteiligte/${b.id}`), done('Aus der Akte entfernt.'), 'Entfernen');

  const toggle = () => dialog({
    title: open ? 'Akte schließen' : 'Akte wieder öffnen',
    submit: open ? 'Schließen' : 'Wieder öffnen',
    onsubmit: (f) => api('POST', `${path}/${open ? 'schliessen' : 'oeffnen'}`, { grund: f.elements.grund.value }),
    done: done(open ? 'Akte geschlossen.' : 'Akte wieder geöffnet.'),
  }, open && h('p', { class: 'notice' }, 'Die Beteiligten sind danach schreibgeschützt, bis die Akte wieder geöffnet wird.'),
  h('div', { class: 'grid' }, input('grund', 'Grund (kann leer bleiben)')));

  const removeFile = () => confirmDialog(`Akte ${akte.aktenzeichen} löschen?`, [
    h('p', {}, 'Das lässt sich nicht rückgängig machen. Die Liste der Beteiligten und der Verlauf gehen verloren, die Personen bleiben erhalten.'),
    h('p', {}, 'Ist der Fall nur beendet, bitte die Akte stattdessen schließen.'),
  ], () => api('DELETE', path), () => {
    toast('Akte gelöscht.');
    location.hash = '#/akten';
  }, 'Endgültig löschen');

  return [
    h('div', { class: 'head' }, h('div', {}, h('h1', {}, `Akte ${akte.aktenzeichen}`),
      h('p', { class: 'sub' }, akte.abteilung_code ? `Abteilung ${akte.abteilung_code} · ` : 'Keine Abteilung angegeben · ',
        `Angelegt am ${fmtDate(akte.angelegt_am)} · `, status(akte),
        !open && ` seit ${fmtDate(akte.geschlossen_am)}`)),
    h('button', { onclick: toggle }, open ? 'Akte schließen' : 'Akte wieder öffnen')),
    card('Hauptbeteiligte Person', null,
      h('p', {}, h('strong', {}, personLink(hauptperson)), fmtLife(hauptperson) && `  ${fmtLife(hauptperson)}`,
        hauptperson.alter_jahre !== null
          && ` · ${hauptperson.alter_jahre} ${hauptperson.alter_jahre === 1 ? 'Jahr' : 'Jahre'}`),
      h('p', {}, fmtAddress(hauptperson) || h('span', { class: 'muted' }, 'Keine Anschrift erfasst.'))),
    card('Weitere Beteiligte', open && h('button', { class: 'primary', onclick: () => add() }, 'Hinzufügen'),
      !open && h('p', { class: 'notice' }, 'Die Akte ist geschlossen. Zum Ändern der Beteiligten bitte wieder öffnen.'),
      beteiligte.length
        ? table(['Name', 'Rolle', 'Verwandtschaft', 'Lebensdaten', 'Bemerkung', ...(open ? [''] : [])],
          beteiligte.map((b) => row(personLink(b), b.rolle, b.verwandtschaft ?? '',
            h('td', { class: 'nowrap' }, fmtLife(b)), b.bemerkung ?? '',
            ...(open ? [h('div', { class: 'actions' },
              h('button', { class: 'small', 'aria-label': `${fullName(b)} bearbeiten`, onclick: () => edit(b) }, 'Bearbeiten'),
              h('button', { class: 'small danger', 'aria-label': `${fullName(b)} entfernen`, onclick: () => remove(b) }, 'Entfernen'))] : []))))
        : h('p', { class: 'muted' }, 'Noch keine weiteren Beteiligten.')),
    open && vorschlaege.length > 0 && card('Noch nicht beteiligt', null,
      h('p', { class: 'muted' }, 'Erfasste Verwandte und Sorgeberechtigte der hauptbeteiligten Person.'),
      table(['Name', 'Bezug', 'Lebensdaten', ''], vorschlaege.map((v) => row(personLink(v), v.anlass,
        h('td', { class: 'nowrap' }, fmtLife(v)),
        h('button', { class: 'small', 'aria-label': `${fullName(v)} hinzufügen`, onclick: () => add(v) }, 'Hinzufügen …'))))),
    card('Verlauf', null, table(['Datum', 'Ereignis', 'Grund'],
      [{ am: akte.angelegt_am, art: 'angelegt' }, ...verlauf].map((v) => row(
        h('td', { class: 'nowrap' }, fmtDate(v.am)), v.art, v.grund ?? '')))),
    card('Akte löschen', h('button', { class: 'danger', onclick: removeFile }, 'Löschen …'),
      h('p', { class: 'muted' }, 'Nur für irrtümlich angelegte Akten.')),
  ].filter(Boolean);
}

import {
  h, api, fmtAddress, fmtDate, personLink, toast, input, addressFields, readAddress, values, form, dialog,
  confirmDialog, table, row, card,
} from './lib.js';

export async function institutionsPage(refresh) {
  const { institutionen } = await api('GET', '/stammdaten');
  const done = (message) => async () => { toast(message); await refresh(); };

  const edit = (i) => dialog({
    title: i ? 'Institution bearbeiten' : 'Neue Institution',
    onsubmit: (f) => {
      const body = { name: f.elements.name.value, anschrift: readAddress(f) };
      return i ? api('PUT', `/institutionen/${i.id}`, body) : api('POST', '/institutionen', body);
    },
    done: done('Institution gespeichert.'),
  }, h('div', { class: 'grid' }, input('name', 'Name', i?.name, { required: true })),
  h('fieldset', {}, h('legend', {}, 'Anschrift (kann leer bleiben)'), addressFields(i ?? {}, false)));

  const remove = (i) => confirmDialog('Institution löschen?',
    h('p', {}, `${i.name} wird gelöscht. Das geht nur, wenn die Institution kein Sorgerecht innehat.`),
    () => api('DELETE', `/institutionen/${i.id}`), done('Institution gelöscht.'));

  return [
    h('div', { class: 'head' }, h('h1', {}, 'Institutionen'),
      h('button', { class: 'primary', onclick: () => edit() }, 'Neue Institution')),
    h('div', { class: 'card' }, institutionen.length
      ? table(['Name', 'Anschrift', ''], institutionen.map((i) => row(i.name, fmtAddress(i),
        h('div', { class: 'actions' },
          h('button', { class: 'small', onclick: () => edit(i) }, 'Bearbeiten'),
          h('button', { class: 'small danger', onclick: () => remove(i) }, 'Löschen')))))
      : h('p', { class: 'muted' }, 'Noch keine Institution erfasst, z. B. ein Jugendamt.')),
  ];
}

export async function overviewPage(refresh) {
  const [gaps, unused, { staaten }] = await Promise.all([
    api('GET', '/luecken'), api('GET', '/anschriften/unbenutzt'), api('GET', '/stammdaten')]);

  const cleanup = () => confirmDialog('Unbenutzte Anschriften löschen?',
    h('p', {}, 'Es werden nur Anschriften gelöscht, die keiner Person und keiner Institution zugeordnet sind.'),
    () => api('DELETE', '/anschriften/unbenutzt'), async () => { toast('Anschriften gelöscht.'); await refresh(); });

  return [
    h('div', { class: 'head' }, h('h1', {}, 'Übersicht')),
    card('Minderjährige mit fehlendem Sorgerecht', null, gaps.length
      ? table(['Kind', 'Geboren', 'Niemand übt aus'], gaps.map((k) => row(
        personLink(k, 'sorgerecht'), h('td', { class: 'nowrap' }, fmtDate(k.geburtsdatum)), k.fehlende_bereiche)))
      : h('p', { class: 'muted' }, 'Keine Lücken. Kinder ohne Geburtsdatum werden hier nicht geprüft.')),
    card('Unbenutzte Anschriften', unused.length > 0 && h('button', { class: 'danger', onclick: cleanup }, 'Alle löschen'),
      unused.length ? h('ul', {}, unused.map((a) => h('li', {}, fmtAddress(a))))
        : h('p', { class: 'muted' }, 'Keine.')),
    card('Staaten', null, h('p', {}, staaten.map((s) => `${s.name} (${s.code})`).join(', ')),
      form({
        submit: 'Staat hinzufügen',
        onsubmit: async (f) => {
          await api('POST', '/staaten', values(f));
          toast('Staat hinzugefügt.');
          await refresh();
        },
      }, h('div', { class: 'grid' },
        input('code', 'Code nach ISO 3166 (z. B. FR)', '', { required: true, maxlength: 2, pattern: '[A-Za-z]{2}', title: 'Zwei Buchstaben' }),
        input('name', 'Name', '', { required: true })))),
  ];
}

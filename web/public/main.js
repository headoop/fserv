import { h } from './lib.js';
import { peoplePage, newPersonPage, personPage } from './people.js';
import { filePage, filesPage, newFilePage } from './files.js';
import { institutionsPage, overviewPage } from './other.js';

const main = document.getElementById('main');
const TITLES = { akten: 'Akten', akte: 'Akte', personen: 'Personen', institutionen: 'Institutionen', uebersicht: 'Übersicht', person: 'Person' };
let currentHash = null;
let dirty = false;
let run = 0;

async function resolve(parts) {
  const [page, id, tab] = parts;
  if (page === 'akte' && id === 'neu') return newFilePage();
  if (page === 'akte' && id) return filePage(id, render);
  if (page === 'person' && id === 'neu') return newPersonPage();
  if (page === 'person' && id) return personPage(Number(id), tab ?? 'daten', render);
  if (page === 'institutionen') return institutionsPage(render);
  if (page === 'uebersicht') return overviewPage(render);
  if (page === 'personen') return peoplePage();
  return filesPage();
}

async function render() {
  const current = ++run;
  const parts = (location.hash.slice(2) || 'akten').split('/');
  let content;
  try {
    content = await resolve(parts);
  } catch (err) {
    content = [h('p', { class: 'error', role: 'alert' }, err.message),
      h('button', { onclick: render }, 'Erneut versuchen')];
  }
  if (current !== run) return; // a newer navigation has taken over
  dirty = false;
  main.replaceChildren(...[content].flat());
  const heading = main.querySelector('h1')?.textContent ?? TITLES[parts[0]] ?? 'Akten';
  document.title = `${heading} – E-Akte`;
  const section = { person: 'personen', akte: 'akten' }[parts[0]] ?? parts[0];
  for (const a of document.querySelectorAll('.top nav a')) {
    if (a.hash === `#/${section}`) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

// Unsaved input in a page form marked with data-guard is not dropped silently.
main.addEventListener('input', (e) => { if (e.target.closest('[data-guard]')) dirty = true; });
main.addEventListener('saved', () => { dirty = false; });
window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

window.addEventListener('hashchange', async () => {
  if (location.hash === currentHash) return;
  if (dirty && !window.confirm('Nicht gespeicherte Eingaben verwerfen?')) {
    history.replaceState(null, '', currentHash);
    return;
  }
  dirty = false;
  currentHash = location.hash;
  document.querySelectorAll('dialog').forEach((d) => d.close());
  await render();
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
});

currentHash = location.hash;
render();

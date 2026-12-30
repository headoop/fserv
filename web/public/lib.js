/** Creates a DOM element. Text is always set as text, never parsed as HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Der Server antwortet nicht. Läuft „npm start“ noch?');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.fehler ?? `Fehler ${res.status}`);
  return data;
}

export const fmtDate = (d) => (d ? d.split('-').reverse().join('.') : '');
export const fullName = (p) => `${p.vorname} ${p.nachname}`;
export const personLink = (p, tab = '') => h('a', { href: `#/person/${p.id}${tab && `/${tab}`}` }, fullName(p));

export const fmtAddress = (a) => (a.strasse
  ? `${a.strasse} ${a.hausnummer}${a.adresszusatz ? `, ${a.adresszusatz}` : ''}, ${a.postleitzahl} ${a.ort}` : '');

export const fmtLife = (p) => [
  p.geburtsdatum && `* ${fmtDate(p.geburtsdatum)}`, p.sterbedatum && `† ${fmtDate(p.sterbedatum)}`,
].filter(Boolean).join('  ');

export const today = () => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

let toastTimer;
export function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = ''; }, 3500);
}

// --- Form building blocks --------------------------------------------------

export const field = (label, control) => h('label', { class: 'field' }, h('span', {}, label), control);

export const input = (name, label, value, attrs = {}) =>
  field(label, h('input', { name, value: value ?? '', autocomplete: 'off', ...attrs }));

export const dateInput = (name, label, value, attrs = {}) =>
  input(name, label, value, { type: 'date', max: '9999-12-31', ...attrs });

/** options: [[value, label], ...] */
export function select(name, label, options, value, attrs = {}) {
  const el = h('select', { name, ...attrs }, options.map(([v, l]) => h('option', { value: v }, l)));
  if (value !== undefined && value !== null) el.value = value;
  return field(label, el);
}

/** Required choice of a department, grouped by district office; nothing is preselected. */
export function departmentSelect(abteilungen) {
  const offices = [...new Set(abteilungen.map((a) => a.bezirksamt))];
  return field('Abteilung', h('select', { name: 'abteilung_code', required: true },
    h('option', { value: '' }, 'Bitte auswählen …'),
    offices.map((office) => h('optgroup', { label: office },
      abteilungen.filter((a) => a.bezirksamt === office).map((a) => h('option', { value: a.code }, a.code))))));
}

export const checkbox = (name, label, checked, attrs = {}) =>
  h('label', { class: 'check' }, h('input', { type: 'checkbox', name, checked, ...attrs }), label);

export const addressFields = (a = {}, required = true) => h('div', { class: 'grid' },
  input('strasse', 'Straße', a.strasse, { required }),
  input('hausnummer', 'Hausnummer', a.hausnummer, { required }),
  input('adresszusatz', 'Adresszusatz', a.adresszusatz),
  input('postleitzahl', 'Postleitzahl', a.postleitzahl, { required, inputmode: 'numeric', pattern: '\\s*[0-9]{5}\\s*', title: 'Fünf Ziffern' }),
  input('ort', 'Ort', a.ort, { required }));

/** Reads the address fields; null if all of them are empty. */
export function readAddress(form) {
  const a = Object.fromEntries(['strasse', 'hausnummer', 'adresszusatz', 'postleitzahl', 'ort']
    .map((k) => [k, form.elements[k].value.trim()]));
  return Object.values(a).some(Boolean) ? a : null;
}

export const values = (form) => Object.fromEntries(new FormData(form));

/** Wires a form: shows errors in place, keeps the input and blocks double submits. */
export function form({ submit = 'Speichern', danger, onsubmit, extra }, ...content) {
  const error = h('p', { class: 'error', role: 'alert' });
  const button = h('button', { class: danger ? 'danger' : 'primary' }, submit);
  const el = h('form', {}, content, error, h('div', { class: 'actions' }, extra, button));
  el.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    button.disabled = true;
    try {
      await onsubmit(el);
    } catch (err) {
      error.textContent = err.message;
      error.scrollIntoView({ block: 'nearest' });
    } finally {
      button.disabled = false;
    }
  });
  return el;
}

/** Opens a modal form. onsubmit does the work; done runs after the dialog closed. */
export function dialog({ title, done, onsubmit, ...options }, ...content) {
  const el = h('dialog', { 'aria-label': title });
  el.append(h('h2', {}, title), form({
    ...options,
    extra: h('button', { type: 'button', onclick: () => el.close() }, 'Abbrechen'),
    onsubmit: async (f) => {
      await onsubmit(f);
      el.close();
      await done?.();
    },
  }, ...content));
  el.addEventListener('close', () => el.remove());
  document.body.append(el);
  el.showModal();
  return el;
}

export function confirmDialog(title, content, action, done, submit = 'Löschen') {
  return dialog({ title, submit, danger: true, onsubmit: action, done }, content);
}

/** Search box for one person. picker.selected is the chosen person's id or null. */
export function personPicker(label, exclude = []) {
  const results = h('ul', { class: 'results' });
  const box = h('input', { type: 'search', autocomplete: 'off', placeholder: 'Name eingeben …' });
  const el = h('div', { class: 'picker' }, field(label, box), results);
  el.selected = null;
  let run = 0;
  async function search() {
    const current = ++run;
    el.selected = null;
    if (!box.value.trim()) return results.replaceChildren();
    let content;
    try {
      const people = (await api('GET', `/personen?q=${encodeURIComponent(box.value)}`))
        .filter((p) => !exclude.includes(p.id)).slice(0, 20);
      content = people.map((p) => h('li', {}, h('button', {
        type: 'button',
        onclick: () => {
          run++;
          el.selected = p.id;
          box.value = `${fullName(p)} ${fmtLife(p)}`.trim();
          results.replaceChildren();
          box.focus();
        },
      }, `${fullName(p)} `, h('span', { class: 'muted' }, `${fmtLife(p)} · Nr. ${p.id}`))));
      if (!content.length) content = [h('li', { class: 'muted' }, 'Keine Person gefunden.')];
    } catch (err) {
      content = [h('li', { class: 'muted' }, err.message)];
    }
    if (current === run) results.replaceChildren(...content);
  }
  box.addEventListener('input', search);
  return el;
}

export const table = (heads, rows, cls = '') => h('div', { class: 'scroll' }, h('table', { class: cls },
  h('thead', {}, h('tr', {}, heads.map((t) => h('th', { scope: 'col' }, t)))),
  h('tbody', {}, rows)));

export const row = (...cells) => h('tr', {}, cells.map((c) =>
  (c instanceof HTMLTableCellElement ? c : h('td', {}, c))));

export const card = (title, actions, ...content) => h('section', { class: 'card' },
  h('div', { class: 'head' }, h('h2', {}, title), actions && h('div', { class: 'actions' }, actions)), content);

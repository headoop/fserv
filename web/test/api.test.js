// Replays every example of befehle_personen.sql through the web API and compares the
// result with a second database in which the SQL file itself was executed.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { createApp } from '../app.js';
import { createPool, transaction } from '../db.js';
import { startCluster } from './cluster.js';

let cluster, pool, reference, server, base;

before(async () => {
  cluster = startCluster();
  cluster.createDatabase('familien_test');
  cluster.createDatabase('familien_referenz');
  cluster.runExamples('familien_referenz');
  pool = createPool(cluster.connection('familien_test'));
  reference = createPool(cluster.connection('familien_referenz'));
  server = createApp(pool).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.closeAllConnections();
  server?.close();
  await pool?.end();
  await reference?.end();
  cluster?.stop();
});

async function call(method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function ok(...args) {
  const r = await call(...args);
  assert.ok(r.status < 300, `${args[0]} ${args[1]}: ${r.status} ${r.body.fehler}`);
  return r.body;
}

async function fails(pattern, ...args) {
  const r = await call(...args);
  assert.ok(r.status >= 400 && r.status < 500, `${args[0]} ${args[1]}: ${r.status}`);
  assert.match(r.body.fehler, pattern);
}

const fileOf = async (person) =>
  (await ok('GET', `/personen/${person}`)).akten.find((a) => a.rolle === null).aktenzeichen;

const linden = { strasse: 'Lindenweg', hausnummer: '12a', postleitzahl: '01067', ort: 'Dresden', adresszusatz: '2. OG' };

test('A: create', async () => {
  const people = [
    { nachname: 'Muster', vorname: 'Anna', weitere_vornamen: 'Maria Luise', geburtsdatum: '1988-04-12', geschlecht: 'w', migrationshintergrund: false, staaten: ['DE'], anschrift: linden },
    { nachname: 'Muster', vorname: 'Jan', geburtsdatum: '1986-09-30', geschlecht: 'm', migrationshintergrund: true, staaten: ['DE', 'PL'], anschrift: linden },
    { nachname: 'Muster', vorname: 'Mia', geburtsdatum: '2016-02-03', geschlecht: 'w', staaten: ['DE', 'PL'], anschrift: linden },
    { nachname: 'Muster', vorname: 'Ben', geburtsdatum: '2019-07-21', geschlecht: 'm', staaten: ['DE', 'PL'], anschrift: linden },
    { nachname: 'Alt', vorname: 'Helga', geburtsdatum: '1957-11-05', geschlecht: 'w' },
    { nachname: 'Muster', vorname: 'Piotr', geburtsdatum: '1990-01-15', geschlecht: 'm' },
  ];
  for (const [i, p] of people.entries()) assert.equal((await ok('POST', '/personen', p)).id, i + 1);
  for (const [kind_id, elternteil_id] of [[3, 1], [3, 2], [4, 1], [4, 2], [1, 5]]) {
    await ok('POST', '/elternschaft', { kind_id, elternteil_id });
  }
  await ok('POST', '/verwandtschaft', { person_id: 6, verwandt_id: 2, art: 'Geschwister' });
  for (const kind_id of [3, 4]) {
    await ok('POST', '/sorgerecht/eltern', { kind_id, rechtsgrundlage_code: 'EHE_GEBURT' });
  }
  assert.equal((await ok('POST', '/institutionen', { name: 'Jugendamt Dresden' })).id, 1);
  const mia = (await ok('POST', '/akten', { person_id: 3, abteilung_code: 'H/JA/ASD1' })).aktenzeichen;
  assert.match(mia, /^MUM[0-9]{8}$/);
  assert.match((await ok('POST', '/akten', { person_id: 4, abteilung_code: 'M/JA/ASD2' })).aktenzeichen, /^MUB[0-9]{8}$/);
  await ok('POST', `/akten/${mia}/beteiligte`, { person_id: 1, rolle_code: 'ELTERNTEIL' });
  await ok('POST', `/akten/${mia}/beteiligte`, { person_id: 5, rolle_code: 'VERWANDT', bemerkung: 'Betreut nachmittags' });
  await ok('POST', `/akten/${mia}/beteiligte`, { person_id: 6, rolle_code: 'SONSTIGE' });
});

test('rule violations give clear messages and change nothing', async () => {
  await fails(/zwei Elternteile/, 'POST', '/elternschaft', { kind_id: 3, elternteil_id: 5 });
  await fails(/nicht älter|Zirkel/, 'POST', '/elternschaft', { kind_id: 5, elternteil_id: 3 });
  await fails(/eigener Elternteil|nicht älter/, 'POST', '/elternschaft', { kind_id: 6, elternteil_id: 6 });
  await fails(/nicht älter/, 'PUT', '/personen/1', { nachname: 'Muster', vorname: 'Anna', geburtsdatum: '2017-01-01' });
  await fails(/fünf Ziffern/, 'POST', '/umzug', { personen: [1], anschrift: { ...linden, postleitzahl: '123' } });
  await fails(/Straße/, 'POST', '/umzug', { personen: [1], anschrift: { ...linden, strasse: ' ' } });
  await fails(/Nachname/, 'POST', '/personen', { vorname: 'X' });
  await fails(/Datum/, 'POST', '/personen', { nachname: 'X', vorname: 'X', geburtsdatum: '2020-02-31' });
  await fails(/überschneidet|bereits einen Eintrag/, 'POST', '/sorgerecht', { kind_id: 3, inhaber_person_id: 1, bereich_code: 'GESUNDHEIT', rechtsgrundlage_code: 'MUTTER', gueltig_ab: '2020-01-01' });
  await fails(/genau einen Inhaber/, 'POST', '/sorgerecht/entziehen', { kind_id: 3, bereich_code: 'SORGE', ab: '2026-01-01' });
  await fails(/beide Eltern/, 'POST', '/sorgerecht/eltern', { kind_id: 1, rechtsgrundlage_code: 'EHE_GEBURT' });
  await fails(/Inhaber von Sorgerecht/, 'DELETE', '/personen/1');
  assert.equal((await ok('GET', '/personen/1/loeschvorschau')).blockiert.length, 2);
  await fails(/nicht gefunden/, 'GET', '/personen/999');

  const mia = await fileOf(3);
  await fails(/bereits eine Akte/, 'POST', '/akten', { person_id: 3, abteilung_code: 'H/JA/ASD1' });
  await fails(/Hauptbeteiligte Person/, 'POST', '/akten', {});
  await fails(/nicht gefunden/, 'POST', '/akten', { person_id: 999, abteilung_code: 'H/JA/ASD1' });
  await fails(/bereits die hauptbeteiligte/, 'POST', `/akten/${mia}/beteiligte`, { person_id: 3, rolle_code: 'SONSTIGE' });
  await fails(/bereits beteiligt/, 'POST', `/akten/${mia}/beteiligte`, { person_id: 1, rolle_code: 'SONSTIGE' });
  await fails(/Rolle gibt es nicht/, 'POST', `/akten/${mia}/beteiligte`, { person_id: 2, rolle_code: 'X' });
  await fails(/hauptbeteiligte Person einer Akte/, 'DELETE', '/personen/3');
  await fails(/an einer Akte beteiligt/, 'DELETE', '/personen/6');
  assert.deepEqual((await ok('GET', '/personen/6/loeschvorschau')).akten.map((a) => a.aktenzeichen), [mia]);
  await fails(/nicht gefunden/, 'GET', '/akten/XXX00000000');
  await fails(/nicht gefunden/, 'GET', '/akten/quatsch');
  await fails(/nicht gefunden/, 'POST', '/akten/XXX00000000/schliessen', {});
});

test('B: change', async () => {
  const { person } = await ok('GET', '/personen/1');
  await ok('PUT', '/personen/1', { ...person, nachname: 'Muster-Alt', weitere_vornamen: 'Maria' });
  await ok('PUT', '/personen/5', { ...(await ok('GET', '/personen/5')).person, staaten: ['AT'] });
  await ok('PUT', '/personen/3', { ...(await ok('GET', '/personen/3')).person, staaten: ['DE'] });
  await ok('POST', '/umzug', { personen: [2], anschrift: { strasse: 'Hauptstraße', hausnummer: '5', postleitzahl: '04109', ort: 'Leipzig' } });
  await ok('PUT', `/anschriften/${person.anschrift_id}`, { ...linden, strasse: 'Lindenallee' });
  await ok('POST', '/personen', { nachname: 'Kurz', vorname: 'Zeit', anschrift: { ...linden, hausnummer: '99' } });
  await ok('DELETE', '/personen/7');
  assert.equal((await ok('GET', '/anschriften/unbenutzt')).length, 1);
  assert.equal((await ok('DELETE', '/anschriften/unbenutzt')).anzahl, 1);
  await ok('POST', '/sorgerecht/uebertragen', { kind_id: 3, bereich_code: 'AUFENTHALT', ab: '2026-03-01', rechtsgrundlage_code: 'GERICHT_ALLEIN', inhaber_person_id: 1, aktenzeichen: '12 F 345/26' });
  await ok('POST', '/sorgerecht/uebertragen', { kind_id: 4, bereich_code: 'VERMOEGEN', ab: '2026-05-01', rechtsgrundlage_code: 'ERG_PFLEGER', inhaber_institution_id: 1 });
  await ok('POST', '/sorgerecht/entziehen', { kind_id: 4, bereich_code: 'GESUNDHEIT', ab: '2026-06-01', inhaber_person_id: 2 });
  await ok('POST', '/sorgerecht/ruhen', { kind_id: 4, inhaber_person_id: 2, ab: '2026-09-01' });
  await ok('PUT', '/personen/2', { ...(await ok('GET', '/personen/2')).person, sterbedatum: '2026-12-01' });
  const sibling = (await ok('GET', '/personen/6')).verwandte.find((v) => v.beziehung === 'Geschwister');
  await ok('DELETE', `/verwandtschaft/${sibling.direkt_person_id}/${sibling.direkt_verwandt_id}`);

  const [mia, ben] = [await fileOf(3), await fileOf(4)];
  await ok('PUT', `/akten/${mia}/beteiligte/5`, { rolle_code: 'PFLEGEPERSON' });
  await ok('DELETE', `/akten/${mia}/beteiligte/6`);
  for (const az of [mia, ben]) await ok('POST', `/akten/${az}/schliessen`, { grund: 'Hilfe beendet' });
  await fails(/bereits geschlossen/, 'POST', `/akten/${mia}/schliessen`, {});
  await fails(/ist geschlossen/, 'POST', `/akten/${mia}/beteiligte`, { person_id: 2, rolle_code: 'ELTERNTEIL' });
  await fails(/ist geschlossen/, 'PUT', `/akten/${mia}/beteiligte/5`, { rolle_code: 'SONSTIGE' });
  await fails(/ist geschlossen/, 'DELETE', `/akten/${mia}/beteiligte/5`);
  await ok('POST', `/akten/${mia}/oeffnen`, { grund: 'Neue Meldung' });
  await fails(/bereits geöffnet/, 'POST', `/akten/${mia}/oeffnen`, {});
});

test('the database matches the SQL examples', async () => {
  const queries = [
    'SELECT * FROM v_person ORDER BY id',
    'SELECT * FROM elternschaft ORDER BY 1, 2',
    'SELECT * FROM verwandtschaft_direkt ORDER BY 1, 2',
    'SELECT * FROM staatsangehoerigkeit ORDER BY 1, 2',
    'SELECT name, anschrift_id FROM institution ORDER BY 1',
    'SELECT strasse, hausnummer, adresszusatz, postleitzahl, ort FROM anschrift ORDER BY 1, 2',
    `SELECT kind_id, inhaber_person_id, inhaber_institution_id, bereich_code, rechtsgrundlage_code, ruht,
            gueltig_ab, gueltig_bis, aktenzeichen FROM sorgerecht ORDER BY 1, 2, 3, 4, 7`,
    // The digits are random, so files are compared by prefix and main person.
    'SELECT left(aktenzeichen, 3), hauptperson_id, angelegt_am, geschlossen, geschlossen_am, abteilung_code FROM v_akte ORDER BY 2',
    `SELECT a.hauptperson_id, b.person_id, b.rolle_code, b.bemerkung
       FROM akte_beteiligter b JOIN akte a USING (aktenzeichen) ORDER BY 1, 2`,
    `SELECT a.hauptperson_id, v.art, v.am, v.grund
       FROM akte_verlauf v JOIN akte a USING (aktenzeichen) ORDER BY 1, v.id`,
  ];
  for (const q of queries) assert.deepEqual((await pool.query(q)).rows, (await reference.query(q)).rows, q);
});

test('C: queries', async () => {
  assert.deepEqual((await ok('GET', '/personen?q=muster')).map((p) => p.id).sort(), [1, 2, 3, 4, 6]);
  assert.deepEqual((await ok('GET', '/personen?q=anna%20alt')).map((p) => p.id), [1]);
  assert.deepEqual(await ok('GET', '/personen?q=%25'), []);
  const mia = await ok('GET', '/personen/3');
  assert.deepEqual(mia.bewohner.map((p) => p.id).sort(), [1, 4]);
  assert.deepEqual(mia.verwandte.map((v) => [v.beziehung, v.id]),
    [['Elternteil', 2], ['Elternteil', 1], ['Geschwister', 4], ['Großelternteil', 5]]);
  const sorge = await ok('GET', '/personen/3/sorgerecht?tag=2026-04-01');
  assert.deepEqual(sorge.heute.map((h) => [h.inhaber, h.umfang]), [['Anna Muster-Alt', 'vollständiges Sorgerecht']]);
  const expected = await reference.query("SELECT * FROM sorgerecht_am(3, '2026-04-01')");
  assert.deepEqual(sorge.stichtag, expected.rows);
  assert.equal((await ok('GET', '/personen/4/sorgerecht')).historie.length,
    (await reference.query('SELECT 1 FROM sorgerecht WHERE kind_id = 4')).rowCount);
  assert.deepEqual((await ok('GET', '/personen/1')).sorge_fuer.map((k) => k.id), [3, 4]);
  assert.deepEqual(await ok('GET', '/luecken'), []);
  const lookup = await ok('GET', '/stammdaten');
  assert.equal(lookup.bereiche.length, 10);
  assert.equal(lookup.rechtsgrundlagen.length, 15);
  assert.equal(lookup.akte_rollen.length, 7);

  const [az, ben] = [await fileOf(3), await fileOf(4)];
  const search = async (q) => (await ok('GET', `/akten?q=${encodeURIComponent(q)}`)).map((a) => a.aktenzeichen);
  assert.deepEqual(await search(''), [az, ben]); // open files first
  assert.deepEqual(await search(az.toLowerCase()), [az]);
  assert.deepEqual(await search('mia muster'), [az]);
  assert.deepEqual(await search('helga'), [az]);
  assert.deepEqual(await search('helga mia'), []);
  const file = await ok('GET', `/akten/${az}`);
  assert.equal(file.hauptperson.id, 3);
  assert.deepEqual(file.beteiligte.map((b) => [b.id, b.rolle, b.verwandtschaft]),
    [[1, 'Elternteil', 'Elternteil'], [5, 'Pflegeperson', 'Großelternteil']]);
  assert.deepEqual(file.vorschlaege.map((v) => [v.id, v.rolle_code]), [[2, 'ELTERNTEIL'], [4, 'GESCHWISTER']]);
  assert.deepEqual(file.verlauf.map((v) => v.art), ['geschlossen', 'wieder geöffnet']);
});

test('correct, resume and delete', async () => {
  await ok('POST', '/staaten', { code: 'fr', name: 'Frankreich' });
  await fails(/bereits vorhanden/, 'POST', '/staaten', { code: 'FR', name: 'Frankreich' });
  const [entry] = (await ok('GET', '/personen/3/sorgerecht')).historie;
  await ok('PUT', `/sorgerecht/${entry.id}`, { ...entry, aktenzeichen: 'neu' });
  await ok('POST', '/sorgerecht/ruhen', { kind_id: 4, inhaber_person_id: 2, ab: '2026-10-01', ruht: false });
  const ben = (await ok('GET', '/personen/4/sorgerecht')).historie.filter((s) => s.inhaber_person_id === 2);
  assert.ok(ben.some((s) => s.ruht && s.gueltig_bis === '2026-09-30'));
  assert.ok(ben.some((s) => !s.ruht && s.gueltig_ab === '2026-10-01' && s.gueltig_bis === null));
  await ok('DELETE', `/sorgerecht/${entry.id}`);
  await ok('PUT', '/institutionen/1', { name: 'Jugendamt', anschrift: linden });
  await fails(/Inhaber von Sorgerecht/, 'DELETE', '/institutionen/1');
  for (const p of [3, 4]) await ok('DELETE', `/akten/${await fileOf(p)}`); // one open, one closed
  assert.equal((await pool.query('SELECT 1 FROM akte_beteiligter UNION ALL SELECT 1 FROM akte_verlauf')).rowCount, 0);
  await ok('DELETE', '/personen/3');
  await ok('DELETE', '/personen/4');
  await ok('DELETE', '/personen/1');
  await ok('DELETE', '/institutionen/1');
});

test('file numbers', async () => {
  const cases = [
    ['Özdemir', 'Émile', 'OZE'], ['Müller', 'Ägidius', 'MUA'], ['Weiß', 'ßeta', 'WES'], ["O'Neill", 'Una', 'ONU'],
    ['von Berg', 'Karl-Heinz', 'VOK'], ['O', 'Li', 'OXL'], ['Łuk', 'Øle', 'LUO'], ['Иванов', 'Анна', 'XXX'],
    ['O\u0308zdemir', 'Ali', 'OZA'],
  ];
  for (const [nachname, vorname, prefix] of cases) {
    const { aktenzeichen } = await ok('POST', '/akten', { person: { nachname, vorname }, abteilung_code: 'H/JA/ASD1' });
    assert.match(aktenzeichen, new RegExp(`^${prefix}[0-9]{8}$`), nachname);
  }

  // A failing file creation must not leave the new person behind.
  const count = async () => (await pool.query('SELECT count(*) FROM person')).rows[0].count;
  const before = await count();
  await fails(/fünf Ziffern/, 'POST', '/akten',
    { person: { nachname: 'Halb', vorname: 'Fertig', anschrift: { ...linden, postleitzahl: '1' } }, abteilung_code: 'H/JA/ASD1' });
  assert.equal(await count(), before);

  // The number survives a change of name and cannot be changed in the database either.
  const [{ aktenzeichen: az, hauptperson_id: p }] = await ok('GET', '/akten?q=O%27Neill');
  await ok('PUT', `/personen/${p}`, { nachname: 'Neu', vorname: 'Name' });
  assert.equal(await fileOf(p), az);
  await assert.rejects(pool.query("UPDATE akte SET aktenzeichen = 'ABC12345678' WHERE hauptperson_id = $1", [p]), /unveränderlich/);

  // A number that is already taken is drawn again: the same seed yields the same first draw.
  const seeded = (sql) => transaction(pool, async (db) => {
    await db.query('SELECT setseed(0.5)');
    return (await db.query(sql)).rows[0].az;
  });
  const first = (await ok('POST', '/personen', { nachname: 'Doppelt', vorname: 'Eins' })).id;
  const second = (await ok('POST', '/personen', { nachname: 'Doppelt', vorname: 'Erna' })).id;
  const one = await seeded(`SELECT akte_anlegen(${first}, 'H/JA/ASD1') AS az`);
  const two = await seeded(`SELECT akte_anlegen(${second}, 'H/JA/ASD1') AS az`);
  assert.match(two, /^DOE[0-9]{8}$/);
  assert.notEqual(one, two);
});

test('foreign origins and host names are rejected', async () => {
  const status = (headers) => new Promise((resolve, reject) => {
    http.get(`${base}/api/personen`, { headers }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
  });
  assert.equal(await status({ Origin: 'http://evil.example' }), 403);
  assert.equal(await status({ Host: 'evil.example' }), 403);
  assert.equal(await status({ 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.equal(await status({}), 200);
});

// --- Departments (Abteilungen) of a file -----------------------------------
// These tests create their own people and do not rely on ids used above.

// Number of files and people, to show that a rejected request left nothing behind.
const totals = async () => (await pool.query(
  'SELECT (SELECT count(*) FROM akte) AS akten, (SELECT count(*) FROM person) AS personen')).rows[0];

const newPerson = async (nachname) => (await ok('POST', '/personen', { nachname, vorname: 'Abt' })).id;

// Unlike fails(), this pins the exact status and returns the message.
async function rejected(status, body) {
  const r = await call('POST', '/akten', body);
  assert.equal(r.status, status, `${JSON.stringify(body)}: ${r.status} ${r.body.fehler}`);
  return r.body.fehler;
}

test('department: the master data lists all 21 departments in order', async () => {
  const offices = ['M Hamburg-Mitte', 'A Altona', 'E Eimsbüttel', 'N Hamburg-Nord', 'W Wandsbek',
    'B Bergedorf', 'H Harburg'].map((o) => [o[0], o.slice(2)]);
  const expected = offices.flatMap(([kuerzel, bezirksamt]) =>
    [1, 2, 3].map((n) => ({ code: `${kuerzel}/JA/ASD${n}`, bezirksamt })));
  const { abteilungen } = await ok('GET', '/stammdaten');
  assert.equal(abteilungen.length, 21);
  assert.equal(abteilungen[0].code, 'M/JA/ASD1');
  assert.equal(abteilungen.at(-1).code, 'H/JA/ASD3');
  assert.deepEqual(abteilungen, expected);
});

test('department: a missing, empty or blank department creates nothing', async () => {
  const person_id = await newPerson('Ohneabteilung');
  const before = await totals();
  for (const abteilung_code of [undefined, null, '', '   ', ' \t\n ']) {
    for (const main of [{ person_id }, { person: { nachname: 'Nie', vorname: 'Angelegt' } }]) {
      assert.match(await rejected(400, { ...main, abteilung_code }), /Abteilung/);
    }
  }
  assert.deepEqual(await totals(), before);
});

test('department: an unknown code is rejected and a new person is rolled back', async () => {
  const person_id = await newPerson('Unbekannt');
  const before = await totals();
  const anschrift = { strasse: 'Rollbackweg', hausnummer: '1', postleitzahl: '20095', ort: 'Hamburg' };
  for (const abteilung_code of ['X/JA/ASD1', 'H/JA/ASD4', 'h/ja/asd1']) {
    for (const main of [{ person_id }, { person: { nachname: 'Zurück', vorname: 'Gerollt', staaten: ['DE'], anschrift } }]) {
      assert.equal(await rejected(409, { ...main, abteilung_code }), 'Diese Abteilung gibt es nicht.');
    }
  }
  assert.deepEqual(await totals(), before);
  assert.equal((await pool.query("SELECT 1 FROM anschrift WHERE strasse = 'Rollbackweg'")).rowCount, 0);
});

test('department: direct SQL cannot bypass it', async () => {
  const person_id = await newPerson('Direkt');
  const before = await totals();
  const mandatory = { constraint: 'akte_abteilung_pflicht' };
  await assert.rejects(pool.query('SELECT akte_anlegen($1, NULL)', [person_id]), mandatory);
  await assert.rejects(pool.query(
    "INSERT INTO akte (aktenzeichen, hauptperson_id) VALUES ('DIA00000001', $1)", [person_id]), mandatory);
  // The old one-argument function is gone.
  await assert.rejects(pool.query('SELECT akte_anlegen($1::bigint)', [person_id]), { code: '42883' });
  await assert.rejects(pool.query("SELECT akte_anlegen($1, 'H/JA/ASD4')", [person_id]),
    { constraint: 'akte_abteilung_code_fkey' });
  assert.deepEqual(await totals(), before);

  const { aktenzeichen } = await ok('POST', '/akten', { person_id, abteilung_code: 'N/JA/ASD2' });
  await assert.rejects(pool.query('UPDATE akte SET abteilung_code = NULL WHERE aktenzeichen = $1', [aktenzeichen]),
    mandatory);
  assert.equal((await ok('GET', `/akten/${aktenzeichen}`)).akte.abteilung_code, 'N/JA/ASD2');
});

test('department: list and file page data contain the chosen department', async () => {
  const existing = await ok('POST', '/akten',
    { person_id: await newPerson('Listenfall'), abteilung_code: 'E/JA/ASD3' });
  // Surrounding blanks are trimmed like in every other text field.
  const created = await ok('POST', '/akten',
    { person: { nachname: 'Seitenfall', vorname: 'Abt' }, abteilung_code: '  B/JA/ASD2 ' });
  const list = await ok('GET', '/akten');
  for (const [{ aktenzeichen }, code] of [[existing, 'E/JA/ASD3'], [created, 'B/JA/ASD2']]) {
    assert.equal(list.find((a) => a.aktenzeichen === aktenzeichen).abteilung_code, code);
    assert.equal((await ok('GET', `/akten/${aktenzeichen}`)).akte.abteilung_code, code);
  }
});

test('department: upgrading a database that already has files keeps them usable', async (t) => {
  // Two files created with the schema as it was before departments existed.
  cluster.createDatabase('familien_alt', `
    SET search_path = familie, public;
    INSERT INTO person (nachname, vorname) VALUES ('Altfall', 'Erna'), ('Altfall', 'Otto'), ('Neben', 'Nina');
    SELECT akte_anlegen(id) FROM person WHERE vorname IN ('Erna', 'Otto') ORDER BY id;
    INSERT INTO akte_beteiligter
      SELECT aktenzeichen, 3, 'SONSTIGE', 'vor der Umstellung' FROM akte WHERE hauptperson_id = 2;
    SELECT akte_schliessen(aktenzeichen, 'alt') FROM akte WHERE hauptperson_id = 2;
  `);
  const db = createPool(cluster.connection('familien_alt'));
  const app = createApp(db).listen(0, '127.0.0.1');
  t.after(async () => {
    app.closeAllConnections();
    app.close();
    await db.end();
  });
  await new Promise((r) => app.once('listening', r));
  const request = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${app.address().port}/api${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const done = async (...args) => {
    const r = await request(...args);
    assert.ok(r.status < 300, `${args[0]} ${args[1]}: ${r.status} ${r.body.fehler}`);
    return r.body;
  };

  const list = await done('GET', '/akten');
  assert.deepEqual(list.map((a) => [a.hauptperson_id, a.abteilung_code, a.geschlossen]),
    [[1, null, false], [2, null, true]]);
  const [erna, otto] = list.map((a) => a.aktenzeichen);
  const old = await done('GET', `/akten/${otto}`);
  assert.equal(old.akte.abteilung_code, null);
  assert.deepEqual(old.beteiligte.map((b) => [b.id, b.bemerkung]), [[3, 'vor der Umstellung']]);
  assert.deepEqual(old.verlauf.map((v) => [v.art, v.grund]), [['geschlossen', 'alt']]);
  assert.deepEqual((await done('GET', '/personen/1')).akten.map((a) => a.aktenzeichen), [erna]);

  // Still usable without a department: participants, close, reopen.
  await done('POST', `/akten/${erna}/beteiligte`, { person_id: 3, rolle_code: 'SONSTIGE' });
  await done('PUT', `/akten/${erna}/beteiligte/3`, { rolle_code: 'VERWANDT' });
  await done('POST', `/akten/${erna}/schliessen`, { grund: 'fertig' });
  await done('POST', `/akten/${erna}/oeffnen`, { grund: 'wieder' });
  await done('DELETE', `/akten/${erna}/beteiligte/3`);
  const file = await done('GET', `/akten/${erna}`);
  assert.equal(file.akte.abteilung_code, null);
  assert.equal(file.akte.geschlossen, false);
  assert.deepEqual(file.verlauf.map((v) => v.art), ['geschlossen', 'wieder geöffnet']);
  await done('POST', `/akten/${otto}/oeffnen`, {});

  // New files need a department in the upgraded database too.
  const missing = await request('POST', '/akten', { person_id: 3 });
  assert.equal(missing.status, 400);
  assert.match(missing.body.fehler, /Abteilung/);
  await assert.rejects(db.query('SELECT akte_anlegen(3, NULL)'), { constraint: 'akte_abteilung_pflicht' });

  // An old file can be given a valid department, as in example B16.
  await assert.rejects(db.query("UPDATE akte SET abteilung_code = 'X/JA/ASD1' WHERE aktenzeichen = $1", [otto]),
    { constraint: 'akte_abteilung_code_fkey' });
  const update = await db.query("UPDATE akte SET abteilung_code = 'W/JA/ASD1' WHERE aktenzeichen = $1", [otto]);
  assert.equal(update.rowCount, 1);
  assert.equal((await done('GET', `/akten/${otto}`)).akte.abteilung_code, 'W/JA/ASD1');

  // Both kinds of old file can be deleted.
  await done('DELETE', `/akten/${erna}`);
  await done('DELETE', `/akten/${otto}`);
  assert.deepEqual(await done('GET', '/akten'), []);
});

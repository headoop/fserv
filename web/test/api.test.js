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
  const mia = (await ok('POST', '/akten', { person_id: 3 })).aktenzeichen;
  assert.match(mia, /^MUM[0-9]{8}$/);
  assert.match((await ok('POST', '/akten', { person_id: 4 })).aktenzeichen, /^MUB[0-9]{8}$/);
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
  await fails(/bereits eine Akte/, 'POST', '/akten', { person_id: 3 });
  await fails(/Hauptbeteiligte Person/, 'POST', '/akten', {});
  await fails(/nicht gefunden/, 'POST', '/akten', { person_id: 999 });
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
    'SELECT left(aktenzeichen, 3), hauptperson_id, angelegt_am, geschlossen, geschlossen_am FROM v_akte ORDER BY 2',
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
    const { aktenzeichen } = await ok('POST', '/akten', { person: { nachname, vorname } });
    assert.match(aktenzeichen, new RegExp(`^${prefix}[0-9]{8}$`), nachname);
  }

  // A failing file creation must not leave the new person behind.
  const count = async () => (await pool.query('SELECT count(*) FROM person')).rows[0].count;
  const before = await count();
  await fails(/fünf Ziffern/, 'POST', '/akten',
    { person: { nachname: 'Halb', vorname: 'Fertig', anschrift: { ...linden, postleitzahl: '1' } } });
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
  const one = await seeded(`SELECT akte_anlegen(${first}) AS az`);
  const two = await seeded(`SELECT akte_anlegen(${second}) AS az`);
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

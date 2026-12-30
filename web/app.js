import { fileURLToPath } from 'node:url';
import express from 'express';
import { transaction } from './db.js';
import { UserError, describeError } from './errors.js';

// --- Input normalisation ---------------------------------------------------

const text = (v) => (v === null || v === undefined ? null : String(v).trim() || null);

const need = (v, label) => {
  const t = text(v);
  if (!t) throw new UserError(`Bitte ausfüllen: ${label}.`);
  return t;
};

const id = (v, label = 'Eintrag') => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw new UserError(`Bitte auswählen: ${label}.`);
  return n;
};

const optId = (v, label) => (text(v) === null ? null : id(v, label));

const date = (v) => {
  const t = text(v);
  if (t && !/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new UserError('Ungültiges Datum.');
  return t;
};

const needDate = (v, label) => date(need(v, label));

const triState = (v) => (typeof v === 'boolean' ? v : null);

const address = (a) => ({
  strasse: need(a.strasse, 'Straße'),
  hausnummer: need(a.hausnummer, 'Hausnummer'),
  zusatz: text(a.adresszusatz),
  plz: need(a.postleitzahl, 'Postleitzahl'),
  ort: need(a.ort, 'Ort'),
});

const personFields = (b) => [
  need(b.nachname, 'Nachname'), need(b.vorname, 'Vorname'), text(b.weitere_vornamen),
  date(b.geburtsdatum), date(b.sterbedatum), text(b.geschlecht), triState(b.migrationshintergrund),
];

const countries = (b) => (Array.isArray(b.staaten) ? b.staaten.map(String) : []);

/** Returns [personId, institutionId], exactly one of them set. */
const holder = (b) => {
  const h = [optId(b.inhaber_person_id, 'Inhaber'), optId(b.inhaber_institution_id, 'Inhaber')];
  if (h.filter((x) => x !== null).length !== 1) throw new UserError('Bitte genau einen Inhaber auswählen.');
  return h;
};

// --- Shared queries --------------------------------------------------------

/** Returns the id of an address, creating it if needed; null for "no address". */
async function addressId(db, a) {
  if (!a) return null;
  const n = address(a);
  const { rows } = await db.query('SELECT anschrift_holen($1, $2, $3, $4, $5) AS id',
    [n.strasse, n.hausnummer, n.plz, n.ort, n.zusatz]);
  return rows[0].id;
}

const affected = (result, what = 'Eintrag') => {
  if (result.rowCount === 0) throw new UserError(`${what} nicht gefunden.`, 404);
};

const searchWords = (q) => (text(q) ?? '').split(/\s+/).filter(Boolean)
  .map((w) => w.replace(/[\\%_]/g, '\\$&'));

/** SQL condition: the word w starts one of the name parts of the person row p. */
const nameStarts = (p, w) => `(
  concat_ws(' ', '', ${p}.nachname, ${p}.vorname, ${p}.weitere_vornamen) ILIKE '% ' || ${w} || '%'
  OR concat_ws('-', '', ${p}.nachname, ${p}.vorname, ${p}.weitere_vornamen) ILIKE '%-' || ${w} || '%')`;

async function createPerson(db, b) {
  const [nachname, vorname, weitere, geboren, gestorben, geschlecht, mig] = personFields(b);
  const anschrift = await addressId(db, b.anschrift);
  const { rows } = await db.query('SELECT person_anlegen($1, $2, $3, $4, $5, $6, $7, $8, $9) AS id',
    [nachname, vorname, weitere, geboren, geschlecht, mig, countries(b), anschrift, gestorben]);
  return rows[0].id;
}

const fileNumber = (v) => {
  const az = need(v, 'Aktenzeichen').toUpperCase();
  if (!/^[A-Z]{3}[0-9]{8}$/.test(az)) throw new UserError('Akte nicht gefunden.', 404);
  return az;
};

// Files a person belongs to; rolle is NULL for the main person.
const FILES_OF_PERSON = `
  SELECT a.aktenzeichen, a.geschlossen, NULL AS rolle FROM v_akte a WHERE a.hauptperson_id = $1
  UNION ALL
  SELECT a.aktenzeichen, a.geschlossen, r.bezeichnung
    FROM akte_beteiligter b JOIN v_akte a USING (aktenzeichen) JOIN akte_rolle r ON r.code = b.rolle_code
   WHERE b.person_id = $1
   ORDER BY rolle NULLS FIRST, aktenzeichen`;

const CUSTODY = `
  SELECT s.id, s.kind_id, k.vorname || ' ' || k.nachname AS kind,
         s.inhaber_person_id, s.inhaber_institution_id,
         coalesce(p.vorname || ' ' || p.nachname, i.name) AS inhaber,
         s.bereich_code, b.bezeichnung AS bereich, s.gueltig_ab, s.gueltig_bis, s.ruht,
         s.rechtsgrundlage_code, r.bezeichnung AS rechtsgrundlage, r.norm, s.aktenzeichen
    FROM sorgerecht s
    JOIN person k ON k.id = s.kind_id
    JOIN sorgebereich b ON b.code = s.bereich_code
    JOIN sorge_rechtsgrundlage r ON r.code = s.rechtsgrundlage_code
    LEFT JOIN person p ON p.id = s.inhaber_person_id
    LEFT JOIN institution i ON i.id = s.inhaber_institution_id`;

const UNUSED_ADDRESS = `
   NOT EXISTS (SELECT 1 FROM person WHERE anschrift_id = a.id)
   AND NOT EXISTS (SELECT 1 FROM institution WHERE anschrift_id = a.id)`;

export function createApp(pool) {
  const app = express();
  app.disable('x-powered-by');

  // The site has no login, so only this machine's own pages may talk to it:
  // the Host check stops DNS rebinding, the Origin check stops cross-site requests.
  app.use((req, res, next) => {
    const host = req.headers.host ?? '';
    const { origin } = req.headers;
    const site = req.headers['sec-fetch-site'];
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)
        || (origin && origin !== `http://${host}`)
        || (req.path.startsWith('/api') && site && !['same-origin', 'none'].includes(site))) {
      return res.status(403).json({ fehler: 'Zugriff nur über diese Webseite auf diesem Rechner.' });
    }
    res.set({
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    next();
  });
  app.use(express.static(fileURLToPath(new URL('./public', import.meta.url)), { cacheControl: false }));
  app.use(express.json());
  app.use((req, res, next) => { req.body ??= {}; next(); });

  const rows = async (sql, params) => (await pool.query(sql, params)).rows;

  // --- Lookup data ---------------------------------------------------------

  app.get('/api/stammdaten', async (req, res) => {
    const [staaten, bereiche, rechtsgrundlagen, institutionen, akte_rollen, abteilungen] = await Promise.all([
      rows('SELECT code, name FROM staat ORDER BY name'),
      rows('SELECT code, bezeichnung, teil_von FROM sorgebereich ORDER BY bezeichnung'),
      rows('SELECT code, bezeichnung, norm FROM sorge_rechtsgrundlage ORDER BY norm'),
      rows(`SELECT i.id, i.name, i.anschrift_id, a.strasse, a.hausnummer, a.adresszusatz, a.postleitzahl, a.ort
              FROM institution i LEFT JOIN anschrift a ON a.id = i.anschrift_id ORDER BY i.name, i.id`),
      rows('SELECT code, bezeichnung FROM akte_rolle ORDER BY reihenfolge'),
      rows(`SELECT a.code, b.name AS bezirksamt FROM abteilung a JOIN bezirksamt b ON b.kuerzel = a.bezirksamt_kuerzel
             ORDER BY b.reihenfolge, a.name`),
    ]);
    res.json({ staaten, bereiche, rechtsgrundlagen, institutionen, akte_rollen, abteilungen });
  });

  app.post('/api/staaten', async (req, res) => {
    const code = need(req.body.code, 'Code').toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) throw new UserError('Der Code besteht aus zwei Buchstaben, z. B. FR.');
    await pool.query('INSERT INTO staat VALUES ($1, $2)', [code, need(req.body.name, 'Name')]);
    res.status(201).json({ code });
  });

  // --- People --------------------------------------------------------------

  app.get('/api/personen', async (req, res) => {
    // Every word must start one of the name parts, so "anna mus" finds Anna Muster.
    res.json(await rows(`
      SELECT * FROM v_person p
       WHERE NOT EXISTS (SELECT 1 FROM unnest($1::text[]) w WHERE NOT ${nameStarts('p', 'w')})
       ORDER BY nachname, vorname, geburtsdatum, id LIMIT 500`, [searchWords(req.query.q)]));
  });

  app.post('/api/personen', async (req, res) => {
    const newId = await transaction(pool, (db) => createPerson(db, req.body));
    res.status(201).json({ id: newId });
  });

  app.get('/api/personen/:id', async (req, res) => {
    const p = id(req.params.id);
    const [person] = await rows(`
      SELECT v.*, p.anschrift_id,
             ARRAY(SELECT staat_code::text FROM staatsangehoerigkeit WHERE person_id = p.id ORDER BY 1) AS staaten
        FROM v_person v JOIN person p USING (id) WHERE id = $1`, [p]);
    if (!person) throw new UserError('Person nicht gefunden.', 404);
    const [bewohner, institutionen, verwandte, sorge_fuer, inhaber_von, akten] = await Promise.all([
      rows(`SELECT id, vorname, nachname FROM person
             WHERE anschrift_id = $1 AND id <> $2 ORDER BY nachname, vorname`, [person.anschrift_id, p]),
      rows('SELECT id, name FROM institution WHERE anschrift_id = $1 ORDER BY name', [person.anschrift_id]),
      // e and d identify the stored row behind a relation, if there is one that can be removed.
      rows(`
        SELECT v.grad, v.beziehung, v.zusatz, p.id, p.vorname, p.nachname, p.geburtsdatum, p.sterbedatum,
               e.kind_id, e.elternteil_id, e.art, d.person_id AS direkt_person_id, d.verwandt_id AS direkt_verwandt_id
          FROM v_verwandtschaft v
          JOIN person p ON p.id = v.verwandt_id
          LEFT JOIN elternschaft e
            ON (v.beziehung = 'Elternteil' AND (e.kind_id, e.elternteil_id) = (v.person_id, v.verwandt_id))
            OR (v.beziehung = 'Kind'       AND (e.kind_id, e.elternteil_id) = (v.verwandt_id, v.person_id))
          LEFT JOIN verwandtschaft_direkt d
            ON (v.beziehung = 'Geschwister' AND d.art = 'Geschwister'
                AND d.person_id = least(v.person_id, v.verwandt_id)
                AND d.verwandt_id = greatest(v.person_id, v.verwandt_id))
            OR (v.beziehung = 'Großelternteil' AND d.art = 'Großelternteil'
                AND (d.person_id, d.verwandt_id) = (v.person_id, v.verwandt_id))
            OR (v.beziehung = 'Enkelkind' AND d.art = 'Großelternteil'
                AND (d.person_id, d.verwandt_id) = (v.verwandt_id, v.person_id))
         WHERE v.person_id = $1
         ORDER BY v.grad, v.beziehung, p.geburtsdatum, p.id`, [p]),
      rows(`SELECT k.id, k.vorname, k.nachname, u.umfang, u.allein, u.gemeinsam
              FROM v_sorgerecht_uebersicht u JOIN person k ON k.id = u.kind_id
             WHERE u.inhaber_person_id = $1 ORDER BY k.geburtsdatum, k.id`, [p]),
      rows(`${CUSTODY} WHERE s.inhaber_person_id = $1 ORDER BY kind, s.gueltig_ab, bereich`, [p]),
      rows(FILES_OF_PERSON, [p]),
    ]);
    res.json({ person, bewohner, institutionen, verwandte, sorge_fuer, inhaber_von, akten });
  });

  app.put('/api/personen/:id', async (req, res) => {
    const p = id(req.params.id);
    const fields = personFields(req.body);
    const staaten = countries(req.body);
    await transaction(pool, async (db) => {
      affected(await db.query(`
        UPDATE person SET nachname = $2, vorname = $3, weitere_vornamen = $4, geburtsdatum = $5,
                          sterbedatum = $6, geschlecht = $7, migrationshintergrund = $8
         WHERE id = $1`, [p, ...fields]), 'Person');
      await db.query('DELETE FROM staatsangehoerigkeit WHERE person_id = $1 AND staat_code <> ALL ($2::text[])',
        [p, staaten]);
      await db.query(`INSERT INTO staatsangehoerigkeit SELECT DISTINCT $1::bigint, s FROM unnest($2::text[]) s
                      ON CONFLICT DO NOTHING`, [p, staaten]);
      // The schema checks ages only when parentage changes, not when a birth date does.
      const bad = await db.query(`
        SELECT 1 FROM elternschaft x JOIN person e ON e.id = x.elternteil_id JOIN person k ON k.id = x.kind_id
         WHERE $1 IN (x.kind_id, x.elternteil_id) AND e.geburtsdatum >= k.geburtsdatum`, [p]);
      if (bad.rowCount) {
        throw new UserError('Mit diesem Geburtsdatum wäre ein Elternteil nicht älter als sein Kind.', 409);
      }
    });
    res.json({ id: p });
  });

  app.get('/api/personen/:id/loeschvorschau', async (req, res) => {
    const p = id(req.params.id);
    const [staaten, eltern, direkt, sorge, blockiert, akten] = await Promise.all([
      rows(`SELECT s.name FROM staatsangehoerigkeit x JOIN staat s ON s.code = x.staat_code
             WHERE x.person_id = $1 ORDER BY 1`, [p]),
      rows(`SELECT CASE WHEN x.kind_id = $1 THEN 'Elternteil' ELSE 'Kind' END AS rolle, o.vorname, o.nachname
              FROM elternschaft x
              JOIN person o ON o.id = CASE WHEN x.kind_id = $1 THEN x.elternteil_id ELSE x.kind_id END
             WHERE $1 IN (x.kind_id, x.elternteil_id) ORDER BY 1, 2`, [p]),
      rows(`SELECT CASE WHEN x.art = 'Geschwister' OR x.person_id = $1 THEN x.art ELSE 'Enkelkind' END AS rolle,
                   o.vorname, o.nachname
              FROM verwandtschaft_direkt x
              JOIN person o ON o.id = CASE WHEN x.person_id = $1 THEN x.verwandt_id ELSE x.person_id END
             WHERE $1 IN (x.person_id, x.verwandt_id) ORDER BY 1, 2`, [p]),
      rows(`${CUSTODY} WHERE s.kind_id = $1 ORDER BY s.gueltig_ab, inhaber`, [p]),
      rows(`${CUSTODY} WHERE s.inhaber_person_id = $1 ORDER BY kind, s.gueltig_ab`, [p]),
      rows(FILES_OF_PERSON, [p]),
    ]);
    res.json({ staaten: staaten.map((s) => s.name), verwandte: [...eltern, ...direkt], sorge, blockiert, akten });
  });

  app.delete('/api/personen/:id', async (req, res) => {
    affected(await pool.query('DELETE FROM person WHERE id = $1', [id(req.params.id)]), 'Person');
    res.json({});
  });

  // --- Files (Akten) -------------------------------------------------------

  app.get('/api/akten', async (req, res) => {
    // All words must match the file number or main person, or one further participant.
    res.json(await rows(`
      SELECT a.*, p.vorname, p.nachname, p.geburtsdatum, p.sterbedatum,
             (SELECT string_agg(o.vorname || ' ' || o.nachname, ', ' ORDER BY r.reihenfolge, o.nachname, o.vorname)
                FROM akte_beteiligter b JOIN person o ON o.id = b.person_id JOIN akte_rolle r ON r.code = b.rolle_code
               WHERE b.aktenzeichen = a.aktenzeichen) AS beteiligte
        FROM v_akte a JOIN person p ON p.id = a.hauptperson_id
       WHERE NOT EXISTS (
             SELECT 1 FROM unnest($1::text[]) w
              WHERE NOT (a.aktenzeichen ILIKE w || '%'
                         OR (w ~ '^[0-9]+$' AND a.aktenzeichen LIKE '%' || w || '%')
                         OR ${nameStarts('p', 'w')}))
          OR EXISTS (
             SELECT 1 FROM akte_beteiligter b JOIN person o ON o.id = b.person_id
              WHERE b.aktenzeichen = a.aktenzeichen
                AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) w WHERE NOT ${nameStarts('o', 'w')}))
       ORDER BY a.geschlossen, p.nachname, p.vorname, a.aktenzeichen LIMIT 500`, [searchWords(req.query.q)]));
  });

  // Takes an existing person (person_id) or creates one (person) together with the file.
  app.post('/api/akten', async (req, res) => {
    const { person_id, person } = req.body;
    const existing = person ? null : id(person_id, 'Hauptbeteiligte Person');
    const abteilung = need(req.body.abteilung_code, 'Abteilung');
    const aktenzeichen = await transaction(pool, async (db) => {
      const main = existing ?? await createPerson(db, person);
      return (await db.query('SELECT akte_anlegen($1, $2) AS az', [main, abteilung])).rows[0].az;
    });
    res.status(201).json({ aktenzeichen });
  });

  app.get('/api/akten/:az', async (req, res) => {
    const az = fileNumber(req.params.az);
    const [akte] = await rows('SELECT * FROM v_akte WHERE aktenzeichen = $1', [az]);
    if (!akte) throw new UserError('Akte nicht gefunden.', 404);
    const [[hauptperson], beteiligte, vorschlaege, verlauf] = await Promise.all([
      rows('SELECT * FROM v_person WHERE id = $1', [akte.hauptperson_id]),
      rows(`SELECT p.id, p.vorname, p.nachname, p.geburtsdatum, p.sterbedatum,
                   b.rolle_code, r.bezeichnung AS rolle, b.bemerkung,
                   (SELECT string_agg(DISTINCT v.beziehung, ', ') FROM v_verwandtschaft v
                     WHERE v.person_id = $2 AND v.verwandt_id = p.id) AS verwandtschaft
              FROM akte_beteiligter b
              JOIN person p ON p.id = b.person_id
              JOIN akte_rolle r ON r.code = b.rolle_code
             WHERE b.aktenzeichen = $1
             ORDER BY r.reihenfolge, p.nachname, p.vorname, p.id`, [az, akte.hauptperson_id]),
      rows(`SELECT p.id, p.vorname, p.nachname, p.geburtsdatum, p.sterbedatum, v.anlass, v.rolle_code
              FROM v_akte_vorschlag v
              JOIN person p ON p.id = v.person_id
              JOIN akte_rolle r ON r.code = v.rolle_code
             WHERE v.aktenzeichen = $1
             ORDER BY r.reihenfolge, p.nachname, p.vorname, p.id`, [az]),
      rows('SELECT art, am, grund FROM akte_verlauf WHERE aktenzeichen = $1 ORDER BY id', [az]),
    ]);
    res.json({ akte, hauptperson, beteiligte, vorschlaege, verlauf });
  });

  app.delete('/api/akten/:az', async (req, res) => {
    affected(await pool.query('DELETE FROM akte WHERE aktenzeichen = $1', [fileNumber(req.params.az)]), 'Akte');
    res.json({});
  });

  app.post('/api/akten/:az/schliessen', async (req, res) => {
    await pool.query('SELECT akte_schliessen($1, $2)', [fileNumber(req.params.az), text(req.body.grund)]);
    res.json({});
  });

  app.post('/api/akten/:az/oeffnen', async (req, res) => {
    await pool.query('SELECT akte_oeffnen($1, $2)', [fileNumber(req.params.az), text(req.body.grund)]);
    res.json({});
  });

  app.post('/api/akten/:az/beteiligte', async (req, res) => {
    const b = req.body;
    await pool.query('INSERT INTO akte_beteiligter VALUES ($1, $2, $3, $4)',
      [fileNumber(req.params.az), id(b.person_id, 'Person'), need(b.rolle_code, 'Rolle'), text(b.bemerkung)]);
    res.status(201).json({});
  });

  app.put('/api/akten/:az/beteiligte/:person', async (req, res) => {
    affected(await pool.query(`
      UPDATE akte_beteiligter SET rolle_code = $3, bemerkung = $4 WHERE aktenzeichen = $1 AND person_id = $2`,
    [fileNumber(req.params.az), id(req.params.person), need(req.body.rolle_code, 'Rolle'), text(req.body.bemerkung)]),
    'Beteiligte Person');
    res.json({});
  });

  app.delete('/api/akten/:az/beteiligte/:person', async (req, res) => {
    affected(await pool.query('DELETE FROM akte_beteiligter WHERE aktenzeichen = $1 AND person_id = $2',
      [fileNumber(req.params.az), id(req.params.person)]), 'Beteiligte Person');
    res.json({});
  });

  // --- Addresses -----------------------------------------------------------

  app.post('/api/umzug', async (req, res) => {
    const people = (Array.isArray(req.body.personen) ? req.body.personen : []).map((p) => id(p, 'Person'));
    if (!people.length) throw new UserError('Bitte mindestens eine Person auswählen.');
    await transaction(pool, async (db) => {
      affected(await db.query('UPDATE person SET anschrift_id = $1 WHERE id = ANY ($2::bigint[])',
        [await addressId(db, req.body.anschrift), people]), 'Person');
    });
    res.json({});
  });

  app.get('/api/anschriften/unbenutzt', async (req, res) => {
    res.json(await rows(`SELECT * FROM anschrift a WHERE ${UNUSED_ADDRESS} ORDER BY ort, strasse, hausnummer`));
  });

  app.delete('/api/anschriften/unbenutzt', async (req, res) => {
    const r = await pool.query(`DELETE FROM anschrift a WHERE ${UNUSED_ADDRESS}`);
    res.json({ anzahl: r.rowCount });
  });

  app.put('/api/anschriften/:id', async (req, res) => {
    const a = address(req.body);
    affected(await pool.query(`
      UPDATE anschrift SET strasse = $2, hausnummer = $3, adresszusatz = $4, postleitzahl = $5, ort = $6
       WHERE id = $1`, [id(req.params.id), a.strasse, a.hausnummer, a.zusatz, a.plz, a.ort]), 'Anschrift');
    res.json({});
  });

  // --- Relatives -----------------------------------------------------------

  app.post('/api/elternschaft', async (req, res) => {
    await pool.query('SELECT elternteil_zuordnen($1, $2, $3)',
      [id(req.body.kind_id, 'Kind'), id(req.body.elternteil_id, 'Elternteil'), text(req.body.art) ?? 'abstammung']);
    res.status(201).json({});
  });

  app.delete('/api/elternschaft/:kind/:elternteil', async (req, res) => {
    affected(await pool.query('DELETE FROM elternschaft WHERE kind_id = $1 AND elternteil_id = $2',
      [id(req.params.kind), id(req.params.elternteil)]));
    res.json({});
  });

  // Reading: verwandt_id is the <art> of person_id
  app.post('/api/verwandtschaft', async (req, res) => {
    let pair = [id(req.body.person_id, 'Person'), id(req.body.verwandt_id, 'Person')];
    const art = need(req.body.art, 'Art');
    if (art === 'Geschwister') pair = pair.sort((a, b) => a - b);
    await pool.query('INSERT INTO verwandtschaft_direkt VALUES ($1, $2, $3)', [...pair, art]);
    res.status(201).json({});
  });

  app.delete('/api/verwandtschaft/:person/:verwandt', async (req, res) => {
    affected(await pool.query('DELETE FROM verwandtschaft_direkt WHERE person_id = $1 AND verwandt_id = $2',
      [id(req.params.person), id(req.params.verwandt)]));
    res.json({});
  });

  // --- Institutions --------------------------------------------------------

  app.post('/api/institutionen', async (req, res) => {
    const name = need(req.body.name, 'Name');
    const newId = await transaction(pool, async (db) => (await db.query(
      'INSERT INTO institution (name, anschrift_id) VALUES ($1, $2) RETURNING id',
      [name, await addressId(db, req.body.anschrift)])).rows[0].id);
    res.status(201).json({ id: newId });
  });

  app.put('/api/institutionen/:id', async (req, res) => {
    const name = need(req.body.name, 'Name');
    await transaction(pool, async (db) => affected(await db.query(
      'UPDATE institution SET name = $2, anschrift_id = $3 WHERE id = $1',
      [id(req.params.id), name, await addressId(db, req.body.anschrift)]), 'Institution'));
    res.json({});
  });

  app.delete('/api/institutionen/:id', async (req, res) => {
    affected(await pool.query('DELETE FROM institution WHERE id = $1', [id(req.params.id)]), 'Institution');
    res.json({});
  });

  // --- Custody -------------------------------------------------------------

  app.get('/api/personen/:id/sorgerecht', async (req, res) => {
    const kind = id(req.params.id);
    const tag = date(req.query.tag);
    const [heute, stichtag, historie, luecken] = await Promise.all([
      rows(`SELECT coalesce(p.vorname || ' ' || p.nachname, i.name) AS inhaber, u.*
              FROM v_sorgerecht_uebersicht u
              LEFT JOIN person p ON p.id = u.inhaber_person_id
              LEFT JOIN institution i ON i.id = u.inhaber_institution_id
             WHERE u.kind_id = $1 ORDER BY 1`, [kind]),
      tag ? rows('SELECT * FROM sorgerecht_am($1, $2)', [kind, tag]) : null,
      rows(`${CUSTODY} WHERE s.kind_id = $1 ORDER BY s.gueltig_ab, inhaber, bereich`, [kind]),
      rows('SELECT fehlende_bereiche FROM v_sorgerecht_luecken WHERE kind_id = $1', [kind]),
    ]);
    res.json({ heute, stichtag, historie, fehlend: luecken[0]?.fehlende_bereiche ?? null });
  });

  app.post('/api/sorgerecht', async (req, res) => {
    const b = req.body;
    const { rows: [r] } = await pool.query(`
      INSERT INTO sorgerecht (kind_id, inhaber_person_id, inhaber_institution_id, bereich_code,
                              rechtsgrundlage_code, ruht, gueltig_ab, gueltig_bis, aktenzeichen)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [id(b.kind_id, 'Kind'), ...holder(b), need(b.bereich_code, 'Bereich'),
      need(b.rechtsgrundlage_code, 'Rechtsgrundlage'), b.ruht === true,
      needDate(b.gueltig_ab, 'Gültig ab'), date(b.gueltig_bis), text(b.aktenzeichen)]);
    res.status(201).json(r);
  });

  // Full joint custody of both recorded parents from birth
  app.post('/api/sorgerecht/eltern', async (req, res) => {
    const kind = id(req.body.kind_id, 'Kind');
    const grundlage = need(req.body.rechtsgrundlage_code, 'Rechtsgrundlage');
    await transaction(pool, async (db) => {
      const r = await db.query(`
        INSERT INTO sorgerecht (kind_id, inhaber_person_id, bereich_code, rechtsgrundlage_code, gueltig_ab)
        SELECT e.kind_id, e.elternteil_id, 'SORGE', $2, k.geburtsdatum
          FROM elternschaft e JOIN person k ON k.id = e.kind_id
         WHERE e.kind_id = $1 AND k.geburtsdatum IS NOT NULL`, [kind, grundlage]);
      if (r.rowCount !== 2) {
        throw new UserError('Dafür müssen das Geburtsdatum des Kindes und beide Eltern erfasst sein.', 409);
      }
    });
    res.status(201).json({});
  });

  app.post('/api/sorgerecht/uebertragen', async (req, res) => {
    const b = req.body;
    await pool.query('SELECT sorgebereich_uebertragen($1, $2, $3, $4, $5, $6, $7)',
      [id(b.kind_id, 'Kind'), need(b.bereich_code, 'Bereich'), needDate(b.ab, 'Ab'),
        need(b.rechtsgrundlage_code, 'Rechtsgrundlage'), ...holder(b), text(b.aktenzeichen)]);
    res.json({});
  });

  app.post('/api/sorgerecht/entziehen', async (req, res) => {
    const b = req.body;
    // "alle" must be explicit: without a holder the database function affects everyone.
    const target = b.alle === true ? [null, null] : holder(b);
    const { rows: [r] } = await pool.query('SELECT sorgebereich_entziehen($1, $2, $3, $4, $5) AS anzahl',
      [id(b.kind_id, 'Kind'), need(b.bereich_code, 'Bereich'), needDate(b.ab, 'Ab'), ...target]);
    if (r.anzahl === 0) throw new UserError('Ab diesem Tag hat niemand diesen Bereich inne.', 409);
    res.json(r);
  });

  // Suspends (ruht = true) or resumes (ruht = false) all custody of one holder from a given day.
  app.post('/api/sorgerecht/ruhen', async (req, res) => {
    const b = req.body;
    const kind = id(b.kind_id, 'Kind');
    const ab = needDate(b.ab, 'Ab');
    const ruht = b.ruht !== false;
    const target = holder(b);
    await transaction(pool, async (db) => {
      await db.query('SELECT 1 FROM person WHERE id = $1 FOR NO KEY UPDATE', [kind]);
      const { rows: entries } = await db.query(`
        SELECT id, gueltig_ab < $4 AS split FROM sorgerecht
         WHERE kind_id = $1
           AND inhaber_person_id IS NOT DISTINCT FROM $2::bigint
           AND inhaber_institution_id IS NOT DISTINCT FROM $3::bigint
           AND ruht <> $5 AND (gueltig_bis IS NULL OR gueltig_bis >= $4::date)`, [kind, ...target, ab, ruht]);
      if (!entries.length) {
        throw new UserError(ruht ? 'Dieser Inhaber hat ab diesem Tag kein Sorgerecht, das ruhen könnte.'
          : 'Bei diesem Inhaber ruht ab diesem Tag kein Sorgerecht.', 409);
      }
      for (const e of entries) {
        if (!e.split) {
          await db.query('UPDATE sorgerecht SET ruht = $2 WHERE id = $1', [e.id, ruht]);
          continue;
        }
        // Keep the state so far as history and continue with a new entry.
        const { rows: [old] } = await db.query('SELECT gueltig_bis FROM sorgerecht WHERE id = $1', [e.id]);
        await db.query('UPDATE sorgerecht SET gueltig_bis = $2::date - 1 WHERE id = $1', [e.id, ab]);
        await db.query(`
          INSERT INTO sorgerecht (kind_id, inhaber_person_id, inhaber_institution_id, bereich_code,
                                  rechtsgrundlage_code, ruht, gueltig_ab, gueltig_bis, aktenzeichen)
          SELECT kind_id, inhaber_person_id, inhaber_institution_id, bereich_code,
                 rechtsgrundlage_code, $2, $3, $4, aktenzeichen FROM sorgerecht WHERE id = $1`,
        [e.id, ruht, ab, old.gueltig_bis]);
      }
    });
    res.json({});
  });

  app.put('/api/sorgerecht/:id', async (req, res) => {
    const b = req.body;
    affected(await pool.query(`
      UPDATE sorgerecht SET bereich_code = $2, rechtsgrundlage_code = $3, ruht = $4,
                            gueltig_ab = $5, gueltig_bis = $6, aktenzeichen = $7 WHERE id = $1`,
    [id(req.params.id), need(b.bereich_code, 'Bereich'), need(b.rechtsgrundlage_code, 'Rechtsgrundlage'),
      b.ruht === true, needDate(b.gueltig_ab, 'Gültig ab'), date(b.gueltig_bis), text(b.aktenzeichen)]));
    res.json({});
  });

  app.delete('/api/sorgerecht/:id', async (req, res) => {
    affected(await pool.query('DELETE FROM sorgerecht WHERE id = $1', [id(req.params.id)]));
    res.json({});
  });

  app.get('/api/luecken', async (req, res) => {
    res.json(await rows(`
      SELECT k.id, k.vorname, k.nachname, k.geburtsdatum, l.fehlende_bereiche
        FROM v_sorgerecht_luecken l JOIN person k ON k.id = l.kind_id ORDER BY k.nachname, k.vorname`));
  });

  app.use('/api', () => { throw new UserError('Nicht gefunden.', 404); });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const { status, message } = describeError(err);
    if (status >= 500) console.error(err);
    res.status(status).json({ fehler: message });
  });

  return app;
}

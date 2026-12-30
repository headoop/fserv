-- Personen, Anschriften, Verwandtschaft, Sorgerecht  (PostgreSQL ab 15)
BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE SCHEMA familie;
SET LOCAL search_path = familie, public;

-- 1. Personen und Anschriften -------------------------------------------

CREATE TABLE anschrift (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    strasse       text NOT NULL,
    hausnummer    text NOT NULL,              -- Text wegen "12a", "3-5"
    adresszusatz  text,
    postleitzahl  text NOT NULL CHECK (postleitzahl ~ '^[0-9]{5}$'),
    ort           text NOT NULL,
    UNIQUE NULLS NOT DISTINCT (strasse, hausnummer, adresszusatz, postleitzahl, ort)
);

CREATE TABLE person (
    id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nachname               text NOT NULL CHECK (btrim(nachname) <> ''),
    vorname                text NOT NULL CHECK (btrim(vorname) <> ''),
    weitere_vornamen       text,
    geburtsdatum           date,              -- NULL = unbekannt
    sterbedatum            date,              -- NULL = lebend oder nicht bekannt
    geschlecht             char(1) CHECK (geschlecht IN ('m', 'w', 'd')),  -- NULL = keine Angabe
    migrationshintergrund  boolean,           -- NULL = nicht erhoben
    anschrift_id           bigint REFERENCES anschrift,
    CONSTRAINT person_sterbedatum_check CHECK (sterbedatum >= geburtsdatum)
);
CREATE INDEX ON person (nachname, vorname);
CREATE INDEX ON person (anschrift_id);

CREATE TABLE staat (
    code  char(2) PRIMARY KEY,                -- ISO 3166-1 alpha-2
    name  text NOT NULL UNIQUE
);

CREATE TABLE staatsangehoerigkeit (
    person_id   bigint  NOT NULL REFERENCES person ON DELETE CASCADE,
    staat_code  char(2) NOT NULL REFERENCES staat,
    PRIMARY KEY (person_id, staat_code)
);

-- 2. Verwandtschaft -----------------------------------------------------

CREATE TABLE elternschaft (
    kind_id        bigint   NOT NULL REFERENCES person ON DELETE CASCADE,
    elternteil_id  bigint   NOT NULL REFERENCES person ON DELETE CASCADE,
    elternstelle   smallint NOT NULL CHECK (elternstelle IN (1, 2)),
    art            text     NOT NULL DEFAULT 'abstammung'
                   CHECK (art IN ('abstammung', 'adoption')),
    PRIMARY KEY (kind_id, elternteil_id),
    UNIQUE (kind_id, elternstelle),           -- höchstens zwei rechtliche Eltern
    CHECK (kind_id <> elternteil_id)
);
CREATE INDEX ON elternschaft (elternteil_id);

-- Nur für Verwandte 2. Grades, deren verbindende Person nicht erfasst ist.
-- Lesart: verwandt_id ist <art> von person_id
CREATE TABLE verwandtschaft_direkt (
    person_id    bigint NOT NULL REFERENCES person ON DELETE CASCADE,
    verwandt_id  bigint NOT NULL REFERENCES person ON DELETE CASCADE,
    art          text   NOT NULL CHECK (art IN ('Geschwister', 'Großelternteil')),
    PRIMARY KEY (person_id, verwandt_id),
    CHECK (person_id <> verwandt_id),
    CHECK (art <> 'Geschwister' OR person_id < verwandt_id)  -- Paar nur einmal
);
CREATE INDEX ON verwandtschaft_direkt (verwandt_id);

CREATE FUNCTION elternschaft_pruefen() RETURNS trigger
LANGUAGE plpgsql SET search_path = familie, public AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('familie.elternschaft'));

    IF (SELECT e.geburtsdatum >= k.geburtsdatum
          FROM person e, person k
         WHERE e.id = NEW.elternteil_id AND k.id = NEW.kind_id) THEN
        RAISE EXCEPTION 'Elternteil % ist nicht älter als Kind %', NEW.elternteil_id, NEW.kind_id;
    END IF;

    IF EXISTS (
        WITH RECURSIVE vorfahr(id) AS (
            SELECT NEW.elternteil_id
            UNION
            SELECT e.elternteil_id FROM elternschaft e JOIN vorfahr v ON e.kind_id = v.id
        )
        SELECT 1 FROM vorfahr WHERE id = NEW.kind_id
    ) THEN
        RAISE EXCEPTION 'Zirkel: Person % wäre ihr eigener Vorfahr', NEW.kind_id;
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER elternschaft_pruefen AFTER INSERT OR UPDATE ON elternschaft
    FOR EACH ROW EXECUTE FUNCTION elternschaft_pruefen();

-- Lesart: verwandt_id ist <beziehung> von person_id
CREATE VIEW v_verwandtschaft AS
WITH gemeinsam AS (                           -- Paare mit gemeinsamen Eltern
    SELECT a.kind_id AS p, b.kind_id AS v, count(*) AS n
      FROM elternschaft a
      JOIN elternschaft b USING (elternteil_id)
     WHERE a.kind_id <> b.kind_id
     GROUP BY 1, 2
), abgeleitet AS (
    SELECT kind_id AS person_id, elternteil_id AS verwandt_id,
           'Elternteil' AS beziehung, 1 AS grad, NULL AS zusatz
      FROM elternschaft
    UNION
    SELECT elternteil_id, kind_id, 'Kind', 1, NULL FROM elternschaft
    UNION
    SELECT k.kind_id, g.elternteil_id, 'Großelternteil', 2, NULL
      FROM elternschaft k JOIN elternschaft g ON g.kind_id = k.elternteil_id
    UNION
    SELECT g.elternteil_id, k.kind_id, 'Enkelkind', 2, NULL
      FROM elternschaft k JOIN elternschaft g ON g.kind_id = k.elternteil_id
    UNION
    SELECT p, v, 'Geschwister', 2,
           CASE WHEN n = 2 THEN 'vollbürtig'
                WHEN (SELECT count(*) FROM elternschaft WHERE kind_id = p) = 2
                 AND (SELECT count(*) FROM elternschaft WHERE kind_id = v) = 2
                THEN 'halbbürtig' END         -- sonst NULL = nicht feststellbar
      FROM gemeinsam
), direkt AS (
    SELECT person_id, verwandt_id, art AS beziehung FROM verwandtschaft_direkt
    UNION ALL
    SELECT verwandt_id, person_id,
           CASE art WHEN 'Geschwister' THEN art ELSE 'Enkelkind' END
      FROM verwandtschaft_direkt
)
SELECT * FROM abgeleitet
UNION ALL
SELECT d.person_id, d.verwandt_id, d.beziehung, 2, NULL
  FROM direkt d
 WHERE NOT EXISTS (SELECT 1 FROM abgeleitet a
                    WHERE (a.person_id, a.verwandt_id, a.beziehung)
                        = (d.person_id, d.verwandt_id, d.beziehung));

-- 3. Sorgerecht ---------------------------------------------------------

CREATE TABLE institution (                    -- z. B. Jugendamt, Vormundschaftsverein
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name          text NOT NULL,
    anschrift_id  bigint REFERENCES anschrift
);

CREATE TABLE sorgebereich (
    code         text PRIMARY KEY,
    bezeichnung  text NOT NULL,
    teil_von     text REFERENCES sorgebereich
);

CREATE TABLE sorge_rechtsgrundlage (
    code         text PRIMARY KEY,
    bezeichnung  text NOT NULL,
    norm         text NOT NULL
);

CREATE TABLE sorgerecht (
    id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind_id                bigint NOT NULL REFERENCES person ON DELETE CASCADE,
    inhaber_person_id      bigint REFERENCES person,
    inhaber_institution_id bigint REFERENCES institution,
    bereich_code           text   NOT NULL REFERENCES sorgebereich,
    rechtsgrundlage_code   text   NOT NULL REFERENCES sorge_rechtsgrundlage,
    ruht                   boolean NOT NULL DEFAULT false,  -- §§ 1673 bis 1675 BGB
    gueltig_ab             date   NOT NULL,
    gueltig_bis            date,              -- letzter Tag; NULL = unbefristet
    aktenzeichen           text,
    CHECK (num_nonnulls(inhaber_person_id, inhaber_institution_id) = 1),
    CHECK (kind_id <> inhaber_person_id),
    CHECK (gueltig_bis >= gueltig_ab),
    EXCLUDE USING gist (kind_id WITH =, inhaber_person_id WITH =, bereich_code WITH =,
                        daterange(gueltig_ab, gueltig_bis, '[]') WITH &&),
    EXCLUDE USING gist (kind_id WITH =, inhaber_institution_id WITH =, bereich_code WITH =,
                        daterange(gueltig_ab, gueltig_bis, '[]') WITH &&)
);
CREATE INDEX ON sorgerecht (inhaber_person_id);
CREATE INDEX ON sorgerecht (inhaber_institution_id);

-- Zu jedem Bereich die kleinsten darin enthaltenen Teilbereiche
CREATE VIEW v_sorgebereich_teile AS
WITH RECURSIVE baum(bereich_code, teil_code) AS (
    SELECT code, code FROM sorgebereich
    UNION
    SELECT b.bereich_code, s.code
      FROM baum b JOIN sorgebereich s ON s.teil_von = b.teil_code
)
SELECT * FROM baum b
 WHERE NOT EXISTS (SELECT 1 FROM sorgebereich s WHERE s.teil_von = b.teil_code);

-- Verhindert z. B. "gesamte Sorge" neben "Gesundheitssorge" beim selben Inhaber
CREATE FUNCTION sorgerecht_pruefen() RETURNS trigger
LANGUAGE plpgsql SET search_path = familie, public AS $$
BEGIN
    PERFORM 1 FROM person WHERE id = NEW.kind_id FOR NO KEY UPDATE;
    IF EXISTS (
        SELECT 1
          FROM sorgerecht s
          JOIN v_sorgebereich_teile alt ON alt.bereich_code = s.bereich_code
          JOIN v_sorgebereich_teile neu ON neu.teil_code = alt.teil_code
                                       AND neu.bereich_code = NEW.bereich_code
         WHERE s.id <> NEW.id
           AND s.kind_id = NEW.kind_id
           AND s.inhaber_person_id IS NOT DISTINCT FROM NEW.inhaber_person_id
           AND s.inhaber_institution_id IS NOT DISTINCT FROM NEW.inhaber_institution_id
           AND daterange(s.gueltig_ab, s.gueltig_bis, '[]')
            && daterange(NEW.gueltig_ab, NEW.gueltig_bis, '[]')
    ) THEN
        RAISE EXCEPTION 'Sorgebereich % überschneidet sich mit einem bestehenden Eintrag',
                        NEW.bereich_code;
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER sorgerecht_pruefen AFTER INSERT OR UPDATE ON sorgerecht
    FOR EACH ROW EXECUTE FUNCTION sorgerecht_pruefen();

-- Kein Sorgerecht, das erst nach dem Tod von Inhaber oder Kind beginnt
CREATE FUNCTION sorgerecht_tod_pruefen() RETURNS trigger
LANGUAGE plpgsql SET search_path = familie, public AS $$
BEGIN
    IF TG_TABLE_NAME = 'sorgerecht' THEN
        PERFORM 1 FROM person
          WHERE id IN (NEW.kind_id, NEW.inhaber_person_id) ORDER BY id FOR SHARE;
        IF EXISTS (SELECT 1 FROM person
                    WHERE id IN (NEW.kind_id, NEW.inhaber_person_id)
                      AND sterbedatum < NEW.gueltig_ab) THEN
            RAISE EXCEPTION 'Sorgerecht ab % nicht möglich: Inhaber oder Kind ist vorher verstorben',
                            NEW.gueltig_ab;
        END IF;
    ELSIF EXISTS (SELECT 1 FROM sorgerecht
                   WHERE NEW.id IN (kind_id, inhaber_person_id)
                     AND gueltig_ab > NEW.sterbedatum) THEN
        RAISE EXCEPTION 'Für Person % ist Sorgerecht mit Beginn nach dem Sterbedatum erfasst; bitte zuerst berichtigen',
                        NEW.id;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER sorgerecht_tod_pruefen BEFORE INSERT OR UPDATE ON sorgerecht
    FOR EACH ROW EXECUTE FUNCTION sorgerecht_tod_pruefen();
CREATE TRIGGER person_tod_pruefen AFTER UPDATE OF sterbedatum ON person
    FOR EACH ROW EXECUTE FUNCTION sorgerecht_tod_pruefen();

-- Heute ausgeübtes Sorgerecht je Teilbereich; Verstorbene zählen nicht mit
CREATE VIEW v_sorgerecht_aktuell AS
SELECT s.kind_id, s.inhaber_person_id, s.inhaber_institution_id, t.teil_code,
       CASE WHEN count(*) OVER (PARTITION BY s.kind_id, t.teil_code) > 1
            THEN 'gemeinsam' ELSE 'allein' END AS ausuebung
  FROM sorgerecht s
  JOIN person k ON k.id = s.kind_id
  LEFT JOIN person i ON i.id = s.inhaber_person_id
  JOIN v_sorgebereich_teile t USING (bereich_code)
 WHERE NOT s.ruht
   AND current_date BETWEEN s.gueltig_ab AND coalesce(s.gueltig_bis, 'infinity')
   AND (k.geburtsdatum IS NULL OR k.geburtsdatum + interval '18 years' > current_date)
   AND (k.sterbedatum IS NULL OR k.sterbedatum > current_date)
   AND (i.sterbedatum IS NULL OR i.sterbedatum > current_date);

-- Zusammenfassung je Kind und Inhaber
CREATE VIEW v_sorgerecht_uebersicht AS
SELECT a.kind_id, a.inhaber_person_id, a.inhaber_institution_id,
       CASE WHEN count(*) FILTER (WHERE g.teil_code IS NOT NULL)
                 = (SELECT count(*) FROM v_sorgebereich_teile WHERE bereich_code = 'SORGE')
            THEN 'vollständiges Sorgerecht'
            WHEN count(g.teil_code) > 0 THEN 'Teile des Sorgerechts'
            ELSE 'nur Alltagsbefugnisse' END AS umfang,
       string_agg(b.bezeichnung, ', ' ORDER BY b.bezeichnung)
           FILTER (WHERE a.ausuebung = 'allein')    AS allein,
       string_agg(b.bezeichnung, ', ' ORDER BY b.bezeichnung)
           FILTER (WHERE a.ausuebung = 'gemeinsam') AS gemeinsam
  FROM v_sorgerecht_aktuell a
  JOIN sorgebereich b ON b.code = a.teil_code
  LEFT JOIN v_sorgebereich_teile g ON g.bereich_code = 'SORGE' AND g.teil_code = a.teil_code
 GROUP BY 1, 2, 3;

-- Lebende Minderjährige, für die (Teile der) Sorge heute niemand ausübt
CREATE VIEW v_sorgerecht_luecken AS
SELECT k.id AS kind_id,
       string_agg(b.bezeichnung, ', ' ORDER BY b.bezeichnung) AS fehlende_bereiche
  FROM person k
  JOIN v_sorgebereich_teile t ON t.bereich_code = 'SORGE'
  JOIN sorgebereich b ON b.code = t.teil_code
 WHERE k.geburtsdatum <= current_date
   AND k.geburtsdatum + interval '18 years' > current_date
   AND (k.sterbedatum IS NULL OR k.sterbedatum > current_date)
   AND NOT EXISTS (SELECT 1 FROM v_sorgerecht_aktuell a
                    WHERE a.kind_id = k.id AND a.teil_code = t.teil_code)
 GROUP BY k.id;

-- 4. Stammdaten ---------------------------------------------------------

INSERT INTO staat VALUES                      -- Auszug, bitte ergänzen
    ('DE', 'Deutschland'), ('AT', 'Österreich'), ('PL', 'Polen'), ('TR', 'Türkei'),
    ('SY', 'Syrien'), ('UA', 'Ukraine'), ('XX', 'staatenlos');  -- XX: eigener Code

INSERT INTO sorgebereich VALUES
    ('SORGE',       'Gesamte elterliche Sorge',             NULL),
    ('PERSON',      'Personensorge',                        'SORGE'),
    ('VERMOEGEN',   'Vermögenssorge',                       'SORGE'),
    ('AUFENTHALT',  'Aufenthaltsbestimmung',                'PERSON'),
    ('GESUNDHEIT',  'Gesundheitssorge',                     'PERSON'),
    ('SCHULE',      'Schule und Ausbildung',                'PERSON'),
    ('UMGANG',      'Umgangsbestimmung',                    'PERSON'),
    ('ANTRAEGE',    'Beantragung von Sozial-/Jugendhilfe',  'PERSON'),
    ('PERSON_REST', 'Übrige Personensorge',                 'PERSON'),
    ('ALLTAG',      'Alltagsbefugnisse (kein Sorgerecht)',  NULL);

INSERT INTO sorge_rechtsgrundlage VALUES
    ('EHE_GEBURT',      'Eltern bei Geburt verheiratet',            '§ 1626 BGB'),
    ('SORGEERKLAERUNG', 'Gemeinsame Sorgeerklärung',                '§ 1626a Abs. 1 Nr. 1 BGB'),
    ('HEIRAT',          'Spätere Heirat der Eltern',                '§ 1626a Abs. 1 Nr. 2 BGB'),
    ('GERICHT_GEMEINS', 'Gerichtliche Übertragung der gem. Sorge',  '§ 1626a Abs. 1 Nr. 3 BGB'),
    ('MUTTER',          'Alleinsorge der Mutter',                   '§ 1626a Abs. 3 BGB'),
    ('GERICHT_ALLEIN',  'Übertragung bei Getrenntleben',            '§ 1671 BGB'),
    ('AUSFALL',         'Tod oder Entzug beim anderen Elternteil',  '§ 1680 BGB'),
    ('ADOPTION',        'Annahme als Kind',                         '§ 1754 BGB'),
    ('FAMILIENPFLEGE',  'Übertragung auf Pflegeperson (Eltern)',    '§ 1630 Abs. 3 BGB'),
    ('VORMUND',         'Vormundschaft',                            '§§ 1773 ff. BGB'),
    ('ZUS_PFLEGER',     'Zusätzlicher Pfleger',                     '§ 1776 BGB'),
    ('PFLEGEPERSON',    'Pflegeperson als Pfleger',                 '§ 1777 BGB'),
    ('ERG_PFLEGER',     'Ergänzungspflegschaft',                    '§ 1809 BGB'),
    ('KLEINE_SORGE',    'Ehegatte des alleinsorgeb. Elternteils',   '§ 1687b BGB'),
    ('PFLEGE_ALLTAG',   'Alltagsentscheidungen der Pflegeperson',   '§ 1688 BGB');

COMMIT;

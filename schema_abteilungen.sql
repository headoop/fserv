-- Departments (Abteilungen) of the Allgemeiner Sozialer Dienst that files belong to.
-- Run once after schema_akten.sql, also in a database that already contains files;
-- existing files are kept and have no department.
BEGIN;
SET LOCAL search_path = familie, public;

-- 1. Tables -------------------------------------------------------------

-- District offices (Bezirksämter)
CREATE TABLE bezirksamt (
    kuerzel      text     PRIMARY KEY CHECK (kuerzel ~ '^[A-Z]$'),
    name         text     NOT NULL UNIQUE,
    reihenfolge  smallint NOT NULL UNIQUE
);

CREATE TABLE abteilung (
    code                text GENERATED ALWAYS AS (bezirksamt_kuerzel || '/JA/' || name) STORED PRIMARY KEY,
    bezirksamt_kuerzel  text NOT NULL REFERENCES bezirksamt,
    name                text NOT NULL
);

-- 2. Master data --------------------------------------------------------

INSERT INTO bezirksamt VALUES
    ('M', 'Hamburg-Mitte', 1),
    ('A', 'Altona',        2),
    ('E', 'Eimsbüttel',    3),
    ('N', 'Hamburg-Nord',  4),
    ('W', 'Wandsbek',      5),
    ('B', 'Bergedorf',     6),
    ('H', 'Harburg',       7);

INSERT INTO abteilung (bezirksamt_kuerzel, name)
SELECT b.kuerzel, n.name
  FROM bezirksamt b
 CROSS JOIN (VALUES ('ASD1'), ('ASD2'), ('ASD3')) n (name);

-- 3. Department of a file -----------------------------------------------

ALTER TABLE akte ADD COLUMN abteilung_code text REFERENCES abteilung;

-- Mandatory for every new or updated row; files that already exist are not checked
ALTER TABLE akte ADD CONSTRAINT akte_abteilung_pflicht CHECK (abteilung_code IS NOT NULL) NOT VALID;

-- Replaces the view of schema_akten.sql; a new column can only be appended
CREATE OR REPLACE VIEW v_akte AS
SELECT a.aktenzeichen, a.hauptperson_id, a.angelegt_am,
       coalesce(l.art = 'geschlossen', false)       AS geschlossen,
       CASE WHEN l.art = 'geschlossen' THEN l.am END AS geschlossen_am,
       a.abteilung_code
  FROM akte a
  LEFT JOIN LATERAL (SELECT v.art, v.am FROM akte_verlauf v
                      WHERE v.aktenzeichen = a.aktenzeichen
                      ORDER BY v.id DESC LIMIT 1) l ON true;

-- 4. Functions ----------------------------------------------------------

DROP FUNCTION akte_anlegen(bigint);

-- Creates the file of a person in a department and returns the new file number
CREATE FUNCTION akte_anlegen(p_hauptperson bigint, p_abteilung text) RETURNS text
LANGUAGE plpgsql SET search_path = familie, public AS $$
DECLARE v_kuerzel text; v_az text;
BEGIN
    SELECT aktenzeichen_buchstaben(nachname, 2) || aktenzeichen_buchstaben(vorname, 1)
      INTO v_kuerzel FROM person WHERE id = p_hauptperson;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Person % nicht gefunden', p_hauptperson;
    END IF;
    LOOP                                      -- draw again if already taken
        INSERT INTO akte (aktenzeichen, hauptperson_id, abteilung_code)
        VALUES (v_kuerzel || lpad(floor(random() * 100000000)::bigint::text, 8, '0'), p_hauptperson,
                p_abteilung)
        ON CONFLICT (aktenzeichen) DO NOTHING
        RETURNING aktenzeichen INTO v_az;
        EXIT WHEN v_az IS NOT NULL;
    END LOOP;
    RETURN v_az;
END $$;

COMMIT;

-- Elektronische Akte. Einmalig nach funktionen_personen.sql ausführen, auch in
-- einer Datenbank, die bereits Personen enthält; bestehende Daten bleiben unverändert.
BEGIN;
CREATE EXTENSION IF NOT EXISTS unaccent;
SET LOCAL search_path = familie, public;

-- 1. Tabellen -----------------------------------------------------------

CREATE TABLE akte (
    aktenzeichen    text   PRIMARY KEY CHECK (aktenzeichen ~ '^[A-Z]{3}[0-9]{8}$'),
    hauptperson_id  bigint NOT NULL UNIQUE REFERENCES person,  -- eine Akte je Person
    angelegt_am     date   NOT NULL DEFAULT current_date
);

CREATE TABLE akte_rolle (
    code         text     PRIMARY KEY,
    bezeichnung  text     NOT NULL UNIQUE,
    reihenfolge  smallint NOT NULL UNIQUE
);

-- Weitere Beteiligte; die hauptbeteiligte Person steht nur in akte
CREATE TABLE akte_beteiligter (
    aktenzeichen  text   NOT NULL REFERENCES akte ON DELETE CASCADE,
    person_id     bigint NOT NULL REFERENCES person,
    rolle_code    text   NOT NULL REFERENCES akte_rolle,
    bemerkung     text,
    PRIMARY KEY (aktenzeichen, person_id)
);
CREATE INDEX ON akte_beteiligter (person_id);

-- Schließungen und Wiederöffnungen; der letzte Eintrag bestimmt den Status
CREATE TABLE akte_verlauf (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    aktenzeichen  text NOT NULL REFERENCES akte ON DELETE CASCADE,
    art           text NOT NULL CHECK (art IN ('geschlossen', 'wieder geöffnet')),
    am            date NOT NULL DEFAULT current_date,
    grund         text
);
CREATE INDEX ON akte_verlauf (aktenzeichen, id);

-- Replaced by schema_abteilungen.sql, which adds the department
CREATE VIEW v_akte AS
SELECT a.aktenzeichen, a.hauptperson_id, a.angelegt_am,
       coalesce(l.art = 'geschlossen', false)       AS geschlossen,
       CASE WHEN l.art = 'geschlossen' THEN l.am END AS geschlossen_am
  FROM akte a
  LEFT JOIN LATERAL (SELECT v.art, v.am FROM akte_verlauf v
                      WHERE v.aktenzeichen = a.aktenzeichen
                      ORDER BY v.id DESC LIMIT 1) l ON true;

-- 2. Regeln -------------------------------------------------------------

CREATE FUNCTION akte_unveraenderlich() RETURNS trigger
LANGUAGE plpgsql SET search_path = familie, public AS $$
BEGIN
    RAISE EXCEPTION 'Aktenzeichen und hauptbeteiligte Person einer Akte sind unveränderlich';
END $$;

CREATE TRIGGER akte_unveraenderlich BEFORE UPDATE ON akte
    FOR EACH ROW WHEN ((OLD.aktenzeichen, OLD.hauptperson_id)
                       IS DISTINCT FROM (NEW.aktenzeichen, NEW.hauptperson_id))
    EXECUTE FUNCTION akte_unveraenderlich();

CREATE FUNCTION akte_beteiligter_pruefen() RETURNS trigger
LANGUAGE plpgsql SET search_path = familie, public AS $$
DECLARE
    v_az    text := CASE WHEN TG_OP = 'DELETE' THEN OLD.aktenzeichen ELSE NEW.aktenzeichen END;
    v_haupt bigint;
BEGIN
    IF TG_OP = 'UPDATE' AND (OLD.aktenzeichen, OLD.person_id)
                            IS DISTINCT FROM (NEW.aktenzeichen, NEW.person_id) THEN
        RAISE EXCEPTION 'Nur Rolle und Bemerkung eines Beteiligten sind änderbar';
    END IF;

    -- Sperrt gegen gleichzeitiges Schließen
    SELECT hauptperson_id INTO v_haupt FROM akte WHERE aktenzeichen = v_az FOR SHARE;
    IF NOT FOUND THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;                       -- die Akte selbst wird gerade gelöscht
        END IF;
        RAISE EXCEPTION 'Akte % nicht gefunden', v_az;
    END IF;
    IF (SELECT geschlossen FROM v_akte WHERE aktenzeichen = v_az) THEN
        RAISE EXCEPTION 'Akte % ist geschlossen. Bitte zuerst wieder öffnen.', v_az;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    IF NEW.person_id = v_haupt THEN
        RAISE EXCEPTION 'Diese Person ist bereits die hauptbeteiligte Person der Akte';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER akte_beteiligter_pruefen BEFORE INSERT OR UPDATE OR DELETE ON akte_beteiligter
    FOR EACH ROW EXECUTE FUNCTION akte_beteiligter_pruefen();

-- Schließen und Wiederöffnen wechseln sich ab, beginnend mit dem Schließen
CREATE FUNCTION akte_verlauf_pruefen() RETURNS trigger
LANGUAGE plpgsql SET search_path = familie, public AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'Der Verlauf einer Akte ist unveränderlich';
    END IF;
    PERFORM 1 FROM akte WHERE aktenzeichen = NEW.aktenzeichen FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Akte % nicht gefunden', NEW.aktenzeichen;
    END IF;
    IF (SELECT geschlossen FROM v_akte WHERE aktenzeichen = NEW.aktenzeichen)
       = (NEW.art = 'geschlossen') THEN
        RAISE EXCEPTION 'Akte % ist bereits %', NEW.aktenzeichen,
                        CASE NEW.art WHEN 'geschlossen' THEN 'geschlossen' ELSE 'geöffnet' END;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER akte_verlauf_pruefen BEFORE INSERT OR UPDATE ON akte_verlauf
    FOR EACH ROW EXECUTE FUNCTION akte_verlauf_pruefen();

-- 3. Funktionen ---------------------------------------------------------

-- Erste Buchstaben eines Namens als A bis Z: ohne Akzente, Leer- und Sonderzeichen,
-- bei zu kurzen Namen mit X aufgefüllt
CREATE FUNCTION aktenzeichen_buchstaben(p_name text, p_anzahl integer) RETURNS text
LANGUAGE sql STABLE SET search_path = familie, public AS $$
    SELECT rpad(upper(regexp_replace(unaccent(normalize(p_name, NFC)), '[^A-Za-z]', '', 'g')
                      COLLATE "C"), p_anzahl, 'X');
$$;

-- Legt die Akte einer Person an und liefert das neue Aktenzeichen
-- Replaced by schema_abteilungen.sql, which requires a department
CREATE FUNCTION akte_anlegen(p_hauptperson bigint) RETURNS text
LANGUAGE plpgsql SET search_path = familie, public AS $$
DECLARE v_kuerzel text; v_az text;
BEGIN
    SELECT aktenzeichen_buchstaben(nachname, 2) || aktenzeichen_buchstaben(vorname, 1)
      INTO v_kuerzel FROM person WHERE id = p_hauptperson;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Person % nicht gefunden', p_hauptperson;
    END IF;
    LOOP                                      -- neu ziehen, falls schon vergeben
        INSERT INTO akte (aktenzeichen, hauptperson_id)
        VALUES (v_kuerzel || lpad(floor(random() * 100000000)::bigint::text, 8, '0'), p_hauptperson)
        ON CONFLICT (aktenzeichen) DO NOTHING
        RETURNING aktenzeichen INTO v_az;
        EXIT WHEN v_az IS NOT NULL;
    END LOOP;
    RETURN v_az;
END $$;

CREATE FUNCTION akte_schliessen(p_aktenzeichen text, p_grund text DEFAULT NULL) RETURNS void
LANGUAGE sql SET search_path = familie, public AS $$
    INSERT INTO akte_verlauf (aktenzeichen, art, grund) VALUES (p_aktenzeichen, 'geschlossen', p_grund);
$$;

CREATE FUNCTION akte_oeffnen(p_aktenzeichen text, p_grund text DEFAULT NULL) RETURNS void
LANGUAGE sql SET search_path = familie, public AS $$
    INSERT INTO akte_verlauf (aktenzeichen, art, grund) VALUES (p_aktenzeichen, 'wieder geöffnet', p_grund);
$$;

-- 4. Vorschläge ---------------------------------------------------------

-- Verwandte und heute Sorgeberechtigte der Hauptperson, die noch nicht beteiligt sind
CREATE VIEW v_akte_vorschlag AS
WITH bezug AS (
    SELECT a.aktenzeichen, v.verwandt_id AS person_id, v.beziehung AS anlass,
           CASE v.beziehung WHEN 'Elternteil'  THEN 'ELTERNTEIL'
                            WHEN 'Geschwister' THEN 'GESCHWISTER'
                            ELSE 'VERWANDT' END AS rolle_code,
           CASE v.beziehung WHEN 'Elternteil' THEN 1 ELSE 3 END AS rang
      FROM akte a JOIN v_verwandtschaft v ON v.person_id = a.hauptperson_id
    UNION
    SELECT a.aktenzeichen, s.inhaber_person_id,
           CASE s.rechtsgrundlage_code WHEN 'PFLEGE_ALLTAG' THEN 'Alltagsbefugnisse'
                                       ELSE 'Sorgerecht' END,
           CASE WHEN s.rechtsgrundlage_code IN ('VORMUND', 'ZUS_PFLEGER', 'ERG_PFLEGER') THEN 'VORMUND'
                WHEN s.rechtsgrundlage_code IN ('FAMILIENPFLEGE', 'PFLEGEPERSON', 'PFLEGE_ALLTAG') THEN 'PFLEGEPERSON'
                WHEN s.rechtsgrundlage_code = 'KLEINE_SORGE' THEN 'PARTNER'
                ELSE 'SONSTIGE' END,
           CASE WHEN s.rechtsgrundlage_code IN ('VORMUND', 'ZUS_PFLEGER', 'ERG_PFLEGER', 'FAMILIENPFLEGE',
                                                'PFLEGEPERSON', 'PFLEGE_ALLTAG', 'KLEINE_SORGE')
                THEN 2 ELSE 4 END
      FROM akte a
      JOIN sorgerecht s ON s.kind_id = a.hauptperson_id
     WHERE NOT s.ruht
       AND current_date BETWEEN s.gueltig_ab AND coalesce(s.gueltig_bis, 'infinity')
       AND EXISTS (SELECT 1 FROM v_sorgerecht_aktuell h
                    WHERE h.kind_id = s.kind_id AND h.inhaber_person_id = s.inhaber_person_id)
)
SELECT b.aktenzeichen, b.person_id,
       string_agg(DISTINCT b.anlass, ', ' ORDER BY b.anlass)      AS anlass,
       (array_agg(b.rolle_code ORDER BY b.rang, b.rolle_code))[1] AS rolle_code
  FROM bezug b
 WHERE NOT EXISTS (SELECT 1 FROM akte_beteiligter x
                    WHERE (x.aktenzeichen, x.person_id) = (b.aktenzeichen, b.person_id))
 GROUP BY 1, 2;

-- 5. Stammdaten ---------------------------------------------------------

INSERT INTO akte_rolle VALUES
    ('ELTERNTEIL',   'Elternteil',                     1),
    ('GESCHWISTER',  'Geschwister',                    2),
    ('VERWANDT',     'Sonstige Verwandte',             3),
    ('PFLEGEPERSON', 'Pflegeperson',                   4),
    ('VORMUND',      'Vormund/Pfleger',                5),
    ('PARTNER',      'Partner/in eines Elternteils',   6),
    ('SONSTIGE',     'Sonstige Person',                7);

COMMIT;

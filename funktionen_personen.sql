-- Einmalig nach schema_personen.sql ausführen
BEGIN;
SET LOCAL search_path = familie, public;

-- Liefert die id einer Anschrift und legt sie bei Bedarf an
CREATE FUNCTION anschrift_holen(
    p_strasse text, p_hausnummer text, p_plz text, p_ort text, p_zusatz text DEFAULT NULL
) RETURNS bigint LANGUAGE sql SET search_path = familie, public AS $$
    INSERT INTO anschrift (strasse, hausnummer, adresszusatz, postleitzahl, ort)
    VALUES (btrim(p_strasse), btrim(p_hausnummer), nullif(btrim(p_zusatz), ''),
            btrim(p_plz), btrim(p_ort))
    ON CONFLICT DO NOTHING;
    SELECT id FROM anschrift
     WHERE (strasse, hausnummer, postleitzahl, ort)
         = (btrim(p_strasse), btrim(p_hausnummer), btrim(p_plz), btrim(p_ort))
       AND adresszusatz IS NOT DISTINCT FROM nullif(btrim(p_zusatz), '');
$$;

-- Legt eine Person samt Staatsangehörigkeiten an und liefert ihre id
CREATE FUNCTION person_anlegen(
    p_nachname text, p_vorname text,
    p_weitere_vornamen text DEFAULT NULL, p_geburtsdatum date DEFAULT NULL,
    p_geschlecht text DEFAULT NULL, p_migrationshintergrund boolean DEFAULT NULL,
    p_staaten text[] DEFAULT '{}', p_anschrift_id bigint DEFAULT NULL,
    p_sterbedatum date DEFAULT NULL
) RETURNS bigint LANGUAGE plpgsql SET search_path = familie, public AS $$
DECLARE v_id bigint;
BEGIN
    INSERT INTO person (nachname, vorname, weitere_vornamen, geburtsdatum, sterbedatum,
                        geschlecht, migrationshintergrund, anschrift_id)
    VALUES (p_nachname, p_vorname, p_weitere_vornamen, p_geburtsdatum, p_sterbedatum,
            p_geschlecht, p_migrationshintergrund, p_anschrift_id)
    RETURNING id INTO v_id;
    INSERT INTO staatsangehoerigkeit SELECT DISTINCT v_id, s FROM unnest(p_staaten) s;
    RETURN v_id;
END $$;

-- Ordnet einem Kind einen Elternteil auf der nächsten freien Elternstelle zu
CREATE FUNCTION elternteil_zuordnen(
    p_kind bigint, p_elternteil bigint, p_art text DEFAULT 'abstammung'
) RETURNS void LANGUAGE plpgsql SET search_path = familie, public AS $$
DECLARE v_stelle smallint;
BEGIN
    SELECT min(n) INTO v_stelle FROM generate_series(1, 2) n
     WHERE NOT EXISTS (SELECT 1 FROM elternschaft WHERE kind_id = p_kind AND elternstelle = n);
    IF v_stelle IS NULL THEN
        RAISE EXCEPTION 'Für Kind % sind bereits zwei Elternteile erfasst', p_kind;
    END IF;
    INSERT INTO elternschaft VALUES (p_kind, p_elternteil, v_stelle, p_art);
END $$;

-- Entzieht einen Sorgebereich ab einem Tag. Übrige Bereiche bleiben beim Inhaber,
-- der bisherige Stand bleibt als Historie erhalten. Ohne Inhaber: gilt für alle.
CREATE FUNCTION sorgebereich_entziehen(
    p_kind bigint, p_bereich text, p_ab date,
    p_person bigint DEFAULT NULL, p_institution bigint DEFAULT NULL
) RETURNS integer LANGUAGE plpgsql SET search_path = familie, public AS $$
DECLARE r sorgerecht; v_anzahl integer := 0;
BEGIN
    PERFORM 1 FROM person WHERE id = p_kind FOR NO KEY UPDATE;
    FOR r IN
        SELECT s.* FROM sorgerecht s LEFT JOIN person i ON i.id = s.inhaber_person_id
         WHERE s.kind_id = p_kind
           AND (s.gueltig_bis IS NULL OR s.gueltig_bis >= p_ab)
           AND (i.sterbedatum IS NULL OR i.sterbedatum >= p_ab)
           AND (num_nonnulls(p_person, p_institution) = 0
                OR s.inhaber_person_id = p_person OR s.inhaber_institution_id = p_institution)
           AND EXISTS (SELECT 1 FROM v_sorgebereich_teile a JOIN v_sorgebereich_teile b USING (teil_code)
                        WHERE a.bereich_code = s.bereich_code AND b.bereich_code = p_bereich)
    LOOP
        v_anzahl := v_anzahl + 1;
        IF r.gueltig_ab < p_ab THEN
            UPDATE sorgerecht SET gueltig_bis = p_ab - 1 WHERE id = r.id;
        ELSE
            DELETE FROM sorgerecht WHERE id = r.id;
        END IF;

        -- verbleibende Bereiche, so weit wie möglich zusammengefasst
        INSERT INTO sorgerecht (kind_id, inhaber_person_id, inhaber_institution_id, bereich_code,
                                rechtsgrundlage_code, ruht, gueltig_ab, gueltig_bis, aktenzeichen)
        SELECT r.kind_id, r.inhaber_person_id, r.inhaber_institution_id, n.code,
               r.rechtsgrundlage_code, r.ruht, greatest(r.gueltig_ab, p_ab), r.gueltig_bis, r.aktenzeichen
          FROM sorgebereich n
         WHERE NOT EXISTS (SELECT teil_code FROM v_sorgebereich_teile WHERE bereich_code = n.code
                           EXCEPT
                           SELECT teil_code FROM v_sorgebereich_teile WHERE bereich_code = r.bereich_code)
           AND NOT EXISTS (SELECT teil_code FROM v_sorgebereich_teile WHERE bereich_code = n.code
                           INTERSECT
                           SELECT teil_code FROM v_sorgebereich_teile WHERE bereich_code = p_bereich)
           AND EXISTS     (SELECT teil_code FROM v_sorgebereich_teile WHERE bereich_code = n.teil_von
                           INTERSECT
                           SELECT teil_code FROM v_sorgebereich_teile WHERE bereich_code = p_bereich);
    END LOOP;
    IF v_anzahl = 0 AND num_nonnulls(p_person, p_institution) > 0 THEN
        RAISE EXCEPTION 'Dieser Inhaber hat den Bereich % für Kind % ab % nicht', p_bereich, p_kind, p_ab;
    END IF;
    RETURN v_anzahl;
END $$;

-- Überträgt einen Sorgebereich ab einem Tag auf genau einen Inhaber (allein)
CREATE FUNCTION sorgebereich_uebertragen(
    p_kind bigint, p_bereich text, p_ab date, p_rechtsgrundlage text,
    p_person bigint DEFAULT NULL, p_institution bigint DEFAULT NULL,
    p_aktenzeichen text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SET search_path = familie, public AS $$
BEGIN
    PERFORM sorgebereich_entziehen(p_kind, p_bereich, p_ab);
    INSERT INTO sorgerecht (kind_id, inhaber_person_id, inhaber_institution_id, bereich_code,
                            rechtsgrundlage_code, gueltig_ab, aktenzeichen)
    VALUES (p_kind, p_person, p_institution, p_bereich, p_rechtsgrundlage, p_ab, p_aktenzeichen);
END $$;

-- Sorgerecht an einem beliebigen Stichtag
CREATE FUNCTION sorgerecht_am(p_kind bigint, p_tag date)
RETURNS TABLE (inhaber text, bereich text, ausuebung text)
LANGUAGE sql STABLE SET search_path = familie, public AS $$
    SELECT coalesce(i.vorname || ' ' || i.nachname, o.name), b.bezeichnung,
           CASE WHEN count(*) OVER (PARTITION BY t.teil_code) > 1 THEN 'gemeinsam' ELSE 'allein' END
      FROM sorgerecht s
      JOIN person k ON k.id = s.kind_id
      JOIN v_sorgebereich_teile t USING (bereich_code)
      JOIN sorgebereich b ON b.code = t.teil_code
      LEFT JOIN person i ON i.id = s.inhaber_person_id
      LEFT JOIN institution o ON o.id = s.inhaber_institution_id
     WHERE s.kind_id = p_kind AND NOT s.ruht
       AND p_tag BETWEEN s.gueltig_ab AND coalesce(s.gueltig_bis, 'infinity')
       AND (k.geburtsdatum IS NULL OR k.geburtsdatum + interval '18 years' > p_tag)
       AND (k.sterbedatum IS NULL OR k.sterbedatum > p_tag)
       AND (i.sterbedatum IS NULL OR i.sterbedatum > p_tag)
     ORDER BY 1, 2;
$$;

-- Personen mit Anschrift, Alter und Staatsangehörigkeiten in einer Zeile
CREATE VIEW v_person AS
SELECT p.id, p.nachname, p.vorname, p.weitere_vornamen, p.geburtsdatum, p.sterbedatum,
       date_part('year', age(coalesce(p.sterbedatum, current_date), p.geburtsdatum))::int AS alter_jahre,
       p.geschlecht, p.migrationshintergrund,
       (SELECT string_agg(st.name, ', ' ORDER BY st.name)
          FROM staatsangehoerigkeit sa JOIN staat st ON st.code = sa.staat_code
         WHERE sa.person_id = p.id) AS staatsangehoerigkeiten,
       a.strasse, a.hausnummer, a.adresszusatz, a.postleitzahl, a.ort
  FROM person p LEFT JOIN anschrift a ON a.id = p.anschrift_id;

COMMIT;

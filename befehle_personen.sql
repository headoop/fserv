-- Vorlagen zum Anlegen, Ändern und Abfragen. Die ids passen zu einer leeren Datenbank;
-- im echten Betrieb durch die ids aus den Abfragen ersetzen.
SET search_path = familie, public;

-- A. ANLEGEN ============================================================

-- A1 Personen mit Anschrift (vorhandene Anschriften werden wiederverwendet)
SELECT person_anlegen('Muster', 'Anna', p_weitere_vornamen => 'Maria Luise',
       p_geburtsdatum => '1988-04-12', p_geschlecht => 'w', p_migrationshintergrund => false,
       p_staaten => '{DE}',
       p_anschrift_id => anschrift_holen('Lindenweg', '12a', '01067', 'Dresden', '2. OG'));  -- id 1
SELECT person_anlegen('Muster', 'Jan', p_geburtsdatum => '1986-09-30', p_geschlecht => 'm',
       p_migrationshintergrund => true, p_staaten => '{DE,PL}',
       p_anschrift_id => anschrift_holen('Lindenweg', '12a', '01067', 'Dresden', '2. OG'));  -- id 2
SELECT person_anlegen('Muster', 'Mia', p_geburtsdatum => '2016-02-03', p_geschlecht => 'w',
       p_staaten => '{DE,PL}',
       p_anschrift_id => anschrift_holen('Lindenweg', '12a', '01067', 'Dresden', '2. OG'));  -- id 3
SELECT person_anlegen('Muster', 'Ben', p_geburtsdatum => '2019-07-21', p_geschlecht => 'm',
       p_staaten => '{DE,PL}',
       p_anschrift_id => anschrift_holen('Lindenweg', '12a', '01067', 'Dresden', '2. OG'));  -- id 4
SELECT person_anlegen('Alt', 'Helga', p_geburtsdatum => '1957-11-05', p_geschlecht => 'w');  -- id 5
SELECT person_anlegen('Muster', 'Piotr', p_geburtsdatum => '1990-01-15', p_geschlecht => 'm');  -- id 6

-- A2 Elternschaft (Kind, Elternteil); Großeltern und Geschwister ergeben sich daraus
SELECT elternteil_zuordnen(3, 1);
SELECT elternteil_zuordnen(3, 2);
SELECT elternteil_zuordnen(4, 1);
SELECT elternteil_zuordnen(4, 2);
SELECT elternteil_zuordnen(1, 5);

-- A3 Geschwister ohne erfasste Eltern (Reihenfolge der ids ist egal)
INSERT INTO verwandtschaft_direkt VALUES (least(6, 2), greatest(6, 2), 'Geschwister');

-- A4 Gemeinsames vollständiges Sorgerecht beider Eltern ab Geburt, für beide Kinder
INSERT INTO sorgerecht (kind_id, inhaber_person_id, bereich_code, rechtsgrundlage_code, gueltig_ab)
SELECT e.kind_id, e.elternteil_id, 'SORGE', 'EHE_GEBURT', k.geburtsdatum
  FROM elternschaft e JOIN person k ON k.id = e.kind_id
 WHERE e.kind_id IN (3, 4);

-- A5 Institution, z. B. für Vormundschaft oder Pflegschaft
INSERT INTO institution (name, anschrift_id)
VALUES ('Jugendamt Dresden', NULL) RETURNING id;                                             -- id 1

-- B. ÄNDERN =============================================================

-- B1 Personendaten
UPDATE person SET nachname = 'Muster-Alt', weitere_vornamen = 'Maria' WHERE id = 1;

-- B2 Staatsangehörigkeit hinzufügen und entfernen
INSERT INTO staatsangehoerigkeit VALUES (5, 'AT') ON CONFLICT DO NOTHING;
DELETE FROM staatsangehoerigkeit WHERE person_id = 3 AND staat_code = 'PL';

-- B3 Umzug einzelner Personen (nicht die Zeile in anschrift ändern: sie gilt für alle Bewohner)
UPDATE person SET anschrift_id = anschrift_holen('Hauptstraße', '5', '04109', 'Leipzig')
 WHERE id IN (2);

-- B4 Schreibfehler in einer Anschrift berichtigen (wirkt für alle Bewohner)
UPDATE anschrift SET strasse = 'Lindenallee'
 WHERE id = (SELECT anschrift_id FROM person WHERE id = 1);

-- B5 Nicht mehr verwendete Anschriften löschen
DELETE FROM anschrift a
 WHERE NOT EXISTS (SELECT 1 FROM person WHERE anschrift_id = a.id)
   AND NOT EXISTS (SELECT 1 FROM institution WHERE anschrift_id = a.id);

-- B6 Gericht überträgt die Aufenthaltsbestimmung für Kind 3 allein auf Person 1
SELECT sorgebereich_uebertragen(3, 'AUFENTHALT', '2026-03-01', 'GERICHT_ALLEIN',
       p_person => 1, p_aktenzeichen => '12 F 345/26');

-- B7 Jugendamt wird Ergänzungspfleger für die Vermögenssorge von Kind 4
SELECT sorgebereich_uebertragen(4, 'VERMOEGEN', '2026-05-01', 'ERG_PFLEGER', p_institution => 1);

-- B8 Person 2 wird die Gesundheitssorge für Kind 4 entzogen
SELECT sorgebereich_entziehen(4, 'GESUNDHEIT', '2026-06-01', p_person => 2);

-- B9 Sorgerecht von Person 2 für Kind 4 ruht ab 01.09.2026
WITH beendet AS (
    UPDATE sorgerecht SET gueltig_bis = date '2026-09-01' - 1
     WHERE kind_id = 4 AND inhaber_person_id = 2 AND NOT ruht
       AND gueltig_ab < '2026-09-01' AND gueltig_bis IS NULL
    RETURNING *
)
INSERT INTO sorgerecht (kind_id, inhaber_person_id, bereich_code, rechtsgrundlage_code, ruht, gueltig_ab)
SELECT kind_id, inhaber_person_id, bereich_code, rechtsgrundlage_code, true, '2026-09-01' FROM beendet;

-- B10 Sterbefall; das Sorgerecht der Person endet in allen Auswertungen von selbst
UPDATE person SET sterbedatum = '2026-12-01' WHERE id = 2;

-- B11 Falsche Verwandtschaft entfernen
DELETE FROM verwandtschaft_direkt WHERE person_id = least(6, 2) AND verwandt_id = greatest(6, 2);
-- DELETE FROM elternschaft WHERE kind_id = 3 AND elternteil_id = 2;

-- C. ABFRAGEN ===========================================================

-- C1 Person suchen
SELECT * FROM v_person WHERE nachname ILIKE 'muster%' ORDER BY nachname, vorname;

-- C2 Alle Personen an derselben Anschrift wie Person 1
SELECT p.* FROM person p
 WHERE p.anschrift_id = (SELECT anschrift_id FROM person WHERE id = 1);

-- C3 Verwandte ersten und zweiten Grades von Person 3
SELECT v.grad, v.beziehung, v.zusatz, p.id, p.vorname, p.nachname, p.geburtsdatum, p.sterbedatum
  FROM v_verwandtschaft v JOIN person p ON p.id = v.verwandt_id
 WHERE v.person_id = 3
 ORDER BY v.grad, v.beziehung, p.geburtsdatum;

-- C4 Wer übt heute welches Sorgerecht für Kind 3 aus?
SELECT coalesce(p.vorname || ' ' || p.nachname, i.name) AS inhaber, u.umfang, u.allein, u.gemeinsam
  FROM v_sorgerecht_uebersicht u
  LEFT JOIN person p ON p.id = u.inhaber_person_id
  LEFT JOIN institution i ON i.id = u.inhaber_institution_id
 WHERE u.kind_id = 3;

-- C5 Für welche Kinder ist Person 1 heute sorgeberechtigt?
SELECT k.id, k.vorname, k.nachname, u.umfang, u.allein, u.gemeinsam
  FROM v_sorgerecht_uebersicht u JOIN person k ON k.id = u.kind_id
 WHERE u.inhaber_person_id = 1 ORDER BY k.geburtsdatum;

-- C6 Sorgerecht für Kind 3 an einem Stichtag
SELECT * FROM sorgerecht_am(3, '2026-04-01');

-- C7 Vollständige Historie des Sorgerechts für Kind 4
SELECT coalesce(p.vorname || ' ' || p.nachname, i.name) AS inhaber, b.bezeichnung AS bereich,
       s.gueltig_ab, s.gueltig_bis, s.ruht, r.norm, s.aktenzeichen
  FROM sorgerecht s
  JOIN sorgebereich b ON b.code = s.bereich_code
  JOIN sorge_rechtsgrundlage r ON r.code = s.rechtsgrundlage_code
  LEFT JOIN person p ON p.id = s.inhaber_person_id
  LEFT JOIN institution i ON i.id = s.inhaber_institution_id
 WHERE s.kind_id = 4 ORDER BY s.gueltig_ab, inhaber, bereich;

-- C8 Minderjährige mit fehlendem oder unvollständigem Sorgerecht
SELECT k.id, k.vorname, k.nachname, l.fehlende_bereiche
  FROM v_sorgerecht_luecken l JOIN person k ON k.id = l.kind_id;

-- C9 Zulässige Codes nachschlagen
SELECT code, bezeichnung, teil_von FROM sorgebereich ORDER BY code;
SELECT code, bezeichnung, norm FROM sorge_rechtsgrundlage ORDER BY norm;

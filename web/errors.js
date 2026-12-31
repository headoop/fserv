/** An error whose message is meant for the user. */
export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const OVERLAP = 'Für diesen Inhaber und Bereich gibt es im gewählten Zeitraum bereits einen Eintrag.';

const BY_CONSTRAINT = {
  anschrift_postleitzahl_check: 'Die Postleitzahl muss aus genau fünf Ziffern bestehen.',
  anschrift_strasse_hausnummer_adresszusatz_postleitzahl_ort_key:
    'Diese Anschrift ist bereits erfasst. Bitte stattdessen „Umzug“ verwenden.',
  person_sterbedatum_check: 'Das Sterbedatum liegt vor dem Geburtsdatum.',
  person_nachname_check: 'Bitte einen Nachnamen angeben.',
  person_vorname_check: 'Bitte einen Vornamen angeben.',
  staat_pkey: 'Dieser Staatencode ist bereits vorhanden.',
  staat_name_key: 'Dieser Staat ist bereits vorhanden.',
  staatsangehoerigkeit_staat_code_fkey: 'Dieser Staat ist nicht erfasst.',
  elternschaft_pkey: 'Diese Elternschaft ist bereits erfasst.',
  elternschaft_check: 'Eine Person kann nicht ihr eigener Elternteil sein.',
  verwandtschaft_direkt_pkey: 'Für diese beiden Personen ist bereits eine Verwandtschaft eingetragen.',
  verwandtschaft_direkt_check: 'Eine Person kann nicht mit sich selbst verwandt sein.',
  sorgerecht_check: 'Bitte genau einen Inhaber auswählen.',
  sorgerecht_check1: 'Ein Kind kann nicht Inhaber des eigenen Sorgerechts sein.',
  sorgerecht_check2: 'Das Ende liegt vor dem Beginn.',
  sorgerecht_kind_id_inhaber_person_id_bereich_code_daterang_excl: OVERLAP,
  sorgerecht_kind_id_inhaber_institution_id_bereich_code_dat_excl: OVERLAP,
  sorgerecht_inhaber_person_id_fkey:
    'Die Person ist als Inhaber von Sorgerecht eingetragen (oder existiert nicht).',
  sorgerecht_inhaber_institution_id_fkey:
    'Die Institution ist als Inhaber von Sorgerecht eingetragen (oder existiert nicht).',
  akte_pkey: 'Dieses Aktenzeichen ist bereits vergeben.',
  akte_hauptperson_id_key: 'Zu dieser Person gibt es bereits eine Akte.',
  akte_hauptperson_id_fkey:
    'Die Person ist hauptbeteiligte Person einer Akte. Bitte zuerst die Akte löschen.',
  akte_abteilung_pflicht: 'Bitte eine Abteilung auswählen.',
  akte_abteilung_code_fkey: 'Diese Abteilung gibt es nicht.',
  akte_beteiligter_pkey: 'Diese Person ist in der Akte bereits beteiligt.',
  akte_beteiligter_person_id_fkey:
    'Die Person ist an einer Akte beteiligt (oder existiert nicht). Bitte zuerst aus der Akte entfernen.',
  akte_beteiligter_rolle_code_fkey: 'Diese Rolle gibt es nicht.',
};

const BY_CODE = {
  P0001: null, // RAISE EXCEPTION in the schema: already a German message
  22007: 'Ungültiges Datum.',
  22008: 'Dieses Datum gibt es nicht.',
  23502: 'Es fehlt eine Pflichtangabe.',
  23503: 'Ein verknüpfter Eintrag existiert nicht oder wird noch verwendet.',
  23505: 'Dieser Eintrag ist bereits vorhanden.',
  23514: 'Eine Angabe ist nicht zulässig.',
  22001: 'Eine Angabe ist zu lang.',
  40001: 'Gleichzeitige Änderung. Bitte erneut versuchen.',
  '40P01': 'Gleichzeitige Änderung. Bitte erneut versuchen.',
};

/** Maps any error to { status, message } for the response. */
export function describeError(err) {
  if (err instanceof UserError) return { status: err.status, message: err.message };
  if (err.type === 'entity.parse.failed') return { status: 400, message: 'Ungültige Anfrage.' };
  if (err.constraint && BY_CONSTRAINT[err.constraint]) {
    return { status: 409, message: BY_CONSTRAINT[err.constraint] };
  }
  if (err.code in BY_CODE) return { status: 409, message: BY_CODE[err.code] ?? err.message };
  if (['ECONNREFUSED', 'ENOENT', '57P01', '57P03', '3D000', '28000', '28P01'].includes(err.code)) {
    return { status: 503, message: 'Die Datenbank ist nicht erreichbar. Läuft PostgreSQL?' };
  }
  if (['3F000', '42P01', '42883'].includes(err.code)) {
    console.error(err);
    return { status: 503, message: 'Das Datenbankschema ist unvollständig. Bitte alle SQL-Dateien laut README einspielen.' };
  }
  return { status: 500, message: 'Unerwarteter Fehler. Details stehen im Serverprotokoll.' };
}

import { createTranslator, type Translation } from '@rxf/i18n';
import type { Locale } from '@rxf/web-sdk';

/** Catalog of the Home Assistant web part, German first like the core (packages/i18n). */
const de = {
  'widget.loading': 'Wird geladen …',
  'widget.error': 'Die Daten konnten nicht geladen werden.',
  'widget.empty': 'Noch keine Daten. Die Verbindung wird gerade aufgebaut.',
  'widget.all': 'Alle {count} Geräte anzeigen',
  'home.version': 'Home Assistant {version}',
  'home.recovery': 'Home Assistant läuft im Wiederherstellungsmodus.',
  'home.safe': 'Home Assistant läuft im abgesicherten Modus.',
  'home.lost': 'Keine Verbindung zu Home Assistant. Die Zustände sind nicht aktuell.',
  'reason.UNAVAILABLE': 'Nicht verfügbar',
  'reason.STATE_UNKNOWN': 'Unbekannt',
  'reason.ENTITY_NOT_FOUND': 'In Home Assistant nicht gefunden',
  'reason.NO_CONNECTION': 'Unbekannt',
  'state.on': 'An',
  'state.off': 'Aus',
  'state.open': 'Offen',
  'state.opening': 'Öffnet',
  'state.closed': 'Geschlossen',
  'state.closing': 'Schließt',
  'state.locked': 'Verriegelt',
  'state.locking': 'Verriegelt gerade',
  'state.unlocked': 'Entriegelt',
  'state.unlocking': 'Entriegelt gerade',
  'state.jammed': 'Blockiert',
  'state.home': 'Zu Hause',
  'state.not_home': 'Unterwegs',
  'state.playing': 'Spielt',
  'state.paused': 'Pausiert',
  'state.idle': 'Bereit',
  'state.heat': 'Heizen',
  'state.cool': 'Kühlen',
  'state.heat_cool': 'Heizen/Kühlen',
  'state.auto': 'Automatik',
  'state.dry': 'Entfeuchten',
  'state.fan_only': 'Nur Lüfter',
  'state.disarmed': 'Unscharf',
  'state.armed_home': 'Scharf (zu Hause)',
  'state.armed_away': 'Scharf (abwesend)',
  'state.armed_night': 'Scharf (Nacht)',
  'state.triggered': 'Alarm ausgelöst',
  'binary.detected': 'Erkannt',
  'binary.clear': 'Nichts erkannt',
  'binary.connected': 'Verbunden',
  'binary.disconnected': 'Getrennt',
  'binary.problem': 'Problem',
  'binary.fine': 'In Ordnung',
  'binary.batteryLow': 'Batterie schwach',
  'climate.current': '{value} {unit}',
  'climate.target': 'Soll {value} {unit}',
  'update.available': 'Update verfügbar',
  'update.current': 'Aktuell',
  'entity.since': 'seit {time}',
  'entity.batteryLow': 'Batterie schwach',
  'group.climate': 'Klima',
  'group.access': 'Türen, Fenster und Sicherheit',
  'group.switches': 'Licht und Schalter',
  'group.sensors': 'Sensoren',
  'group.other': 'Weitere',
  'form.guide': 'Zugang in Home Assistant einrichten',
  'form.step1': 'Einstellungen › Personen: eine Person „rxf-dashboard“ mit Anmeldung anlegen, ohne „Administrator“.',
  'form.step2': 'Abmelden und als „rxf-dashboard“ anmelden. Ein Token gehört immer der angemeldeten Person.',
  'form.step3':
    'Unten links auf den Namen › Sicherheit › Langlebige Zugangstoken: ein Token erstellen und hier einfügen.',
  'form.note':
    'Home Assistant kennt keine Token nur zum Lesen: Mit diesem Token ließe sich auch schalten. Das Dashboard liest nur. Mit dem Token eines Administrators liefert es keine Daten.',
  'form.url': 'Adresse',
  'form.urlHelp': 'Mit Port, z. B. http://192.168.2.10:8123.',
  'form.httpHint':
    'Ohne https geht das Token unverschlüsselt durchs Netz. Das ist im eigenen Netz üblich, aber wer dort mitliest, kann es verwenden.',
  'form.token': 'Zugangstoken',
  'form.keep': 'Leer lassen, um das gespeicherte Token zu behalten.',
  'form.entities': 'Geräte und Sensoren',
  'form.saveFirst': 'Speichere zuerst Adresse und Token. Danach kommst du mit „Zurück“ hierher und wählst aus.',
  'form.visible':
    'Was du auswählst, sehen alle, die sich am Dashboard anmelden können. Bei Personen und Geräte-Trackern ist das der Aufenthaltsort, bei Textfeldern der Inhalt.',
  'form.load': 'Liste aus Home Assistant laden',
  'form.loading': 'Entitäten werden geladen …',
  'form.loadError': 'Die Liste konnte nicht geladen werden. Eine Entität lässt sich über ihre ID hinzufügen.',
  'form.search': 'Suchen oder Entitäts-ID eingeben',
  'form.onlyChosen': 'Nur ausgewählte',
  'form.chosen': '{count} von höchstens {max} ausgewählt',
  'form.more': '{count} weitere. Grenze die Suche ein.',
  'form.none': 'Nichts gefunden.',
  'form.add': '{id} hinzufügen',
  'form.errorUrl': 'Bitte nur http(s)://Adresse:Port angeben, ohne Pfad.',
  'form.errorToken': 'Das Token fehlt oder ist unvollständig.',
} as const;

const en: Translation<typeof de> = {
  'widget.loading': 'Loading …',
  'widget.error': 'The data could not be loaded.',
  'widget.empty': 'No data yet. The connection is being set up.',
  'widget.all': 'Show all {count} devices',
  'home.version': 'Home Assistant {version}',
  'home.recovery': 'Home Assistant runs in recovery mode.',
  'home.safe': 'Home Assistant runs in safe mode.',
  'home.lost': 'No connection to Home Assistant. The states are not up to date.',
  'reason.UNAVAILABLE': 'Unavailable',
  'reason.STATE_UNKNOWN': 'Unknown',
  'reason.ENTITY_NOT_FOUND': 'Not found in Home Assistant',
  'reason.NO_CONNECTION': 'Unknown',
  'state.on': 'On',
  'state.off': 'Off',
  'state.open': 'Open',
  'state.opening': 'Opening',
  'state.closed': 'Closed',
  'state.closing': 'Closing',
  'state.locked': 'Locked',
  'state.locking': 'Locking',
  'state.unlocked': 'Unlocked',
  'state.unlocking': 'Unlocking',
  'state.jammed': 'Jammed',
  'state.home': 'Home',
  'state.not_home': 'Away',
  'state.playing': 'Playing',
  'state.paused': 'Paused',
  'state.idle': 'Idle',
  'state.heat': 'Heating',
  'state.cool': 'Cooling',
  'state.heat_cool': 'Heating/cooling',
  'state.auto': 'Automatic',
  'state.dry': 'Drying',
  'state.fan_only': 'Fan only',
  'state.disarmed': 'Disarmed',
  'state.armed_home': 'Armed (home)',
  'state.armed_away': 'Armed (away)',
  'state.armed_night': 'Armed (night)',
  'state.triggered': 'Alarm triggered',
  'binary.detected': 'Detected',
  'binary.clear': 'Clear',
  'binary.connected': 'Connected',
  'binary.disconnected': 'Disconnected',
  'binary.problem': 'Problem',
  'binary.fine': 'Fine',
  'binary.batteryLow': 'Battery low',
  'climate.current': '{value} {unit}',
  'climate.target': 'Target {value} {unit}',
  'update.available': 'Update available',
  'update.current': 'Up to date',
  'entity.since': 'since {time}',
  'entity.batteryLow': 'Battery low',
  'group.climate': 'Climate',
  'group.access': 'Doors, windows and security',
  'group.switches': 'Lights and switches',
  'group.sensors': 'Sensors',
  'group.other': 'Others',
  'form.guide': 'Set up access in Home Assistant',
  'form.step1': 'Settings › People: add a person "rxf-dashboard" that can log in, without "Administrator".',
  'form.step2': 'Log out and log in as "rxf-dashboard". A token always belongs to the person who is logged in.',
  'form.step3': 'Your name at the bottom left › Security › Long-lived access tokens: create a token and paste it here.',
  'form.note':
    'Home Assistant has no read-only tokens: this token could switch things as well. The dashboard only reads. With the token of an administrator it shows no data.',
  'form.url': 'Address',
  'form.urlHelp': 'With the port, e.g. http://192.168.2.10:8123.',
  'form.httpHint':
    'Without https the token crosses the network unencrypted. That is common in your own network, but whoever listens in there can use it.',
  'form.token': 'Access token',
  'form.keep': 'Leave empty to keep the stored token.',
  'form.entities': 'Devices and sensors',
  'form.saveFirst': 'Save the address and the token first. Then come back here with "Back" and choose.',
  'form.visible':
    'Everyone who can sign in to the dashboard sees what you choose. For people and device trackers that is where they are, for text fields their content.',
  'form.load': 'Load the list from Home Assistant',
  'form.loading': 'Loading entities …',
  'form.loadError': 'The list could not be loaded. You can add an entity by its id.',
  'form.search': 'Search or enter an entity id',
  'form.onlyChosen': 'Chosen only',
  'form.chosen': '{count} of at most {max} chosen',
  'form.more': '{count} more. Narrow the search.',
  'form.none': 'Nothing found.',
  'form.add': 'Add {id}',
  'form.errorUrl': 'Please enter http(s)://address:port only, without a path.',
  'form.errorToken': 'The token is missing or incomplete.',
};

const translators = { de: createTranslator(de, 'de-DE'), en: createTranslator(en, 'en-GB') };

export type T = (typeof translators)['de'];

export function translator(locale: Locale): T {
  return translators[locale];
}

const times = {
  de: new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' }),
  en: new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }),
};
export const formatTime = (value: number, locale: Locale) => times[locale].format(value);

const numbers = {
  de: new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }),
  en: new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }),
};
export const formatNumber = (value: number, locale: Locale) => numbers[locale].format(value);

/** The text for a state, if the catalog has one. */
export function stateText(t: T, state: string): string | null {
  const key = `state.${state}`;
  return Object.hasOwn(de, key) ? t(key as 'state.on') : null;
}

export function reasonText(t: T, reason: string | null): string | null {
  const key = `reason.${reason}`;
  return Object.hasOwn(de, key) ? t(key as 'reason.UNAVAILABLE') : null;
}

import { createTranslator, type Translation } from '@rxf/i18n';
import type { Locale } from '@rxf/web-sdk';

/** Catalog of the FRITZ!Box web part, German first like the core (packages/i18n). */
const de = {
  'widget.loading': 'Wird geladen …',
  'widget.error': 'Die Daten konnten nicht geladen werden.',
  'widget.empty': 'Noch keine Daten. Die erste Abfrage läuft gleich.',
  'state.connected': 'Verbunden',
  'state.connecting': 'Verbindet …',
  'state.down': 'Getrennt',
  'state.unconfigured': 'Nicht zuständig',
  'state.unknown': 'Unbekannt',
  'internet.title': 'Internet',
  'internet.unconfigured': 'Diese FRITZ!Box stellt die Internetverbindung nicht selbst her.',
  'internet.since': 'seit {time}',
  'internet.linkDown': 'Die Leitung ist unterbrochen',
  'access.dsl': 'DSL',
  'access.cable': 'Kabel',
  'access.fiber': 'Glasfaser',
  'access.ethernet': 'Über LAN',
  'access.mobile': 'Mobilfunk',
  'line.speed': '↓ {down} · ↑ {up} Mbit/s',
  'line.margin': 'Störabstand ↓ {down} · ↑ {up} dB',
  'box.online': 'Erreichbar',
  'box.firmware': 'FRITZ!OS {version}',
  'box.since': 'läuft seit {time}',
  'box.update': 'Update auf {version} verfügbar',
  'form.guide': 'Zugang in der FRITZ!Box einrichten',
  'form.step1':
    'Heimnetz › Netzwerk › Netzwerkeinstellungen: „Zugriff für Anwendungen zulassen“ einschalten und übernehmen.',
  'form.step2': 'System › FRITZ!Box-Benutzer › Benutzer hinzufügen: eigener Name und ein langes Zufallskennwort.',
  'form.step3': '„Zugang auch aus dem Internet erlaubt“ ausschalten.',
  'form.step4':
    'Nur „FRITZ!Box Einstellungen“ ankreuzen. Setzt die Box weitere Häkchen von selbst, diese wieder entfernen.',
  'form.note':
    'Die FRITZ!Box kennt kein reines Leserecht: Mit „FRITZ!Box Einstellungen“ könnte dieser Benutzer auch Einstellungen ändern. Das Dashboard liest nur.',
  'form.host': 'Adresse',
  'form.hostHelp':
    'IP-Adresse der FRITZ!Box, z. B. 192.168.178.1. Nicht fritz.box: Die Domain gibt es auch im Internet.',
  'form.username': 'Benutzer',
  'form.password': 'Kennwort',
  'form.keep': 'Leer lassen, um das gespeicherte Kennwort zu behalten.',
  'form.tls': 'Verbindung',
  'form.tlsTofu': 'Verschlüsselt, Zertifikat beim ersten Kontakt merken (empfohlen)',
  'form.tlsOff': 'Unverschlüsselt, nur im eigenen Netz',
  'form.tlsOffHelp':
    'Nur nötig, wenn die Box ihr Zertifikat nach jedem Neustart ändert. Wer im eigenen Netz mitlesen oder sich dazwischenschalten kann, sieht die Daten und könnte im Namen dieses Benutzers Einstellungen ändern.',
  'form.errorHost': 'Bitte eine IP-Adresse angeben.',
  'form.errorUsername': 'Der Benutzer fehlt oder enthält ein nicht erlaubtes Zeichen (Umlaute, : " \\).',
  'form.errorPassword': 'Das Kennwort braucht mindestens 8 Zeichen.',
} as const;

const en: Translation<typeof de> = {
  'widget.loading': 'Loading …',
  'widget.error': 'The data could not be loaded.',
  'widget.empty': 'No data yet. The first query runs shortly.',
  'state.connected': 'Connected',
  'state.connecting': 'Connecting …',
  'state.down': 'Disconnected',
  'state.unconfigured': 'Not in charge',
  'state.unknown': 'Unknown',
  'internet.title': 'Internet',
  'internet.unconfigured': 'This FRITZ!Box does not make the internet connection itself.',
  'internet.since': 'since {time}',
  'internet.linkDown': 'The line is down',
  'access.dsl': 'DSL',
  'access.cable': 'Cable',
  'access.fiber': 'Fiber',
  'access.ethernet': 'Via LAN',
  'access.mobile': 'Mobile',
  'line.speed': '↓ {down} · ↑ {up} Mbit/s',
  'line.margin': 'Noise margin ↓ {down} · ↑ {up} dB',
  'box.online': 'Reachable',
  'box.firmware': 'FRITZ!OS {version}',
  'box.since': 'running since {time}',
  'box.update': 'Update to {version} available',
  'form.guide': 'Set up access on the FRITZ!Box',
  'form.step1': 'Home Network › Network › Network Settings: turn on "Allow access for applications" and apply.',
  'form.step2': 'System › FRITZ!Box Users › Add User: a name of its own and a long random password.',
  'form.step3': 'Turn off "Access from the internet allowed".',
  'form.step4': 'Tick "FRITZ!Box Settings" only. If the box ticks others by itself, clear them again.',
  'form.note':
    'The FRITZ!Box has no read-only right: with "FRITZ!Box Settings" this user could change settings as well. The dashboard only reads.',
  'form.host': 'Address',
  'form.hostHelp':
    'IP address of the FRITZ!Box, e.g. 192.168.178.1. Not fritz.box: that domain exists on the internet as well.',
  'form.username': 'User',
  'form.password': 'Password',
  'form.keep': 'Leave empty to keep the stored password.',
  'form.tls': 'Connection',
  'form.tlsTofu': 'Encrypted, remember the certificate on first contact (recommended)',
  'form.tlsOff': 'Unencrypted, in your own network only',
  'form.tlsOffHelp':
    'Only needed when the box changes its certificate with every restart. Whoever can listen in or step in between on your own network sees the data and could change settings in the name of this user.',
  'form.errorHost': 'Please enter an IP address.',
  'form.errorUsername': 'The user is missing or has a character that is not allowed (accents, : " \\).',
  'form.errorPassword': 'The password needs at least 8 characters.',
};

const translators = { de: createTranslator(de, 'de-DE'), en: createTranslator(en, 'en-GB') };

export function translator(locale: Locale) {
  return translators[locale];
}

const times = {
  de: new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' }),
  en: new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }),
};

export const formatTime = (value: number, locale: Locale) => times[locale].format(value);

const numbers = {
  de: new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }),
  en: new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 }),
};

/** A dash when the box does not say. */
export const formatNumber = (value: unknown, locale: Locale) =>
  typeof value === 'number' ? numbers[locale].format(value) : '–';

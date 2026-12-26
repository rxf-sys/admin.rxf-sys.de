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
  'page.operatorsOnly': 'Anrufe sehen nur Operatoren und Admins.',
  'page.failed': 'Die FRITZ!Box hat nicht geantwortet ({code}).',
  'page.failed.RIGHT_MISSING':
    'Dem Benutzer in der FRITZ!Box fehlt das Recht „Sprachnachrichten, Faxnachrichten, FRITZ!App Fon und Anrufliste“.',
  'page.failed.NOT_SUPPORTED': 'Diese FRITZ!Box hat keine Anrufliste.',
  'page.failed.CREDENTIALS_REJECTED':
    'Die FRITZ!Box hat Benutzer oder Kennwort abgelehnt. Ein Admin muss die Integration bearbeiten.',
  'page.failed.AUTH_INVALID':
    'Die FRITZ!Box hat Benutzer oder Kennwort abgelehnt. Ein Admin muss die Integration bearbeiten.',
  'page.failed.TIMEOUT': 'Die FRITZ!Box hat nicht rechtzeitig geantwortet.',
  'page.failed.HTTP_TIMEOUT': 'Die FRITZ!Box hat nicht rechtzeitig geantwortet.',
  'page.failed.QUERY_BUSY': 'Es laufen gerade zu viele Abfragen. Bitte gleich noch einmal versuchen.',
  'calls.help': 'Wird direkt von der FRITZ!Box gelesen und nicht gespeichert. Höchstens die letzten 100 Anrufe.',
  'calls.reload': 'Neu laden',
  'calls.empty': 'Die Anrufliste ist leer.',
  'calls.noMatch': 'Keine passenden Anrufe.',
  'calls.shown': '{shown} von {total} Anrufen',
  'calls.filter': 'Anzeigen',
  'calls.withheld': 'Nummer unterdrückt',
  'calls.unknown': 'Nummer unbekannt',
  'calls.minutes': '{minutes} min',
  'filter.all': 'Alle',
  'filter.missed': 'Verpasst und abgewiesen',
  'filter.incoming': 'Angenommen',
  'filter.outgoing': 'Ausgehend',
  'type.incoming': 'Angenommen',
  'type.missed': 'Verpasst',
  'type.outgoing': 'Ausgehend',
  'type.rejected': 'Abgewiesen',
  'type.incomingActive': 'Läuft, eingehend',
  'type.outgoingActive': 'Läuft, ausgehend',
  'type.other': 'Anruf',
  'form.guide': 'Zugang in der FRITZ!Box einrichten',
  'form.step1':
    'Heimnetz › Netzwerk › Netzwerkeinstellungen: „Zugriff für Anwendungen zulassen“ einschalten und übernehmen.',
  'form.step2': 'System › FRITZ!Box-Benutzer › Benutzer hinzufügen: eigener Name und ein langes Zufallskennwort.',
  'form.step3': '„Zugang auch aus dem Internet erlaubt“ ausschalten.',
  'form.step4':
    '„FRITZ!Box Einstellungen“ ankreuzen, für die Anrufliste auch „Sprachnachrichten, Faxnachrichten, FRITZ!App Fon und Anrufliste“. Setzt die Box weitere Häkchen von selbst, diese wieder entfernen.',
  'form.note':
    'Die FRITZ!Box kennt kein reines Leserecht: Mit „FRITZ!Box Einstellungen“ könnte dieser Benutzer auch Einstellungen ändern, mit dem Recht für die Anrufliste auch Sprachnachrichten abhören. Das Dashboard liest nur.',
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
  'page.operatorsOnly': 'Only operators and admins see calls.',
  'page.failed': 'The FRITZ!Box did not answer ({code}).',
  'page.failed.RIGHT_MISSING':
    'The user on the FRITZ!Box lacks the right "Voice messages, fax messages, FRITZ!App Fon and call list".',
  'page.failed.NOT_SUPPORTED': 'This FRITZ!Box has no call list.',
  'page.failed.CREDENTIALS_REJECTED':
    'The FRITZ!Box rejected the user or the password. An admin has to edit the integration.',
  'page.failed.AUTH_INVALID': 'The FRITZ!Box rejected the user or the password. An admin has to edit the integration.',
  'page.failed.TIMEOUT': 'The FRITZ!Box did not answer in time.',
  'page.failed.HTTP_TIMEOUT': 'The FRITZ!Box did not answer in time.',
  'page.failed.QUERY_BUSY': 'Too many queries are running. Please try again shortly.',
  'calls.help': 'Read straight from the FRITZ!Box and not stored. The last 100 calls at most.',
  'calls.reload': 'Reload',
  'calls.empty': 'The call list is empty.',
  'calls.noMatch': 'No matching calls.',
  'calls.shown': '{shown} of {total} calls',
  'calls.filter': 'Show',
  'calls.withheld': 'Number withheld',
  'calls.unknown': 'Number unknown',
  'calls.minutes': '{minutes} min',
  'filter.all': 'All',
  'filter.missed': 'Missed and rejected',
  'filter.incoming': 'Answered',
  'filter.outgoing': 'Outgoing',
  'type.incoming': 'Answered',
  'type.missed': 'Missed',
  'type.outgoing': 'Outgoing',
  'type.rejected': 'Rejected',
  'type.incomingActive': 'Ongoing, incoming',
  'type.outgoingActive': 'Ongoing, outgoing',
  'type.other': 'Call',
  'form.guide': 'Set up access on the FRITZ!Box',
  'form.step1': 'Home Network › Network › Network Settings: turn on "Allow access for applications" and apply.',
  'form.step2': 'System › FRITZ!Box Users › Add User: a name of its own and a long random password.',
  'form.step3': 'Turn off "Access from the internet allowed".',
  'form.step4':
    'Tick "FRITZ!Box Settings", for the call list also "Voice messages, fax messages, FRITZ!App Fon and call list". If the box ticks others by itself, clear them again.',
  'form.note':
    'The FRITZ!Box has no read-only right: with "FRITZ!Box Settings" this user could change settings as well, and with the right for the call list listen to voice messages. The dashboard only reads.',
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

const boxTimes = {
  de: new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }),
  en: new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }),
};

/** `2026-12-26T10:15` as the clock of the box showed it, whatever zone the browser is in. */
export function formatBoxTime(value: string, locale: Locale): string | null {
  const time = Date.parse(`${value}Z`);
  return Number.isNaN(time) ? null : boxTimes[locale].format(time);
}

/** Why a query failed, in words where the person can do something about it. */
export function failureText(error: unknown, locale: Locale): string {
  const code = String((error as { code?: unknown }).code ?? 'UNKNOWN');
  const key = `page.failed.${code}`;
  const t = translators[locale];
  return Object.hasOwn(de, key) ? t(key as 'page.failed.TIMEOUT') : t('page.failed', { code });
}

const numbers = {
  de: new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }),
  en: new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 }),
};

/** A dash when the box does not say. */
export const formatNumber = (value: unknown, locale: Locale) =>
  typeof value === 'number' ? numbers[locale].format(value) : '–';

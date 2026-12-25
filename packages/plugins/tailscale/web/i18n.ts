import { createTranslator, type Translation } from '@rxf/i18n';
import type { Locale } from '@rxf/web-sdk';

/** Catalog of the Tailscale web part, German first like the core (packages/i18n). */
const de = {
  'widget.loading': 'Wird geladen …',
  'widget.error': 'Die Daten konnten nicht geladen werden.',
  'widget.empty': 'Noch keine Daten. Die erste Abfrage läuft gleich.',
  'devices.summary': '{online} von {total} Geräten online',
  'devices.updates': 'Updates verfügbar: {count}',
  'state.online': 'Online',
  'state.offline': 'Offline',
  'state.unknown': 'Unbekannt',
  'state.missing': 'Fehlt',
  'device.missing': 'Kein Gerät mit diesem Namen oder Tag: umbenannt, entfernt oder vertippt',
  'device.external': 'geteilt von außen',
  'device.update': 'Update verfügbar',
  'device.lastSeen': 'zuletzt {date}',
  'device.notAuthorized': 'wartet auf Freigabe',
  'device.lock': 'Problem mit Tailnet Lock',
  'key.today': 'Schlüssel läuft heute ab',
  'key.ending': 'Schlüssel läuft in {days} Tagen ab',
  'key.ended': 'Schlüssel abgelaufen',
  'form.guide': 'Zugang anlegen',
  'form.step1': 'In der Tailscale-Konsole „Settings“ und dort „Trust credentials“ öffnen.',
  'form.step2': '„Credential“ und „OAuth“ wählen.',
  'form.step3': 'Nur „Devices“ › „Core“ › „Read“ ankreuzen, sonst nichts.',
  'form.step4':
    'Mit „Generate credential“ anlegen und beide Werte hier eintragen. Das Secret zeigt Tailscale nur einmal.',
  'form.clientId': 'Client-ID',
  'form.clientSecret': 'Client-Secret',
  'form.keep': 'Leer lassen, um das gespeicherte Secret zu behalten.',
  'form.watched': 'Wichtige Geräte (eines je Zeile)',
  'form.watchedHelp': 'Name oder Tag, z. B. nas oder tag:server. Nur sie lösen einen Alarm aus, wenn sie offline sind.',
  'form.errorId': 'Die Client-ID fehlt oder enthält unerlaubte Zeichen.',
  'form.errorSecret': 'Das Client-Secret fehlt oder ist zu kurz.',
  'form.errorWatched': '„{value}“ ist kein gültiger Name oder Tag.',
} as const;

const en: Translation<typeof de> = {
  'widget.loading': 'Loading …',
  'widget.error': 'The data could not be loaded.',
  'widget.empty': 'No data yet. The first query runs shortly.',
  'devices.summary': '{online} of {total} devices online',
  'devices.updates': 'Updates available: {count}',
  'state.online': 'Online',
  'state.offline': 'Offline',
  'state.unknown': 'Unknown',
  'state.missing': 'Missing',
  'device.missing': 'No device with this name or tag: renamed, removed or misspelled',
  'device.external': 'shared from outside',
  'device.update': 'Update available',
  'device.lastSeen': 'last seen {date}',
  'device.notAuthorized': 'waiting for approval',
  'device.lock': 'Tailnet Lock problem',
  'key.today': 'Key expires today',
  'key.ending': 'Key expires in {days} days',
  'key.ended': 'Key expired',
  'form.guide': 'Create the credential',
  'form.step1': 'Open "Settings" and then "Trust credentials" in the Tailscale console.',
  'form.step2': 'Choose "Credential" and "OAuth".',
  'form.step3': 'Select only "Devices" › "Core" › "Read".',
  'form.step4': 'Press "Generate credential" and enter both values here. Tailscale shows the secret only once.',
  'form.clientId': 'Client ID',
  'form.clientSecret': 'Client secret',
  'form.keep': 'Leave empty to keep the stored secret.',
  'form.watched': 'Important devices (one per line)',
  'form.watchedHelp': 'Name or tag, e.g. nas or tag:server. Only these raise an alert when they are offline.',
  'form.errorId': 'The client ID is missing or has invalid characters.',
  'form.errorSecret': 'The client secret is missing or too short.',
  'form.errorWatched': '"{value}" is not a valid name or tag.',
};

const translators = { de: createTranslator(de, 'de-DE'), en: createTranslator(en, 'en-GB') };

export function translator(locale: Locale) {
  return translators[locale];
}

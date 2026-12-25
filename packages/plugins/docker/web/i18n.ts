import { createTranslator, type Translation } from '@rxf/i18n';
import type { Locale } from '@rxf/web-sdk';

/** Catalog of the Docker web part, German first like the core (packages/i18n). */
const de = {
  'widget.loading': 'Wird geladen …',
  'widget.error': 'Die Daten konnten nicht geladen werden.',
  'widget.empty': 'Noch keine Daten. Die erste Abfrage läuft gleich.',
  summary: '{running} von {total} Containern laufen',
  'summary.problems': '{count} mit Problemen',
  engine: 'Docker {version}',
  'state.running': 'Läuft',
  'state.healthy': 'Läuft, gesund',
  'state.starting': 'Startet',
  'state.unhealthy': 'Ungesund',
  'state.restarting': 'Startet neu',
  'state.paused': 'Pausiert',
  'state.exitedOk': 'Beendet',
  'state.exited': 'Abgestürzt (Code {code})',
  'state.dead': 'Tot',
  'state.unknown': 'Unbekannt',
  protected: 'geschützt',
  'page.missingTitle': 'Container nicht gefunden',
  'page.missing': 'Docker meldet diesen Container nicht mehr.',
  'page.created': 'Erstellt am {time}',
  'page.operatorsOnly': 'Health-Prüfungen und Log sehen nur Operatoren und Admins.',
  'page.failed': 'Abruf fehlgeschlagen ({code}).',
  'page.failed.PROXY_DENIED_LOGS':
    'Der Socket-Proxy gibt keine Logs heraus. Dafür dort ALLOW_LOGS=1 setzen (linuxserver/socket-proxy ab 18.08.2026).',
  'page.failed.CONTAINER_NOT_FOUND': 'Diesen Container gibt es nicht mehr. Nach der nächsten Abfrage neu laden.',
  'page.failed.LOGS_UNSUPPORTED': 'Der Log-Treiber dieses Containers lässt sich nicht lesen.',
  'page.failed.LOGS_TOO_LARGE': 'Die Zeilen sind zu lang für die Anzeige.',
  'page.failed.INVALID_STATE': 'Die Integration ist pausiert.',
  'page.failed.QUERY_BUSY': 'Gerade laufen zu viele Abfragen. Bitte gleich noch einmal versuchen.',
  'health.title': 'Health-Verlauf',
  'health.none': 'Dieser Container hat keine Health-Prüfung.',
  'health.empty': 'Noch keine Prüfung gelaufen.',
  'health.streak': 'Fehlschläge in Folge: {count}',
  'health.passed': 'Bestanden',
  'health.failed': 'Fehler (Code {code})',
  'health.kept': 'Docker hebt nur die letzten Prüfungen auf.',
  'log.title': 'Log',
  'log.help': 'Die letzten Zeilen, direkt vom Docker-Host. Das Dashboard speichert sie nicht.',
  'log.load': 'Log laden',
  'log.reload': 'Neu laden',
  'log.empty': 'Das Log ist leer.',
  'log.more': 'Angezeigt werden die letzten {count} Zeilen.',
  'usage.cpu': 'CPU',
  'usage.label': '{what}: {pct} %',
  'usage.mem': 'RAM {value}',
  'action.for': '{action}: {name}',
  'action.running': 'Läuft …',
  'action.done': 'Neu gestartet',
  'action.failed': 'Fehlgeschlagen',
  'action.failedCode': 'Fehlgeschlagen ({code})',
  'form.host': 'Docker-Host',
  'form.hostHelp': 'LAN-IP des Hosts mit dem Socket-Proxy (linuxserver/socket-proxy).',
  'form.port': 'Port',
  'form.includeStopped': 'Gestoppte Container zeigen',
  'form.stats': 'CPU und RAM abfragen',
  'form.protected': 'Geschützte Container (einer je Zeile)',
  'form.protectedHelp': 'Name oder Compose-Projekt/Service. Neustart nur durch Admins mit Bestätigung.',
  'form.guide': 'Socket-Proxy einrichten',
  'form.guideText':
    'Auf dem Docker-Host lscr.io/linuxserver/socket-proxy mit CONTAINERS=1, INFO=1, für Neustarts ALLOW_RESTARTS=1 und für Logs ALLOW_LOGS=1 starten, POST=0 lassen. Port 2375 nur an die LAN-IP binden und in der Proxmox-Firewall nur für dieses Dashboard öffnen. Den rohen Docker-Socket lehnt der Test ab.',
  'form.errorHost': 'Bitte eine IP-Adresse oder einen Hostnamen angeben.',
  'form.errorPort': 'Port zwischen 1 und 65535.',
  'form.errorProtected': 'Ungültiger Eintrag: {value}',
} as const;

const en: Translation<typeof de> = {
  'widget.loading': 'Loading …',
  'widget.error': 'The data could not be loaded.',
  'widget.empty': 'No data yet. The first query runs shortly.',
  summary: '{running} of {total} containers running',
  'summary.problems': '{count} with problems',
  engine: 'Docker {version}',
  'state.running': 'Running',
  'state.healthy': 'Running, healthy',
  'state.starting': 'Starting',
  'state.unhealthy': 'Unhealthy',
  'state.restarting': 'Restarting',
  'state.paused': 'Paused',
  'state.exitedOk': 'Exited',
  'state.exited': 'Crashed (code {code})',
  'state.dead': 'Dead',
  'state.unknown': 'Unknown',
  protected: 'protected',
  'page.missingTitle': 'Container not found',
  'page.missing': 'Docker no longer reports this container.',
  'page.created': 'Created {time}',
  'page.operatorsOnly': 'Only operators and admins see health checks and the log.',
  'page.failed': 'Request failed ({code}).',
  'page.failed.PROXY_DENIED_LOGS':
    'The socket proxy does not hand out logs. Set ALLOW_LOGS=1 there (linuxserver/socket-proxy from 2026-08-18).',
  'page.failed.CONTAINER_NOT_FOUND': 'This container no longer exists. Reload after the next query.',
  'page.failed.LOGS_UNSUPPORTED': 'The log driver of this container cannot be read.',
  'page.failed.LOGS_TOO_LARGE': 'The lines are too long to show.',
  'page.failed.INVALID_STATE': 'The integration is paused.',
  'page.failed.QUERY_BUSY': 'Too many queries are running. Please try again shortly.',
  'health.title': 'Health history',
  'health.none': 'This container has no health check.',
  'health.empty': 'No check has run yet.',
  'health.streak': 'Failures in a row: {count}',
  'health.passed': 'Passed',
  'health.failed': 'Failed (code {code})',
  'health.kept': 'Docker keeps only the latest checks.',
  'log.title': 'Log',
  'log.help': 'The latest lines, straight from the Docker host. The dashboard does not store them.',
  'log.load': 'Load log',
  'log.reload': 'Reload',
  'log.empty': 'The log is empty.',
  'log.more': 'Showing the last {count} lines.',
  'usage.cpu': 'CPU',
  'usage.label': '{what}: {pct} %',
  'usage.mem': 'RAM {value}',
  'action.for': '{action}: {name}',
  'action.running': 'Running …',
  'action.done': 'Restarted',
  'action.failed': 'Failed',
  'action.failedCode': 'Failed ({code})',
  'form.host': 'Docker host',
  'form.hostHelp': 'LAN IP of the host running the socket proxy (linuxserver/socket-proxy).',
  'form.port': 'Port',
  'form.includeStopped': 'Show stopped containers',
  'form.stats': 'Query CPU and RAM',
  'form.protected': 'Protected containers (one per line)',
  'form.protectedHelp': 'Name or compose project/service. Restart by admins only, with confirmation.',
  'form.guide': 'Set up the socket proxy',
  'form.guideText':
    'On the Docker host, run lscr.io/linuxserver/socket-proxy with CONTAINERS=1, INFO=1, ALLOW_RESTARTS=1 for restarts and ALLOW_LOGS=1 for logs; keep POST=0. Bind port 2375 to the LAN IP only and open it in the Proxmox firewall for this dashboard only. The test refuses the raw Docker socket.',
  'form.errorHost': 'Please enter an IP address or host name.',
  'form.errorPort': 'Port between 1 and 65535.',
  'form.errorProtected': 'Invalid entry: {value}',
};

const translators = { de: createTranslator(de, 'de-DE'), en: createTranslator(en, 'en-GB') };

export function translator(locale: Locale) {
  return translators[locale];
}

const timeFormat = (locale: string, seconds: boolean) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: seconds ? 'medium' : 'short' });
const times = {
  de: { minutes: timeFormat('de-DE', false), seconds: timeFormat('de-DE', true) },
  en: { minutes: timeFormat('en-GB', false), seconds: timeFormat('en-GB', true) },
};

/** Unix ms → "26.12.2026, 03:00", with seconds for logs and checks; a dash when there is none. */
export function formatTime(value: unknown, locale: Locale, precision: 'minutes' | 'seconds'): string {
  return typeof value === 'number' ? times[locale][precision].format(value) : '–';
}

/** Why a query failed, in words where the person can do something about it. */
export function failureText(error: unknown, locale: Locale): string {
  const code = String((error as { code?: unknown }).code ?? 'UNKNOWN');
  const key = `page.failed.${code}`;
  const t = translators[locale];
  return Object.hasOwn(de, key) ? t(key as 'page.failed.INVALID_STATE') : t('page.failed', { code });
}

const BYTES = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];

export function formatBytes(bytes: number, locale: Locale): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTES.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value < 10 && unit > 0 ? 1 : 0;
  return `${value.toLocaleString(locale === 'de' ? 'de-DE' : 'en-GB', { maximumFractionDigits: digits })} ${BYTES[unit]}`;
}

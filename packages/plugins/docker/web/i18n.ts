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
    'Auf dem Docker-Host lscr.io/linuxserver/socket-proxy mit CONTAINERS=1, INFO=1 und für Neustarts ALLOW_RESTARTS=1 starten, POST=0 lassen. Port 2375 nur an die LAN-IP binden und in der Proxmox-Firewall nur für dieses Dashboard öffnen. Den rohen Docker-Socket lehnt der Test ab.',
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
    'On the Docker host, run lscr.io/linuxserver/socket-proxy with CONTAINERS=1, INFO=1 and, for restarts, ALLOW_RESTARTS=1; keep POST=0. Bind port 2375 to the LAN IP only and open it in the Proxmox firewall for this dashboard only. The test refuses the raw Docker socket.',
  'form.errorHost': 'Please enter an IP address or host name.',
  'form.errorPort': 'Port between 1 and 65535.',
  'form.errorProtected': 'Invalid entry: {value}',
};

const translators = { de: createTranslator(de, 'de-DE'), en: createTranslator(en, 'en-GB') };

export function translator(locale: Locale) {
  return translators[locale];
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

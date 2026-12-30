import { createTranslator, type Translation } from '@rxf/i18n';
import type { Locale } from '@rxf/web-sdk';

/** Catalog of the Proxmox VE web part, German first like the core (packages/i18n). */
const de = {
  'action.for': '{action}: {name}',
  'action.running': 'Läuft …',
  'action.done': 'Erledigt',
  'action.failed': 'Fehlgeschlagen',
  'action.failedCode': 'Fehlgeschlagen ({code})',
  'widget.loading': 'Wird geladen …',
  'widget.error': 'Die Daten konnten nicht geladen werden.',
  'widget.empty': 'Noch keine Daten. Die erste Abfrage läuft gleich.',
  'nodes.summary': '{online} von {total} Knoten online',
  'guests.summary': '{running} von {total} Gästen laufen',
  'usage.cpu': 'CPU',
  'usage.mem': 'RAM',
  'usage.disk': 'Disk',
  'usage.of': '{used} von {total}',
  'state.running': 'Läuft',
  'state.stopped': 'Gestoppt',
  'state.paused': 'Pausiert',
  'state.online': 'Online',
  'state.offline': 'Offline',
  'state.unknown': 'Unbekannt',
  'state.full': 'Fast voll',
  'state.unavailable': 'Nicht verfügbar',
  'state.high': 'Hohe Last',
  'state.ok': 'In Ordnung',
  'type.qemu': 'VM {vmid}',
  'guests.alsoIn': 'auch in {names}',
  'backup.ok': 'Backup aktuell',
  'backup.late': 'Backup überfällig',
  'backup.unknown': 'Backup-Stand unbekannt',
  'guests.search': 'Suche nach Name oder ID',
  'guests.show': 'Zustand',
  'guests.all': 'Alle {count}',
  'guests.running': 'Laufen {count}',
  'guests.notRunning': 'Laufen nicht {count}',
  'guests.shown': '{shown} von {total} Gästen',
  'guests.noMatch': 'Kein Gast passt zu diesem Filter.',
  'guests.table': 'VMs und Container',
  'column.name': 'Name',
  'column.id': 'ID',
  'column.uptime': 'Laufzeit',
  'column.backup': 'Backup',
  'backups.ok': 'aktuell',
  'backups.late': 'überfällig',
  'backups.unknown': 'unbekannt',
  'backups.none': 'keins',
  'type.lxc': 'CT {vmid}',
  'storage.shared': 'geteilt',
  'page.asOf': 'Stand: {time}',
  'tasks.skipped': 'Nicht erreichbar: {nodes}. Aufgaben dieser Knoten fehlen hier.',
  'tasks.title': 'Fehlgeschlagene Aufgaben der letzten {days} Tage',
  'tasks.none': 'Keine Fehler in diesem Zeitraum.',
  'tasks.more': 'Angezeigt werden nur die neuesten.',
  'tasks.failed': 'Fehler',
  'tasks.warning': 'Mit Warnungen',
  'tasks.unknown': 'Ohne Ergebnis',
  'task.vzdump': 'Sicherung',
  'task.qmstart': 'VM starten',
  'task.qmstop': 'VM stoppen',
  'task.qmshutdown': 'VM herunterfahren',
  'task.qmreboot': 'VM neu starten',
  'task.qmigrate': 'VM verschieben',
  'task.qmsnapshot': 'VM-Snapshot',
  'task.vzstart': 'Container starten',
  'task.vzstop': 'Container stoppen',
  'task.vzshutdown': 'Container herunterfahren',
  'task.vzreboot': 'Container neu starten',
  'task.vzmigrate': 'Container verschieben',
  'task.vzsnapshot': 'Container-Snapshot',
  'task.aptupdate': 'Paketlisten aktualisieren',
  'form.host': 'Host',
  'form.hostHelp': 'Name oder IP-Adresse des Proxmox-Knotens.',
  'form.port': 'Port',
  'form.tokenId': 'Token-ID',
  'form.tokenIdHelp': 'Zum Beispiel rxf-dashboard@pve!monitor',
  'form.tokenSecret': 'Token-Secret',
  'form.tokenSecretKeep': 'Leer lassen, um das gespeicherte Secret zu behalten.',
  'form.tls': 'Zertifikat',
  'form.tlsTofu': 'Selbstsigniert: beim Test bestätigen (Standard)',
  'form.tlsSystem': 'Öffentliches Zertifikat (z. B. ACME)',
  'form.tlsCa': 'Eigene CA',
  'form.caPem': 'CA-Zertifikat (PEM)',
  'form.caPemHelp': 'Inhalt von /etc/pve/pve-root-ca.pem',
  'form.hideTemplates': 'Vorlagen ausblenden',
  'form.guide': 'So legst du ein Token nur zum Lesen an',
  'form.step1': 'Benutzer anlegen: pveum user add rxf-dashboard@pve',
  'form.step2': 'Token mit Privilege Separation: pveum user token add rxf-dashboard@pve monitor -privsep 1',
  'form.step3': 'Leserechte für Benutzer und Token: Rolle PVEAuditor auf / (beide ACLs setzen)',
  'form.errorHost': 'Bitte einen Hostnamen oder eine IP-Adresse angeben.',
  'form.errorPort': 'Port zwischen 1 und 65535.',
  'form.errorTokenId': 'Format: benutzer@realm!tokenid',
  'form.errorSecret': 'Das Token-Secret fehlt.',
  'form.errorCa': 'Für eine eigene CA das PEM einfügen.',
} as const;

const en: Translation<typeof de> = {
  'action.for': '{action}: {name}',
  'action.running': 'Running …',
  'action.done': 'Done',
  'action.failed': 'Failed',
  'action.failedCode': 'Failed ({code})',
  'widget.loading': 'Loading …',
  'widget.error': 'The data could not be loaded.',
  'widget.empty': 'No data yet. The first query runs shortly.',
  'nodes.summary': '{online} of {total} nodes online',
  'guests.summary': '{running} of {total} guests running',
  'usage.cpu': 'CPU',
  'usage.mem': 'RAM',
  'usage.disk': 'Disk',
  'usage.of': '{used} of {total}',
  'state.running': 'Running',
  'state.stopped': 'Stopped',
  'state.paused': 'Paused',
  'state.online': 'Online',
  'state.offline': 'Offline',
  'state.unknown': 'Unknown',
  'state.full': 'Almost full',
  'state.unavailable': 'Unavailable',
  'state.high': 'High load',
  'state.ok': 'Fine',
  'type.qemu': 'VM {vmid}',
  'guests.alsoIn': 'also in {names}',
  'backup.ok': 'backup up to date',
  'backup.late': 'backup overdue',
  'backup.unknown': 'backup state unknown',
  'guests.search': 'Search by name or ID',
  'guests.show': 'State',
  'guests.all': 'All {count}',
  'guests.running': 'Running {count}',
  'guests.notRunning': 'Not running {count}',
  'guests.shown': '{shown} of {total} guests',
  'guests.noMatch': 'No guest matches this filter.',
  'guests.table': 'VMs and containers',
  'column.name': 'Name',
  'column.id': 'ID',
  'column.uptime': 'Uptime',
  'column.backup': 'Backup',
  'backups.ok': 'up to date',
  'backups.late': 'overdue',
  'backups.unknown': 'unknown',
  'backups.none': 'none',
  'type.lxc': 'CT {vmid}',
  'storage.shared': 'shared',
  'page.asOf': 'As of {time}',
  'tasks.skipped': 'Not reachable: {nodes}. Tasks of these nodes are missing here.',
  'tasks.title': 'Failed tasks of the last {days} days',
  'tasks.none': 'No errors in this period.',
  'tasks.more': 'Only the newest are shown.',
  'tasks.failed': 'Error',
  'tasks.warning': 'With warnings',
  'tasks.unknown': 'No result',
  'task.vzdump': 'Backup',
  'task.qmstart': 'Start VM',
  'task.qmstop': 'Stop VM',
  'task.qmshutdown': 'Shut down VM',
  'task.qmreboot': 'Reboot VM',
  'task.qmigrate': 'Migrate VM',
  'task.qmsnapshot': 'VM snapshot',
  'task.vzstart': 'Start container',
  'task.vzstop': 'Stop container',
  'task.vzshutdown': 'Shut down container',
  'task.vzreboot': 'Reboot container',
  'task.vzmigrate': 'Migrate container',
  'task.vzsnapshot': 'Container snapshot',
  'task.aptupdate': 'Update package lists',
  'form.host': 'Host',
  'form.hostHelp': 'Name or IP address of the Proxmox node.',
  'form.port': 'Port',
  'form.tokenId': 'Token ID',
  'form.tokenIdHelp': 'For example rxf-dashboard@pve!monitor',
  'form.tokenSecret': 'Token secret',
  'form.tokenSecretKeep': 'Leave empty to keep the stored secret.',
  'form.tls': 'Certificate',
  'form.tlsTofu': 'Self-signed: confirm it during the test (default)',
  'form.tlsSystem': 'Public certificate (e.g. ACME)',
  'form.tlsCa': 'Own CA',
  'form.caPem': 'CA certificate (PEM)',
  'form.caPemHelp': 'Content of /etc/pve/pve-root-ca.pem',
  'form.hideTemplates': 'Hide templates',
  'form.guide': 'How to create a read-only token',
  'form.step1': 'Create a user: pveum user add rxf-dashboard@pve',
  'form.step2': 'Token with privilege separation: pveum user token add rxf-dashboard@pve monitor -privsep 1',
  'form.step3': 'Read rights for user and token: role PVEAuditor on / (set both ACLs)',
  'form.errorHost': 'Enter a host name or an IP address.',
  'form.errorPort': 'Port between 1 and 65535.',
  'form.errorTokenId': 'Format: user@realm!tokenid',
  'form.errorSecret': 'The token secret is missing.',
  'form.errorCa': 'Paste the PEM for an own CA.',
};

const translators = { de: createTranslator(de, 'de-DE'), en: createTranslator(en, 'en-GB') };

export function translator(locale: Locale) {
  return translators[locale];
}

const times = {
  de: new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' }),
  en: new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }),
};

/** Unix ms from an attribute → "26.12.2026, 03:00"; a dash when there is none. */
export function formatTime(value: unknown, locale: Locale): string {
  return typeof value === 'number' ? times[locale].format(value) : '–';
}

const UNITS = [
  { unit: 'day', seconds: 86_400, from: 2 * 86_400, unitDisplay: 'long' },
  { unit: 'hour', seconds: 3600, from: 90 * 60, unitDisplay: 'short' },
  { unit: 'minute', seconds: 60, from: 0, unitDisplay: 'short' },
] as const;

/** 61200 → "17 Std."; only what is full counts. */
export function formatDuration(duration: number, locale: Locale): string {
  const { unit, seconds, unitDisplay } = UNITS.find(({ from }) => duration >= from) ?? UNITS[2];
  return new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-GB', { style: 'unit', unit, unitDisplay }).format(
    Math.floor(duration / seconds),
  );
}

/** What the server calls a task in words; its own name for those we do not know. */
export function taskType(type: string, locale: Locale): string {
  const key = `task.${type}`;
  return Object.hasOwn(de, key) ? translators[locale](key as keyof typeof de) : type;
}

const BYTES = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

/** 34359738368 → "32 GiB"; one decimal below 10. */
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

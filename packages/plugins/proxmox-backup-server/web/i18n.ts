import { createTranslator, type Translation } from '@rxf/i18n';
import type { Locale } from '@rxf/web-sdk';

/** Catalog of the Proxmox Backup Server web part, German first like the core (packages/i18n). */
const de = {
  'widget.loading': 'Wird geladen …',
  'widget.error': 'Die Daten konnten nicht geladen werden.',
  'widget.empty': 'Noch keine Daten. Die erste Abfrage läuft gleich.',
  'backups.summary': '{overdue} von {total} Sicherungen überfällig',
  'backups.allFine': 'Alle {total} Sicherungen sind aktuell.',
  'backups.age': 'vor {hours} h',
  'backups.ageDays': 'vor {days} Tagen',
  'backups.never': 'nie gesichert',
  'backups.count': '{count} Stände',
  'state.ok': 'Aktuell',
  'state.overdue': 'Überfällig',
  'state.never': 'Nie gesichert',
  'store.full': 'Fast voll',
  'store.fullSoon': 'Bald voll',
  'store.error': 'Fehler',
  'store.ok': 'In Ordnung',
  'store.fullAt': 'voll etwa am {date}',
  'host.title': 'Backup-Server',
  'host.high': 'Hohe Last',
  'usage.cpu': 'CPU',
  'usage.mem': 'RAM',
  'usage.disk': 'Disk',
  'usage.of': '{used} von {total}',
  'usage.label': '{what}: {pct} %',
  'form.host': 'Host',
  'form.hostHelp': 'Name oder IP-Adresse des Backup-Servers.',
  'form.port': 'Port',
  'form.tokenId': 'Token-ID',
  'form.tokenIdHelp': 'Zum Beispiel rxf-dashboard@pbs!monitor',
  'form.tokenSecret': 'Token-Secret',
  'form.tokenSecretKeep': 'Leer lassen, um das gespeicherte Secret zu behalten.',
  'form.tls': 'Zertifikat',
  'form.tlsTofu': 'Selbstsigniert: beim Test bestätigen (Standard)',
  'form.tlsSystem': 'Öffentliches Zertifikat (z. B. ACME)',
  'form.tlsCa': 'Eigene CA',
  'form.caPem': 'CA-Zertifikat (PEM)',
  'form.caPemHelp': 'Inhalt des CA-Zertifikats im PEM-Format',
  'form.overdueHours': 'Überfällig nach (Stunden)',
  'form.overdueHoursHelp': 'Leer lassen für 26 Stunden (tägliche Sicherung). Ab dem Doppelten gilt es als kritisch.',
  'form.guide': 'So legst du ein Token nur zum Lesen an',
  'form.step1': 'Benutzer anlegen: proxmox-backup-manager user create rxf-dashboard@pbs',
  'form.step2': 'Token: proxmox-backup-manager user generate-token rxf-dashboard@pbs monitor',
  'form.step3': 'Rolle DatastoreAudit auf /datastore und Audit auf /system/status, je für Benutzer und Token',
  'form.errorHost': 'Bitte einen Hostnamen oder eine IP-Adresse angeben.',
  'form.errorPort': 'Port zwischen 1 und 65535.',
  'form.errorTokenId': 'Format: benutzer@realm!tokenname',
  'form.errorSecret': 'Das Token-Secret fehlt.',
  'form.errorCa': 'Für eine eigene CA das PEM einfügen.',
  'form.errorHours': 'Zwischen 1 und 2000 Stunden.',
} as const;

const en: Translation<typeof de> = {
  'widget.loading': 'Loading …',
  'widget.error': 'The data could not be loaded.',
  'widget.empty': 'No data yet. The first query runs shortly.',
  'backups.summary': '{overdue} of {total} backups overdue',
  'backups.allFine': 'All {total} backups are current.',
  'backups.age': '{hours} h ago',
  'backups.ageDays': '{days} days ago',
  'backups.never': 'never backed up',
  'backups.count': '{count} snapshots',
  'state.ok': 'Current',
  'state.overdue': 'Overdue',
  'state.never': 'Never backed up',
  'store.full': 'Almost full',
  'store.fullSoon': 'Full soon',
  'store.error': 'Error',
  'store.ok': 'Fine',
  'store.fullAt': 'full around {date}',
  'host.title': 'Backup server',
  'host.high': 'High load',
  'usage.cpu': 'CPU',
  'usage.mem': 'RAM',
  'usage.disk': 'Disk',
  'usage.of': '{used} of {total}',
  'usage.label': '{what}: {pct} %',
  'form.host': 'Host',
  'form.hostHelp': 'Name or IP address of the backup server.',
  'form.port': 'Port',
  'form.tokenId': 'Token ID',
  'form.tokenIdHelp': 'For example rxf-dashboard@pbs!monitor',
  'form.tokenSecret': 'Token secret',
  'form.tokenSecretKeep': 'Leave empty to keep the stored secret.',
  'form.tls': 'Certificate',
  'form.tlsTofu': 'Self-signed: confirm it during the test (default)',
  'form.tlsSystem': 'Public certificate (e.g. ACME)',
  'form.tlsCa': 'Own CA',
  'form.caPem': 'CA certificate (PEM)',
  'form.caPemHelp': 'The CA certificate in PEM format',
  'form.overdueHours': 'Overdue after (hours)',
  'form.overdueHoursHelp': 'Leave empty for 26 hours (daily backups). Twice that counts as critical.',
  'form.guide': 'How to create a read-only token',
  'form.step1': 'Create a user: proxmox-backup-manager user create rxf-dashboard@pbs',
  'form.step2': 'Token: proxmox-backup-manager user generate-token rxf-dashboard@pbs monitor',
  'form.step3': 'Role DatastoreAudit on /datastore and Audit on /system/status, for user and token each',
  'form.errorHost': 'Enter a host name or an IP address.',
  'form.errorPort': 'Port between 1 and 65535.',
  'form.errorTokenId': 'Format: user@realm!tokenname',
  'form.errorSecret': 'The token secret is missing.',
  'form.errorCa': 'Paste the PEM for an own CA.',
  'form.errorHours': 'Between 1 and 2000 hours.',
};

const translators = { de: createTranslator(de, 'de-DE'), en: createTranslator(en, 'en-GB') };

export function translator(locale: Locale) {
  return translators[locale];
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

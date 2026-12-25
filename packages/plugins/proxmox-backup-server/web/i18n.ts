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
  'page.asOf': 'Stand: {time}',
  'job.verify': 'Verify',
  'job.prune': 'Prune',
  'job.gc': 'Garbage Collection',
  'job.verifyNone':
    'Kein Verify-Job eingerichtet. Ohne ihn fällt eine beschädigte Sicherung erst beim Wiederherstellen auf.',
  'job.pruneNone': 'Kein Prune-Job eingerichtet.',
  'job.gcNone': 'Der Backup-Server liefert dazu keine Daten.',
  'job.ok': 'Erfolgreich',
  'job.failed': 'Fehler',
  'job.warning': 'Mit Warnungen',
  'job.unknown': 'Ohne Ergebnis',
  'job.running': 'Läuft',
  'job.never': 'Noch nie gelaufen',
  'job.disabled': 'Abgeschaltet',
  'job.last': 'Letzter Lauf: {time}',
  'job.next': 'Nächster Lauf: {time}',
  'job.noSchedule': 'Kein Zeitplan',
  'job.gcSizes': '{removed} entfernt, {pending} zum Löschen vorgemerkt',
  'job.dedup': 'Deduplizierung {factor}-fach',
  'tasks.title': 'Fehlgeschlagene Aufgaben der letzten {days} Tage',
  'tasks.none': 'Keine Fehler in diesem Zeitraum.',
  'tasks.more': 'Angezeigt werden nur die neuesten.',
  'tasks.failed': 'Fehler',
  'tasks.warning': 'Mit Warnungen',
  'tasks.unknown': 'Ohne Ergebnis',
  'tasks.limited':
    'Das Token sieht nicht alle Aufgaben. Dafür brauchen Benutzer und Token die Rolle Audit auf /system/tasks.',
  'task.backup': 'Sicherung',
  'task.reader': 'Sicherung lesen',
  'task.verify': 'Verify',
  'task.verificationjob': 'Verify-Job',
  'task.prune': 'Prune',
  'task.prunejob': 'Prune-Job',
  'task.garbage_collection': 'Garbage Collection',
  'task.syncjob': 'Sync-Job',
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
  'form.step3':
    'Rolle DatastoreAudit auf /datastore, Audit auf /system/status und /system/tasks, je für Benutzer und Token',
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
  'page.asOf': 'As of {time}',
  'job.verify': 'Verification',
  'job.prune': 'Prune',
  'job.gc': 'Garbage collection',
  'job.verifyNone': 'No verify job is set up. Without one, a damaged backup only shows when it is restored.',
  'job.pruneNone': 'No prune job is set up.',
  'job.gcNone': 'The backup server has no data on this.',
  'job.ok': 'Successful',
  'job.failed': 'Error',
  'job.warning': 'With warnings',
  'job.unknown': 'No result',
  'job.running': 'Running',
  'job.never': 'Never ran',
  'job.disabled': 'Switched off',
  'job.last': 'Last run: {time}',
  'job.next': 'Next run: {time}',
  'job.noSchedule': 'No schedule',
  'job.gcSizes': '{removed} removed, {pending} marked for deletion',
  'job.dedup': 'Deduplication factor {factor}',
  'tasks.title': 'Failed tasks of the last {days} days',
  'tasks.none': 'No errors in this period.',
  'tasks.more': 'Only the newest are shown.',
  'tasks.failed': 'Error',
  'tasks.warning': 'With warnings',
  'tasks.unknown': 'No result',
  'tasks.limited': 'The token does not see all tasks. For that, user and token need the role Audit on /system/tasks.',
  'task.backup': 'Backup',
  'task.reader': 'Read backup',
  'task.verify': 'Verification',
  'task.verificationjob': 'Verify job',
  'task.prune': 'Prune',
  'task.prunejob': 'Prune job',
  'task.garbage_collection': 'Garbage collection',
  'task.syncjob': 'Sync job',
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
  'form.step3': 'Role DatastoreAudit on /datastore, Audit on /system/status and /system/tasks, for user and token each',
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

const times = {
  de: new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' }),
  en: new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }),
};

/** Unix ms from an attribute → "26.12.2026, 03:00"; a dash when there is none. */
export function formatTime(value: unknown, locale: Locale): string {
  return typeof value === 'number' ? times[locale].format(value) : '–';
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

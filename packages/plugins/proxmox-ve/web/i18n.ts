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
  'usage.label': '{what}: {pct} %',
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
  'type.lxc': 'CT {vmid}',
  'storage.shared': 'geteilt',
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
  'usage.label': '{what}: {pct} %',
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
  'type.lxc': 'CT {vmid}',
  'storage.shared': 'shared',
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

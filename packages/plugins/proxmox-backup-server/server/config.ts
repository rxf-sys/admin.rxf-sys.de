import { isIP } from 'node:net';
import { defineConfig, field } from '@rxf/sdk';
import * as z from 'zod/mini';

/** Host name labels or an IP literal (no zone id), as the address of the backup server. */
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const host = z
  .string()
  .check(z.refine((value) => HOSTNAME.test(value) || (isIP(value) !== 0 && !value.includes('%')), 'host name or IP'));

/** `user@realm!name`, as `proxmox-backup-manager user generate-token` prints it. */
const TOKEN_ID_PATTERN = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/;

const DEFAULT_PORT = 8007;
/** Default threshold for overdue backups (owner decision 17.12.2026): daily backups plus room for the run. */
export const DEFAULT_OVERDUE_HOURS = 26;

export const config = defineConfig({
  host: field(host, {
    label: { de: 'Host', en: 'Host' },
    help: { de: 'Name oder IP-Adresse des Backup-Servers.', en: 'Name or IP address of the backup server.' },
    adminOnly: true,
  }),
  port: field(z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(65_535))), {
    label: { de: 'Port', en: 'Port' },
    adminOnly: true,
  }),
  tokenId: field(z.string().check(z.regex(TOKEN_ID_PATTERN), z.maxLength(200)), {
    label: { de: 'Token-ID', en: 'Token ID' },
    help: { de: 'Zum Beispiel rxf-dashboard@pbs!monitor', en: 'For example rxf-dashboard@pbs!monitor' },
  }),
  tokenSecret: field(z.string().check(z.minLength(1), z.maxLength(200)), {
    label: { de: 'Token-Secret', en: 'Token secret' },
    secret: true,
  }),
  tlsMode: field(z.enum(['tofu', 'system', 'ca']), {
    label: { de: 'Zertifikat', en: 'Certificate' },
    help: {
      de: 'Selbstsigniert (Standard beim PBS): beim Verbindungstest bestätigen.',
      en: 'Self-signed (the PBS default): confirm it during the connection test.',
    },
    adminOnly: true,
  }),
  caPem: field(z.optional(z.string().check(z.maxLength(20_000))), {
    label: { de: 'Eigene CA (PEM)', en: 'Own CA (PEM)' },
    adminOnly: true,
  }),
  overdueHours: field(z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(2000))), {
    label: { de: 'Überfällig nach (Stunden)', en: 'Overdue after (hours)' },
  }),
});

export type PbsConfig = z.infer<typeof config.schema>;

/** `https://host:port` of the node; IPv6 literals in brackets. */
export function originOfConfig(cfg: PbsConfig): string {
  const name = isIP(cfg.host) === 6 ? `[${cfg.host}]` : cfg.host;
  return `https://${name}:${cfg.port ?? DEFAULT_PORT}`;
}

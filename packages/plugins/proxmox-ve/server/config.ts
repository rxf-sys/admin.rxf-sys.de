import { isIP } from 'node:net';
import { defineConfig, field } from '@rxf/sdk';
import * as z from 'zod/mini';

/** Host name labels or an IP literal (no zone id), as the address of the Proxmox node. */
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const host = z
  .string()
  .check(z.refine((value) => HOSTNAME.test(value) || (isIP(value) !== 0 && !value.includes('%')), 'host name or IP'));

/** `user@realm!tokenid`, as `pveum user token add` prints it (docs/integrations/proxmox-ve.md). */
const TOKEN_ID_PATTERN = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/;

const DEFAULT_PORT = 8006;

export const config = defineConfig({
  host: field(host, {
    label: { de: 'Host', en: 'Host' },
    help: { de: 'Name oder IP-Adresse des Proxmox-Knotens.', en: 'Name or IP address of the Proxmox node.' },
    adminOnly: true,
  }),
  port: field(z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(65_535))), {
    label: { de: 'Port', en: 'Port' },
    adminOnly: true,
  }),
  tokenId: field(z.string().check(z.regex(TOKEN_ID_PATTERN), z.maxLength(200)), {
    label: { de: 'Token-ID', en: 'Token ID' },
    help: { de: 'Zum Beispiel rxf-dashboard@pve!monitor', en: 'For example rxf-dashboard@pve!monitor' },
  }),
  tokenSecret: field(z.string().check(z.minLength(1), z.maxLength(200)), {
    label: { de: 'Token-Secret', en: 'Token secret' },
    secret: true,
  }),
  tlsMode: field(z.enum(['tofu', 'system', 'ca']), {
    label: { de: 'Zertifikat', en: 'Certificate' },
    help: {
      de: 'Selbstsigniert (Standard bei Proxmox): beim Verbindungstest bestätigen.',
      en: 'Self-signed (the Proxmox default): confirm it during the connection test.',
    },
    adminOnly: true,
  }),
  caPem: field(z.optional(z.string().check(z.maxLength(20_000))), {
    label: { de: 'Eigene CA (PEM)', en: 'Own CA (PEM)' },
    adminOnly: true,
  }),
  hideTemplates: field(z.optional(z.boolean()), {
    label: { de: 'Vorlagen ausblenden', en: 'Hide templates' },
  }),
});

export type PveConfig = z.infer<typeof config.schema>;

/** `https://host:port` of the node; IPv6 literals in brackets. */
export function originOfConfig(cfg: PveConfig): string {
  const name = isIP(cfg.host) === 6 ? `[${cfg.host}]` : cfg.host;
  return `https://${name}:${cfg.port ?? DEFAULT_PORT}`;
}

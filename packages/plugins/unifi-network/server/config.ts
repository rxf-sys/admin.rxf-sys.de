import { isIP } from 'node:net';
import { defineConfig, field } from '@rxf/sdk';
import * as z from 'zod/mini';

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const host = z
  .string()
  .check(z.refine((value) => HOSTNAME.test(value) || (isIP(value) !== 0 && !value.includes('%')), 'host name or IP'));

export const config = defineConfig({
  host: field(host, {
    label: { de: 'Konsole', en: 'Console' },
    help: {
      de: 'IP-Adresse der UniFi-Konsole, z. B. 192.168.2.1.',
      en: 'IP address of the UniFi console, e.g. 192.168.2.1.',
    },
    adminOnly: true,
  }),
  port: field(z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(65_535))), {
    label: { de: 'Port', en: 'Port' },
    adminOnly: true,
  }),
  apiKey: field(z.string().check(z.minLength(10), z.maxLength(200)), {
    label: { de: 'API-Key', en: 'API key' },
    secret: true,
  }),
  site: field(z.optional(z.string().check(z.maxLength(100))), {
    label: { de: 'Site', en: 'Site' },
  }),
  tlsMode: field(z.enum(['tofu', 'system']), {
    label: { de: 'Zertifikat', en: 'Certificate' },
    adminOnly: true,
  }),
});

export type UnifiConfig = z.infer<typeof config.schema>;

export function originOfConfig(cfg: UnifiConfig): string {
  const name = isIP(cfg.host) === 6 ? `[${cfg.host}]` : cfg.host;
  return `https://${name}:${cfg.port ?? 443}`;
}

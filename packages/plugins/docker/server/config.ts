import { isIP } from 'node:net';
import { defineConfig, field } from '@rxf/sdk';
import * as z from 'zod/mini';

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const host = z
  .string()
  .check(z.refine((value) => HOSTNAME.test(value) || (isIP(value) !== 0 && !value.includes('%')), 'host name or IP'));

/** Container name or `<compose project>/<service>`. */
const containerRef = z
  .string()
  .check(z.regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127})?$/));

/** Containers whose restart can cut the way to the dashboard or its secrets (owner decision 17.12.2026). */
export const DEFAULT_PROTECTED = [
  'socket-proxy',
  'cloudflared',
  'vaultwarden',
  'rxf-admin-v2/server',
  'rxf-admin-v2/web',
];

export const config = defineConfig({
  host: field(host, {
    label: { de: 'Docker-Host', en: 'Docker host' },
    help: {
      de: 'LAN-IP des Hosts mit dem Socket-Proxy, z. B. 192.168.2.213.',
      en: 'LAN IP of the host running the socket proxy, e.g. 192.168.2.213.',
    },
    adminOnly: true,
  }),
  port: field(z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(65_535))), {
    label: { de: 'Port', en: 'Port' },
    adminOnly: true,
  }),
  includeStopped: field(z.optional(z.boolean()), {
    label: { de: 'Gestoppte Container zeigen', en: 'Show stopped containers' },
  }),
  stats: field(z.optional(z.boolean()), {
    label: { de: 'CPU und RAM abfragen', en: 'Query CPU and RAM' },
  }),
  protectedContainers: field(z.optional(z.array(containerRef).check(z.maxLength(50))), {
    label: { de: 'Geschützte Container', en: 'Protected containers' },
    help: {
      de: 'Neustart nur durch Admins mit Bestätigung. Name oder Compose-Projekt/Service.',
      en: 'Restart by admins only, with confirmation. Name or compose project/service.',
    },
    adminOnly: true,
  }),
});

export type DockerConfig = z.infer<typeof config.schema>;

/** The socket proxy speaks plain HTTP; it is reachable from this dashboard only (Proxmox firewall, docs). */
export function originOfConfig(cfg: DockerConfig): string {
  const name = isIP(cfg.host) === 6 ? `[${cfg.host}]` : cfg.host;
  return `http://${name}:${cfg.port ?? 2375}`;
}

import type { ActionTarget, PluginContext, QueryDefinition } from '@rxf/sdk';
import * as z from 'zod/mini';
import { BASE, clean, clientEntry, UnifiError, UUID, unifiList } from './api.ts';
import type { UnifiConfig } from './config.ts';

/** Keeps the longest list `unifiList` reads (2,000) below what the core passes on. */
const MAX_NAME = 60;
const types: Record<string, string> = { WIRED: 'wired', WIRELESS: 'wireless', VPN: 'vpn', TELEPORT: 'teleport' };

/** The site the collector stored; its id comes from UniFi, never from the browser. */
function siteOf(target: ActionTarget): string {
  const id = /^site\/(.+)$/.exec(target.externalId)?.[1] ?? '';
  if (!UUID.test(id)) throw new UnifiError('TARGET_UNKNOWN', 'the site is not known yet');
  return id;
}

async function readClients(ctx: PluginContext<UnifiConfig>, target: ActionTarget) {
  const { items, total } = await unifiList(ctx, `/sites/${siteOf(target)}/clients`);
  const clients = items.flatMap((item) => {
    const parsed = clientEntry.safeParse(item);
    if (!parsed.success) return [];
    const { type, name, ipAddress, connectedAt, uplinkDeviceId, access } = parsed.data;
    const since = Date.parse(connectedAt ?? '');
    return [
      {
        name: clean(name, MAX_NAME),
        ip: clean(ipAddress, 45),
        type: types[type ?? ''] ?? 'other',
        guest: access?.type === 'GUEST',
        connectedAt: Number.isNaN(since) ? null : since,
        deviceId: uplinkDeviceId && UUID.test(uplinkDeviceId) ? uplinkDeviceId : null,
      },
    ];
  });
  // A list nobody could read is an error, not an empty network.
  if (items.length > 0 && clients.length === 0) {
    throw new UnifiError('INVALID_RESPONSE', 'unexpected client list');
  }
  return { total, clients };
}

/**
 * Names and addresses of clients are personal data (ADR 0008, T15), so the collector only counts them. The
 * list is read when someone asks for it, from operator up, and is not stored.
 */
export const queries: Record<string, QueryDefinition<UnifiConfig>> = {
  'site.clients': {
    role: 'operator',
    target: 'Service',
    requests: [{ method: 'GET', path: `${BASE}/sites/*/clients` }],
    result: z.object({
      total: z.number(),
      clients: z.array(
        z.object({
          name: z.nullable(z.string()),
          ip: z.nullable(z.string()),
          type: z.string(),
          guest: z.boolean(),
          connectedAt: z.nullable(z.number()),
          deviceId: z.nullable(z.string()),
        }),
      ),
    }),
    run: readClients,
  },
};

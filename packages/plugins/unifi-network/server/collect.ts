import type { CollectResult, EntityInput, MetricInput, PluginContext } from '@rxf/sdk';
import * as z from 'zod/mini';
import { client, device, site, statistics, UnifiError, UUID, unifiCall, unifiList } from './api.ts';
import type { UnifiConfig } from './config.ts';

type Ctx = PluginContext<UnifiConfig>;

const MAC = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/;

/** The configured site by name, internal reference or id; `default` when none is set. */
export async function resolveSite(ctx: Ctx): Promise<z.infer<typeof site>> {
  const wanted = (ctx.config.site ?? 'default').trim().toLowerCase();
  const parsed = z.array(site).safeParse((await unifiList(ctx, '/sites')).items);
  if (!parsed.success) throw new UnifiError('INVALID_RESPONSE', 'unexpected site list');
  const found = parsed.data.find(
    (s) =>
      UUID.test(s.id) &&
      [s.id, s.name ?? '', s.internalReference ?? ''].some((value) => value.toLowerCase() === wanted),
  );
  if (!found) throw new UnifiError('SITE_NOT_FOUND', 'the configured site does not exist');
  return found;
}

/** Gateway, switch or access point, from the device's features (docs/integrations/unifi-network.md). */
function roleOf(features: readonly string[] | undefined): 'gateway' | 'switch' | 'ap' | 'other' {
  if (features?.includes('gateway')) return 'gateway';
  if (features?.includes('accessPoint')) return 'ap';
  if (features?.includes('switching')) return 'switch';
  return 'other';
}

const states: Record<string, [EntityInput['status'], string | undefined]> = {
  ONLINE: ['ok', undefined],
  OFFLINE: ['crit', 'DEVICE_OFFLINE'],
  CONNECTION_INTERRUPTED: ['warn', 'DEVICE_INTERRUPTED'],
  UPDATING: ['warn', 'DEVICE_BUSY'],
  GETTING_READY: ['warn', 'DEVICE_BUSY'],
  ADOPTING: ['warn', 'DEVICE_BUSY'],
  PENDING_ADOPTION: ['warn', 'DEVICE_BUSY'],
};

/**
 * Devices with state, load and clients per device, plus one site entity with the client totals. The
 * entity id is the MAC (stable across re-adoption); the UniFi id is kept for actions.
 */
export async function collectDevices(ctx: Ctx): Promise<CollectResult> {
  const s = await resolveSite(ctx);
  const now = ctx.now();
  const devices = z.array(device).safeParse((await unifiList(ctx, `/sites/${s.id}/devices`)).items);
  if (!devices.success) throw new UnifiError('INVALID_RESPONSE', 'unexpected device list');
  const clients = await unifiList(ctx, `/sites/${s.id}/clients`);
  const parsedClients = z.array(client).safeParse(clients.items);
  const perDevice = new Map<string, number>();
  let wired = 0;
  let wireless = 0;
  for (const c of parsedClients.success ? parsedClients.data : []) {
    if (c.type === 'WIRED') wired += 1;
    if (c.type === 'WIRELESS') wireless += 1;
    if (c.uplinkDeviceId) perDevice.set(c.uplinkDeviceId, (perDevice.get(c.uplinkDeviceId) ?? 0) + 1);
  }

  const entities: EntityInput[] = [];
  const metrics: MetricInput[] = [];
  for (const d of devices.data) {
    const mac = d.macAddress?.toLowerCase() ?? '';
    if (!UUID.test(d.id) || !MAC.test(mac)) continue;
    const online = d.state === 'ONLINE';
    let stats: z.infer<typeof statistics> = {};
    if (online) {
      const parsed = statistics.safeParse(
        await unifiCall(ctx, 'GET', `/sites/${s.id}/devices/${d.id}/statistics/latest`),
      );
      if (parsed.success) stats = parsed.data;
    }
    const [status, reason] = states[d.state ?? ''] ?? ['unknown', 'DEVICE_UNKNOWN'];
    const entity = { kind: 'NetworkDevice' as const, externalId: `mac/${mac}` };
    const count = perDevice.get(d.id) ?? 0;
    entities.push({
      ...entity,
      name: (d.name || d.model || mac).slice(0, 200),
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs: {
        siteId: s.id,
        deviceId: d.id,
        role: roleOf(d.features),
        model: d.model ?? null,
        ip: d.ipAddress ?? null,
        state: d.state ?? 'unknown',
        firmware: d.firmwareVersion ?? null,
        firmwareUpdatable: d.firmwareUpdatable ?? false,
        cpuPct: stats.cpuUtilizationPct ?? null,
        memPct: stats.memoryUtilizationPct ?? null,
        uptimeS: stats.uptimeSec ?? null,
        clients: count,
      },
    });
    if (stats.cpuUtilizationPct !== undefined) {
      metrics.push({ entity, name: 'unifi.cpu_pct', unit: '%', value: stats.cpuUtilizationPct, ts: now });
    }
    if (stats.memoryUtilizationPct !== undefined) {
      metrics.push({ entity, name: 'unifi.mem_pct', unit: '%', value: stats.memoryUtilizationPct, ts: now });
    }
    if (online) metrics.push({ entity, name: 'unifi.clients', unit: '', value: count, ts: now });
  }
  const siteRef = { kind: 'Service' as const, externalId: `site/${s.id}` };
  entities.push({
    ...siteRef,
    name: s.name ?? s.internalReference ?? 'default',
    status: 'ok',
    attrs: { kind: 'site', clients: clients.total, wired, wireless },
  });
  metrics.push({ entity: siteRef, name: 'unifi.clients', unit: '', value: clients.total, ts: now });
  return { entities, metrics };
}

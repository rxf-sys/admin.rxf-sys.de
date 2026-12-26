import { type CollectResult, type EntityInput, type MetricInput, type PluginContext, PluginHttpError } from '@rxf/sdk';
import * as z from 'zod/mini';
import {
  clean,
  client,
  details,
  device,
  port,
  radio,
  site,
  statistics,
  UnifiError,
  UUID,
  unifiCall,
  unifiList,
} from './api.ts';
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

/** More than any UniFi switch has; keeps a broken answer from filling the entity. */
const MAX_PORTS = 64;
const MAX_RADIOS = 8;

const items = <T extends z.ZodMiniType>(schema: T, list: readonly unknown[], max: number): z.infer<T>[] =>
  list.slice(0, max).flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });

/** What a port delivers, or why it does not; null for a port without PoE. */
function poeOf(poe: z.infer<typeof port>['poe']): string | null {
  if (!poe) return null;
  if (poe.enabled === false) return 'disabled';
  const known: Record<string, string> = { UP: 'on', DOWN: 'off', LIMITED: 'limited' };
  return known[poe.state ?? ''] ?? 'unknown';
}

/** Details are an extra, so all of them together get this long, and one device this long. */
const DETAILS_TOTAL_MS = 8_000;
const DETAILS_MS = 3_000;

type Details = ReturnType<typeof detailsOf>;

function detailsOf(answer: unknown) {
  const parsed = details.safeParse(answer);
  if (!parsed.success) return null;
  const { uplink, interfaces } = parsed.data;
  return {
    uplinkId: uplink?.deviceId && UUID.test(uplink.deviceId) ? uplink.deviceId : null,
    ports: items(port, interfaces?.ports ?? [], MAX_PORTS).map((p) => ({
      idx: p.idx,
      state: p.state === 'UP' ? 'up' : p.state === 'DOWN' ? 'down' : 'unknown',
      connector: clean(p.connector, 20),
      speedMbps: p.speedMbps ?? null,
      maxSpeedMbps: p.maxSpeedMbps ?? null,
      poe: poeOf(p.poe),
    })),
    radios: items(radio, interfaces?.radios ?? [], MAX_RADIOS)
      .map((r) => ({
        ghz: Number(r.frequencyGHz),
        standard: clean(r.wlanStandard, 20),
        channel: r.channel ?? null,
        widthMhz: r.channelWidthMHz ?? null,
      }))
      .filter((r) => Number.isFinite(r.ghz)),
  };
}

/**
 * Uplink, ports and radios by device id. A console that is slow with these or cannot answer must not end the
 * monitoring: such devices are missing here, and the page says that their ports are not known.
 */
async function readDetails(ctx: Ctx, siteId: string, deviceIds: readonly string[]): Promise<Map<string, Details>> {
  const found = new Map<string, Details>();
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(DETAILS_TOTAL_MS)]);
  for (const id of deviceIds) {
    try {
      const answer = await unifiCall(ctx, 'GET', `/sites/${siteId}/devices/${id}`, { signal, timeoutMs: DETAILS_MS });
      found.set(id, detailsOf(answer));
    } catch (error) {
      if (error instanceof PluginHttpError && error.code === 'HTTP_TIMEOUT' && !ctx.signal.aborted) break;
      if (!(error instanceof UnifiError) || error.code.startsWith('AUTH_')) throw error;
    }
  }
  return found;
}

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
  /** Attributes of the devices that are online, by the id of UniFi. */
  const online = new Map<string, Record<string, unknown>>();
  for (const d of devices.data) {
    const mac = d.macAddress?.toLowerCase() ?? '';
    if (!UUID.test(d.id) || !MAC.test(mac)) continue;
    const isOnline = d.state === 'ONLINE';
    let stats: z.infer<typeof statistics> = {};
    if (isOnline) {
      const path = `/sites/${s.id}/devices/${d.id}/statistics/latest`;
      const parsed = statistics.safeParse(await unifiCall(ctx, 'GET', path));
      if (parsed.success) stats = parsed.data;
    }
    const [status, reason] = states[d.state ?? ''] ?? ['unknown', 'DEVICE_UNKNOWN'];
    const entity = { kind: 'NetworkDevice' as const, externalId: `mac/${mac}` };
    const count = perDevice.get(d.id) ?? 0;
    const role = roleOf(d.features);
    const attrs = {
      siteId: s.id,
      deviceId: d.id,
      role,
      model: clean(d.model, 100),
      // For the gateway this is the public address of the household, which not every role needs to know.
      ip: role === 'gateway' ? null : clean(d.ipAddress, 45),
      state: clean(d.state, 40) ?? 'unknown',
      firmware: clean(d.firmwareVersion, 40),
      firmwareUpdatable: d.firmwareUpdatable ?? false,
      cpuPct: stats.cpuUtilizationPct ?? null,
      memPct: stats.memoryUtilizationPct ?? null,
      uptimeS: stats.uptimeSec ?? null,
      clients: count,
      uplinkId: null,
      ports: null,
      radios: null,
    };
    if (isOnline) online.set(d.id, attrs);
    entities.push({
      ...entity,
      name: (d.name || d.model || mac).slice(0, 200),
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs,
    });
    if (stats.cpuUtilizationPct !== undefined) {
      metrics.push({ entity, name: 'unifi.cpu_pct', unit: '%', value: stats.cpuUtilizationPct, ts: now });
    }
    if (stats.memoryUtilizationPct !== undefined) {
      metrics.push({ entity, name: 'unifi.mem_pct', unit: '%', value: stats.memoryUtilizationPct, ts: now });
    }
    if (isOnline) metrics.push({ entity, name: 'unifi.clients', unit: '', value: count, ts: now });
  }
  // Last, so a slow console has already given everything the monitoring needs.
  for (const [id, more] of await readDetails(ctx, s.id, [...online.keys()])) Object.assign(online.get(id) ?? {}, more);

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

import type { CollectResult, EntityInput, MetricInput, PluginContext } from '@rxf/sdk';
import * as z from 'zod/mini';
import { CfError, certificatePack, cfGraphql, cfList, connector, HEX_ID, traffic, tunnel, UUID, zone } from './api.ts';
import { type CfConfig, DEFAULT_CERT_WARN_DAYS } from './config.ts';

type Ctx = PluginContext<CfConfig>;

const DAY = 86_400_000;
const CERT_CRIT_DAYS = 7;
const WINDOW_MIN = 60;
/** Cache statuses that count as served from the edge (old code, docs/integrations/cloudflare.md). */
const CACHED = new Set(['hit', 'stale', 'revalidated', 'updating']);

const tunnelStates: Record<string, [EntityInput['status'], string | undefined]> = {
  healthy: ['ok', undefined],
  degraded: ['warn', 'TUNNEL_DEGRADED'],
  down: ['crit', 'TUNNEL_DOWN'],
  // "inactive" means it never ran, which is not an outage.
  inactive: ['unknown', 'TUNNEL_INACTIVE'],
};

/** All tunnels of the account with their connectors (the `connections` field of the tunnel list is gone). */
export async function collectTunnels(ctx: Ctx): Promise<CollectResult> {
  const account = ctx.config.accountId;
  if (!HEX_ID.test(account)) throw new CfError('CF_CONFIG', 'invalid account id');
  const parsed = z
    .array(tunnel)
    .safeParse(await cfList(ctx, `/accounts/${account}/cfd_tunnel`, { is_deleted: 'false' }));
  if (!parsed.success) throw new CfError('CF_INVALID_RESPONSE', 'unexpected tunnel list');
  const entities: EntityInput[] = [];
  const metrics: MetricInput[] = [];
  const now = ctx.now();
  for (const t of parsed.data) {
    if (!UUID.test(t.id)) continue;
    const list = z.array(connector).safeParse(await cfList(ctx, `/accounts/${account}/cfd_tunnel/${t.id}/connections`));
    const connectors = list.success ? list.data : [];
    const connections = connectors.reduce((n, c) => n + (c.conns?.length ?? 0), 0);
    const colos = [...new Set(connectors.flatMap((c) => c.conns?.map((x) => x.colo_name ?? '') ?? []))]
      .filter(Boolean)
      .sort();
    const versions = [...new Set(connectors.map((c) => c.version ?? '').filter(Boolean))].sort();
    const [status, reason] = tunnelStates[t.status ?? ''] ?? ['unknown', 'TUNNEL_UNKNOWN'];
    const entity = { kind: 'Service' as const, externalId: `tunnel/${t.id}` };
    entities.push({
      ...entity,
      name: t.name.slice(0, 200),
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs: {
        kind: 'tunnel',
        state: t.status ?? 'unknown',
        connectors: connectors.length,
        connections,
        colos: colos.slice(0, 20),
        versions: versions.slice(0, 5),
        activeSince: t.conns_active_at ?? null,
      },
    });
    metrics.push({ entity, name: 'cf.tunnel_connections', unit: '', value: connections, ts: now });
  }
  return { entities, metrics };
}

/** Earliest expiry among the active certificates of active packs; pack problems count separately. */
function certificateEntity(zn: { id: string; name: string }, packs: z.infer<typeof certificatePack>[], ctx: Ctx) {
  const now = ctx.now();
  const warnDays = ctx.config.certWarnDays ?? DEFAULT_CERT_WARN_DAYS;
  const active = packs.filter((p) => p.status === 'active');
  const troubled = packs.some((p) => p.status !== 'active' || (p.validation_errors?.length ?? 0) > 0);
  const expiries = active
    .flatMap((p) => p.certificates ?? [])
    .filter((c) => c.status === 'active' && c.expires_on)
    .map((c) => Date.parse(c.expires_on as string))
    .filter(Number.isFinite);
  const earliest = expiries.length > 0 ? Math.min(...expiries) : null;
  const daysLeft = earliest !== null ? Math.floor((earliest - now) / DAY) : null;
  let status: EntityInput['status'] = 'ok';
  let reason: string | undefined;
  if (packs.length === 0) [status, reason] = ['unknown', 'CERT_NONE'];
  else if (daysLeft !== null && daysLeft < CERT_CRIT_DAYS) [status, reason] = ['crit', 'CERT_EXPIRING'];
  else if (daysLeft !== null && daysLeft < warnDays) [status, reason] = ['warn', 'CERT_EXPIRING'];
  else if (troubled) [status, reason] = ['warn', 'CERT_PACK_ISSUE'];
  return {
    entity: {
      kind: 'Certificate' as const,
      externalId: `cert/${zn.id}`,
      name: zn.name,
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs: {
        zone: zn.name,
        packs: packs.length,
        expiresOn: earliest ? new Date(earliest).toISOString() : null,
        daysLeft,
      },
    },
    daysLeft,
  };
}

const TRAFFIC_QUERY = `query ($zones: [string!], $since: Time!, $until: Time!) {
  viewer {
    zones(filter: { zoneTag_in: $zones }) {
      zoneTag
      httpRequestsAdaptiveGroups(limit: 100, filter: { datetime_geq: $since, datetime_lt: $until }) {
        count
        sum { edgeResponseBytes }
        dimensions { cacheStatus }
      }
    }
  }
}`;

/** Requests, cache hit rate and bytes of the last hour per zone; up to 10 zones per query (GraphQL limit). */
async function trafficByZone(ctx: Ctx, zoneIds: string[]) {
  const out = new Map<string, { requests: number; cached: number; bytes: number }>();
  const until = new Date(Math.floor(ctx.now() / 60_000) * 60_000);
  const since = new Date(until.getTime() - WINDOW_MIN * 60_000);
  for (let i = 0; i < zoneIds.length; i += 10) {
    const parsed = traffic.safeParse(
      await cfGraphql(ctx, TRAFFIC_QUERY, {
        zones: zoneIds.slice(i, i + 10),
        since: since.toISOString(),
        until: until.toISOString(),
      }),
    );
    if (!parsed.success) throw new CfError('CF_INVALID_RESPONSE', 'unexpected analytics answer');
    for (const zoneStats of parsed.data.viewer.zones) {
      const sum = { requests: 0, cached: 0, bytes: 0 };
      for (const g of zoneStats.httpRequestsAdaptiveGroups) {
        sum.requests += g.count;
        sum.bytes += g.sum?.edgeResponseBytes ?? 0;
        if (CACHED.has(g.dimensions?.cacheStatus ?? '')) sum.cached += g.count;
      }
      out.set(zoneStats.zoneTag, sum);
    }
  }
  return out;
}

/** Zones the token sees (owner decision 17.12.2026) with traffic, plus one Certificate entity per zone. */
export async function collectZones(ctx: Ctx): Promise<CollectResult> {
  const parsed = z.array(zone).safeParse(await cfList(ctx, '/zones'));
  if (!parsed.success) throw new CfError('CF_INVALID_RESPONSE', 'unexpected zone list');
  const zones = parsed.data.filter((zn) => HEX_ID.test(zn.id));
  const now = ctx.now();
  const entities: EntityInput[] = [];
  const metrics: MetricInput[] = [];
  let trafficError: string | null = null;
  let stats = new Map<string, { requests: number; cached: number; bytes: number }>();
  try {
    stats = await trafficByZone(
      ctx,
      zones.map((zn) => zn.id),
    );
  } catch (error) {
    // Analytics may be missing from the token or the plan; zones and certificates still count.
    if (!(error instanceof CfError) || error.code === 'CF_RATE_LIMITED') throw error;
    trafficError = error.code;
  }
  for (const zn of zones) {
    const s = stats.get(zn.id);
    const hitPct = s && s.requests > 0 ? Math.round((s.cached / s.requests) * 1000) / 10 : null;
    const ref = { kind: 'Service' as const, externalId: `zone/${zn.id}` };
    entities.push({
      ...ref,
      name: zn.name,
      status: zn.status === 'active' ? 'ok' : 'warn',
      ...(zn.status === 'active' ? {} : { statusReason: 'ZONE_NOT_ACTIVE' }),
      attrs: {
        kind: 'zone',
        state: zn.status ?? 'unknown',
        requests: s?.requests ?? null,
        cacheHitPct: hitPct,
        bytes: s?.bytes ?? null,
        windowMin: WINDOW_MIN,
        trafficError,
      },
    });
    if (s) {
      metrics.push({ entity: ref, name: 'cf.requests', unit: '', value: s.requests, ts: now });
      metrics.push({ entity: ref, name: 'cf.bytes', unit: 'B', value: s.bytes, ts: now });
      if (hitPct !== null) metrics.push({ entity: ref, name: 'cf.cache_hit_pct', unit: '%', value: hitPct, ts: now });
    }
    const packs = z
      .array(certificatePack)
      .safeParse(await cfList(ctx, `/zones/${zn.id}/ssl/certificate_packs`, { status: 'all' }));
    if (!packs.success) throw new CfError('CF_INVALID_RESPONSE', 'unexpected certificate packs');
    const cert = certificateEntity(zn, packs.data, ctx);
    entities.push(cert.entity);
    if (cert.daysLeft !== null) {
      metrics.push({
        entity: { kind: 'Certificate', externalId: cert.entity.externalId },
        name: 'cf.cert_days_left',
        unit: 'd',
        value: cert.daysLeft,
        ts: now,
      });
    }
  }
  return { entities, metrics };
}

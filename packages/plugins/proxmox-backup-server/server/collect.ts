import {
  type CollectResult,
  type EntityInput,
  guestIdentifier,
  hostIdentifier,
  type MetricInput,
  type PluginContext,
} from '@rxf/sdk';
import { datastoreUsage, groups, hostStatus, PbsError, pbsGet } from './api.ts';
import { DEFAULT_OVERDUE_HOURS, type PbsConfig } from './config.ts';

type Ctx = PluginContext<PbsConfig>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Alarm proposals in docs/integrations/proxmox-backup-server.md: 80 % warn, 90 % crit; full date 30/7 days. */
const FULL_WARN = 80;
const FULL_CRIT = 90;
const FORECAST_WARN_DAYS = 30;
const FORECAST_CRIT_DAYS = 7;

const pct = (used: number | undefined, total: number | undefined) =>
  used !== undefined && total ? Math.round((used / total) * 1000) / 10 : null;

/** Store names come from the device and end up in paths: only the characters PBS allows for them. */
const STORE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

async function usage(ctx: Ctx) {
  const parsed = datastoreUsage.safeParse(await pbsGet(ctx, '/status/datastore-usage'));
  if (!parsed.success) throw new PbsError('INVALID_RESPONSE', 'datastore-usage returned an unexpected shape');
  return parsed.data.filter((row) => STORE_NAME.test(row.store));
}

/** Datastores with fill level and PBS's own forecast of the full date (linear regression over its RRD). */
export async function collectDatastores(ctx: Ctx): Promise<CollectResult> {
  const now = ctx.now();
  const entities: EntityInput[] = [];
  const metrics: MetricInput[] = [];
  for (const row of await usage(ctx)) {
    const used = pct(row.used, row.total);
    const fullAt =
      row['estimated-full-date'] && row['estimated-full-date'] > 0 ? row['estimated-full-date'] * 1000 : null;
    const daysToFull = fullAt !== null && fullAt > now ? Math.floor((fullAt - now) / DAY) : null;
    let status: EntityInput['status'] = 'ok';
    let reason: string | undefined;
    if (row.error) [status, reason] = ['crit', 'DATASTORE_ERROR'];
    else if (used !== null && used >= FULL_CRIT) [status, reason] = ['crit', 'DATASTORE_FULL'];
    else if (daysToFull !== null && daysToFull < FORECAST_CRIT_DAYS) [status, reason] = ['crit', 'DATASTORE_FULL_SOON'];
    else if (used !== null && used >= FULL_WARN) [status, reason] = ['warn', 'DATASTORE_FULL'];
    else if (daysToFull !== null && daysToFull < FORECAST_WARN_DAYS) [status, reason] = ['warn', 'DATASTORE_FULL_SOON'];
    const entity = { kind: 'StoragePool' as const, externalId: `datastore/${row.store}` };
    entities.push({
      ...entity,
      name: row.store,
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs: {
        used: row.used ?? null,
        total: row.total ?? null,
        fullAt: fullAt !== null ? new Date(fullAt).toISOString() : null,
        daysToFull,
      },
    });
    if (used !== null) metrics.push({ entity, name: 'pbs.disk_pct', unit: '%', value: used, ts: now });
  }
  return { entities, metrics };
}

/**
 * One Backup entity per group (guest or host) with the age of its last backup. Overdue after the threshold,
 * critical after twice that (owner decision 17.12.2026: 26 h by default).
 */
export async function collectGroups(ctx: Ctx): Promise<CollectResult> {
  const now = ctx.now();
  const threshold = (ctx.config.overdueHours ?? DEFAULT_OVERDUE_HOURS) * HOUR;
  const entities: EntityInput[] = [];
  const metrics: MetricInput[] = [];
  for (const { store } of await usage(ctx)) {
    const parsed = groups.safeParse(await pbsGet(ctx, `/admin/datastore/${encodeURIComponent(store)}/groups`));
    if (!parsed.success) throw new PbsError('INVALID_RESPONSE', 'groups returned an unexpected shape');
    for (const group of parsed.data) {
      const type = group['backup-type'];
      const id = group['backup-id'];
      const last = group['last-backup'] ? group['last-backup'] * 1000 : null;
      const age = last !== null ? now - last : null;
      let status: EntityInput['status'] = 'ok';
      let reason: string | undefined;
      if (age === null) [status, reason] = ['warn', 'BACKUP_NEVER'];
      else if (age > 2 * threshold) [status, reason] = ['crit', 'BACKUP_OVERDUE'];
      else if (age > threshold) [status, reason] = ['warn', 'BACKUP_OVERDUE'];
      const entity = { kind: 'Backup' as const, externalId: `${store}/${type}/${id}` };
      entities.push({
        ...entity,
        name: `${type}/${id}`,
        identifiers: type === 'host' ? hostIdentifier(id) : guestIdentifier(id),
        status,
        ...(reason ? { statusReason: reason } : {}),
        attrs: {
          store,
          type,
          backupId: id,
          lastBackup: last !== null ? new Date(last).toISOString() : null,
          ageHours: age !== null ? Math.round((age / HOUR) * 10) / 10 : null,
          count: group['backup-count'] ?? null,
          comment: group.comment?.slice(0, 200) ?? null,
        },
      });
      if (age !== null) {
        metrics.push({
          entity,
          name: 'pbs.backup_age_h',
          unit: 'h',
          value: Math.round((age / HOUR) * 10) / 10,
          ts: now,
        });
      }
    }
  }
  return { entities, metrics };
}

/**
 * The backup server itself (owner decision 17.12.2026). Without Audit on /system/status the token gets 403:
 * that is a choice, not an outage, so the run reports nothing instead of failing the instance.
 */
export async function collectHost(ctx: Ctx): Promise<CollectResult> {
  let raw: unknown;
  try {
    raw = await pbsGet(ctx, '/nodes/localhost/status');
  } catch (error) {
    if (error instanceof PbsError && error.code === 'PERMISSION_DENIED') return { entities: [], metrics: [] };
    throw error;
  }
  const parsed = hostStatus.safeParse(raw);
  if (!parsed.success) throw new PbsError('INVALID_RESPONSE', 'node status returned an unexpected shape');
  const s = parsed.data;
  const now = ctx.now();
  const cpu = s.cpu !== undefined ? Math.round(s.cpu * 1000) / 10 : null;
  const mem = pct(s.memory?.used, s.memory?.total);
  const disk = pct(s.root?.used, s.root?.total);
  const entity = { kind: 'Host' as const, externalId: 'host' };
  const high = (cpu ?? 0) > 90 || (mem ?? 0) > 90;
  const metrics: MetricInput[] = [];
  for (const [name, value] of [
    ['pbs.cpu_pct', cpu],
    ['pbs.mem_pct', mem],
    ['pbs.disk_pct', disk],
  ] as const) {
    if (value !== null) metrics.push({ entity, name, unit: '%', value, ts: now });
  }
  return {
    entities: [
      {
        ...entity,
        name: ctx.config.host,
        status: high ? 'warn' : 'ok',
        ...(high ? { statusReason: 'HOST_LOAD_HIGH' } : {}),
        attrs: {
          cpuPct: cpu,
          memUsed: s.memory?.used ?? null,
          memTotal: s.memory?.total ?? null,
          diskUsed: s.root?.used ?? null,
          diskTotal: s.root?.total ?? null,
          load: s.loadavg?.[0] ?? null,
          uptimeS: s.uptime ?? null,
        },
      },
    ],
    metrics,
  };
}

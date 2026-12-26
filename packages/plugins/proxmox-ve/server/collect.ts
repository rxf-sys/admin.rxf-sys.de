import {
  type CollectResult,
  type EntityInput,
  guestIdentifier,
  hostIdentifier,
  type MetricInput,
  type PluginContext,
} from '@rxf/sdk';
import { PveError, pveGet, type Resource, resources } from './api.ts';
import type { PveConfig } from './config.ts';

const HIGH = 0.9;
const STORAGE_WARN = 0.85;
const STORAGE_CRIT = 0.95;

const pct = (used: number | undefined, total: number | undefined) =>
  used !== undefined && total ? Math.round((used / total) * 1000) / 10 : null;
const truthy = (value: number | boolean | undefined) => value === true || value === 1;

interface Snapshot {
  entities: EntityInput[];
  metrics: MetricInput[];
}

function push(out: Snapshot, entity: EntityInput, values: [name: string, value: number | null][], ts: number) {
  out.entities.push(entity);
  const ref = { kind: entity.kind, externalId: entity.externalId };
  for (const [name, value] of values) {
    if (value !== null) out.metrics.push({ entity: ref, name, unit: '%', value, ts });
  }
}

function node(r: Resource, out: Snapshot, ts: number) {
  const name = r.node ?? r.id.replace(/^node\//, '');
  const cpu = r.cpu !== undefined ? Math.round(r.cpu * 1000) / 10 : null;
  const mem = pct(r.mem, r.maxmem);
  let status: EntityInput['status'] = 'unknown';
  let reason: string | undefined;
  if (r.status === 'online') {
    status = 'ok';
    if ((r.cpu ?? 0) > HIGH) [status, reason] = ['warn', 'NODE_CPU_HIGH'];
    else if (r.mem !== undefined && r.maxmem && r.mem / r.maxmem > HIGH) [status, reason] = ['warn', 'NODE_MEM_HIGH'];
  } else if (r.status === 'offline') {
    [status, reason] = ['crit', 'NODE_OFFLINE'];
  }
  push(
    out,
    {
      kind: 'Host',
      externalId: `node/${name}`,
      name,
      identifiers: hostIdentifier(name),
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs: {
        state: r.status ?? 'unknown',
        cpus: r.maxcpu ?? null,
        cpuPct: cpu,
        memUsed: r.mem ?? null,
        memTotal: r.maxmem ?? null,
        diskUsed: r.disk ?? null,
        diskTotal: r.maxdisk ?? null,
        uptimeS: r.uptime ?? null,
      },
    },
    r.status === 'online'
      ? [
          ['pve.cpu_pct', cpu],
          ['pve.mem_pct', mem],
          ['pve.disk_pct', pct(r.disk, r.maxdisk)],
        ]
      : [],
    ts,
  );
}

function guest(r: Resource, offlineNodes: ReadonlySet<string>, out: Snapshot, ts: number) {
  const vmid = r.vmid ?? Number(r.id.split('/')[1]);
  const type = r.type === 'lxc' ? 'lxc' : 'qemu';
  const state = r.status ?? 'unknown';
  // PVE keeps the last known status of guests on a node that went away (docs/integrations/proxmox-ve.md).
  const nodeDown = r.node !== undefined && offlineNodes.has(r.node);
  let status: EntityInput['status'] = 'ok';
  let reason: string | undefined;
  if (nodeDown) [status, reason] = ['unknown', 'NODE_OFFLINE'];
  else if (state === 'paused' || state === 'suspended') [status, reason] = ['warn', 'GUEST_PAUSED'];
  else if (state !== 'running' && state !== 'stopped') [status, reason] = ['unknown', 'GUEST_UNKNOWN'];
  // Memory can exceed 100 % on PVE 9 (guest view); the bar stops at full.
  const mem = pct(Math.min(r.mem ?? 0, r.maxmem ?? Number.POSITIVE_INFINITY), r.maxmem);
  const cpu = r.cpu !== undefined ? Math.round(r.cpu * 1000) / 10 : null;
  const running = state === 'running' && !nodeDown;
  push(
    out,
    {
      kind: 'Guest',
      externalId: `${type}/${vmid}`,
      name: r.name ?? String(vmid),
      identifiers: [...guestIdentifier(vmid), ...hostIdentifier(r.name)],
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs: {
        type,
        vmid,
        node: r.node ?? null,
        state: nodeDown ? 'unknown' : state,
        cpus: r.maxcpu ?? null,
        cpuPct: running ? cpu : null,
        memUsed: running ? (r.mem ?? null) : null,
        memTotal: r.maxmem ?? null,
        uptimeS: running ? (r.uptime ?? null) : null,
        tags: (r.tags ?? '')
          .split(/[;,\s]+/)
          .filter(Boolean)
          .slice(0, 20),
      },
    },
    running
      ? [
          ['pve.cpu_pct', cpu],
          ['pve.mem_pct', mem],
        ]
      : [],
    ts,
  );
}

function storage(r: Resource, offlineNodes: ReadonlySet<string>, out: Snapshot, seen: Set<string>, ts: number) {
  const id = r.storage ?? r.id.split('/').at(-1) ?? r.id;
  const shared = truthy(r.shared);
  // Shared storage appears once per node; one entity is enough.
  const externalId = shared ? `storage/${id}` : `storage/${r.node ?? '-'}/${id}`;
  if (seen.has(externalId)) return;
  seen.add(externalId);
  const used = pct(r.disk, r.maxdisk);
  let status: EntityInput['status'] = 'ok';
  let reason: string | undefined;
  if (r.node !== undefined && offlineNodes.has(r.node) && !shared) [status, reason] = ['unknown', 'NODE_OFFLINE'];
  else if (r.status !== 'available') [status, reason] = ['crit', 'STORAGE_UNAVAILABLE'];
  else if (used !== null && used >= STORAGE_CRIT * 100) [status, reason] = ['crit', 'STORAGE_FULL'];
  else if (used !== null && used >= STORAGE_WARN * 100) [status, reason] = ['warn', 'STORAGE_FULL'];
  push(
    out,
    {
      kind: 'StoragePool',
      externalId,
      name: shared ? id : `${id} (${r.node ?? '?'})`,
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs: {
        storage: id,
        node: shared ? null : (r.node ?? null),
        type: r.plugintype ?? null,
        shared,
        used: r.disk ?? null,
        total: r.maxdisk ?? null,
      },
    },
    status === 'unknown' ? [] : [['pve.disk_pct', used]],
    ts,
  );
}

/** Everything from one call to `/cluster/resources`, the cheapest source PVE offers (docs/integrations). */
export async function collectResources(ctx: PluginContext<PveConfig>): Promise<CollectResult> {
  const raw = await pveGet(ctx, '/cluster/resources');
  const parsed = resources.safeParse(raw);
  if (!parsed.success) throw new PveError('INVALID_RESPONSE', '/cluster/resources returned an unexpected shape');
  const ts = ctx.now();
  const out: Snapshot = { entities: [], metrics: [] };
  const offline = new Set(
    parsed.data.filter((r) => r.type === 'node' && r.status === 'offline').map((r) => r.node ?? ''),
  );
  const hideTemplates = ctx.config.hideTemplates ?? true;
  const seen = new Set<string>();
  for (const r of parsed.data) {
    if (r.type === 'node') node(r, out, ts);
    else if (r.type === 'qemu' || r.type === 'lxc') {
      if (!(hideTemplates && truthy(r.template))) guest(r, offline, out, ts);
    } else if (r.type === 'storage') storage(r, offline, out, seen, ts);
  }
  return out;
}

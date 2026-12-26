import {
  type CollectResult,
  type EntityInput,
  hostIdentifier,
  type MetricInput,
  type PluginContext,
  PluginHttpError,
} from '@rxf/sdk';
import * as z from 'zod/mini';
import {
  atLeast,
  CONTAINER_ID,
  container,
  DockerError,
  dockerJson,
  HEALTH_IN_LIST,
  info,
  negotiate,
  refuseRawSocket,
  stats,
  version,
} from './api.ts';
import { DEFAULT_PROTECTED, type DockerConfig } from './config.ts';

type Ctx = PluginContext<DockerConfig>;
type Container = z.infer<typeof container>;

const STATS_PARALLEL = 4;
const PROJECT = 'com.docker.compose.project';
const SERVICE = 'com.docker.compose.service';
const NUMBER = 'com.docker.compose.container-number';

const nameOf = (c: Container) => (c.Names?.[0] ?? '').replace(/^\//, '') || c.Id.slice(0, 12);

/** `<project>/<service>` for compose containers, else null. */
function composeOf(c: Container): string | null {
  const project = c.Labels?.[PROJECT];
  const service = c.Labels?.[SERVICE];
  return project && service ? `${project}/${service}` : null;
}

/** Stable across re-creation (image updates change the id): compose service, else the name. */
function externalIdOf(c: Container): string {
  const compose = composeOf(c);
  const number = c.Labels?.[NUMBER];
  if (compose) return `compose/${compose}${number && number !== '1' ? `/${number}` : ''}`.slice(0, 255);
  return `name/${nameOf(c)}`.slice(0, 255);
}

/** Whether a container may only be restarted by an admin (config, or the defaults). */
export function isProtected(cfg: DockerConfig, name: string, compose: string | null): boolean {
  const list = cfg.protectedContainers ?? DEFAULT_PROTECTED;
  const bare = name.replace(/^\//, '');
  const service = compose?.split('/')[1] ?? null;
  return list.some((ref) => {
    if (ref.includes('/')) return ref === compose;
    // A bare name also covers the compose service of that name and compose's generated names
    // (`<project>-<service>-<n>`), so a stack without `container_name` stays protected.
    const generated = /^(.+)[-_]\d+$/.exec(bare)?.[1] ?? '';
    return ref === bare || ref === service || generated.endsWith(`-${ref}`) || generated.endsWith(`_${ref}`);
  });
}

const EXIT = /^Exited \((-?\d+)\)/;

function statusOf(
  state: string,
  health: string | undefined,
  exitCode: number | null,
): [EntityInput['status'], string?] {
  switch (state) {
    case 'running':
      if (health === 'unhealthy') return ['crit', 'CONTAINER_UNHEALTHY'];
      if (health === 'starting') return ['warn', 'CONTAINER_STARTING'];
      return ['ok'];
    case 'restarting':
      return ['warn', 'CONTAINER_RESTARTING'];
    case 'paused':
      return ['warn', 'CONTAINER_PAUSED'];
    case 'exited':
      // Without the restart policy (not in the list) a clean exit counts as intended, e.g. a one-shot job.
      return exitCode === 0 ? ['ok'] : ['crit', 'CONTAINER_EXITED'];
    case 'dead':
      return ['crit', 'CONTAINER_DEAD'];
    default:
      return ['unknown', 'CONTAINER_UNKNOWN'];
  }
}

/** Health of each container; before API 1.52 the list lacks it, so two filtered lists fill the gap. */
async function healthOf(ctx: Ctx, v: string, list: Container[], all: boolean): Promise<Map<string, string>> {
  const health = new Map<string, string>();
  if (atLeast(v, HEALTH_IN_LIST)) {
    for (const c of list) if (c.Health?.Status) health.set(c.Id, c.Health.Status);
    return health;
  }
  for (const status of ['unhealthy', 'starting']) {
    const filtered = z.array(container).safeParse(
      await dockerJson(ctx, '/containers/json', v, 'PROXY_DENIED_CONTAINERS', {
        all: String(all),
        filters: JSON.stringify({ health: [status] }),
      }),
    );
    if (filtered.success) for (const c of filtered.data) health.set(c.Id, status);
  }
  return health;
}

interface Usage {
  cpuPct: number | null;
  memBytes: number | null;
  memPct: number | null;
}

/** One sample per container (`stream=false` waits for two cycles, so `precpu_stats` is filled). */
async function usageOf(ctx: Ctx, v: string, id: string): Promise<Usage | null> {
  try {
    const s = stats.safeParse(
      await dockerJson(ctx, `/containers/${id}/stats`, v, 'PROXY_DENIED_CONTAINERS', { stream: 'false' }),
    );
    if (!s.success) return null;
    const { cpu_stats: cpu, precpu_stats: pre, memory_stats: mem } = s.data;
    const cpuDelta = (cpu?.cpu_usage?.total_usage ?? 0) - (pre?.cpu_usage?.total_usage ?? 0);
    const sysDelta = (cpu?.system_cpu_usage ?? 0) - (pre?.system_cpu_usage ?? 0);
    const cpus = cpu?.online_cpus ?? 1;
    const cpuPct = sysDelta > 0 && cpuDelta >= 0 ? Math.round((cpuDelta / sysDelta) * cpus * 1000) / 10 : null;
    // cgroup v2 reports `inactive_file`, v1 `cache`; both are page cache the kernel can drop.
    const cache = mem?.stats?.inactive_file ?? mem?.stats?.cache ?? 0;
    const memBytes = typeof mem?.usage === 'number' ? Math.max(0, mem.usage - cache) : null;
    const memPct =
      memBytes !== null && mem?.limit && mem.limit > 0 ? Math.round((memBytes / mem.limit) * 1000) / 10 : null;
    return { cpuPct, memBytes, memPct };
  } catch (error) {
    // One container stopping between list and stats must not fail the whole snapshot.
    if (error instanceof DockerError || error instanceof PluginHttpError) return null;
    throw error;
  }
}

async function usageAll(ctx: Ctx, v: string, ids: string[]): Promise<Map<string, Usage>> {
  const result = new Map<string, Usage>();
  for (let i = 0; i < ids.length; i += STATS_PARALLEL) {
    const batch = ids.slice(i, i + STATS_PARALLEL);
    const samples = await Promise.all(batch.map((id) => usageOf(ctx, v, id)));
    batch.forEach((id, n) => {
      const sample = samples[n];
      if (sample) result.set(id, sample);
    });
  }
  return result;
}

/** The engine as a host, then one guest per container with state, health and (optionally) usage. */
export async function collectContainers(ctx: Ctx): Promise<CollectResult> {
  const { version: v } = await negotiate(ctx);
  // Re-checked on every run: a proxy loosened after the connection test must not stay in use.
  await refuseRawSocket(ctx, v);
  const now = ctx.now();
  const all = ctx.config.includeStopped !== false;
  const engine = version.safeParse(await dockerJson(ctx, '/version', v, 'PROXY_DENIED_VERSION'));
  const host = info.safeParse(await dockerJson(ctx, '/info', v, 'PROXY_DENIED_INFO'));
  const listed = z
    .array(container)
    .safeParse(await dockerJson(ctx, '/containers/json', v, 'PROXY_DENIED_CONTAINERS', { all: String(all) }));
  if (!listed.success) throw new DockerError('INVALID_RESPONSE', 'unexpected container list');
  const list = listed.data.filter((c) => CONTAINER_ID.test(c.Id));
  const health = await healthOf(ctx, v, list, all);
  const running = list.filter((c) => c.State === 'running').map((c) => c.Id);
  const usage = ctx.config.stats === false ? new Map<string, Usage>() : await usageAll(ctx, v, running);

  const entities: EntityInput[] = [];
  const metrics: MetricInput[] = [];
  const counts = { running: 0, stopped: 0, problems: 0 };
  for (const c of list) {
    const name = nameOf(c);
    const compose = composeOf(c);
    const state = c.State ?? 'unknown';
    const exit = EXIT.exec(c.Status ?? '');
    const exitCode = exit ? Number(exit[1]) : null;
    const [status, reason] = statusOf(state, health.get(c.Id), exitCode);
    if (state === 'running') counts.running += 1;
    else counts.stopped += 1;
    if (status === 'crit' || status === 'warn') counts.problems += 1;
    const ref = { kind: 'Guest' as const, externalId: externalIdOf(c) };
    const u = usage.get(c.Id);
    entities.push({
      ...ref,
      name: name.slice(0, 200),
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs: {
        type: 'container',
        containerId: c.Id,
        image: (c.Image ?? '').slice(0, 300),
        state,
        health: health.get(c.Id) ?? null,
        exitCode,
        statusText: (c.Status ?? '').slice(0, 100),
        compose,
        protected: isProtected(ctx.config, name, compose),
        createdAt: typeof c.Created === 'number' ? c.Created * 1000 : null,
        cpuPct: u?.cpuPct ?? null,
        memBytes: u?.memBytes ?? null,
        memPct: u?.memPct ?? null,
      },
    });
    if (u?.cpuPct != null) metrics.push({ entity: ref, name: 'docker.cpu_pct', unit: '%', value: u.cpuPct, ts: now });
    if (u?.memBytes != null)
      metrics.push({ entity: ref, name: 'docker.mem_bytes', unit: 'B', value: u.memBytes, ts: now });
  }
  const hostRef = { kind: 'Host' as const, externalId: 'engine' };
  entities.push({
    ...hostRef,
    name: (host.success && host.data.Name) || ctx.config.host,
    identifiers: host.success ? hostIdentifier(host.data.Name) : [],
    status: 'ok',
    attrs: {
      type: 'docker',
      engineVersion: engine.success ? engine.data.Version : null,
      apiVersion: v,
      cpus: host.success ? (host.data.NCPU ?? null) : null,
      memTotal: host.success ? (host.data.MemTotal ?? null) : null,
      os: host.success ? (host.data.OperatingSystem ?? null) : null,
      ...counts,
    },
  });
  metrics.push({ entity: hostRef, name: 'docker.running', unit: '', value: counts.running, ts: now });
  return { entities, metrics };
}

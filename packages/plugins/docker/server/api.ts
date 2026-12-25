import { ExcessiveAccessError, type PluginContext } from '@rxf/sdk';
import * as z from 'zod/mini';
import { type DockerConfig, originOfConfig } from './config.ts';

/** Failures of the Docker API or the socket proxy, as stable codes (docs/integrations/docker.md). */
export class DockerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DockerError';
    this.code = code;
  }
}

type Ctx = PluginContext<DockerConfig>;

/** Highest API version this plugin is tested with; 1.52 adds `Health` to the container list. */
const TESTED = [1, 52] as const;
const OLDEST = [1, 40] as const;
export const HEALTH_IN_LIST = '1.52';

/** Never a real container: Docker names must start with a letter or digit, so `_` rules it out. */
export const PROBE = '_rxf-permission-probe';

const parse = (v: string): [number, number] | null => {
  const m = /^(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
};
const below = (a: readonly [number, number], b: readonly [number, number]) =>
  a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

export function atLeast(version: string, wanted: string): boolean {
  const a = parse(version);
  const b = parse(wanted);
  return a !== null && b !== null && !below(a, b);
}

export interface Answer {
  status: number;
  body: string;
  headers: Record<string, string>;
  truncated: boolean;
}

/** One request; the version prefix is added unless `raw`. Bodies of errors never reach a message. */
export async function dockerRequest(
  ctx: Ctx,
  method: 'GET' | 'POST',
  path: string,
  options: { version?: string; query?: Record<string, string>; encoding?: 'latin1' } = {},
): Promise<Answer> {
  const query = options.query ? `?${new URLSearchParams(options.query)}` : '';
  const prefix = options.version ? `/v${options.version}` : '';
  const res = await ctx.http.request(method, `${originOfConfig(ctx.config)}${prefix}${path}${query}`, {
    headers: { accept: 'application/json' },
    signal: ctx.signal,
    ...(options.encoding ? { encoding: options.encoding } : {}),
  });
  return { status: res.status, body: res.body, headers: res.headers, truncated: res.truncated ?? false };
}

/** The socket proxy answers a blocked section with an HTML 403; Docker itself answers with JSON. */
export const deniedByProxy = (a: Answer) => a.status === 403 && !(a.headers['content-type'] ?? '').includes('json');

export async function dockerJson(
  ctx: Ctx,
  path: string,
  version: string,
  deniedCode: string,
  query?: Record<string, string>,
): Promise<unknown> {
  const a = await dockerRequest(ctx, 'GET', path, { version, ...(query ? { query } : {}) });
  if (deniedByProxy(a)) throw new DockerError(deniedCode, `the socket proxy blocks ${path}`);
  if (a.status === 400) throw new DockerError('API_VERSION_REJECTED', `API ${version} rejected`);
  if (a.status !== 200) throw new DockerError('DOCKER_ERROR', `HTTP ${a.status} on ${path}`);
  try {
    return JSON.parse(a.body) as unknown;
  } catch {
    throw new DockerError('INVALID_RESPONSE', `${path} did not return JSON`);
  }
}

/** `/_ping` gives the newest API the engine speaks; the plugin uses that, capped at the tested version. */
export async function negotiate(ctx: Ctx): Promise<{ version: string; serverMax: string }> {
  const a = await dockerRequest(ctx, 'GET', '/_ping');
  const header = a.headers['api-version'] ?? '';
  const max = parse(header);
  if (a.status !== 200 || a.body.trim() !== 'OK' || max === null) {
    throw new DockerError('NOT_DOCKER', 'no Docker API answers here');
  }
  if (below(max, OLDEST)) throw new DockerError('API_TOO_OLD', `API ${header} is older than 1.40`);
  const use = below(max, TESTED) ? max : TESTED;
  return { version: `${use[0]}.${use[1]}`, serverMax: header };
}

export const version = z.object({ Version: z.string(), ApiVersion: z.string() });

export const info = z.object({
  Name: z.optional(z.string()),
  ServerVersion: z.optional(z.string()),
  NCPU: z.optional(z.number()),
  MemTotal: z.optional(z.number()),
  OperatingSystem: z.optional(z.string()),
});

export const container = z.object({
  Id: z.string(),
  Names: z.optional(z.array(z.string())),
  Image: z.optional(z.string()),
  State: z.optional(z.string()),
  Status: z.optional(z.string()),
  Created: z.optional(z.number()),
  Labels: z.optional(z.nullable(z.record(z.string(), z.string()))),
  Health: z.optional(z.object({ Status: z.optional(z.string()) })),
});

export const stats = z.object({
  cpu_stats: z.optional(
    z.object({
      cpu_usage: z.optional(z.object({ total_usage: z.optional(z.number()) })),
      system_cpu_usage: z.optional(z.number()),
      online_cpus: z.optional(z.number()),
    }),
  ),
  precpu_stats: z.optional(
    z.object({
      cpu_usage: z.optional(z.object({ total_usage: z.optional(z.number()) })),
      system_cpu_usage: z.optional(z.number()),
    }),
  ),
  memory_stats: z.optional(
    z.object({
      usage: z.optional(z.number()),
      limit: z.optional(z.number()),
      stats: z.optional(z.record(z.string(), z.number())),
    }),
  ),
});

export const CONTAINER_ID = /^[0-9a-f]{64}$/;

/** Images are never needed; a proxy that serves them is a raw socket or far too open. */
export async function refuseRawSocket(ctx: Ctx, v: string): Promise<void> {
  const images = await dockerRequest(ctx, 'GET', '/images/json', {
    version: v,
    query: { filters: JSON.stringify({ reference: [PROBE] }) },
  });
  if (images.status === 200) throw new ExcessiveAccessError('PROXY_TOO_PERMISSIVE', 'the endpoint serves images');
}

import type { PluginContext } from '@rxf/sdk';
import * as z from 'zod/mini';
import { originOfConfig, type PveConfig } from './config.ts';

/** Failures of the PVE API itself (as opposed to the network, which the SDK reports as PluginHttpError). */
export class PveError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PveError';
    this.code = code;
  }
}

type Ctx = PluginContext<PveConfig>;

const envelope = z.object({ data: z.unknown() });

/**
 * GET on `/api2/json…` with the API token (`PVEAPIToken=id=secret`, docs/integrations/proxmox-ve.md). Status
 * codes become stable error codes; the response body never reaches a message or the log.
 */
export function pveGet(ctx: Ctx, path: string, timeoutMs = 10_000): Promise<unknown> {
  return pveRequest(ctx, 'GET', path, timeoutMs);
}

export async function pveRequest(ctx: Ctx, method: 'GET' | 'POST', path: string, timeoutMs = 10_000): Promise<unknown> {
  const res = await ctx.http.request(method, `${originOfConfig(ctx.config)}/api2/json${path}`, {
    headers: { authorization: `PVEAPIToken=${ctx.config.tokenId}=${ctx.secrets.tokenSecret ?? ''}` },
    timeoutMs,
    signal: ctx.signal,
  });
  if (res.status === 401) throw new PveError('AUTH_FAILED', 'the token was rejected');
  if (res.status === 403) throw new PveError('PERMISSION_DENIED', `the token may not read ${path}`);
  if (res.status === 595 || res.status === 596) throw new PveError('NODE_PROXY_FAILED', 'a node did not answer');
  if (res.status < 200 || res.status > 299) throw new PveError('HTTP_STATUS', `HTTP ${res.status} for ${path}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    throw new PveError('INVALID_RESPONSE', `${path} did not return JSON`);
  }
  const body = envelope.safeParse(parsed);
  if (!body.success) throw new PveError('INVALID_RESPONSE', `${path} returned an unexpected shape`);
  return body.data.data;
}

const flag = z.optional(z.union([z.number(), z.boolean()]));
const num = z.optional(z.number());

/** One row of `/cluster/resources`; unknown fields are dropped, missing numbers stay undefined. */
const resource = z.object({
  id: z.string(),
  type: z.string(),
  node: z.optional(z.string()),
  status: z.optional(z.string()),
  name: z.optional(z.string()),
  vmid: num,
  storage: z.optional(z.string()),
  plugintype: z.optional(z.string()),
  shared: flag,
  template: flag,
  tags: z.optional(z.string()),
  cpu: num,
  maxcpu: num,
  mem: num,
  maxmem: num,
  disk: num,
  maxdisk: num,
  uptime: num,
});

export type Resource = z.infer<typeof resource>;

export const resources = z.array(resource);

/** `/nodes/{node}/tasks`: finished tasks from the node's archive. */
export const tasks = z.array(
  z.object({
    type: z.string(),
    id: z.optional(z.string()),
    endtime: num,
    /** Missing when the end of the task was not recorded. */
    status: z.optional(z.string()),
  }),
);

export const version = z.object({ version: z.string(), release: z.optional(z.string()) });

/** `/access/permissions`: privileges per ACL path, each `{ "Sys.Audit": 1, … }`. */
export const permissions = z.record(z.string(), z.record(z.string(), z.union([z.number(), z.boolean()])));

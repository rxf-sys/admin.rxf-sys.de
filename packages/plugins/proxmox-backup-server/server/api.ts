import type { PluginContext } from '@rxf/sdk';
import * as z from 'zod/mini';
import { originOfConfig, type PbsConfig } from './config.ts';

/** Failures of the PBS API itself (as opposed to the network, which the SDK reports as PluginHttpError). */
export class PbsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PbsError';
    this.code = code;
  }
}

type Ctx = PluginContext<PbsConfig>;

const envelope = z.object({ data: z.unknown() });

/**
 * GET on `/api2/json…` with the API token (`PBSAPIToken=id:secret`; unlike PVE a colon before the secret, docs/integrations/proxmox-backup-server.md). Status
 * codes become stable error codes; the response body never reaches a message or the log.
 */
export async function pbsGet(ctx: Ctx, path: string, timeoutMs = 10_000): Promise<unknown> {
  const res = await ctx.http.request('GET', `${originOfConfig(ctx.config)}/api2/json${path}`, {
    headers: { authorization: `PBSAPIToken=${ctx.config.tokenId}:${ctx.secrets.tokenSecret ?? ''}` },
    timeoutMs,
    signal: ctx.signal,
  });
  if (res.status === 401) throw new PbsError('AUTH_FAILED', 'the token was rejected');
  if (res.status === 403) throw new PbsError('PERMISSION_DENIED', `the token may not read ${path}`);
  if (res.status === 404) throw new PbsError('NOT_FOUND', `${path} does not exist`);
  if (res.status < 200 || res.status > 299) throw new PbsError('HTTP_STATUS', `HTTP ${res.status} for ${path}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    throw new PbsError('INVALID_RESPONSE', `${path} did not return JSON`);
  }
  const body = envelope.safeParse(parsed);
  if (!body.success) throw new PbsError('INVALID_RESPONSE', `${path} returned an unexpected shape`);
  return body.data.data;
}

const num = z.optional(z.number());

/** `/status/datastore-usage`: one row per datastore the token may see. */
export const datastoreUsage = z.array(
  z.object({
    store: z.string(),
    total: num,
    used: num,
    avail: num,
    'estimated-full-date': num,
    error: z.optional(z.string()),
  }),
);

/** `/admin/datastore/{store}/groups`: one row per backup group, i.e. per guest or host. */
export const groups = z.array(
  z.object({
    'backup-type': z.string(),
    'backup-id': z.string(),
    'last-backup': num,
    'backup-count': num,
    comment: z.optional(z.string()),
  }),
);

/** `/nodes/localhost/status` (Audit on /system/status). */
export const hostStatus = z.object({
  cpu: num,
  loadavg: z.optional(z.array(z.number())),
  memory: z.optional(z.object({ total: num, used: num })),
  root: z.optional(z.object({ total: num, used: num })),
  uptime: num,
});

const optionalNumber = z.nullish(z.number());
const optionalText = z.nullish(z.string());

/** `/admin/verify`, `/admin/prune` (with an id) and `/admin/gc` (one per datastore); fields as in pbs-api-types. */
export const jobs = z.array(
  z.object({
    id: optionalText,
    store: z.string(),
    comment: optionalText,
    schedule: optionalText,
    disable: z.nullish(z.boolean()),
    'next-run': optionalNumber,
    /** Missing while the job runs and before its first run. */
    'last-run-state': optionalText,
    'last-run-endtime': optionalNumber,
    'last-run-upid': optionalText,
    /** Garbage collection only, like the sizes. */
    upid: optionalText,
    'removed-bytes': optionalNumber,
    'pending-bytes': optionalNumber,
    'disk-bytes': optionalNumber,
    'index-data-bytes': optionalNumber,
  }),
);
export type Job = z.infer<typeof jobs>[number];

/** `/nodes/localhost/tasks`; `endtime` and `status` are missing while a task runs. */
export const tasks = z.array(
  z.object({
    starttime: z.number(),
    endtime: optionalNumber,
    worker_type: z.string(),
    worker_id: optionalText,
    status: optionalText,
  }),
);

export const version = z.object({ version: z.string() });

export const permissions = z.record(z.string(), z.record(z.string(), z.union([z.number(), z.boolean()])));

import type { PluginContext } from '@rxf/sdk';
import * as z from 'zod/mini';
import { originOfConfig, type UnifiConfig } from './config.ts';

/** Failures of the UniFi API itself, as stable codes (docs/integrations/unifi-network.md). */
export class UnifiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'UnifiError';
    this.code = code;
  }
}

type Ctx = PluginContext<UnifiConfig>;

export const BASE = '/proxy/network/integration/v1';
const PAGE = 200;
const MAX_ITEMS = 2_000;

/** One call to the local Integration API with `X-API-KEY`; answers never reach a message or the log. */
export async function unifiCall(
  ctx: Ctx,
  method: 'GET' | 'POST',
  path: string,
  options: { query?: Record<string, string>; body?: unknown } = {},
): Promise<unknown> {
  const query = options.query ? `?${new URLSearchParams(options.query)}` : '';
  const res = await ctx.http.request(method, `${originOfConfig(ctx.config)}${BASE}${path}${query}`, {
    headers: {
      'x-api-key': ctx.secrets.apiKey ?? '',
      accept: 'application/json',
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    signal: ctx.signal,
  });
  if (res.status === 401) throw new UnifiError('AUTH_INVALID', 'the API key was rejected');
  if (res.status === 403) throw new UnifiError('AUTH_FORBIDDEN', `the key may not use ${path}`);
  if (res.status === 404) throw new UnifiError('NOT_FOUND', 'not found');
  if (res.status < 200 || res.status > 299) throw new UnifiError('HTTP_STATUS', `HTTP ${res.status}`);
  if (res.body.trim() === '') return null;
  try {
    return JSON.parse(res.body) as unknown;
  } catch {
    throw new UnifiError('INVALID_RESPONSE', `${path} did not return JSON`);
  }
}

const page = z.object({ data: z.array(z.unknown()), totalCount: z.optional(z.number()) });

/** All items of a paged list (`offset`/`limit`), at most 2,000. */
export async function unifiList(ctx: Ctx, path: string): Promise<{ items: unknown[]; total: number }> {
  const items: unknown[] = [];
  let total = 0;
  for (let offset = 0; offset < MAX_ITEMS; offset += PAGE) {
    const parsed = page.safeParse(
      await unifiCall(ctx, 'GET', path, { query: { offset: String(offset), limit: String(PAGE) } }),
    );
    if (!parsed.success) throw new UnifiError('INVALID_RESPONSE', `${path} returned an unexpected shape`);
    items.push(...parsed.data.data);
    total = parsed.data.totalCount ?? items.length;
    if (parsed.data.data.length < PAGE || items.length >= total) break;
  }
  return { items, total };
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const site = z.object({
  id: z.string(),
  name: z.optional(z.string()),
  internalReference: z.optional(z.string()),
});

export const device = z.object({
  id: z.string(),
  name: z.optional(z.string()),
  model: z.optional(z.string()),
  macAddress: z.optional(z.string()),
  ipAddress: z.optional(z.string()),
  state: z.optional(z.string()),
  firmwareVersion: z.optional(z.string()),
  firmwareUpdatable: z.optional(z.boolean()),
  features: z.optional(z.array(z.string())),
});

export const statistics = z.object({
  uptimeSec: z.optional(z.number()),
  cpuUtilizationPct: z.optional(z.number()),
  memoryUtilizationPct: z.optional(z.number()),
});

export const client = z.object({ type: z.optional(z.string()), uplinkDeviceId: z.optional(z.string()) });

export const info = z.object({ applicationVersion: z.string() });

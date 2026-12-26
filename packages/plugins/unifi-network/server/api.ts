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
  options: { query?: Record<string, string>; body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<unknown> {
  const query = options.query ? `?${new URLSearchParams(options.query)}` : '';
  const res = await ctx.http.request(method, `${originOfConfig(ctx.config)}${BASE}${path}${query}`, {
    headers: {
      'x-api-key': ctx.secrets.apiKey ?? '',
      accept: 'application/json',
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    signal: options.signal ?? ctx.signal,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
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

/** Text of a device for people: no control or invisible characters, and short; null when nothing is left. */
export const clean = (value: string | null | undefined, max: number) =>
  value?.replace(/\p{C}/gu, '').trim().slice(0, max) || null;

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

/** A century; more is nonsense, and no date could be computed from it. */
const MAX_UPTIME_S = 100 * 365 * 86_400;

export const statistics = z.object({
  uptimeSec: z.optional(z.number().check(z.gte(0), z.lte(MAX_UPTIME_S))),
  cpuUtilizationPct: z.optional(z.number()),
  memoryUtilizationPct: z.optional(z.number()),
});

export const client = z.object({ type: z.optional(z.string()), uplinkDeviceId: z.optional(z.string()) });

const optional = <T extends z.core.SomeType>(schema: T) => z.optional(z.nullable(schema));

/** The part of a device's details the page shows; ports and radios are checked one by one. */
export const details = z.object({
  uplink: optional(z.object({ deviceId: z.optional(z.string()) })),
  interfaces: optional(z.object({ ports: optional(z.array(z.unknown())), radios: optional(z.array(z.unknown())) })),
});

const whole = z.int().check(z.gte(0), z.lte(10_000_000));

export const port = z.object({
  idx: whole,
  state: z.optional(z.string()),
  connector: z.optional(z.string()),
  speedMbps: optional(whole),
  maxSpeedMbps: optional(whole),
  poe: optional(z.object({ enabled: z.optional(z.boolean()), state: z.optional(z.string()) })),
});

export const radio = z.object({
  // A string before Network 10, a number since.
  frequencyGHz: z.union([z.number(), z.string()]),
  wlanStandard: z.optional(z.string()),
  channel: optional(whole),
  channelWidthMHz: optional(whole),
});

/** A connected client. The MAC is left out on purpose: nothing here needs it. */
export const clientEntry = z.object({
  type: z.optional(z.string()),
  name: optional(z.string()),
  ipAddress: optional(z.string()),
  connectedAt: optional(z.string()),
  uplinkDeviceId: optional(z.string()),
  access: optional(z.object({ type: z.optional(z.string()) })),
});

export const info = z.object({ applicationVersion: z.string() });

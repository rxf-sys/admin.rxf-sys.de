import type { PluginContext } from '@rxf/sdk';
import * as z from 'zod/mini';
import { API, type CfConfig } from './config.ts';

/** Failures of the Cloudflare API itself, as stable codes (docs/integrations/cloudflare.md). */
export class CfError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CfError';
    this.code = code;
  }
}

type Ctx = PluginContext<CfConfig>;

const envelope = z.object({
  success: z.boolean(),
  errors: z.optional(z.array(z.object({ code: z.optional(z.number()) }))),
  result: z.optional(z.unknown()),
  result_info: z.optional(z.object({ page: z.optional(z.number()), total_pages: z.optional(z.number()) })),
});

const MAX_PAGES = 20;

/**
 * One call to `api.cloudflare.com/client/v4` with a bearer token. HTTP and envelope errors become stable
 * codes; error texts from Cloudflare never reach a message or the log.
 */
export async function cfCall(
  ctx: Ctx,
  method: 'GET' | 'POST',
  path: string,
  options: { token?: string; body?: unknown; query?: Record<string, string> } = {},
): Promise<{ result: unknown; totalPages: number }> {
  const token = options.token ?? ctx.secrets.apiToken ?? '';
  const query = options.query ? `?${new URLSearchParams(options.query)}` : '';
  const res = await ctx.http.request(method, `${API}/client/v4${path}${query}`, {
    headers: {
      authorization: `Bearer ${token}`,
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    signal: ctx.signal,
  });
  if (res.status === 429) throw new CfError('CF_RATE_LIMITED', 'Cloudflare API limit reached');
  if (res.status >= 500) throw new CfError('CF_UPSTREAM', `Cloudflare answered ${res.status}`);
  let parsed: z.infer<typeof envelope> | null = null;
  try {
    const body = envelope.safeParse(JSON.parse(res.body));
    if (body.success) parsed = body.data;
  } catch {
    // handled below
  }
  const codes = parsed?.errors?.map((e) => e.code) ?? [];
  if (codes.includes(9109)) throw new CfError('CF_IP_RESTRICTED', 'the token is limited to other IP addresses');
  if (res.status === 401 || res.status === 400 || codes.includes(10000)) {
    throw new CfError('CF_AUTH_INVALID', 'the token was rejected');
  }
  if (res.status === 403) throw new CfError('CF_FORBIDDEN', `the token may not use ${path.split('/')[1] ?? ''}`);
  if (res.status === 404) throw new CfError('CF_NOT_FOUND', 'not found');
  if (!parsed?.success || res.status < 200 || res.status > 299) {
    throw new CfError('CF_INVALID_RESPONSE', `unexpected answer (${res.status})`);
  }
  return { result: parsed.result, totalPages: parsed.result_info?.total_pages ?? 1 };
}

/** All pages of a list endpoint, at most 20 (the old code's emergency brake was 50). */
export async function cfList(ctx: Ctx, path: string, query: Record<string, string> = {}): Promise<unknown[]> {
  const items: unknown[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { result, totalPages } = await cfCall(ctx, 'GET', path, {
      query: { ...query, page: String(page), per_page: '50' },
    });
    if (!Array.isArray(result)) throw new CfError('CF_INVALID_RESPONSE', `${path} is no list`);
    items.push(...result);
    if (page >= totalPages) break;
  }
  return items;
}

/** Cloudflare ids: 32 hex characters (accounts, zones) or a UUID (tunnels, connectors). */
export const HEX_ID = /^[0-9a-f]{32}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const zone = z.object({ id: z.string(), name: z.string(), status: z.optional(z.string()) });

export const tunnel = z.object({
  id: z.string(),
  name: z.string(),
  status: z.optional(z.string()),
  conns_active_at: z.optional(z.nullable(z.string())),
});

export const connector = z.object({
  id: z.optional(z.string()),
  version: z.optional(z.string()),
  conns: z.optional(z.array(z.object({ colo_name: z.optional(z.string()) }))),
});

export const certificatePack = z.object({
  id: z.optional(z.string()),
  status: z.optional(z.string()),
  type: z.optional(z.string()),
  validation_errors: z.optional(z.array(z.unknown())),
  certificates: z.optional(
    z.array(
      z.object({
        status: z.optional(z.string()),
        expires_on: z.optional(z.string()),
        issuer: z.optional(z.string()),
      }),
    ),
  ),
});

export const verify = z.object({ status: z.string(), expires_on: z.optional(z.nullable(z.string())) });

const gqlAnswer = z.object({
  data: z.optional(z.nullable(z.unknown())),
  errors: z.optional(z.nullable(z.array(z.unknown()))),
});

/**
 * POST to the GraphQL Analytics API. It answers HTTP 200 with `errors[]` for missing rights or plan limits
 * (docs/integrations/cloudflare.md); that becomes `CF_ANALYTICS`, without the error text.
 */
export async function cfGraphql(ctx: Ctx, query: string, variables: Record<string, unknown>): Promise<unknown> {
  const res = await ctx.http.request('POST', `${API}/client/v4/graphql`, {
    headers: { authorization: `Bearer ${ctx.secrets.apiToken ?? ''}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: ctx.signal,
  });
  if (res.status === 429) throw new CfError('CF_RATE_LIMITED', 'GraphQL budget used up');
  if (res.status === 401 || res.status === 403) throw new CfError('CF_ANALYTICS', 'no access to analytics');
  if (res.status < 200 || res.status > 299) throw new CfError('CF_UPSTREAM', `GraphQL answered ${res.status}`);
  let parsed: z.infer<typeof gqlAnswer>;
  try {
    const body = gqlAnswer.safeParse(JSON.parse(res.body));
    if (!body.success) throw new Error('shape');
    parsed = body.data;
  } catch {
    throw new CfError('CF_INVALID_RESPONSE', 'GraphQL returned an unexpected shape');
  }
  if (parsed.errors && parsed.errors.length > 0) throw new CfError('CF_ANALYTICS', 'analytics query refused');
  return parsed.data;
}

export const traffic = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        zoneTag: z.string(),
        httpRequestsAdaptiveGroups: z.array(
          z.object({
            count: z.number(),
            sum: z.optional(z.object({ edgeResponseBytes: z.optional(z.number()) })),
            dimensions: z.optional(z.object({ cacheStatus: z.optional(z.string()) })),
          }),
        ),
      }),
    ),
  }),
});

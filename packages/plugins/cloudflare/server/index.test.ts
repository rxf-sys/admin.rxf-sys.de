import { createTokenCache, type HttpClient, type NetClient, type PluginContext } from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import plugin from './index.ts';

type Config = Parameters<typeof plugin.test>[0]['config'];

const NOW = Date.UTC(2026, 11, 17, 8);
const DAY = 86_400_000;
const ACCOUNT = 'a'.repeat(32);
const ZONE = 'b'.repeat(32);
const TUNNEL = '11111111-2222-3333-4444-555555555555';
const base: Config = { accountId: ACCOUNT, apiToken: 'read-token-0123456789' };

type Reply = { status: number; body: unknown };
const env = (result: unknown, totalPages = 1): Reply => ({
  status: 200,
  body: { success: true, errors: [], result, result_info: { page: 1, total_pages: totalPages } },
});
const fail = (status: number, code?: number): Reply => ({
  status,
  body: { success: false, errors: code ? [{ code }] : [], result: null },
});

function ctx(
  replies: Record<string, Reply | ((body: string | undefined, auth: string) => Reply)>,
  secrets: Record<string, string> = {},
) {
  const calls: { key: string; auth: string; body: string | undefined }[] = [];
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  const http: HttpClient = {
    async request(method, url, init) {
      const u = new URL(url);
      const key = `${method} ${u.pathname.replace('/client/v4', '')}`;
      const auth = init?.headers?.authorization ?? '';
      calls.push({ key: `${key}${u.search}`, auth, body: init?.body });
      const reply = replies[key];
      if (!reply) throw new Error(`no reply for ${key}`);
      const r = typeof reply === 'function' ? reply(init?.body, auth) : reply;
      return { status: r.status, body: JSON.stringify(r.body), headers: {}, durationMs: 5 };
    },
    inspectTls: unexpected,
    close: async () => {},
  };
  const net: NetClient = { tcp: unexpected, connect: unexpected, tls: unexpected, dns: unexpected, ping: unexpected };
  const context: PluginContext<Config> = {
    config: base,
    secrets: { apiToken: 'read-token-0123456789', ...secrets },
    http,
    net,
    log: { info() {}, warn() {}, error() {} },
    now: () => NOW,
    tokens: createTokenCache(() => NOW),
    signal: new AbortController().signal,
  };
  return { context, calls };
}

const collector = (id: string) => {
  const list = Array.isArray(plugin.collectors) ? plugin.collectors : [];
  const found = list.find((c) => c.id === id);
  if (!found) throw new Error(id);
  return found;
};

const gqlTraffic = {
  status: 200,
  body: {
    data: {
      viewer: {
        zones: [
          {
            zoneTag: ZONE,
            httpRequestsAdaptiveGroups: [
              { count: 600, sum: { edgeResponseBytes: 1000 }, dimensions: { cacheStatus: 'hit' } },
              { count: 400, sum: { edgeResponseBytes: 3000 }, dimensions: { cacheStatus: 'miss' } },
            ],
          },
        ],
      },
    },
    errors: null,
  },
};

describe('cloudflare targets', () => {
  it('only ever talks to api.cloudflare.com with the system trust store', () => {
    expect(plugin.targets(base)).toEqual([{ origin: 'https://api.cloudflare.com', tls: { mode: 'system' } }]);
    expect(plugin.config.schema.safeParse({ ...base, accountId: 'nope' }).success).toBe(false);
  });
});

describe('cloudflare test()', () => {
  it('verifies the token and checks each right; partial success is reported', async () => {
    const { context, calls } = ctx(
      {
        'GET /user/tokens/verify': (_b, auth) =>
          auth === 'Bearer purge-token'
            ? env({ status: 'active' })
            : env({ status: 'active', expires_on: '2027-06-01T00:00:00Z' }),
        'GET /zones': env([]),
        [`GET /accounts/${ACCOUNT}/cfd_tunnel`]: fail(403),
        'POST /graphql': { status: 200, body: { data: null, errors: [{ message: 'not authorized' }] } },
      },
      { actionToken: 'purge-token' },
    );
    const result = await plugin.test(context);
    expect(result.capabilities).toEqual([
      { id: 'token', status: 'ok', message: 'valid until 2027-06-01T00:00:00Z' },
      { id: 'zones', status: 'ok' },
      { id: 'tunnels', status: 'missing', code: 'CF_SCOPE_TUNNEL', message: 'tunnels' },
      { id: 'analytics', status: 'missing', code: 'CF_SCOPE_ANALYTICS', message: 'analytics' },
      { id: 'purge-token', status: 'ok' },
    ]);
    expect(result.ok).toBe(true);
    expect(calls[0]?.auth).toBe('Bearer read-token-0123456789');
  });

  it('falls back to the account verify endpoint and reports bad tokens', async () => {
    const account = await plugin.test(
      ctx({
        'GET /user/tokens/verify': fail(401, 10000),
        [`GET /accounts/${ACCOUNT}/tokens/verify`]: env({ status: 'disabled' }),
      }).context,
    );
    expect(account).toEqual({
      ok: false,
      capabilities: [{ id: 'token', status: 'failed', code: 'CF_TOKEN_INACTIVE', message: 'disabled or expired' }],
    });
    const accountAction = await plugin.test(
      ctx(
        {
          'GET /user/tokens/verify': (_b, auth) =>
            auth === 'Bearer purge-token' ? fail(401, 10000) : env({ status: 'active' }),
          [`GET /accounts/${ACCOUNT}/tokens/verify`]: env({ status: 'active' }),
          'GET /zones': env([]),
          [`GET /accounts/${ACCOUNT}/cfd_tunnel`]: env([]),
          'POST /graphql': { status: 200, body: { data: {}, errors: null } },
        },
        { actionToken: 'purge-token' },
      ).context,
    );
    expect(accountAction.capabilities.at(-1)).toEqual({ id: 'purge-token', status: 'ok' });
    const blocked = await plugin.test(ctx({ 'GET /user/tokens/verify': fail(403, 9109) }).context);
    expect(blocked.capabilities[0]).toMatchObject({ code: 'CF_IP_RESTRICTED' });
  });
});

describe('cloudflare collectors', () => {
  it('reads tunnels with their connectors and maps the states', async () => {
    const second = '99999999-2222-3333-4444-555555555555';
    const { context } = ctx({
      [`GET /accounts/${ACCOUNT}/cfd_tunnel`]: env([
        { id: TUNNEL, name: 'rxf-sys', status: 'healthy', conns_active_at: '2026-12-01T00:00:00Z' },
        { id: second, name: 'lab', status: 'inactive' },
        { id: 'not-a-uuid', name: 'odd', status: 'down' },
      ]),
      [`GET /accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}/connections`]: env([
        { id: 'c1', version: '2026.11.0', conns: [{ colo_name: 'fra06' }, { colo_name: 'ams01' }] },
        { id: 'c2', version: '2026.11.0', conns: [{ colo_name: 'fra06' }] },
      ]),
      [`GET /accounts/${ACCOUNT}/cfd_tunnel/${second}/connections`]: env([]),
    });
    const result = await collector('tunnels').run(context);
    expect(result.entities.map((e) => [e.externalId, e.status, e.statusReason])).toEqual([
      [`tunnel/${TUNNEL}`, 'ok', undefined],
      [`tunnel/${second}`, 'unknown', 'TUNNEL_INACTIVE'],
    ]);
    expect(result.entities[0]?.attrs).toMatchObject({
      kind: 'tunnel',
      connectors: 2,
      connections: 3,
      colos: ['ams01', 'fra06'],
      versions: ['2026.11.0'],
    });
  });

  it('reads zones with traffic and certificates, and keeps going without analytics', async () => {
    const packs = env([
      {
        status: 'active',
        certificates: [
          { status: 'active', expires_on: new Date(NOW + 10 * DAY + 1000).toISOString() },
          { status: 'inactive', expires_on: new Date(NOW + DAY).toISOString() },
        ],
      },
    ]);
    const replies = {
      'GET /zones': env([{ id: ZONE, name: 'rxf-sys.de', status: 'active' }]),
      'POST /graphql': gqlTraffic,
      [`GET /zones/${ZONE}/ssl/certificate_packs`]: packs,
    };
    const { context, calls } = ctx(replies);
    const result = await collector('zones').run(context);
    expect(result.entities.map((e) => [e.kind, e.externalId, e.status, e.statusReason])).toEqual([
      ['Service', `zone/${ZONE}`, 'ok', undefined],
      ['Certificate', `cert/${ZONE}`, 'warn', 'CERT_EXPIRING'],
    ]);
    expect(result.entities[0]?.attrs).toMatchObject({ requests: 1000, cacheHitPct: 60, bytes: 4000 });
    expect(result.entities[1]?.attrs).toMatchObject({ daysLeft: 10 });
    const query = JSON.parse(calls.find((c) => c.key.startsWith('POST'))?.body ?? '{}');
    expect(query.variables).toMatchObject({
      zones: [ZONE],
      since: '2026-12-17T07:00:00.000Z',
      until: '2026-12-17T08:00:00.000Z',
    });

    const noAnalytics = await collector('zones').run(
      ctx({ ...replies, 'POST /graphql': { status: 403, body: {} } }).context,
    );
    expect(noAnalytics.entities[0]?.attrs).toMatchObject({ requests: null, trafficError: 'CF_ANALYTICS' });
  });

  it('flags troubled certificate packs and zones without packs, and fails on rate limits', async () => {
    const { context } = ctx({
      'GET /zones': env([
        { id: ZONE, name: 'rxf-sys.de', status: 'active' },
        { id: 'c'.repeat(32), name: 'other.de', status: 'pending' },
      ]),
      'POST /graphql': gqlTraffic,
      [`GET /zones/${ZONE}/ssl/certificate_packs`]: env([{ status: 'pending_validation', validation_errors: [{}] }]),
      [`GET /zones/${'c'.repeat(32)}/ssl/certificate_packs`]: env([]),
    });
    const result = await collector('zones').run(context);
    expect(result.entities.map((e) => [e.externalId, e.status, e.statusReason])).toEqual([
      [`zone/${ZONE}`, 'ok', undefined],
      [`cert/${ZONE}`, 'warn', 'CERT_PACK_ISSUE'],
      [`zone/${'c'.repeat(32)}`, 'warn', 'ZONE_NOT_ACTIVE'],
      [`cert/${'c'.repeat(32)}`, 'unknown', 'CERT_NONE'],
    ]);
    await expect(
      collector('zones').run(ctx({ 'GET /zones': { status: 429, body: {} } }).context),
    ).rejects.toMatchObject({
      code: 'CF_RATE_LIMITED',
    });
    await expect(
      collector('zones').run(ctx({ 'GET /zones': { status: 502, body: {} } }).context),
    ).rejects.toMatchObject({
      code: 'CF_UPSTREAM',
    });
    await expect(collector('zones').run(ctx({ 'GET /zones': env({ not: 'a list' }) }).context)).rejects.toMatchObject({
      code: 'CF_INVALID_RESPONSE',
    });
  });
});

describe('purge action', () => {
  const action = plugin.actions?.find((a) => a.id === 'zone.purge-everything');
  const zone = { kind: 'Service' as const, externalId: `zone/${ZONE}`, name: 'rxf-sys.de', attrs: { kind: 'zone' } };
  const withActions = (c: PluginContext<Config>) => ({ ...c, progress() {}, refresh() {} });

  it('purges with the separate action token only', async () => {
    expect(action).toMatchObject({ risk: 'medium', role: 'operator', target: 'Service' });
    const { context, calls } = ctx(
      { [`POST /zones/${ZONE}/purge_cache`]: env({ id: ZONE }) },
      { actionToken: 'purge-token' },
    );
    expect(await action?.run(withActions(context), zone, {})).toEqual({ message: 'purge accepted' });
    expect(calls).toEqual([
      { key: `POST /zones/${ZONE}/purge_cache`, auth: 'Bearer purge-token', body: '{"purge_everything":true}' },
    ]);
  });

  it('refuses without an action token, for non-zones, and maps a missing right', async () => {
    const plain = ctx({});
    await expect(action?.run(withActions(plain.context), zone, {})).rejects.toMatchObject({ code: 'CF_ACTION_TOKEN' });
    await expect(
      action?.run(withActions(plain.context), { ...zone, attrs: { kind: 'tunnel' } }, {}),
    ).rejects.toMatchObject({ code: 'TARGET_UNKNOWN' });
    const denied = ctx({ [`POST /zones/${ZONE}/purge_cache`]: fail(403) }, { actionToken: 'purge-token' });
    await expect(action?.run(withActions(denied.context), zone, {})).rejects.toMatchObject({ code: 'CF_SCOPE_PURGE' });
  });
});

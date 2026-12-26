import { createTokenCache, type HttpClient, type NetClient, type PluginContext, PluginHttpError } from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import type { TailscaleConfig } from './config.ts';
import plugin from './index.ts';

const NOW = Date.UTC(2026, 11, 24, 12);
const DAY = 86_400_000;
const SECRET = 'tskey-client-secret-0123456789';
const TOKEN = 'POST /api/v2/oauth/token';
const DEVICES = 'GET /api/v2/tailnet/-/devices';

type Reply = { status: number; body: unknown };
type Answer = Reply | Error | ((call: { auth: string; n: number }) => Reply);

const signedIn: Answer = ({ n }) => ({ status: 200, body: { access_token: `access-${n}`, expires_in: 3600 } });
const inDays = (days: number) => new Date(NOW + days * DAY).toISOString();

const device = (name: string, more: Record<string, unknown> = {}) => ({
  nodeId: `n-${name}`,
  name: `${name}.tail1234.ts.net`,
  hostname: name,
  os: 'linux',
  user: 'someone@example.com',
  addresses: ['100.64.0.1'],
  clientVersion: '1.92.3-t0123456-gabcdef',
  updateAvailable: false,
  authorized: true,
  isExternal: false,
  connectedToControl: true,
  expires: inDays(100),
  keyExpiryDisabled: false,
  tailnetLockError: '',
  ...more,
});

function ctx(answers: Record<string, Answer>, config: Partial<TailscaleConfig> = {}) {
  const calls: { key: string; auth: string; body: string | undefined }[] = [];
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  let time = NOW;
  const http: HttpClient = {
    async request(method, url, init) {
      const { origin, pathname } = new URL(url);
      expect(origin).toBe('https://api.tailscale.com');
      const key = `${method} ${pathname}`;
      const auth = init?.headers?.authorization ?? '';
      calls.push({ key, auth, body: init?.body });
      const answer = answers[key];
      if (!answer) throw new Error(`no answer for ${key}`);
      if (answer instanceof Error) throw answer;
      const n = calls.filter((call) => call.key === key).length;
      const { status, body } = typeof answer === 'function' ? answer({ auth, n }) : answer;
      return { status, body: typeof body === 'string' ? body : JSON.stringify(body), headers: {}, durationMs: 1 };
    },
    inspectTls: unexpected,
    close: async () => {},
  };
  const net: NetClient = { tcp: unexpected, connect: unexpected, tls: unexpected, dns: unexpected, ping: unexpected };
  const context: PluginContext<TailscaleConfig> = {
    config: { clientId: 'kClientCNTRL', clientSecret: '', ...config },
    secrets: { clientSecret: SECRET },
    http,
    net,
    tokens: createTokenCache(() => time),
    log: { info() {}, warn() {}, error() {} },
    now: () => NOW,
    signal: new AbortController().signal,
  };
  return {
    context,
    calls,
    later: (ms: number) => {
      time += ms;
    },
  };
}

const list = (...devices: unknown[]): Reply => ({ status: 200, body: { devices } });

function collect(context: PluginContext<TailscaleConfig>) {
  const [collector] = Array.isArray(plugin.collectors) ? plugin.collectors : [];
  if (!collector) throw new Error('no collector');
  return collector.run(context);
}

async function judged(more: Record<string, unknown>, watched: string[] = []) {
  const { context } = ctx({ [TOKEN]: signedIn, [DEVICES]: list(device('nas', more)) }, { watched });
  const [entity] = (await collect(context)).entities;
  return [entity?.status, entity?.statusReason];
}

describe('signing in', () => {
  it('asks for the reading scope only and sends the secret in the body', async () => {
    const { context, calls } = ctx({ [TOKEN]: signedIn, [DEVICES]: list() });
    await collect(context);
    expect(Object.fromEntries(new URLSearchParams(calls[0]?.body))).toEqual({
      grant_type: 'client_credentials',
      client_id: 'kClientCNTRL',
      client_secret: SECRET,
      scope: 'devices:core:read',
    });
    expect(calls[1]).toEqual({ key: DEVICES, auth: 'Bearer access-1', body: undefined });
  });

  it('keeps the token between runs and renews it before it expires', async () => {
    const { context, calls, later } = ctx({ [TOKEN]: signedIn, [DEVICES]: list() });
    await collect(context);
    await collect(context);
    expect(calls.map((call) => call.key)).toEqual([TOKEN, DEVICES, DEVICES]);
    later(56 * 60_000);
    await collect(context);
    expect(calls.at(-1)?.auth).toBe('Bearer access-2');
  });

  it('replaces a revoked token once, then gives up', async () => {
    const revoked = ctx({
      [TOKEN]: signedIn,
      [DEVICES]: ({ auth }) => (auth === 'Bearer access-1' ? { status: 401, body: {} } : list(device('nas'))),
    });
    expect((await collect(revoked.context)).entities).toHaveLength(1);
    const refused = ctx({ [TOKEN]: signedIn, [DEVICES]: { status: 401, body: {} } });
    await expect(collect(refused.context)).rejects.toMatchObject({ code: 'TS_TOKEN_REJECTED' });
    expect(refused.calls).toHaveLength(4);
  });
});

describe('failures', () => {
  const cases: [string, Answer, Answer, string][] = [
    ['wrong client', { status: 401, body: { message: SECRET } }, list(), 'TS_CLIENT_INVALID'],
    ['scope refused at sign-in', { status: 400, body: { error: 'invalid_scope' } }, list(), 'TS_SCOPE'],
    [
      'too many rights',
      { status: 200, body: { access_token: 'x', scope: 'devices:core' } },
      list(),
      'TS_TOO_PERMISSIVE',
    ],
    ['no token in the answer', { status: 200, body: '<html>' }, list(), 'TS_INVALID_RESPONSE'],
    ['scope missing', signedIn, { status: 403, body: { message: SECRET } }, 'TS_SCOPE'],
    ['limit', signedIn, { status: 429, body: '' }, 'TS_RATE_LIMITED'],
    ['outage', signedIn, { status: 502, body: '' }, 'TS_UPSTREAM'],
    ['other shape', signedIn, { status: 200, body: { devices: [{ id: 1 }] } }, 'TS_INVALID_RESPONSE'],
  ];
  const status: Record<string, string> = { TS_SCOPE: 'missing', TS_TOO_PERMISSIVE: 'excessive' };
  for (const [name, token, devices, code] of cases) {
    it(`${name}: ${code}, in runs and in the test, without texts of the API`, async () => {
      const { context } = ctx({ [TOKEN]: token, [DEVICES]: devices });
      await expect(collect(context)).rejects.toMatchObject({ code });
      const result = await plugin.test(ctx({ [TOKEN]: token, [DEVICES]: devices }).context);
      expect(result.ok).toBe(false);
      expect(result.capabilities.at(-1)).toMatchObject({ code, status: status[code] ?? 'failed' });
      expect(JSON.stringify(result)).not.toContain(SECRET);
    });
  }

  it('signs in again after a refusal, because corrected rights need a new token', async () => {
    const { context, calls } = ctx({
      [TOKEN]: signedIn,
      [DEVICES]: ({ auth }) => (auth === 'Bearer access-1' ? { status: 403, body: {} } : list()),
    });
    await expect(collect(context)).rejects.toMatchObject({ code: 'TS_SCOPE' });
    await collect(context);
    expect(calls.at(-1)?.auth).toBe('Bearer access-2');
  });

  it('reports network errors in the test and passes on programming errors', async () => {
    const offline = new PluginHttpError('DNS_NOT_FOUND', 'does not resolve');
    expect((await plugin.test(ctx({ [TOKEN]: offline }).context)).capabilities).toEqual([
      { id: 'client', status: 'failed', code: 'DNS_NOT_FOUND', message: 'does not resolve' },
    ]);
    await expect(plugin.test(ctx({}).context)).rejects.toThrow('no answer');
  });
});

describe('test()', () => {
  it('names important devices that do not exist, without failing', async () => {
    const { context } = ctx(
      {
        [TOKEN]: signedIn,
        [DEVICES]: list(device('nas', { tags: ['tag:server'] }), device('pal', { isExternal: true })),
      },
      { watched: ['NAS', 'tag:server', 'nas.tail1234.ts.net', 'tag:sever', 'pal'] },
    );
    expect(await plugin.test(context)).toEqual({
      ok: true,
      capabilities: [
        { id: 'client', status: 'ok' },
        { id: 'devices', status: 'ok', message: '2' },
        { id: 'watched', status: 'missing', code: 'TS_WATCHED_UNKNOWN', message: 'tag:sever, pal' },
      ],
    });
  });
});

describe('devices', () => {
  it('stores what the widget needs, and neither owner nor addresses', async () => {
    const { context } = ctx({
      [TOKEN]: signedIn,
      [DEVICES]: list(device('nas', { connectedToControl: false, lastSeen: inDays(-1), updateAvailable: true })),
    });
    expect(await collect(context)).toEqual({
      entities: [
        {
          kind: 'Client',
          externalId: 'n-nas',
          name: 'nas',
          identifiers: ['host:nas'],
          status: 'ok',
          attrs: {
            os: 'linux',
            online: false,
            lastSeenAt: NOW - DAY,
            version: '1.92.3',
            updateAvailable: true,
            keyDaysLeft: 100,
            external: false,
            watched: false,
          },
        },
      ],
      metrics: [],
    });
  });

  it('does not let a device shared from another tailnet pass for one of the own machines', async () => {
    const { context } = ctx({ [TOKEN]: signedIn, [DEVICES]: list(device('nas', { isExternal: true })) });
    expect((await collect(context)).entities[0]?.identifiers).toEqual([]);
  });

  const offline = { connectedToControl: false, lastSeen: inDays(-1) };
  const cases: [string, Record<string, unknown>, string[], unknown[]][] = [
    ['online', {}, [], ['ok', undefined]],
    ['offline, not important', offline, [], ['ok', undefined]],
    ['offline, important by name', offline, ['nas'], ['crit', 'DEVICE_OFFLINE']],
    ['offline, important by tag', { ...offline, tags: ['tag:server'] }, ['tag:server'], ['crit', 'DEVICE_OFFLINE']],
    ['key ends soon', { expires: inDays(13) }, [], ['warn', 'KEY_ENDING']],
    ['key ends later', { expires: inDays(14) }, [], ['ok', undefined]],
    ['key ended, still connected', { expires: inDays(-1) }, [], ['warn', 'KEY_ENDED']],
    ['key ended, abandoned', { ...offline, expires: inDays(-1) }, [], ['ok', undefined]],
    ['key ended, important', { expires: inDays(-1) }, ['nas'], ['crit', 'KEY_ENDED']],
    ['expiry switched off', { expires: inDays(-1), keyExpiryDisabled: true }, ['nas'], ['ok', undefined]],
    ['no expiry', { expires: '0001-01-01T00:00:00Z' }, [], ['ok', undefined]],
    ['waiting for approval', { authorized: false }, [], ['warn', 'NOT_AUTHORIZED']],
    ['tailnet lock', { tailnetLockError: 'x' }, [], ['warn', 'TAILNET_LOCK']],
    ['tailnet lock, important', { tailnetLockError: 'x' }, ['nas'], ['crit', 'TAILNET_LOCK']],
    ['offline and not approved, important', { ...offline, authorized: false }, ['nas'], ['crit', 'DEVICE_OFFLINE']],
    ['state missing, important', { connectedToControl: undefined }, ['nas'], ['warn', 'STATE_UNKNOWN']],
    ['odd details', { expires: null, tags: 7, os: {}, lastSeen: 1 }, ['nas'], ['ok', undefined]],
    ['shared from outside', { ...offline, isExternal: true, expires: inDays(1) }, ['nas'], ['ok', undefined]],
    ['state missing', { connectedToControl: undefined }, [], ['unknown', 'STATE_UNKNOWN']],
  ];
  it('reports important devices that are gone, once each', async () => {
    const { context } = ctx(
      { [TOKEN]: signedIn, [DEVICES]: list(device('nas-1', { ...offline, isExternal: true })) },
      { watched: ['nas', 'NAS', 'tag:server'] },
    );
    const { entities } = await collect(context);
    expect(entities.map((e) => [e.externalId, e.status, e.statusReason, e.attrs?.lastSeenAt])).toEqual([
      ['n-nas-1', 'ok', undefined, null],
      ['watched/nas', 'crit', 'WATCHED_MISSING', undefined],
      ['watched/tag:server', 'crit', 'WATCHED_MISSING', undefined],
    ]);
  });

  for (const [name, more, watched, expected] of cases) {
    it(name, async () => expect(await judged(more, watched)).toEqual(expected));
  }
});

describe('config', () => {
  const parse = (value: unknown) => plugin.config.schema.safeParse(value).success;
  const base = { clientId: 'kClientCNTRL', clientSecret: SECRET };

  it('accepts names and tags as important devices and nothing else', () => {
    expect(parse({ ...base, watched: ['nas', 'tag:server', 'nas.tail1234.ts.net'] })).toBe(true);
    for (const bad of ['', 'two words', 'tag:', 'a/b']) expect(parse({ ...base, watched: [bad] }), bad).toBe(false);
    expect(parse({ ...base, clientId: 'a b c d e' })).toBe(false);
  });
});

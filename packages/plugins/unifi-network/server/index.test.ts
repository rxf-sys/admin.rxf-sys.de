import { createTokenCache, type HttpClient, type NetClient, type PluginContext, PluginHttpError } from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import plugin from './index.ts';

type Config = Parameters<typeof plugin.test>[0]['config'];

const NOW = 1_800_000_000_000;
const SITE = '88f7af54-98f8-306a-a1c7-c9349722b1f6';
const GW = '11111111-2222-4333-8444-555555555555';
const AP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SW = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const P = '/proxy/network/integration/v1';
const base: Config = { host: '192.168.2.1', apiKey: 'k'.repeat(32), tlsMode: 'tofu' };

type Answer = { status: number; body: string } | PluginHttpError;
type Seen = { method: string; url: string; key: string | undefined; body: string | undefined };

function ctx(answers: Record<string, Answer>, config: Partial<Config> = {}) {
  const seen: Seen[] = [];
  let refreshed = 0;
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  const http: HttpClient = {
    async request(method, url, init) {
      seen.push({ method, url, key: init?.headers?.['x-api-key'], body: init?.body });
      const path = new URL(url).pathname.replace(P, '');
      const answer = answers[`${method} ${path}`] ?? answers[path];
      if (!answer) throw new Error(`no answer for ${method} ${path}`);
      if (answer instanceof PluginHttpError) throw answer;
      return { ...answer, headers: {}, durationMs: 3 };
    },
    inspectTls: async (origin) => ({
      origin,
      leafSha256: 'a'.repeat(64),
      spkiSha256: 'b'.repeat(64),
      subject: 'CN=unifi.local',
      issuer: 'CN=unifi.local',
      subjectAltName: null,
      validTo: 'Jan 1 00:00:00 2036 GMT',
      trusted: false,
    }),
    close: async () => {},
  };
  const net: NetClient = { tcp: unexpected, connect: unexpected, tls: unexpected, dns: unexpected, ping: unexpected };
  const context: PluginContext<Config> = {
    config: { ...base, ...config },
    secrets: { apiKey: base.apiKey },
    http,
    net,
    log: { info() {}, warn() {}, error() {} },
    now: () => NOW,
    tokens: createTokenCache(() => NOW),
    signal: new AbortController().signal,
  };
  const action = {
    ...context,
    progress() {},
    refresh() {
      refreshed += 1;
    },
  };
  return { context, action, seen, refreshed: () => refreshed };
}

const json = (value: unknown, status = 200) => ({ status, body: JSON.stringify(value) });
const page = (data: unknown[], totalCount = data.length) =>
  json({ offset: 0, limit: 200, count: data.length, totalCount, data });

const devices = [
  {
    id: GW,
    name: 'Gateway',
    model: 'UCG Ultra',
    macAddress: '74:AC:B9:00:00:01',
    ipAddress: '192.168.2.1',
    state: 'ONLINE',
    firmwareVersion: '4.1.13',
    firmwareUpdatable: false,
    features: ['gateway', 'switching'],
  },
  {
    id: AP,
    name: 'AP Flur',
    model: 'U7 Pro',
    macAddress: '74:ac:b9:00:00:02',
    ipAddress: '192.168.2.3',
    state: 'ONLINE',
    firmwareVersion: '8.0.1',
    firmwareUpdatable: true,
    features: ['accessPoint'],
  },
  { id: SW, name: '', model: 'USW Lite 8', macAddress: '74:ac:b9:00:00:03', state: 'OFFLINE', features: ['switching'] },
  { id: 'not-a-uuid', name: 'Broken', macAddress: '74:ac:b9:00:00:04', state: 'ONLINE' },
  { id: '22222222-2222-4333-8444-555555555555', name: 'Odd', macAddress: 'zz', state: 'ONLINE' },
];

const full: Record<string, Answer> = {
  '/info': json({ applicationVersion: '10.0.160' }),
  '/sites': page([
    { id: 'bad', name: 'Default', internalReference: 'default' },
    { id: SITE, name: 'Default', internalReference: 'default' },
  ]),
  [`/sites/${SITE}/devices`]: page(devices),
  [`/sites/${SITE}/devices/${GW}/statistics/latest`]: json({
    uptimeSec: 3600,
    cpuUtilizationPct: 12.5,
    memoryUtilizationPct: 61,
  }),
  [`/sites/${SITE}/devices/${AP}/statistics/latest`]: json({ uptimeSec: 60, cpuUtilizationPct: 3 }),
  [`/sites/${SITE}/devices/${GW}`]: json({
    id: GW,
    uplink: null,
    interfaces: {
      ports: [
        {
          idx: 1,
          state: 'UP',
          connector: 'RJ45',
          maxSpeedMbps: 2500,
          speedMbps: 1000,
          poe: { standard: '802.3at', type: 2, enabled: true, state: 'UP' },
        },
        { idx: 2, state: 'DOWN', connector: 'RJ45', maxSpeedMbps: 1000, poe: { enabled: false, state: 'DOWN' } },
        { idx: 3, state: 'NEW', connector: 'SFPPLUS', maxSpeedMbps: 10000, poe: { enabled: true, state: 'LIMITED' } },
        { idx: 4, state: 'UP', poe: { enabled: true, state: 'DOWN' } },
        { idx: 5, state: 'UP', poe: { enabled: true, state: 'NEW' } },
        { state: 'UP' },
      ],
    },
  }),
  [`/sites/${SITE}/devices/${AP}`]: json({
    id: AP,
    uplink: { deviceId: GW },
    interfaces: {
      radios: [
        { wlanStandard: '802.11be', frequencyGHz: '2.4', channelWidthMHz: 20, channel: 6 },
        { wlanStandard: '802.11be', frequencyGHz: 6 },
        { frequencyGHz: 'fast' },
      ],
    },
  }),
  [`/sites/${SITE}/clients`]: page(
    [
      { type: 'WIRED', uplinkDeviceId: GW },
      { type: 'WIRELESS', uplinkDeviceId: AP },
      { type: 'WIRELESS', uplinkDeviceId: AP },
      { type: 'VPN' },
    ],
    4,
  ),
};

describe('unifi-network targets and config', () => {
  it('connects to the console on 443 with trust on first use by default', () => {
    expect(plugin.targets(base)).toEqual([{ origin: 'https://192.168.2.1:443', tls: { mode: 'tofu' } }]);
    expect(plugin.targets({ ...base, host: 'fd00::1', port: 8443, tlsMode: 'system' })).toEqual([
      { origin: 'https://[fd00::1]:8443', tls: { mode: 'system' } },
    ]);
  });

  it('validates host, key, port and TLS mode', () => {
    const parse = (c: Record<string, unknown>) => plugin.config.schema.safeParse({ ...base, ...c }).success;
    expect(parse({})).toBe(true);
    expect(parse({ host: '-x' })).toBe(false);
    expect(parse({ host: 'fe80::1%eth0' })).toBe(false);
    expect(parse({ apiKey: 'short' })).toBe(false);
    expect(parse({ port: 0 })).toBe(false);
    expect(parse({ tlsMode: 'off' })).toBe(false);
  });

  it('allows reads only for collecting and the device action endpoint only for restarts', () => {
    expect(plugin.requests.collect.every((r) => r.method === 'GET')).toBe(true);
    for (const action of plugin.actions ?? []) {
      expect(action.requests).toEqual([{ method: 'POST', path: `${P}/sites/*/devices/*/actions` }]);
    }
  });
});

describe('unifi-network test()', () => {
  it('reports the version and device count, and that the key is full admin', async () => {
    const { context, seen } = ctx(full);
    const result = await plugin.test(context);
    expect(result.ok).toBe(true);
    expect(result.capabilities).toEqual([
      { id: 'version', status: 'ok', message: 'Network 10.0.160' },
      { id: 'devices', status: 'ok', message: '5' },
      expect.objectContaining({ id: 'read-only', status: 'excessive', code: 'KEY_FULL_ADMIN' }),
    ]);
    expect(seen.every((s) => s.key === base.apiKey && s.method === 'GET')).toBe(true);
  });

  it('maps a rejected key and a missing site to codes', async () => {
    const rejected = await plugin.test(ctx({ '/info': json({}, 401) }).context);
    expect(rejected.ok).toBe(false);
    expect(rejected.capabilities[0]).toMatchObject({ status: 'failed', code: 'AUTH_INVALID' });
    const noSite = await plugin.test(ctx(full, { site: 'office' }).context);
    expect(noSite.capabilities.at(-1)).toMatchObject({ status: 'failed', code: 'SITE_NOT_FOUND' });
    const forbidden = await plugin.test(ctx({ '/info': json({}, 403) }).context);
    expect(forbidden.capabilities[0]).toMatchObject({ code: 'AUTH_FORBIDDEN' });
    const old = await plugin.test(ctx({ '/info': json({}, 404) }).context);
    expect(old.capabilities[0]).toMatchObject({ code: 'API_NOT_AVAILABLE' });
    const odd = await plugin.test(ctx({ '/info': json({}, 500) }).context);
    expect(odd.capabilities[0]).toMatchObject({ code: 'HTTP_STATUS' });
  });

  it('offers the certificate when it is self-signed or changed', async () => {
    const result = await plugin.test(ctx({ '/info': new PluginHttpError('TLS_SELF_SIGNED', 'self-signed') }).context);
    expect(result.ok).toBe(false);
    expect(result.tls?.[0]).toMatchObject({ origin: 'https://192.168.2.1:443', spkiSha256: 'b'.repeat(64) });
  });

  it('does not hide programming errors', async () => {
    await expect(plugin.test(ctx({}).context)).rejects.toThrow('no answer');
  });
});

describe('unifi-network devices collector', () => {
  const run = (answers: Record<string, Answer>, config: Partial<Config> = {}) => {
    const collector = (Array.isArray(plugin.collectors) ? plugin.collectors : []).find((c) => c.id === 'devices');
    if (!collector) throw new Error('missing collector');
    return collector.run(ctx(answers, config).context);
  };

  it('writes devices by MAC with role, load and clients, plus the site totals', async () => {
    const result = await run(full);
    const byId = new Map(result.entities.map((e) => [e.externalId, e]));
    expect(byId.size).toBe(4);
    expect(byId.get('mac/74:ac:b9:00:00:01')).toMatchObject({
      name: 'Gateway',
      status: 'ok',
      attrs: { role: 'gateway', deviceId: GW, siteId: SITE, cpuPct: 12.5, memPct: 61, clients: 1, state: 'ONLINE' },
    });
    expect(byId.get('mac/74:ac:b9:00:00:02')).toMatchObject({
      attrs: { role: 'ap', clients: 2, firmwareUpdatable: true, memPct: null },
    });
    expect(byId.get('mac/74:ac:b9:00:00:03')).toMatchObject({
      name: 'USW Lite 8',
      status: 'crit',
      statusReason: 'DEVICE_OFFLINE',
      attrs: { role: 'switch', cpuPct: null },
    });
    expect(byId.get(`site/${SITE}`)).toMatchObject({
      kind: 'Service',
      attrs: { kind: 'site', clients: 4, wired: 1, wireless: 2 },
    });
    const names = result.metrics?.map((m) => `${m.entity.externalId} ${m.name}=${m.value}`);
    expect(names).toContain('mac/74:ac:b9:00:00:01 unifi.cpu_pct=12.5');
    expect(names).toContain(`site/${SITE} unifi.clients=4`);
    expect(names?.some((n) => n.startsWith('mac/74:ac:b9:00:00:03'))).toBe(false);
  });

  it('writes ports, radios and the uplink of devices that are online', async () => {
    const attrs = new Map((await run(full)).entities.map((e) => [e.externalId, e.attrs]));
    const port = { connector: null, speedMbps: null, maxSpeedMbps: null, poe: null };
    expect(attrs.get('mac/74:ac:b9:00:00:01')).toMatchObject({
      uplinkId: null,
      radios: [],
      ports: [
        { idx: 1, state: 'up', connector: 'RJ45', speedMbps: 1000, maxSpeedMbps: 2500, poe: 'on' },
        { idx: 2, state: 'down', connector: 'RJ45', speedMbps: null, maxSpeedMbps: 1000, poe: 'disabled' },
        { idx: 3, state: 'unknown', connector: 'SFPPLUS', speedMbps: null, maxSpeedMbps: 10000, poe: 'limited' },
        { ...port, idx: 4, state: 'up', poe: 'off' },
        { ...port, idx: 5, state: 'up', poe: 'unknown' },
      ],
    });
    expect(attrs.get('mac/74:ac:b9:00:00:02')).toMatchObject({
      uplinkId: GW,
      ports: [],
      radios: [
        { ghz: 2.4, standard: '802.11be', channel: 6, widthMhz: 20 },
        { ghz: 6, standard: '802.11be', channel: null, widthMhz: null },
      ],
    });
    expect(attrs.get('mac/74:ac:b9:00:00:03')).toMatchObject({ uplinkId: null, ports: null, radios: null });
  });

  it('keeps monitoring a device whose details cannot be read, but not with a rejected key', async () => {
    const path = `/sites/${SITE}/devices/${GW}`;
    for (const answer of [json({}, 500), json({ interfaces: 'odd' }), { status: 200, body: '<html>' }]) {
      const result = await run({ ...full, [path]: answer });
      expect(result.entities[0]).toMatchObject({ status: 'ok', attrs: { cpuPct: 12.5, ports: null } });
    }
    await expect(run({ ...full, [path]: json({}, 401) })).rejects.toMatchObject({ code: 'AUTH_INVALID' });
    const pin = new PluginHttpError('TLS_PIN_MISMATCH', 'changed');
    await expect(run({ ...full, [path]: pin })).rejects.toMatchObject({ code: 'TLS_PIN_MISMATCH' });
  });

  it('gives up on details when the console is slow with them, unless the run itself ended', async () => {
    const slow = { ...full, [`/sites/${SITE}/devices/${GW}`]: new PluginHttpError('HTTP_TIMEOUT', 'no answer') };
    const collector = Array.isArray(plugin.collectors) ? plugin.collectors[0] : undefined;
    const { context, seen } = ctx(slow);
    const result = await collector?.run(context);
    expect(result?.entities[1]).toMatchObject({ name: 'AP Flur', status: 'ok', attrs: { cpuPct: 3, ports: null } });
    expect(seen.map((s) => s.url).filter((url) => url.endsWith(AP))).toEqual([]);
    const ended = { ...ctx(slow).context, signal: AbortSignal.abort() };
    await expect(collector?.run(ended)).rejects.toMatchObject({ code: 'HTTP_TIMEOUT' });
  });

  it('keeps nonsense of a broken device out of the entity', async () => {
    const odd = '\u0000\u202e'.repeat(40);
    const port = { idx: 1, state: 'UP', connector: `${odd}RJ45`, speedMbps: 1000, maxSpeedMbps: 1.5 };
    const ports = Array.from({ length: 100 }, (_, idx) => ({
      idx,
      connector: '"'.repeat(50),
      maxSpeedMbps: 9_999_999,
    }));
    const result = await run({
      ...full,
      [`/sites/${SITE}/devices`]: page([{ ...devices[0], model: `${odd}UCG`, firmwareVersion: odd }, devices[1]]),
      [`/sites/${SITE}/devices/${GW}`]: json({ interfaces: { ports: [port, ...ports] } }),
      [`/sites/${SITE}/devices/${GW}/statistics/latest`]: json({ uptimeSec: 1e15 }),
    });
    const { attrs } = result.entities[0] ?? {};
    expect(attrs).toMatchObject({ model: 'UCG', firmware: null, uptimeS: null });
    expect(attrs?.ports).toHaveLength(63);
    // The core refuses snapshots with more (apps/server/src/data/entities.ts).
    expect(JSON.stringify(attrs).length).toBeLessThan(16_384);
  });

  it('leaves out the address of the gateway, which is the public one', async () => {
    const attrs = (await run(full)).entities.map((e) => e.attrs?.ip);
    expect(attrs.slice(0, 2)).toEqual([null, '192.168.2.3']);
  });

  it('stores numbers of clients only, no names or addresses', async () => {
    const clients = page([
      { type: 'WIRED', name: 'laptop-of-somebody', ipAddress: '192.168.2.77', uplinkDeviceId: GW },
    ]);
    const stored = JSON.stringify(await run({ ...full, [`/sites/${SITE}/clients`]: clients }));
    expect(stored).not.toMatch(/somebody|192\.168\.2\.77/);
  });

  it('finds the site by name, ignores bad statistics and maps unknown states', async () => {
    const result = await run(
      {
        ...full,
        '/sites': page([{ id: SITE, name: 'Home' }]),
        [`/sites/${SITE}/devices`]: page([
          { ...devices[0], state: 'UPDATING' },
          { ...devices[1], state: 'WHATEVER' },
        ]),
        [`/sites/${SITE}/devices/${GW}/statistics/latest`]: json({ cpuUtilizationPct: 'x' }),
        [`/sites/${SITE}/clients`]: json({ data: [{ type: 1 }], totalCount: 1 }),
      },
      { site: 'home' },
    );
    expect(result.entities[0]).toMatchObject({ status: 'warn', statusReason: 'DEVICE_BUSY', attrs: { cpuPct: null } });
    expect(result.entities[1]).toMatchObject({ status: 'unknown', statusReason: 'DEVICE_UNKNOWN' });
    expect(result.entities[2]).toMatchObject({ attrs: { clients: 1, wired: 0, wireless: 0 } });
  });

  it('pages through long lists and rejects unexpected shapes', async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ type: 'WIRELESS', id: i }));
    let calls = 0;
    const answers: Record<string, Answer> = { ...full };
    const { context } = ctx(answers);
    const request = context.http.request;
    context.http.request = async (method, url, init) => {
      if (url.includes('/clients')) {
        calls += 1;
        const offset = new URL(url).searchParams.get('offset');
        return { ...(offset === '0' ? page(many, 250) : page(many.slice(0, 50), 250)), headers: {}, durationMs: 1 };
      }
      return request(method, url, init);
    };
    const collector = Array.isArray(plugin.collectors) ? plugin.collectors[0] : undefined;
    const result = await collector?.run(context);
    expect(calls).toBe(2);
    expect(result?.entities.at(-1)).toMatchObject({ attrs: { clients: 250, wireless: 250 } });
    await expect(run({ ...full, '/sites': json({ nope: true }) })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(run({ ...full, '/sites': { status: 200, body: '<html>' } })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    await expect(run({ ...full, [`/sites/${SITE}/devices`]: page([{ name: 'no id' }]) })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
});

describe('unifi-network client list', () => {
  const query = plugin.queries?.['site.clients'];
  if (!query) throw new Error('missing query');
  const site = (externalId = `site/${SITE}`) => ({ kind: 'Service' as const, externalId, name: 'Default', attrs: {} });
  const read = (answer: Answer) => query.run(ctx({ [`/sites/${SITE}/clients`]: answer }).context, site());

  it('is for operators and reads nothing but the clients', () => {
    expect(query).toMatchObject({
      role: 'operator',
      target: 'Service',
      requests: [{ method: 'GET', path: `${P}/sites/*/clients` }],
    });
  });

  it('gives name, address, kind and device, but no MAC', async () => {
    const answer = await read(
      page([
        {
          type: 'WIRELESS',
          id: AP,
          name: ' Laptop ',
          ipAddress: '192.168.2.50',
          macAddress: '74:ac:b9:00:00:99',
          connectedAt: '2027-01-15T08:00:00Z',
          uplinkDeviceId: AP,
          access: { type: 'GUEST' },
        },
        { type: 'VPN', name: '', access: { type: 'DEFAULT' } },
        { type: 'NEW', name: 'x'.repeat(300), connectedAt: 'never', uplinkDeviceId: '../x' },
        { type: 1 },
      ]),
    );
    const nothing = { ip: null, guest: false, connectedAt: null, deviceId: null };
    expect(answer).toEqual({
      total: 4,
      clients: [
        {
          name: 'Laptop',
          ip: '192.168.2.50',
          type: 'wireless',
          guest: true,
          connectedAt: Date.UTC(2027, 0, 15, 8),
          deviceId: AP,
        },
        { ...nothing, name: null, type: 'vpn' },
        { ...nothing, name: 'x'.repeat(60), type: 'other' },
      ],
    });
    expect(query.result.safeParse(answer).success).toBe(true);
  });

  it('fits the largest list into what the core accepts', async () => {
    const client = { type: 'TELEPORT', name: 'ä'.repeat(200), ipAddress: 'f'.repeat(60), uplinkDeviceId: AP };
    const { context } = ctx({});
    context.http.request = async () => ({ ...page(Array(200).fill(client), 5000), headers: {}, durationMs: 1 });
    const answer = await query.run(context, site());
    expect(answer).toMatchObject({ total: 5000 });
    expect(answer.clients).toHaveLength(2000);
    expect(JSON.stringify(answer).length).toBeLessThan(512 * 1024);
  });

  it('refuses a target without a site id and a list it cannot read', async () => {
    await expect(query.run(ctx({}).context, site('site/../x'))).rejects.toMatchObject({ code: 'TARGET_UNKNOWN' });
    await expect(query.run(ctx({}).context, site('x'))).rejects.toMatchObject({ code: 'TARGET_UNKNOWN' });
    await expect(read(page([{ type: 1 }]))).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(await read(page([]))).toEqual({ total: 0, clients: [] });
  });
});

describe('unifi-network actions', () => {
  const action = (id: string) => {
    const found = plugin.actions?.find((a) => a.id === id);
    if (!found) throw new Error(`missing ${id}`);
    return found;
  };
  const target = (attrs: Record<string, unknown>) => ({
    kind: 'NetworkDevice' as const,
    externalId: 'mac/74:ac:b9:00:00:02',
    name: 'AP Flur',
    attrs: { siteId: SITE, deviceId: AP, role: 'ap', state: 'ONLINE', ...attrs },
  });

  it('declares the gateway restart as high risk, admin only and cutting access', () => {
    expect(action('device.restart')).toMatchObject({ risk: 'medium', role: 'operator', target: 'NetworkDevice' });
    expect(action('gateway.restart')).toMatchObject({ risk: 'high', role: 'admin', cutsAccess: true });
  });

  it('restarts an access point with the ids the collector stored', async () => {
    const c = ctx({ [`POST /sites/${SITE}/devices/${AP}/actions`]: { status: 200, body: '' } });
    expect(await action('device.restart').run(c.action, target({}), {})).toEqual({ message: 'restart accepted' });
    expect(c.seen[0]).toMatchObject({ method: 'POST', body: '{"action":"RESTART"}', key: base.apiKey });
    expect(c.refreshed()).toBe(1);
  });

  it('keeps gateway and other devices apart and refuses unknown or offline targets', async () => {
    const c = ctx({ [`POST /sites/${SITE}/devices/${GW}/actions`]: json({}) });
    const gw = target({ role: 'gateway', deviceId: GW });
    await expect(action('device.restart').run(c.action, gw, {})).rejects.toMatchObject({ code: 'TARGET_INVALID' });
    await expect(action('gateway.restart').run(c.action, target({}), {})).rejects.toMatchObject({
      code: 'TARGET_INVALID',
    });
    await expect(action('device.restart').run(c.action, target({ role: 'other' }), {})).rejects.toMatchObject({
      code: 'TARGET_INVALID',
    });
    await expect(action('device.restart').run(c.action, null, {})).rejects.toMatchObject({ code: 'TARGET_UNKNOWN' });
    await expect(action('device.restart').run(c.action, target({ deviceId: '../x' }), {})).rejects.toMatchObject({
      code: 'TARGET_UNKNOWN',
    });
    await expect(action('device.restart').run(c.action, target({ state: 'OFFLINE' }), {})).rejects.toMatchObject({
      code: 'DEVICE_OFFLINE',
    });
    expect(await action('gateway.restart').run(c.action, gw, {})).toEqual({ message: 'restart accepted' });
    expect(c.seen).toHaveLength(1);
  });

  it('reports a refused restart with a code', async () => {
    const c = ctx({ [`POST /sites/${SITE}/devices/${AP}/actions`]: json({}, 404) });
    await expect(action('device.restart').run(c.action, target({}), {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

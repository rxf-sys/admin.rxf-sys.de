import type { RecordingResponse } from '@rxf/contracts';
import {
  type Collector,
  type CollectResult,
  createTokenCache,
  type HttpClient,
  type HttpResponse,
  matchesRule,
  type NetClient,
  type PluginContext,
  PluginHttpError,
  type ServerPlugin,
} from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import { collectorsOf } from '../collect/scheduler.ts';
import { pluginRegistry } from '../plugins.generated.ts';
import { leaks, recordCollectors, recordingRules } from './recording.ts';

const NOW = Date.UTC(2026, 11, 24, 6);
const HOUR = 3_600_000;
const UUID = (n: number) => `88f7af54-98f8-306a-a1c7-c934972200${n}${n}`;
const ACCOUNT = 'a1'.repeat(16);
const ZONE = 'b2'.repeat(16);
const ID = (n: number) => `${n}c`.repeat(32);

const unexpected = async (): Promise<never> => {
  throw new Error('unexpected');
};
const net: NetClient = { tcp: unexpected, connect: unexpected, tls: unexpected, dns: unexpected, ping: unexpected };

type Sample = { status?: number; body: unknown; headers?: Record<string, string> };

function context(config: Record<string, unknown>, request: HttpClient['request']): PluginContext<never> {
  return {
    config: config as never,
    secrets: { tokenSecret: 'geheim-token', apiKey: 'geheim-key', apiToken: 'geheim-token' },
    http: { request, inspectTls: unexpected, close: async () => {} },
    net,
    log: { info() {}, warn() {}, error() {} },
    now: () => NOW,
    tokens: createTokenCache(() => NOW),
    signal: new AbortController().signal,
  };
}

const device =
  (samples: Record<string, Sample>): HttpClient['request'] =>
  async (method, url) => {
    const { pathname } = new URL(url);
    const sample = samples[`${method} ${pathname}`];
    if (!sample) throw new PluginHttpError('CONNECTION_REFUSED', `no sample for ${method} ${pathname}`);
    const body = typeof sample.body === 'string' ? sample.body : JSON.stringify(sample.body);
    return { status: sample.status ?? 200, headers: sample.headers ?? {}, body, durationMs: 1 };
  };

/** Answers like the recorded device, the way a contract test will use the file. */
function replay({ exchanges }: Pick<RecordingResponse, 'exchanges'>): HttpClient['request'] {
  const left = [...exchanges];
  return async (method, url) => {
    const { pathname } = new URL(url);
    const i = left.findIndex((exchange) => exchange.method === method && exchange.path === pathname);
    const [found] = i < 0 ? [] : left.splice(i, 1);
    if (!found) throw new Error(`not recorded: ${method} ${pathname}`);
    if (found.error !== undefined) throw new PluginHttpError('NETWORK_ERROR', found.error);
    const body = found.json === undefined ? (found.text ?? '') : JSON.stringify(found.json);
    return { status: found.status ?? 0, headers: found.headers ?? {}, body, durationMs: 1 };
  };
}

async function load(id: string): Promise<ServerPlugin> {
  const entry = pluginRegistry.find((candidate) => candidate.manifest.id === id);
  if (!entry) throw new Error(id);
  return (await entry.load()).default;
}

/** What a run says without the names: kinds, states, reasons and values. */
const essence = (results: CollectResult[]) =>
  results.map(({ entities, metrics }) => ({
    entities: entities.map((e) => [e.kind, e.status, e.statusReason ?? null]),
    metrics: metrics.map((m) => [m.name, m.value]),
  }));

const runAll = async (collectors: Collector<never>[], ctx: PluginContext<never>) => {
  const results: CollectResult[] = [];
  for (const collector of collectors) results.push(await collector.run(ctx));
  return results;
};

const cf = (result: unknown): Sample => ({
  headers: { 'content-type': 'application/json; charset=geheim', 'set-cookie': 'geheim=1' },
  body: { success: true, errors: [], messages: ['geheim'], result, result_info: { page: 1, total_pages: 1 } },
});

/** Everything personal in the samples contains one of these. */
const PERSONAL = [
  'geheim',
  '192.168.',
  '74:ac:b9',
  '88f7af54',
  ACCOUNT,
  ZONE,
  '1c1c',
  '2c2c',
  'FRA',
  '100.64.',
  'tail1234',
];

/** A query and a login: neither changes anything at the service. */
const READING_POSTS = ['/client/v4/graphql', '/api/v2/oauth/token'];

const cases: Record<
  string,
  {
    config: Record<string, unknown>;
    replayConfig?: (r: RecordingResponse['exchanges']) => Record<string, unknown>;
    samples: Record<string, Sample>;
  }
> = {
  'proxmox-ve': {
    config: { host: 'geheim.lan', tokenId: 'geheim@pve!x', tlsMode: 'tofu' },
    samples: {
      'GET /api2/json/cluster/resources': {
        body: {
          data: [
            {
              id: 'node/geheim',
              type: 'node',
              node: 'geheim',
              status: 'online',
              cpu: 0.95,
              maxcpu: 8,
              mem: 1,
              maxmem: 2,
            },
            { id: 'node/geheim2', type: 'node', node: 'geheim2', status: 'offline' },
            {
              id: 'qemu/101',
              type: 'qemu',
              node: 'geheim',
              vmid: 101,
              name: 'geheim-vm',
              status: 'running',
              tags: 'geheim;x',
              lock: 'geheim',
              cpu: 0.1,
              mem: 1,
              maxmem: 4,
            },
            {
              id: 'storage/geheim/local',
              type: 'storage',
              storage: 'geheim-store',
              node: 'geheim',
              status: 'available',
              plugintype: 'dir',
              shared: 0,
              disk: 90,
              maxdisk: 100,
            },
          ],
        },
      },
      'GET /api2/json/nodes/geheim/tasks': {
        body: {
          data: [
            {
              upid: 'UPID:geheim:0001:0002:69000000:vzdump:101:geheim@pam:',
              node: 'geheim',
              user: 'geheim@pam',
              type: 'vzdump',
              id: '101',
              starttime: 1,
              endtime: NOW / 1000 - 60,
              status: 'mount /geheim failed',
            },
          ],
        },
      },
    },
  },
  'proxmox-backup-server': {
    config: { host: 'geheim.lan', tokenId: 'geheim@pbs!x', tlsMode: 'tofu' },
    samples: {
      'GET /api2/json/status/datastore-usage': {
        body: {
          data: [
            { store: 'geheim', total: 100, used: 85, avail: 15, history: [0.5], 'gc-status': { upid: 'UPID:geheim' } },
            { store: 'geheim2', error: 'mount /geheim failed' },
          ],
        },
      },
      'GET /api2/json/admin/datastore/geheim/groups': {
        body: {
          data: [
            {
              'backup-type': 'vm',
              'backup-id': '101',
              'last-backup': (NOW - 30 * HOUR) / 1000,
              'backup-count': 3,
              comment: 'geheim',
              owner: 'geheim@pbs',
              files: ['geheim.fidx'],
            },
          ],
        },
      },
      'GET /api2/json/admin/datastore/geheim2/groups': { body: { data: [] } },
      'GET /api2/json/nodes/localhost/status': {
        body: { data: { cpu: 0.2, memory: { total: 4, used: 1 }, uptime: 5, info: { fingerprint: 'geheim' } } },
      },
      'GET /api2/json/admin/verify': {
        body: {
          data: [
            { id: 'v-geheim', store: 'geheim', comment: 'geheim', schedule: 'daily', 'last-run-state': 'OK' },
            { id: 'v-geheim2', store: 'geheim2', ns: 'geheim', 'last-run-state': 'mount /geheim failed' },
          ],
        },
      },
      'GET /api2/json/admin/prune': {
        body: { data: [{ id: 'p-geheim', store: 'geheim', 'keep-last': 3, 'last-run-state': 'WARNINGS: 2' }] },
      },
      'GET /api2/json/admin/gc': {
        body: {
          data: [
            {
              store: 'geheim',
              upid: 'UPID:geheim:geheim@pam:',
              'disk-bytes': 10,
              'index-data-bytes': 20,
              'last-run-state': 'unknown',
              'cache-stats': { hits: 1, misses: 2 },
            },
          ],
        },
      },
      'GET /api2/json/access/permissions': { body: { data: { '/system/tasks': { 'Sys.Audit': true } } } },
      'GET /api2/json/nodes/localhost/tasks': {
        body: {
          data: [
            {
              upid: 'UPID:geheim:geheim@pbs!geheim:',
              node: 'localhost',
              user: 'geheim@pbs!geheim',
              worker_type: 'backup',
              worker_id: 'geheim:vm/101',
              starttime: 1,
              endtime: NOW / 1000 - 60,
              status: 'mount /geheim failed',
            },
          ],
        },
      },
    },
  },
  'unifi-network': {
    config: { host: '192.168.2.1', tlsMode: 'tofu', site: 'geheim' },
    // The site is found by its name, which the recording replaced.
    replayConfig: (exchanges) => ({
      site: (exchanges[0] as { json: { data: { name: string }[] } }).json.data[0]?.name,
    }),
    samples: {
      'GET /proxy/network/integration/v1/sites': { body: { totalCount: 1, data: [{ id: UUID(1), name: 'geheim' }] } },
      [`GET /proxy/network/integration/v1/sites/${UUID(1)}/devices`]: {
        body: {
          totalCount: 2,
          data: [
            {
              id: UUID(2),
              name: 'geheim',
              model: 'UCG Ultra',
              macAddress: '74:AC:B9:00:00:01',
              ipAddress: '192.168.2.1',
              state: 'ONLINE',
              firmwareVersion: '4.1.13',
              features: ['gateway'],
            },
            {
              id: UUID(3),
              macAddress: '74:ac:b9:00:00:02',
              model: 'U7 Pro',
              state: 'OFFLINE',
              features: ['accessPoint'],
            },
          ],
        },
      },
      [`GET /proxy/network/integration/v1/sites/${UUID(1)}/clients`]: {
        body: {
          totalCount: 1,
          data: [
            {
              type: 'WIRELESS',
              name: 'geheim-iphone',
              ipAddress: '192.168.2.50',
              uplinkDeviceId: UUID(2),
              access: { type: 'DEFAULT' },
            },
          ],
        },
      },
      [`GET /proxy/network/integration/v1/sites/${UUID(1)}/devices/${UUID(2)}`]: {
        body: {
          id: UUID(2),
          name: 'geheim',
          macAddress: '74:AC:B9:00:00:01',
          ipAddress: '192.168.2.1',
          state: 'ONLINE',
          uplink: { deviceId: UUID(3) },
          interfaces: {
            ports: [
              { idx: 1, state: 'UP', connector: 'SFPPLUS', maxSpeedMbps: 10000, speedMbps: 1000 },
              {
                idx: 2,
                state: 'DOWN',
                connector: 'RJ45',
                poe: { standard: '802.3at', enabled: true, state: 'LIMITED' },
              },
            ],
            radios: [{ wlanStandard: '802.11be', frequencyGHz: '2.4', channel: 6 }],
          },
        },
      },
      [`GET /proxy/network/integration/v1/sites/${UUID(1)}/devices/${UUID(2)}/statistics/latest`]: {
        body: {
          uptimeSec: 10,
          cpuUtilizationPct: 12,
          memoryUtilizationPct: 40,
          lastHeartbeatAt: '2026-12-24T05:00:00Z',
        },
      },
    },
  },
  docker: {
    config: { host: '192.168.2.213' },
    samples: {
      'GET /_ping': { body: 'OK', headers: { 'api-version': '1.52', server: 'geheim' } },
      'GET /v1.52/images/json': { status: 403, body: '<html>geheim</html>', headers: { 'content-type': 'text/html' } },
      'GET /v1.52/version': { body: { Version: '29.1.3', ApiVersion: '1.52', Components: [{ Name: 'geheim' }] } },
      'GET /v1.52/info': {
        body: { Name: 'geheim', ServerVersion: '29.1.3', NCPU: 4, Swarm: { NodeAddr: '192.168.2.213' } },
      },
      'GET /v1.52/containers/json': {
        body: [
          {
            Id: ID(1),
            Names: ['/geheim-web-1'],
            Image: 'ghcr.io/geheim/web:1',
            Command: 'run --password=geheim',
            State: 'running',
            Status: 'Up 2 hours (unhealthy)',
            Health: { Status: 'unhealthy' },
            Labels: {
              'com.docker.compose.project': 'geheim',
              'com.docker.compose.service': 'web',
              'geheim.host': 'geheim',
            },
            NetworkSettings: { Networks: { geheim_net: { IPAddress: '192.168.96.2' } } },
            Mounts: [{ Type: 'bind', Source: '/srv/geheim' }],
          },
          { Id: ID(2), Names: ['/geheim-job'], State: 'exited', Status: 'Exited (137) 1 day ago' },
        ],
      },
      [`GET /v1.52/containers/${ID(1)}/stats`]: {
        body: {
          name: '/geheim-web-1',
          cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
          precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
          memory_stats: { usage: 500, limit: 1000, stats: { inactive_file: 100 } },
          networks: { geheim0: { rx_bytes: 1 } },
        },
      },
    },
  },
  cloudflare: {
    config: { accountId: ACCOUNT },
    // The account id is part of the config and of the recorded paths.
    replayConfig: (exchanges) => ({ accountId: exchanges[0]?.path.split('/')[4] }),
    samples: {
      [`GET /client/v4/accounts/${ACCOUNT}/cfd_tunnel`]: cf([
        {
          id: UUID(4),
          name: 'geheim',
          status: 'degraded',
          conns_active_at: '2026-12-01T00:00:00Z',
          account_tag: ACCOUNT,
        },
      ]),
      [`GET /client/v4/accounts/${ACCOUNT}/cfd_tunnel/${UUID(4)}/connections`]: cf([
        { id: UUID(5), version: '2026.12.0', conns: [{ colo_name: 'FRA01', origin_ip: '192.168.2.110' }] },
      ]),
      'GET /client/v4/zones': cf([
        { id: ZONE, name: 'geheim.de', status: 'active', owner: { email: 'geheim@geheim.de' } },
      ]),
      'POST /client/v4/graphql': {
        body: {
          data: {
            viewer: {
              zones: [
                {
                  zoneTag: ZONE,
                  httpRequestsAdaptiveGroups: [
                    { count: 6, sum: { edgeResponseBytes: 10 }, dimensions: { cacheStatus: 'hit' } },
                    { count: 4, sum: { edgeResponseBytes: 30 }, dimensions: { cacheStatus: 'miss' } },
                  ],
                },
              ],
            },
          },
          errors: null,
        },
      },
      [`GET /client/v4/zones/${ZONE}/ssl/certificate_packs`]: cf([
        {
          id: UUID(6),
          status: 'active',
          type: 'universal',
          hosts: ['geheim.de'],
          certificates: [{ status: 'active', expires_on: '2026-12-28T00:00:00Z', hosts: ['*.geheim.de'] }],
        },
      ]),
    },
  },
  tailscale: {
    config: { clientId: 'geheimCNTRL' },
    samples: {
      'POST /api/v2/oauth/token': {
        body: { access_token: 'tskey-api-geheim', token_type: 'Bearer', expires_in: 3600, scope: 'devices:core:read' },
      },
      'GET /api/v2/tailnet/-/devices': {
        body: {
          devices: [
            {
              addresses: ['100.64.0.7', 'fd7a:115c:a1e0::7'],
              id: '5005',
              nodeId: 'nGeheim1CNTRL',
              name: 'geheim-nas.tail1234.ts.net',
              hostname: 'geheim-nas',
              user: 'geheim@geheim.de',
              tags: ['tag:geheim'],
              os: 'linux',
              clientVersion: '1.92.3-t0123456789-gabcdef012',
              updateAvailable: true,
              authorized: true,
              connectedToControl: true,
              nodeKey: `nodekey:${ACCOUNT}${ZONE}`,
              created: '2025-01-01T10:20:30Z',
              expires: '2025-07-01T10:20:30Z',
              keyExpiryDisabled: true,
            },
            {
              nodeId: 'nGeheim2CNTRL',
              name: 'geheim-phone.tail1234.ts.net',
              os: 'iOS',
              clientVersion: '1.92.0',
              authorized: true,
              connectedToControl: false,
              lastSeen: '2026-12-20T18:30:00Z',
              expires: '2026-12-29T10:20:30Z',
              keyExpiryDisabled: false,
            },
          ],
        },
      },
    },
  },
};

/** Two collectors of these start from the same list. */
const ASKED_TWICE = ['proxmox-ve', 'proxmox-backup-server'];

describe('recordings of the real plugins', () => {
  for (const [id, { config, replayConfig, samples }] of Object.entries(cases)) {
    it(`${id}: nothing personal is left, and the replay behaves like the device`, async () => {
      const plugin = await load(id);
      const rules = recordingRules(plugin);
      expect(rules).toHaveLength(plugin.recording?.length ?? 0);
      const collectors = collectorsOf(plugin, config) as Collector<never>[];
      const recorded = await recordCollectors(rules, collectors, context(config, device(samples)));

      expect(recorded.collectors).toEqual(collectors.map((collector) => ({ id: collector.id, ok: true })));
      expect(recorded.exchanges).toHaveLength(Object.keys(samples).length + (ASKED_TWICE.includes(id) ? 1 : 0));
      const text = JSON.stringify(recorded).toLowerCase();
      for (const value of PERSONAL) expect(text).not.toContain(value.toLowerCase());

      const changed = { ...config, ...replayConfig?.(recorded.exchanges) };
      const original = await runAll(collectors, context(config, device(samples)));
      const replayed = await runAll(collectors, context(changed, replay(recorded)));
      expect(essence(original).flatMap((result) => result.entities).length).toBeGreaterThan(1);
      expect(essence(replayed)).toEqual(essence(original));
    });
  }

  it('is offered by every plugin that reads a device API, for reading requests only', async () => {
    for (const { manifest } of pluginRegistry) {
      const plugin = await load(manifest.id);
      expect(plugin.recording !== undefined, manifest.id).toBe(manifest.id in cases);
      for (const rule of plugin.recording ?? []) {
        expect(rule.method === 'GET' || READING_POSTS.includes(rule.path), rule.path).toBe(true);
      }
    }
  });
});

describe('recordCollectors', () => {
  const rules = [{ method: 'GET' as const, path: '/status/*', answer: { state: 'keep' as const } }];
  const collector = (run: (ctx: PluginContext<never>) => Promise<unknown>, timeoutMs = 1_000) =>
    ({
      id: 'c',
      interval: { activeMs: 1, backgroundMs: 1 },
      timeoutMs,
      run: async (ctx: PluginContext<never>) => {
        await run(ctx);
        return { entities: [], metrics: [] };
      },
    }) as Collector<never>;

  it('refuses requests the plugin does not describe, before they are sent', async () => {
    const sent: string[] = [];
    const ctx = context({}, async (method, url) => {
      sent.push(`${method} ${url}`);
      return { status: 200, headers: {}, body: '{}', durationMs: 1 };
    });
    const result = await recordCollectors(
      rules,
      [
        collector((c) => c.http.request('POST', 'http://geheim/status/a')),
        collector((c) => c.http.request('GET', 'http://geheim/other')),
      ],
      ctx,
    );
    expect(sent).toEqual([]);
    expect(result).toEqual({
      collectors: Array(2).fill({ id: 'c', ok: false, code: 'REQUEST_NOT_ALLOWED' }),
      exchanges: [],
    });
  });

  it('keeps going after a failure and records codes, never messages or error pages', async () => {
    let n = 0;
    const ctx = context({}, async (): Promise<HttpResponse> => {
      n += 1;
      if (n === 1) throw new PluginHttpError('HTTP_TIMEOUT', 'geheim did not answer');
      if (n === 2) return { status: 502, headers: { 'content-type': 'text/html' }, body: 'geheim', durationMs: 1 };
      return { status: 200, headers: {}, body: '{"state":"up","name":"geheim"}', durationMs: 1 };
    });
    const read = (c: PluginContext<never>) => c.http.request('GET', 'http://geheim/status/geheim');
    const oddError = collector(async () => {
      throw Object.assign(new Error('geheim'), { code: 'geheim' });
    });
    const result = await recordCollectors(rules, [collector(read), collector(read), collector(read), oddError], ctx);
    expect(result.collectors.map((c) => c.code ?? 'ok')).toEqual(['HTTP_TIMEOUT', 'ok', 'ok', 'COLLECTOR_FAILED']);
    const sent = { collector: 'c', method: 'GET', path: '/status/text-1', query: {} };
    expect(result.exchanges).toEqual([
      { ...sent, error: 'HTTP_TIMEOUT' },
      { ...sent, status: 502, headers: { 'content-type': 'text/html' }, text: '' },
      { ...sent, status: 200, headers: {}, json: { state: 'up', name: 'text-1' } },
    ]);
  });

  it('ends a request when the time of the collector is up', async () => {
    const ctx = context(
      {},
      (_method, _url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new PluginHttpError('HTTP_TIMEOUT', 'aborted')));
        }),
    );
    const slow = collector((c) => c.http.request('GET', 'http://x/status/a'), 20);
    expect((await recordCollectors(rules, [slow], ctx)).collectors).toEqual([
      { id: 'c', ok: false, code: 'HTTP_TIMEOUT' },
    ]);
  });

  it('never allows more than the collect rules, whatever a plugin describes', async () => {
    const plugin = await load('proxmox-ve');
    const greedy = { ...plugin, recording: [{ method: 'GET' as const, path: '/**', answer: 'keep' as const }] };
    expect(recordingRules(greedy)).toEqual([]);
    const post = { method: 'POST' as const, path: '/soap' };
    const soap = {
      ...plugin,
      requests: { collect: [{ ...post, soapAction: 'urn:x#GetInfo' }] },
      recording: [{ ...post, answer: 'keep' as const }],
    };
    expect(recordingRules(soap)).toEqual([]);
    expect(matchesRule({ method: 'GET', path: '/a/*' }, 'POST', '/a/b')).toBe(false);
  });

  it('releases nothing of a foreign answer to a ping', async () => {
    const plugin = await load('docker');
    const collectors = collectorsOf(plugin, { host: '192.168.2.213' }) as Collector<never>[];
    for (const ping of [
      { status: 421, body: 'geheim' },
      { status: 200, body: 'Welcome to geheim' },
      { status: 404, body: '"geheim"' },
    ]) {
      const ctx = context({ host: '192.168.2.213' }, device({ 'GET /_ping': ping }));
      expect(JSON.stringify(await recordCollectors(recordingRules(plugin), collectors, ctx))).not.toContain('geheim');
    }
  });

  it('stops when a device answers without end, by size and by number', async () => {
    const read = (c: PluginContext<never>) => c.http.request('GET', 'http://x/status/a');
    const endless = collector(async (c) => {
      for (;;) await read(c);
    }, 20_000);
    for (const [body, atMost] of [
      [JSON.stringify('x'.repeat(1024 * 1024)), 17],
      ['{}', 1_000],
    ] as const) {
      const ctx = context({}, async () => ({ status: 200, headers: {}, body, durationMs: 1 }));
      const result = await recordCollectors(rules, [endless, collector(read)], ctx);
      expect(result.collectors.map((c) => c.code)).toEqual(['RECORDING_TOO_LARGE', 'RECORDING_TOO_LARGE']);
      expect(result.exchanges.length).toBeLessThanOrEqual(atMost);
    }
  });

  it('drops an answer that arrives after the recording has ended', async () => {
    let late = () => {};
    const ctx = context(
      {},
      () =>
        new Promise((resolve) => {
          late = () => resolve({ status: 200, headers: {}, body: '{}', durationMs: 1 });
        }),
    );
    const careless = collector(async (c) => {
      void c.http.request('GET', 'http://x/status/a');
    });
    const result = await recordCollectors(rules, [careless], ctx);
    late();
    await new Promise((resolve) => setImmediate(resolve));
    expect(result.exchanges).toEqual([]);
  });

  it('finds secrets, addresses and ids of the config in any position, also when JSON escapes them', () => {
    const ctx = (config: object, secrets: Record<string, string> = {}) => ({ config: config as never, secrets });
    expect(leaks({ a: ['x', { b: 'my-token-1' }] }, ctx({}, { token: 'token-1' }))).toBe(true);
    expect(leaks({ 'to"ken': 1 }, ctx({}, { token: 'to"ken' }))).toBe(true);
    expect(leaks({ a: 'on nas.example.de' }, ctx({ host: 'nas.example.de' }))).toBe(true);
    expect(leaks({ a: `x${ACCOUNT}` }, ctx({ accountId: ACCOUNT }))).toBe(true);
    expect(leaks({ a: 'nas.example.de' }, ctx({ watched: ['box', 'nas.example.de'] }))).toBe(true);
    // Plain words such as `system` occur in answers as well.
    expect(leaks({ a: 'system' }, ctx({ tlsMode: 'system', port: 1 }, { token: 'token-1', empty: '' }))).toBe(false);
  });
});

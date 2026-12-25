import {
  createTokenCache,
  ExcessiveAccessError,
  type HttpClient,
  type NetClient,
  type PluginContext,
  PluginHttpError,
} from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import { atLeast } from './api.ts';
import plugin from './index.ts';

type Config = Parameters<typeof plugin.test>[0]['config'];

const NOW = 1_800_000_000_000;
const ID = (n: number) => String(n).repeat(64).slice(0, 64);
const base: Config = { host: '192.168.2.213' };

type Answer = { status: number; body: string; headers?: Record<string, string>; truncated?: boolean } | PluginHttpError;
type Seen = { method: string; path: string; query: string };

function ctx(answers: Record<string, Answer>, config: Partial<Config> = {}) {
  const seen: Seen[] = [];
  let refreshed = 0;
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  const http: HttpClient = {
    async request(method, url) {
      const u = new URL(url);
      const path = u.pathname.replace(/^\/v1\.\d+/, '');
      seen.push({ method, path, query: u.search });
      const key = `${method} ${path}${u.searchParams.has('filters') && path === '/containers/json' ? `?${u.searchParams.get('filters')}` : ''}`;
      const answer = answers[key] ?? answers[`${method} ${path}`];
      if (!answer) throw new Error(`no answer for ${key}`);
      if (answer instanceof PluginHttpError) throw answer;
      return { ...answer, headers: answer.headers ?? {}, durationMs: 2 };
    },
    inspectTls: unexpected,
    close: async () => {},
  };
  const net: NetClient = { tcp: unexpected, connect: unexpected, tls: unexpected, dns: unexpected, ping: unexpected };
  const context: PluginContext<Config> = {
    config: { ...base, ...config },
    secrets: {},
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

const json = (value: unknown, status = 200): Answer => ({
  status,
  body: JSON.stringify(value),
  headers: { 'content-type': 'application/json' },
});
const html403: Answer = { status: 403, body: '<html>403 Forbidden</html>', headers: { 'content-type': 'text/html' } };
const ping = (api = '1.52'): Answer => ({ status: 200, body: 'OK', headers: { 'api-version': api } });

const containers = [
  {
    Id: ID(1),
    Names: ['/rxf-admin-v2-server-1'],
    Image: 'ghcr.io/rxf/server@sha256:abc',
    State: 'running',
    Status: 'Up 2 hours (healthy)',
    Created: 1_700_000_000,
    Labels: { 'com.docker.compose.project': 'rxf-admin-v2', 'com.docker.compose.service': 'server' },
    Health: { Status: 'healthy' },
  },
  {
    Id: ID(2),
    Names: ['/immich'],
    Image: 'immich:v2',
    State: 'running',
    Status: 'Up 3 minutes (unhealthy)',
    Labels: null,
    Health: { Status: 'unhealthy' },
  },
  { Id: ID(3), Names: ['/backup-job'], Image: 'restic', State: 'exited', Status: 'Exited (0) 3 hours ago' },
  { Id: ID(4), Names: ['/broken'], Image: 'x', State: 'exited', Status: 'Exited (137) 1 day ago' },
  {
    Id: ID(5),
    Names: ['/web-2'],
    State: 'restarting',
    Labels: {
      'com.docker.compose.project': 'shop',
      'com.docker.compose.service': 'web',
      'com.docker.compose.container-number': '2',
    },
  },
  { Id: ID(6), Names: [], State: 'paused' },
  { Id: ID(7), Names: ['/gone'], State: 'dead' },
  { Id: ID(8), Names: ['/new'], State: 'created' },
  { Id: 'short', Names: ['/ignored'], State: 'running' },
];

const statsOf = (total: number, pre: number, usage: number) =>
  json({
    cpu_stats: { cpu_usage: { total_usage: total }, system_cpu_usage: 2_000, online_cpus: 4 },
    precpu_stats: { cpu_usage: { total_usage: pre }, system_cpu_usage: 1_000 },
    memory_stats: { usage, limit: 1_000_000, stats: { inactive_file: 100_000 } },
  });

const full: Record<string, Answer> = {
  'GET /_ping': ping(),
  'GET /version': json({ Version: '29.1.0', ApiVersion: '1.52' }),
  'GET /info': json({ Name: 'ct110', NCPU: 4, MemTotal: 8_000_000_000, OperatingSystem: 'Debian GNU/Linux 12' }),
  'GET /containers/json': json(containers),
  [`GET /containers/${ID(1)}/stats`]: statsOf(150, 100, 600_000),
  [`GET /containers/${ID(2)}/stats`]: html403,
  'GET /images/json': html403,
};

const collector = () => {
  const list = Array.isArray(plugin.collectors) ? plugin.collectors : [];
  const found = list.find((c) => c.id === 'containers');
  if (!found) throw new Error('missing collector');
  return found;
};

describe('docker config and targets', () => {
  it('talks plain HTTP to the socket proxy on 2375 by default', () => {
    expect(plugin.targets(base)).toEqual([{ origin: 'http://192.168.2.213:2375', tls: { mode: 'system' } }]);
    expect(plugin.targets({ ...base, host: 'fd00::5', port: 2376 })[0]?.origin).toBe('http://[fd00::5]:2376');
  });

  it('validates host, port and the protected list', () => {
    const parse = (c: Record<string, unknown>) => plugin.config.schema.safeParse({ ...base, ...c }).success;
    expect(parse({ protectedContainers: ['cloudflared', 'rxf-admin-v2/server'] })).toBe(true);
    expect(parse({ host: 'unix:///var/run/docker.sock' })).toBe(false);
    expect(parse({ protectedContainers: ['a/b/c'] })).toBe(false);
    expect(parse({ port: 0 })).toBe(false);
  });

  it('only reads while collecting, except for the two probes on a fixed name', () => {
    const posts = plugin.requests.collect.filter((r) => r.method !== 'GET').map((r) => r.path);
    expect(posts).toEqual([
      '/*/containers/_rxf-permission-probe/restart',
      '/*/containers/_rxf-permission-probe/rename',
    ]);
  });

  it('compares API versions', () => {
    expect(atLeast('1.52', '1.44')).toBe(true);
    expect(atLeast('1.9', '1.44')).toBe(false);
    expect(atLeast('x', '1.44')).toBe(false);
  });
});

describe('docker test()', () => {
  const probes: Record<string, Answer> = {
    'POST /containers/_rxf-permission-probe/restart': json({ message: 'No such container' }, 404),
    'GET /containers/_rxf-permission-probe/logs': json({ message: 'No such container' }, 404),
    'GET /images/json': html403,
    'POST /containers/_rxf-permission-probe/rename': html403,
  };

  it('passes for a least-privilege proxy and notes whether restarts and logs are allowed', async () => {
    const result = await plugin.test(ctx({ ...full, ...probes }).context);
    expect(result.ok).toBe(true);
    expect(result.capabilities).toEqual([
      { id: 'version', status: 'ok', message: 'API 1.52' },
      { id: 'info', status: 'ok' },
      { id: 'containers', status: 'ok' },
      { id: 'restart', status: 'ok' },
      { id: 'logs', status: 'ok' },
    ]);
    const denied = await plugin.test(
      ctx({
        ...full,
        ...probes,
        'POST /containers/_rxf-permission-probe/restart': html403,
        'GET /containers/_rxf-permission-probe/logs': html403,
      }).context,
    );
    expect(denied.ok).toBe(true);
    expect(denied.capabilities.slice(-2)).toMatchObject([
      { status: 'missing', code: 'PROXY_DENIED_RESTART' },
      { status: 'missing', code: 'PROXY_DENIED_LOGS' },
    ]);
  });

  it('fails for a raw socket or POST=1', async () => {
    const raw = await plugin.test(ctx({ ...full, ...probes, 'GET /images/json': json([]) }).context);
    expect(raw.ok).toBe(false);
    expect(raw.capabilities.at(-1)).toMatchObject({ status: 'failed', code: 'PROXY_TOO_PERMISSIVE' });
    const post = await plugin.test(
      ctx({ ...full, ...probes, 'POST /containers/_rxf-permission-probe/rename': json({}, 404) }).context,
    );
    expect(post.ok).toBe(false);
  });

  it('names missing proxy sections, old engines and non-Docker endpoints', async () => {
    const noInfo = await plugin.test(ctx({ ...full, ...probes, 'GET /info': html403 }).context);
    expect(noInfo.ok).toBe(false);
    expect(noInfo.capabilities[1]).toMatchObject({ status: 'missing', code: 'PROXY_DENIED_INFO' });
    const old = await plugin.test(ctx({ ...full, ...probes, 'GET /_ping': ping('1.41') }).context);
    expect(old.capabilities[0]).toMatchObject({ status: 'ok', message: 'API 1.41 (Docker 25 or newer recommended)' });
    const ancient = await plugin.test(ctx({ 'GET /_ping': ping('1.39') }).context);
    expect(ancient.capabilities).toEqual([expect.objectContaining({ status: 'failed', code: 'API_TOO_OLD' })]);
    const web = await plugin.test(ctx({ 'GET /_ping': { status: 200, body: '<html>' } }).context);
    expect(web.capabilities[0]).toMatchObject({ code: 'NOT_DOCKER' });
    const down = await plugin.test(ctx({ 'GET /_ping': new PluginHttpError('CONNECTION_REFUSED', 'refused') }).context);
    expect(down.capabilities[0]).toMatchObject({ status: 'failed', code: 'CONNECTION_REFUSED' });
    const rejected = await plugin.test(ctx({ ...full, ...probes, 'GET /info': json({}, 400) }).context);
    expect(rejected.capabilities[1]).toMatchObject({ code: 'API_VERSION_REJECTED' });
  });

  it('does not hide programming errors', async () => {
    await expect(plugin.test(ctx({}).context)).rejects.toThrow('no answer');
  });
});

describe('docker containers collector', () => {
  it('maps state and health, keys by compose service or name, and adds usage', async () => {
    const result = await collector().run(ctx(full).context);
    const byId = new Map(result.entities.map((e) => [e.externalId, e]));
    expect(byId.size).toBe(9);
    expect(byId.get('engine')?.identifiers).toEqual(['host:ct110']);
    // Containers share names across hosts, so they stay without.
    expect(byId.get('name/immich')?.identifiers).toBeUndefined();
    expect(byId.get('compose/rxf-admin-v2/server')).toMatchObject({
      name: 'rxf-admin-v2-server-1',
      status: 'ok',
      attrs: { protected: true, health: 'healthy', cpuPct: 20, memBytes: 500_000, memPct: 50 },
    });
    expect(byId.get('name/immich')).toMatchObject({
      status: 'crit',
      statusReason: 'CONTAINER_UNHEALTHY',
      attrs: { protected: false, cpuPct: null },
    });
    expect(byId.get('name/backup-job')).toMatchObject({ status: 'ok', attrs: { exitCode: 0 } });
    expect(byId.get('name/broken')).toMatchObject({
      status: 'crit',
      statusReason: 'CONTAINER_EXITED',
      attrs: { exitCode: 137 },
    });
    expect(byId.get('compose/shop/web/2')).toMatchObject({ status: 'warn', statusReason: 'CONTAINER_RESTARTING' });
    expect(byId.get(`name/${ID(6).slice(0, 12)}`)).toMatchObject({ statusReason: 'CONTAINER_PAUSED' });
    expect(byId.get('name/gone')).toMatchObject({ statusReason: 'CONTAINER_DEAD' });
    expect(byId.get('name/new')).toMatchObject({ status: 'unknown' });
    expect(byId.get('engine')).toMatchObject({
      kind: 'Host',
      name: 'ct110',
      attrs: { engineVersion: '29.1.0', apiVersion: '1.52', running: 2, stopped: 6, problems: 5 },
    });
    const metrics = result.metrics.map((m) => `${m.entity.externalId} ${m.name}=${m.value}`);
    expect(metrics).toEqual([
      'compose/rxf-admin-v2/server docker.cpu_pct=20',
      'compose/rxf-admin-v2/server docker.mem_bytes=500000',
      'engine docker.running=2',
    ]);
  });

  it('reads health from filtered lists before API 1.52 and skips stats when off', async () => {
    const old = containers.slice(0, 2).map(({ Health: _h, ...c }) => c);
    const { context, seen } = ctx(
      {
        ...full,
        'GET /_ping': ping('1.47'),
        'GET /containers/json': json(old),
        'GET /containers/json?{"health":["unhealthy"]}': json([old[1]]),
        'GET /containers/json?{"health":["starting"]}': json([{ ...old[0], Id: ID(1) }]),
      },
      { stats: false, includeStopped: false, protectedContainers: [] },
    );
    const result = await collector().run(context);
    expect(result.entities[0]).toMatchObject({
      status: 'warn',
      statusReason: 'CONTAINER_STARTING',
      attrs: { protected: false },
    });
    expect(result.entities[1]).toMatchObject({ statusReason: 'CONTAINER_UNHEALTHY' });
    expect(seen.some((s) => s.path.endsWith('/stats'))).toBe(false);
    expect(
      seen.every(
        (s) => s.path === '/_ping' || s.path === '/images/json' || s.query === '' || s.query.includes('all=false'),
      ),
    ).toBe(true);
  });

  it('stops using an endpoint that serves images', async () => {
    await expect(collector().run(ctx({ ...full, 'GET /images/json': json([]) }).context)).rejects.toThrow(
      ExcessiveAccessError,
    );
  });

  it('protects compose stacks without container_name by service and generated name', async () => {
    const result = await collector().run(
      ctx({
        ...full,
        'GET /containers/json': json([
          {
            Id: ID(1),
            Names: ['/cf-cloudflared-1'],
            State: 'running',
            Labels: { 'com.docker.compose.project': 'cf', 'com.docker.compose.service': 'cloudflared' },
          },
          { Id: ID(2), Names: ['/vault_vaultwarden_1'], State: 'running' },
          { Id: ID(3), Names: ['/notcloudflared'], State: 'running' },
          { Id: ID(4), Names: ['/cloudflared-1x'], State: 'running' },
        ]),
        [`GET /containers/${ID(3)}/stats`]: html403,
        [`GET /containers/${ID(4)}/stats`]: html403,
      }).context,
    );
    expect(result.entities.slice(0, 4).map((e) => e.attrs?.protected)).toEqual([true, true, false, false]);
  });

  it('rejects unexpected shapes and denied sections', async () => {
    await expect(
      collector().run(ctx({ ...full, 'GET /containers/json': json({ nope: 1 }) }).context),
    ).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    await expect(collector().run(ctx({ ...full, 'GET /containers/json': html403 }).context)).rejects.toMatchObject({
      code: 'PROXY_DENIED_CONTAINERS',
    });
    await expect(
      collector().run(ctx({ ...full, 'GET /info': { status: 200, body: 'nope' } }).context),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(collector().run(ctx({ ...full, 'GET /info': json({}, 500) }).context)).rejects.toMatchObject({
      code: 'DOCKER_ERROR',
    });
  });

  it('keeps going when one container stops between list and stats', async () => {
    const result = await collector().run(
      ctx({ ...full, [`GET /containers/${ID(1)}/stats`]: json({ cpu_stats: 'x' }) }).context,
    );
    expect(result.metrics).toHaveLength(1);
    await expect(
      collector().run(ctx({ ...full, [`GET /containers/${ID(1)}/stats`]: undefined as unknown as Answer }).context),
    ).rejects.toThrow('no answer');
  });
});

describe('docker actions', () => {
  const action = (id: string) => {
    const found = plugin.actions?.find((a) => a.id === id);
    if (!found) throw new Error(`missing ${id}`);
    return found;
  };
  const target = (name: string, attrs: Record<string, unknown> = {}) => ({
    kind: 'Guest' as const,
    externalId: `name/${name}`,
    name,
    attrs: { type: 'container', containerId: ID(2), compose: null, ...attrs },
  });
  const answers = { 'GET /_ping': ping(), [`POST /containers/${ID(2)}/restart`]: { status: 204, body: '' } };

  it('declares the protected restart as high risk, admin only and cutting access', () => {
    expect(action('container.restart')).toMatchObject({ risk: 'medium', role: 'operator', target: 'Guest' });
    expect(action('container.restart-protected')).toMatchObject({ risk: 'high', role: 'admin', cutsAccess: true });
  });

  it('restarts an ordinary container with a 10 s grace period', async () => {
    const c = ctx(answers);
    expect(await action('container.restart').run(c.action, target('immich'), {})).toEqual({ message: 'restarted' });
    expect(c.seen.at(-1)).toEqual({ method: 'POST', path: `/containers/${ID(2)}/restart`, query: '?t=10' });
    expect(c.refreshed()).toBe(1);
  });

  it('keeps protected containers behind the admin action, by name or compose service, from the config', async () => {
    const c = ctx(answers);
    await expect(action('container.restart').run(c.action, target('cloudflared'), {})).rejects.toMatchObject({
      code: 'TARGET_INVALID',
    });
    const server = target('rxf-admin-v2-server-1', { compose: 'rxf-admin-v2/server' });
    await expect(action('container.restart').run(c.action, server, {})).rejects.toMatchObject({
      code: 'TARGET_INVALID',
    });
    expect(await action('container.restart-protected').run(c.action, server, {})).toEqual({ message: 'restarted' });
    await expect(action('container.restart-protected').run(c.action, target('immich'), {})).rejects.toMatchObject({
      code: 'TARGET_INVALID',
    });
    const custom = ctx(answers, { protectedContainers: ['immich'] });
    await expect(action('container.restart').run(custom.action, target('immich'), {})).rejects.toMatchObject({
      code: 'TARGET_INVALID',
    });
  });

  it('refuses unknown targets and reports proxy and Docker answers', async () => {
    const c = ctx(answers);
    await expect(action('container.restart').run(c.action, null, {})).rejects.toMatchObject({ code: 'TARGET_UNKNOWN' });
    await expect(
      action('container.restart').run(c.action, target('x', { containerId: '../../images' }), {}),
    ).rejects.toMatchObject({ code: 'TARGET_UNKNOWN' });
    await expect(action('container.restart').run(c.action, target('x', { type: 'vm' }), {})).rejects.toMatchObject({
      code: 'TARGET_UNKNOWN',
    });
    for (const [answer, code] of [
      [html403, 'PROXY_DENIED_RESTART'],
      [json({}, 404), 'CONTAINER_NOT_FOUND'],
      [json({}, 500), 'DOCKER_ERROR'],
    ] as const) {
      const d = ctx({ ...answers, [`POST /containers/${ID(2)}/restart`]: answer });
      await expect(action('container.restart').run(d.action, target('immich'), {})).rejects.toMatchObject({ code });
    }
  });
});

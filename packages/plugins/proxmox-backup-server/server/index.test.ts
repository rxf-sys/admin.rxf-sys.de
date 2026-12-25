import { createTokenCache, type HttpClient, type NetClient, type PluginContext, PluginHttpError } from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import plugin from './index.ts';

type Config = Parameters<typeof plugin.test>[0]['config'];

const NOW = Date.UTC(2026, 11, 17, 6);
const HOUR = 3_600_000;
const base: Config = {
  host: '192.168.2.20',
  tokenId: 'rxf-dashboard@pbs!monitor',
  tokenSecret: 's3cret',
  tlsMode: 'tofu',
};

type Answer = { status: number; data?: unknown; body?: string } | PluginHttpError;

function ctx(answers: Record<string, Answer>, config: Partial<Config> = {}) {
  const seen: { path: string; auth: string | undefined }[] = [];
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  const http: HttpClient = {
    async request(_method, url, init) {
      const path = new URL(url).pathname.replace('/api2/json', '');
      seen.push({ path, auth: init?.headers?.authorization });
      const answer = answers[path];
      if (!answer) throw new Error(`no answer for ${path}`);
      if (answer instanceof PluginHttpError) throw answer;
      return {
        status: answer.status,
        body: answer.body ?? JSON.stringify({ data: answer.data }),
        headers: {},
        durationMs: 2,
      };
    },
    inspectTls: async (origin) => ({
      origin,
      leafSha256: 'a'.repeat(64),
      spkiSha256: 'b'.repeat(64),
      subject: 'CN=pbs',
      issuer: 'CN=pbs',
      subjectAltName: null,
      validTo: 'Jan 1 00:00:00 2036 GMT',
      trusted: false,
    }),
    close: async () => {},
  };
  const net: NetClient = { tcp: unexpected, connect: unexpected, tls: unexpected, dns: unexpected, ping: unexpected };
  const context: PluginContext<Config> = {
    config: { ...base, ...config },
    secrets: { tokenSecret: 's3cret' },
    http,
    net,
    log: { info() {}, warn() {}, error() {} },
    now: () => NOW,
    tokens: createTokenCache(() => NOW),
    signal: new AbortController().signal,
  };
  return { context, seen };
}

const ok = (data: unknown) => ({ status: 200, data });
const collector = (id: string) => {
  const list = Array.isArray(plugin.collectors) ? plugin.collectors : [];
  const found = list.find((c) => c.id === id);
  if (!found) throw new Error(id);
  return found;
};
const USAGE = [
  { store: 'main', total: 1000, used: 500, avail: 500, 'estimated-full-date': (NOW + 200 * 24 * HOUR) / 1000 },
  { store: 'offsite', total: 100, used: 85, 'estimated-full-date': 0 },
  { store: 'fast', total: 100, used: 10, 'estimated-full-date': (NOW + 3 * 24 * HOUR) / 1000 },
  { store: 'broken', error: 'mount failed' },
  { store: '../etc', total: 1, used: 1 },
];

describe('proxmox-backup-server config and targets', () => {
  it('uses port 8007 and trust on first use by default', () => {
    expect(plugin.targets(base)).toEqual([{ origin: 'https://192.168.2.20:8007', tls: { mode: 'tofu' } }]);
    expect(plugin.targets({ ...base, tlsMode: 'ca' })[0]?.tls).toEqual({ mode: 'system' });
    expect(plugin.targets({ ...base, tlsMode: 'ca', caPem: 'PEM' })[0]?.tls).toEqual({ mode: 'ca', caPem: 'PEM' });
    expect(plugin.targets({ ...base, tlsMode: 'system' })[0]?.tls).toEqual({ mode: 'system' });
    const parse = (c: Record<string, unknown>) => plugin.config.schema.safeParse({ ...base, ...c }).success;
    expect(parse({ overdueHours: 0 })).toBe(false);
    expect(parse({ overdueHours: 168 })).toBe(true);
  });
});

describe('proxmox-backup-server test()', () => {
  it('sends PBSAPIToken with a colon and checks datastore and host rights', async () => {
    const { context, seen } = ctx({
      '/version': ok({ version: '4.1.0' }),
      '/access/permissions': ok({
        '/datastore/main': { 'Datastore.Audit': 1 },
        '/system/status': { 'Sys.Audit': 1 },
        '/datastore': { 'Datastore.Read': 1 },
      }),
    });
    const result = await plugin.test(context);
    expect(result.ok).toBe(true);
    expect(result.capabilities).toEqual([
      { id: 'version', status: 'ok', message: 'PBS 4.1.0' },
      { id: 'datastores', status: 'ok' },
      { id: 'host', status: 'ok' },
      { id: 'read-only', status: 'excessive', code: 'TOKEN_TOO_POWERFUL', message: 'Datastore.Read' },
    ]);
    expect(seen[0]?.auth).toBe('PBSAPIToken=rxf-dashboard@pbs!monitor:s3cret');
  });

  it('needs datastore rights; the host status is optional', async () => {
    const without = await plugin.test(
      ctx({ '/version': ok({ version: '2.4' }), '/access/permissions': ok({ '/system/tasks': { 'Sys.Audit': 1 } }) })
        .context,
    );
    expect(without.ok).toBe(false);
    expect(without.capabilities.map((c) => [c.id, c.status, c.code])).toEqual([
      ['version', 'unsupported', 'VERSION_UNSUPPORTED'],
      ['datastores', 'missing', 'PERM_DATASTORE'],
      ['host', 'missing', 'PERM_HOST'],
    ]);
    const none = await plugin.test(ctx({ '/version': ok({ version: '4.0' }), '/access/permissions': ok({}) }).context);
    expect(none.capabilities.at(-1)).toMatchObject({ code: 'NO_ACL' });
    const refused = await plugin.test(ctx({ '/version': { status: 401 } }).context);
    expect(refused.capabilities).toEqual([
      { id: 'connect', status: 'failed', code: 'AUTH_FAILED', message: 'the token was rejected' },
    ]);
    const tls = await plugin.test(ctx({ '/version': new PluginHttpError('TLS_SELF_SIGNED', 'x') }).context);
    expect(tls.tls?.[0]?.origin).toBe('https://192.168.2.20:8007');
  });
});

describe('proxmox-backup-server collectors', () => {
  it('reports datastores with fill level and forecast, skipping unsafe names', async () => {
    const result = await collector('datastores').run(ctx({ '/status/datastore-usage': ok(USAGE) }).context);
    expect(result.entities.map((e) => [e.externalId, e.status, e.statusReason])).toEqual([
      ['datastore/main', 'ok', undefined],
      ['datastore/offsite', 'warn', 'DATASTORE_FULL'],
      ['datastore/fast', 'crit', 'DATASTORE_FULL_SOON'],
      ['datastore/broken', 'crit', 'DATASTORE_ERROR'],
    ]);
    expect(result.entities[0]?.attrs).toMatchObject({ daysToFull: 200 });
    expect(result.metrics.map((m) => [m.entity.externalId, m.value])).toEqual([
      ['datastore/main', 50],
      ['datastore/offsite', 85],
      ['datastore/fast', 10],
    ]);
  });

  it('marks backup groups overdue after the threshold and critical after twice that', async () => {
    const last = (hoursAgo: number) => (NOW - hoursAgo * HOUR) / 1000;
    const { context, seen } = ctx({
      '/status/datastore-usage': ok([{ store: 'main', total: 1, used: 0 }]),
      '/admin/datastore/main/groups': ok([
        {
          'backup-type': 'vm',
          'backup-id': '101',
          'last-backup': last(3),
          'backup-count': 14,
          comment: 'home-assistant',
        },
        { 'backup-type': 'ct', 'backup-id': '104', 'last-backup': last(30), 'backup-count': 7 },
        { 'backup-type': 'vm', 'backup-id': '300', 'last-backup': last(60) },
        { 'backup-type': 'host', 'backup-id': 'pve' },
      ]),
    });
    const result = await collector('groups').run(context);
    expect(result.entities.map((e) => [e.externalId, e.status, e.statusReason])).toEqual([
      ['main/vm/101', 'ok', undefined],
      ['main/ct/104', 'warn', 'BACKUP_OVERDUE'],
      ['main/vm/300', 'crit', 'BACKUP_OVERDUE'],
      ['main/host/pve', 'warn', 'BACKUP_NEVER'],
    ]);
    expect(result.entities[0]?.attrs).toMatchObject({ comment: 'home-assistant', ageHours: 3, count: 14 });
    expect(seen.map((s) => s.path)).toEqual(['/status/datastore-usage', '/admin/datastore/main/groups']);
    const weekly = await collector('groups').run(
      ctx(
        {
          '/status/datastore-usage': ok([{ store: 'main' }]),
          '/admin/datastore/main/groups': ok([{ 'backup-type': 'vm', 'backup-id': '1', 'last-backup': last(60) }]),
        },
        { overdueHours: 168 },
      ).context,
    );
    expect(weekly.entities[0]?.status).toBe('ok');
  });

  it('reads the host status and skips it quietly without the right', async () => {
    const status = {
      cpu: 0.12,
      loadavg: [0.5, 0.4, 0.3],
      memory: { total: 8, used: 6 },
      root: { total: 100, used: 40 },
      uptime: 100,
    };
    const result = await collector('host').run(ctx({ '/nodes/localhost/status': ok(status) }).context);
    expect(result.entities[0]).toMatchObject({
      kind: 'Host',
      name: '192.168.2.20',
      status: 'ok',
      attrs: { cpuPct: 12, load: 0.5 },
    });
    expect(result.metrics.map((m) => [m.name, m.value])).toEqual([
      ['pbs.cpu_pct', 12],
      ['pbs.mem_pct', 75],
      ['pbs.disk_pct', 40],
    ]);
    const busy = await collector('host').run(ctx({ '/nodes/localhost/status': ok({ ...status, cpu: 0.95 }) }).context);
    expect(busy.entities[0]).toMatchObject({ status: 'warn', statusReason: 'HOST_LOAD_HIGH' });
    expect(await collector('host').run(ctx({ '/nodes/localhost/status': { status: 403 } }).context)).toEqual({
      entities: [],
      metrics: [],
    });
    await expect(
      collector('host').run(ctx({ '/nodes/localhost/status': { status: 500 } }).context),
    ).rejects.toMatchObject({
      code: 'HTTP_STATUS',
    });
  });

  it('fails runs on unexpected answers', async () => {
    await expect(
      collector('datastores').run(ctx({ '/status/datastore-usage': ok({ not: 'a list' }) }).context),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(
      collector('groups').run(
        ctx({ '/status/datastore-usage': ok([{ store: 'main' }]), '/admin/datastore/main/groups': ok('x') }).context,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(collector('host').run(ctx({ '/nodes/localhost/status': ok('x') }).context)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    await expect(
      collector('datastores').run(ctx({ '/status/datastore-usage': { status: 200, body: 'nope' } }).context),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(
      collector('datastores').run(ctx({ '/status/datastore-usage': { status: 403 } }).context),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

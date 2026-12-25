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
  const seen: { path: string; query: string; auth: string | undefined }[] = [];
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  const http: HttpClient = {
    async request(_method, url, init) {
      const { pathname, search } = new URL(url);
      const path = pathname.replace('/api2/json', '');
      seen.push({ path, query: search, auth: init?.headers?.authorization });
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
      { id: 'tasks', status: 'missing', code: 'PERM_TASKS', message: 'Audit on /system/tasks' },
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
      ['tasks', 'ok', undefined],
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
    expect(result.entities.map((e) => e.identifiers)).toEqual([
      ['pve-guest:101'],
      ['pve-guest:104'],
      ['pve-guest:300'],
      ['host:pve'],
    ]);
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

describe('proxmox-backup-server jobs', () => {
  const at = (hours: number) => (NOW + hours * HOUR) / 1000;
  const run = (verify: unknown[], prune: unknown[] = [], gc: unknown[] = []) =>
    collector('jobs').run(ctx({ '/admin/verify': ok(verify), '/admin/prune': ok(prune), '/admin/gc': ok(gc) }).context);

  it('reports the last run of verify, prune and garbage collection', async () => {
    const result = await run(
      [
        {
          id: 'v-1',
          store: 'main',
          comment: 'weekly',
          schedule: 'sat 03:00',
          'next-run': at(48),
          'last-run-state': 'OK',
          'last-run-endtime': at(-120),
          'last-run-upid': 'UPID:x',
        },
        {
          id: 'v-2',
          store: 'offsite',
          'last-run-state': 'verification failed\n- please check the log',
          'last-run-endtime': at(-3),
        },
      ],
      [
        { id: 'p-1', store: 'main', schedule: 'daily', 'last-run-state': 'mount failed', 'last-run-endtime': at(-5) },
        { id: 'p-2', store: 'main', schedule: 'daily', disable: true, 'last-run-state': 'mount failed' },
      ],
      [
        {
          store: 'main',
          upid: 'UPID:y',
          'last-run-state': 'WARNINGS: 2',
          'last-run-endtime': at(-6),
          'removed-bytes': 5,
          'pending-bytes': 7,
          'disk-bytes': 100,
          'index-data-bytes': 842,
        },
        { store: 'offsite', upid: null, 'disk-bytes': 0, 'index-data-bytes': 0 },
      ],
    );
    expect(result.entities.map((e) => [e.kind, e.externalId, e.name, e.status, e.statusReason])).toEqual([
      ['Backup', 'job/verify/v-1', 'Verify main (weekly)', 'ok', undefined],
      ['Backup', 'job/verify/v-2', 'Verify offsite', 'crit', 'JOB_FAILED'],
      ['Backup', 'job/prune/p-1', 'Prune main', 'warn', 'JOB_FAILED'],
      ['Backup', 'job/prune/p-2', 'Prune main', 'ok', undefined],
      ['Backup', 'job/gc/main', 'GC main', 'warn', 'JOB_WARNINGS'],
      ['Backup', 'job/gc/offsite', 'GC offsite', 'ok', undefined],
    ]);
    const attrs = result.entities.map((e) => e.attrs);
    expect(attrs[0]).toMatchObject({ state: 'ok', message: null, nextRun: NOW + 48 * HOUR, lastRun: NOW - 120 * HOUR });
    expect(attrs[1]).toMatchObject({ state: 'failed', message: 'verification failed - please check the log' });
    expect(attrs[3]).toMatchObject({ state: 'disabled', message: null, nextRun: null });
    expect(attrs[4]).toMatchObject({ removedBytes: 5, pendingBytes: 7, dedupFactor: 8.4 });
    expect(attrs[5]).toMatchObject({ state: 'never', dedupFactor: null });
  });

  it('leaves the state open while a job runs and warns when a run ended without a result', async () => {
    const result = await run(
      [{ id: 'v-1', store: 'main', 'last-run-upid': 'UPID:x' }],
      [{ id: 'p-1', store: 'main', 'last-run-state': 'unknown' }],
      [{ store: 'main', upid: 'UPID:y' }],
    );
    expect(result.entities.map((e) => [e.status, e.statusReason])).toEqual([
      ['unknown', 'JOB_RUNNING'],
      ['warn', 'JOB_NO_RESULT'],
      ['unknown', 'JOB_RUNNING'],
    ]);
  });

  it('does without a list an older server does not have, but not without an answer', async () => {
    const answers = { '/admin/verify': ok([]), '/admin/prune': ok([]) };
    const old = await collector('jobs').run(ctx({ ...answers, '/admin/gc': { status: 404 } }).context);
    expect(old.entities).toEqual([]);
    for (const [answer, code] of [
      [{ status: 500 }, 'HTTP_STATUS'],
      [ok('x'), 'INVALID_RESPONSE'],
    ] as const) {
      const failing = collector('jobs').run(ctx({ ...answers, '/admin/gc': answer }).context);
      await expect(failing).rejects.toMatchObject({ code });
    }
  });
});

describe('proxmox-backup-server failed tasks', () => {
  const audit = ok({ '/system/tasks': { 'Sys.Audit': false } });
  const task = (hoursAgo: number, status: string | undefined, id: string | null = 'main:vm/101') => ({
    upid: 'UPID:x',
    user: 'root@pam',
    worker_type: 'backup',
    worker_id: id,
    starttime: (NOW - hoursAgo * HOUR) / 1000 - 60,
    ...(status === undefined ? {} : { status, endtime: (NOW - hoursAgo * HOUR) / 1000 }),
  });

  it('lists them newest first, without running ones and without who started them', async () => {
    const { context, seen } = ctx({
      '/access/permissions': audit,
      '/nodes/localhost/tasks': ok([
        task(0, undefined),
        task(9, 'unknown', null),
        task(2, `connection\u0000error: ${'x'.repeat(300)}`),
        task(30, 'WARNINGS: 1'),
      ]),
    });
    const result = await collector('tasks').run(context);
    expect(result.entities).toHaveLength(1);
    const [entity] = result.entities;
    expect(entity).toMatchObject({ kind: 'Service', externalId: 'tasks', status: 'ok' });
    expect(entity?.attrs).toMatchObject({ days: 7, complete: true, more: false });
    const failed = entity?.attrs?.failed as { id: string; result: string; message: string | null }[];
    expect(failed.map((f) => [f.id, f.result])).toEqual([
      ['main:vm/101', 'failed'],
      [null, 'unknown'],
      ['main:vm/101', 'warning'],
    ]);
    expect(failed[0]?.message).toMatch(/^connection error: x+$/);
    expect(failed[0]?.message).toHaveLength(160);
    expect(JSON.stringify(entity)).not.toContain('root@pam');
    expect(seen.map((s) => s.path + s.query)).toEqual([
      '/access/permissions?path=/system/tasks',
      `/nodes/localhost/tasks?errors=true&since=${NOW / 1000 - 7 * 86_400}&limit=50`,
    ]);
  });

  it('says when the token cannot see all of them, and when there are more', async () => {
    const limited = await collector('tasks').run(
      ctx({ '/access/permissions': ok({}), '/nodes/localhost/tasks': ok([]) }).context,
    );
    expect(limited.entities[0]?.attrs).toMatchObject({ complete: false, failed: [] });
    const many = await collector('tasks').run(
      ctx({
        '/access/permissions': audit,
        '/nodes/localhost/tasks': ok(Array.from({ length: 40 }, (_, i) => task(i, 'a"'.repeat(200), 'a"'.repeat(200)))),
      }).context,
    );
    expect(many.entities[0]?.attrs).toMatchObject({ more: true });
    // The core refuses attributes above 16 KB, and then the whole run.
    expect(JSON.stringify(many.entities[0]?.attrs).length).toBeLessThan(16 * 1024);
    await expect(
      collector('tasks').run(ctx({ '/access/permissions': audit, '/nodes/localhost/tasks': ok('x') }).context),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
});

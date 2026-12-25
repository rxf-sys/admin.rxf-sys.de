import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTokenCache, type HttpClient, type NetClient, type PluginContext, PluginHttpError } from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import plugin from './index.ts';

type Config = Parameters<typeof plugin.test>[0]['config'];

const NOW = 1_800_000_000_000;
const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
const base: Config = {
  host: '192.168.2.10',
  tokenId: 'rxf-dashboard@pve!monitor',
  tokenSecret: 's3cret',
  tlsMode: 'tofu',
};

type Answer = { status: number; body: string } | PluginHttpError;

function ctx(answers: Record<string, Answer>, config: Partial<Config> = {}) {
  const seen: { url: string; auth: string | undefined }[] = [];
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  const http: HttpClient = {
    async request(_method, url, init) {
      seen.push({ url, auth: init?.headers?.authorization });
      const path = new URL(url).pathname.replace('/api2/json', '');
      const answer = answers[path];
      if (!answer) throw new Error(`no answer for ${path}`);
      if (answer instanceof PluginHttpError) throw answer;
      return { ...answer, headers: {}, durationMs: 3 };
    },
    inspectTls: async (origin) => ({
      origin,
      leafSha256: 'a'.repeat(64),
      spkiSha256: 'b'.repeat(64),
      subject: 'CN=pve',
      issuer: 'CN=Proxmox Virtual Environment',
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

const ok = (data: unknown) => ({ status: 200, body: JSON.stringify({ data }) });
const AUDITOR = { 'Sys.Audit': 1, 'VM.Audit': 1, 'Datastore.Audit': 1, 'VM.GuestAgent.Audit': 1 };

describe('proxmox-ve targets and config', () => {
  it('connects to the node on 8006 with trust on first use by default', () => {
    expect(plugin.targets(base)).toEqual([{ origin: 'https://192.168.2.10:8006', tls: { mode: 'tofu' } }]);
    expect(plugin.targets({ ...base, host: 'fd00::10', port: 443, tlsMode: 'system' })).toEqual([
      { origin: 'https://[fd00::10]:443', tls: { mode: 'system' } },
    ]);
    expect(plugin.targets({ ...base, tlsMode: 'ca', caPem: 'PEM' })[0]?.tls).toEqual({ mode: 'ca', caPem: 'PEM' });
    // `ca` without a PEM falls back to the stricter system store, never to trust on first use.
    expect(plugin.targets({ ...base, tlsMode: 'ca' })[0]?.tls).toEqual({ mode: 'system' });
  });

  it('validates host, token id and port', () => {
    const parse = (c: Record<string, unknown>) => plugin.config.schema.safeParse({ ...base, ...c }).success;
    expect(parse({})).toBe(true);
    expect(parse({ host: '-x' })).toBe(false);
    expect(parse({ host: 'fe80::1%eth0' })).toBe(false);
    expect(parse({ tokenId: 'root@pam' })).toBe(false);
    expect(parse({ port: 70_000 })).toBe(false);
    expect(parse({ tlsMode: 'off' })).toBe(false);
  });
});

describe('proxmox-ve test()', () => {
  it('reports the version and the token rights per area, and flags write rights', async () => {
    const { context, seen } = ctx({
      '/version': ok({ version: '9.1.4', release: '9.1' }),
      '/access/permissions': ok({ '/': { ...AUDITOR, 'VM.PowerMgmt': 1, 'VM.Snapshot': 1 } }),
    });
    const result = await plugin.test(context);
    expect(result.ok).toBe(true);
    expect(result.capabilities).toEqual([
      { id: 'version', status: 'ok', message: 'PVE 9.1.4' },
      { id: 'nodes', status: 'ok' },
      { id: 'guests', status: 'ok' },
      { id: 'storage', status: 'ok' },
      { id: 'power', status: 'ok' },
      { id: 'read-only', status: 'excessive', code: 'TOKEN_TOO_POWERFUL', message: 'VM.Snapshot' },
    ]);
    expect(seen[0]).toEqual({
      url: 'https://192.168.2.10:8006/api2/json/version',
      auth: 'PVEAPIToken=rxf-dashboard@pve!monitor=s3cret',
    });
  });

  it('fails without rights on guests, with a token without ACL and for old versions', async () => {
    const narrow = await plugin.test(
      ctx({
        '/version': ok({ version: '7.4-3' }),
        '/access/permissions': ok({ '/nodes': { 'Sys.Audit': 1 }, '/storage': { 'Datastore.Audit': 1 } }),
      }).context,
    );
    expect(narrow.ok).toBe(false);
    expect(narrow.capabilities.map((c) => [c.id, c.status, c.code])).toEqual([
      ['version', 'unsupported', 'VERSION_UNSUPPORTED'],
      ['nodes', 'ok', undefined],
      ['guests', 'missing', 'PERM_VMS'],
      ['storage', 'ok', undefined],
      ['power', 'missing', 'PERM_ACTIONS'],
    ]);
    const empty = await plugin.test(
      ctx({ '/version': ok({ version: '9.1.4' }), '/access/permissions': ok({}) }).context,
    );
    expect(empty.capabilities.at(-1)).toMatchObject({ status: 'failed', code: 'PRIVSEP_NO_ACL' });
  });

  it('maps a refused token and an untrusted certificate', async () => {
    const refused = await plugin.test(ctx({ '/version': { status: 401, body: '' } }).context);
    expect(refused).toEqual({
      ok: false,
      capabilities: [{ id: 'connect', status: 'failed', code: 'AUTH_FAILED', message: 'the token was rejected' }],
    });
    const selfSigned = await plugin.test(
      ctx({ '/version': new PluginHttpError('TLS_SELF_SIGNED', 'untrusted') }).context,
    );
    expect(selfSigned.ok).toBe(false);
    expect(selfSigned.tls?.[0]).toMatchObject({ origin: 'https://192.168.2.10:8006', leafSha256: 'a'.repeat(64) });
  });
});

describe('proxmox-ve collector', () => {
  const [collector] = Array.isArray(plugin.collectors) ? plugin.collectors : [];
  const run = (answers: Record<string, Answer>, config: Partial<Config> = {}) =>
    collector?.run(ctx(answers, config).context);

  it('polls every 10 s while watched and every minute otherwise', () => {
    expect(collector?.interval).toEqual({ activeMs: 10_000, backgroundMs: 60_000 });
  });

  it('turns /cluster/resources into nodes, guests and storage with usage series', async () => {
    const result = await run({ '/cluster/resources': { status: 200, body: fixture('cluster-resources.json') } });
    const byId = new Map(result?.entities.map((e) => [e.externalId, e]));
    expect([...byId.keys()]).toEqual([
      'node/pve',
      'node/pve2',
      'qemu/101',
      'lxc/104',
      'qemu/201',
      'qemu/300',
      'lxc/105',
      'storage/pve/local',
      'storage/pve/local-lvm',
      'storage/nas',
      'storage/pve/backup',
    ]);
    expect(byId.get('node/pve')).toMatchObject({ kind: 'Host', status: 'ok', attrs: { cpus: 16, cpuPct: 7.1 } });
    expect(byId.get('node/pve2')).toMatchObject({ status: 'crit', statusReason: 'NODE_OFFLINE' });
    expect(byId.get('qemu/101')).toMatchObject({
      kind: 'Guest',
      name: 'home-assistant',
      status: 'ok',
      attrs: { type: 'qemu', vmid: 101, state: 'running', cpuPct: 3.1, tags: ['smart-home', 'prod'] },
    });
    expect(byId.get('qemu/101')?.identifiers).toEqual(['pve-guest:101', 'host:home-assistant']);
    expect(byId.get('node/pve')?.identifiers).toEqual(['host:pve']);
    expect(byId.get('qemu/201')).toMatchObject({ status: 'ok', attrs: { state: 'stopped', cpuPct: null } });
    expect(byId.get('qemu/300')).toMatchObject({ status: 'unknown', statusReason: 'NODE_OFFLINE' });
    expect(byId.get('lxc/105')).toMatchObject({ status: 'warn', statusReason: 'GUEST_PAUSED' });
    expect(byId.get('storage/pve/local-lvm')).toMatchObject({ status: 'warn', statusReason: 'STORAGE_FULL' });
    expect(byId.get('storage/nas')).toMatchObject({ kind: 'StoragePool', name: 'nas', attrs: { shared: true } });
    expect(byId.get('storage/pve/backup')).toMatchObject({ status: 'crit', statusReason: 'STORAGE_UNAVAILABLE' });

    const metric = (id: string, name: string) =>
      result?.metrics.find((m) => m.entity.externalId === id && m.name === name)?.value;
    // Memory above the limit (PVE 9 guest view) is capped at 100 %.
    expect(metric('lxc/104', 'pve.mem_pct')).toBe(100);
    expect(metric('lxc/104', 'pve.cpu_pct')).toBe(95);
    expect(metric('node/pve', 'pve.mem_pct')).toBe(41.5);
    expect(metric('qemu/201', 'pve.cpu_pct')).toBeUndefined();
    expect(metric('qemu/300', 'pve.cpu_pct')).toBeUndefined();
    expect(result?.metrics.every((m) => m.ts === NOW)).toBe(true);
  });

  it('shows templates on request and flags high node load', async () => {
    const shown = await run(
      { '/cluster/resources': { status: 200, body: fixture('cluster-resources.json') } },
      { hideTemplates: false },
    );
    expect(shown?.entities.some((e) => e.externalId === 'qemu/9000')).toBe(true);
    const busy = await run({
      '/cluster/resources': ok([
        { id: 'node/a', type: 'node', node: 'a', status: 'online', cpu: 0.97 },
        { id: 'node/b', type: 'node', node: 'b', status: 'online', cpu: 0.1, mem: 95, maxmem: 100 },
        { id: 'node/c', type: 'node', node: 'c', status: 'unknown' },
      ]),
    });
    expect(busy?.entities.map((e) => [e.status, e.statusReason])).toEqual([
      ['warn', 'NODE_CPU_HIGH'],
      ['warn', 'NODE_MEM_HIGH'],
      ['unknown', undefined],
    ]);
  });

  it('fails the run on API errors without quoting the answer', async () => {
    await expect(run({ '/cluster/resources': { status: 403, body: 'secret detail' } })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    await expect(run({ '/cluster/resources': { status: 596, body: '' } })).rejects.toMatchObject({
      code: 'NODE_PROXY_FAILED',
    });
    await expect(run({ '/cluster/resources': { status: 500, body: '' } })).rejects.toMatchObject({
      code: 'HTTP_STATUS',
    });
    await expect(run({ '/cluster/resources': { status: 200, body: '<html>' } })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    await expect(run({ '/cluster/resources': { status: 200, body: '[]' } })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    await expect(run({ '/cluster/resources': ok([{ nope: true }]) })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
});

describe('proxmox-ve failed tasks', () => {
  const list = Array.isArray(plugin.collectors) ? plugin.collectors : [];
  const run = (answers: Record<string, Answer>) => {
    const { context, seen } = ctx(answers);
    const found = list.find((c) => c.id === 'tasks');
    if (!found) throw new Error('no tasks collector');
    return found.run(context).then((result) => ({ attrs: result.entities[0]?.attrs, result, seen }));
  };
  const nodes = (...names: [string, string][]) =>
    ok(names.map(([node, status]) => ({ id: `node/${node}`, type: 'node', node, status })));
  const task = (minutesAgo: number, type: string, status?: string, id = '104') => ({
    upid: 'UPID:x',
    user: 'root@pam',
    type,
    id,
    endtime: NOW / 1000 - minutesAgo * 60,
    ...(status === undefined ? {} : { status }),
  });

  it('merges the nodes, newest first, without who started a task', async () => {
    const { attrs, result, seen } = await run({
      '/cluster/resources': nodes(['pve1', 'online'], ['pve2', 'online'], ['pve3', 'offline'], ['../x', 'online']),
      '/nodes/pve1/tasks': ok([
        task(90, 'vzdump', 'job errors', ''),
        task(5, 'qmstart', 'unexpected status'),
        task(1, 'vzstart', 'OK'),
      ]),
      '/nodes/pve2/tasks': ok([task(30, 'vzdump', 'WARNINGS: 1')]),
    });
    expect(result.entities).toMatchObject([{ kind: 'Service', externalId: 'tasks', status: 'ok' }]);
    expect(attrs).toEqual({
      days: 7,
      nodes: 3,
      skipped: ['pve3'],
      more: false,
      failed: [
        { node: 'pve1', type: 'qmstart', id: '104', endedAt: NOW - 5 * 60_000, result: 'unknown', message: null },
        { node: 'pve2', type: 'vzdump', id: '104', endedAt: NOW - 30 * 60_000, result: 'warning', message: null },
        { node: 'pve1', type: 'vzdump', id: null, endedAt: NOW - 90 * 60_000, result: 'failed', message: 'job errors' },
      ],
    });
    expect(seen.map((s) => s.url.split('/api2/json')[1])).toEqual([
      '/cluster/resources?type=node',
      `/nodes/pve1/tasks?errors=1&since=${NOW / 1000 - 7 * 86_400}&limit=26`,
      `/nodes/pve2/tasks?errors=1&since=${NOW / 1000 - 7 * 86_400}&limit=26`,
    ]);
  });

  it('keeps the newest that fit, and goes on without a node that does not answer', async () => {
    const { attrs } = await run({
      '/cluster/resources': nodes(['pve1', 'online'], ['pve2', 'online']),
      '/nodes/pve1/tasks': ok(
        Array.from({ length: 31 }, (_, i) => task(i, 'vzdump', 'a"'.repeat(200), 'a"'.repeat(200))),
      ),
      '/nodes/pve2/tasks': { status: 595, body: '' },
    });
    expect(attrs).toMatchObject({ more: true, skipped: ['pve2'] });
    expect(attrs?.failed).toHaveLength(25);
    // The core refuses attributes above 16 KB, and then the whole run.
    expect(JSON.stringify(attrs).length).toBeLessThan(16 * 1024);
  });

  it('fails on other errors and unexpected answers', async () => {
    const online = nodes(['pve1', 'online']);
    for (const [answers, code] of [
      [{ '/cluster/resources': ok('x') }, 'INVALID_RESPONSE'],
      [{ '/cluster/resources': online, '/nodes/pve1/tasks': ok('x') }, 'INVALID_RESPONSE'],
      [{ '/cluster/resources': online, '/nodes/pve1/tasks': { status: 500, body: '' } }, 'HTTP_STATUS'],
    ] as const) {
      await expect(run(answers)).rejects.toMatchObject({ code });
    }
  });
});

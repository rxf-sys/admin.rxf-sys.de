import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { defineConfig, defineServerPlugin, field, originOf, PluginHttpError, type PluginManifest } from '@rxf/sdk';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { buildApp } from '../app.ts';
import { auditEvents, users } from '../db/schema.ts';
import type { RegisteredPlugin } from '../plugins.generated.ts';
import { elevate, type SignedInClient, signedInAdmin, type TestApp, testApp, testMasterKey } from '../test-support.ts';

let device: Server;
let deviceUrl: string;
const deviceCalls: string[] = [];

beforeAll(async () => {
  device = createServer((req, res) => {
    deviceCalls.push(`${req.method} ${req.url}`);
    res.end('ok');
  });
  await new Promise<void>((resolve) => device.listen(0, '127.0.0.1', resolve));
  deviceUrl = `http://127.0.0.1:${(device.address() as AddressInfo).port}`;
});

afterAll(() => {
  device.close();
});

const manifest: PluginManifest = {
  id: 'fixture',
  name: { de: 'Fixture', en: 'Fixture' },
  description: { de: 'Test', en: 'Test' },
  version: '0.1.0',
  core: '^2.0.0',
  icon: 'box',
  category: 'monitoring',
  multiInstance: true,
};

let release: () => void = () => {};

const fixture = defineServerPlugin({
  config: defineConfig({ url: field(z.string(), { label: { de: 'URL', en: 'URL' }, adminOnly: true }) }),
  targets: (cfg) => [{ origin: originOf(cfg.url), tls: { mode: 'system' } }],
  allowBlockedAddresses: () => true,
  requests: { collect: [{ method: 'GET', path: '/**' }] },
  test: async () => ({ ok: true, capabilities: [] }),
  actions: [
    {
      id: 'instance.ping',
      label: { de: 'Ping', en: 'Ping' },
      risk: 'low',
      role: 'operator',
      target: null,
      async run(ctx) {
        ctx.progress(50);
        ctx.refresh();
        return { message: 'pong\nsecond line' };
      },
    },
    {
      id: 'service.restart',
      label: { de: 'Neu starten', en: 'Restart' },
      risk: 'medium',
      role: 'operator',
      target: 'Service',
      params: z.object({ delayS: z.optional(z.number().check(z.int(), z.minimum(0), z.maximum(60))) }),
      requests: [{ method: 'POST', path: '/services/*/restart' }],
      async run(ctx, target, params) {
        await ctx.http.request('POST', `${ctx.config.url}services/${target?.externalId}/restart`);
        // The collectors' GET rule does not carry over to actions (ADR 0008, T9).
        await ctx.http.request('GET', `${ctx.config.url}status`).catch((error: PluginHttpError) => {
          deviceCalls.push(`refused ${error.code}`);
        });
        return { message: `restarted after ${params.delayS ?? 0} s` };
      },
    },
    {
      id: 'box.wipe',
      label: { de: 'Löschen', en: 'Wipe' },
      risk: 'high',
      role: 'operator',
      cutsAccess: true,
      target: null,
      run: async () => ({ message: 'wiped' }),
    },
    {
      id: 'slow.thing',
      label: { de: 'Langsam', en: 'Slow' },
      risk: 'low',
      role: 'operator',
      target: null,
      timeoutMs: 50,
      run: () => new Promise(() => {}),
    },
    {
      id: 'held.thing',
      label: { de: 'Wartet', en: 'Waits' },
      risk: 'low',
      role: 'operator',
      target: null,
      run: (ctx) =>
        new Promise((resolve, reject) => {
          release = () => resolve({});
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    },
    {
      id: 'coded.thing',
      label: { de: 'Code', en: 'Code' },
      risk: 'low',
      role: 'operator',
      target: null,
      run: async () => {
        throw Object.assign(new Error('task said no'), { code: 'TASK_FAILED' });
      },
    },
    {
      id: 'odd.thing',
      label: { de: 'Seltsam', en: 'Odd' },
      risk: 'low',
      role: 'operator',
      target: null,
      run: async () => {
        throw Object.assign(new Error('x'), { code: 'not a code; DROP TABLE' });
      },
    },
    {
      id: 'broken.thing',
      label: { de: 'Kaputt', en: 'Broken' },
      risk: 'low',
      role: 'operator',
      target: null,
      run: async () => {
        throw new PluginHttpError('CONNECTION_REFUSED', 'device said no to token abc');
      },
    },
  ],
});

const registry: RegisteredPlugin[] = [{ manifest, load: async () => ({ default: fixture as never }) }];

describe('plugin actions', () => {
  let t: TestApp;
  let app: FastifyInstance;
  let admin: SignedInClient;
  let instanceId: string;

  const headers = () => ({ cookie: `__Host-rxf_session=${admin.token}`, 'x-csrf-token': admin.csrf });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    app.inject(
      payload === undefined ? { method, url, headers: headers() } : { method, url, headers: headers(), payload },
    );
  const run = (actionId: string, body: object = {}) =>
    call('POST', `/api/instances/${instanceId}/actions/${actionId}/run`, body);
  const code = async (res: Promise<{ json(): { error?: { code?: string } } }>) => (await res).json().error?.code;
  const setRole = (role: 'viewer' | 'operator' | 'admin') => t.database.db.update(users).set({ role }).run();
  const enable = async (...ids: string[]) => {
    await elevate(t, admin);
    const res = await call('PUT', `/api/instances/${instanceId}/actions`, { enabled: ids });
    expect(res.statusCode).toBe(200);
    // Lets the re-auth window run out again, so each test elevates on purpose.
    t.clock.now += 11 * 60_000;
  };
  const finished = async (runId: string) => {
    let body: Record<string, unknown> = {};
    await vi.waitFor(async () => {
      body = (await call('GET', `/api/action-runs/${runId}`)).json();
      expect(body.status).not.toBe('running');
    });
    return body;
  };
  const audits = (event: string) =>
    t.database.db
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => row.event === event);
  const addService = (name: string) =>
    (
      t.database.sqlite
        .prepare(
          "INSERT INTO entities (instance_id, kind, external_id, collector_id, name, status, attrs_json, updated_at) VALUES (?, 'Service', ?, 'c', ?, 'ok', '{}', 0) RETURNING id",
        )
        .get(instanceId, name, name) as { id: number }
    ).id;

  beforeEach(async () => {
    deviceCalls.length = 0;
    t = testApp(undefined, registry);
    app = t.app;
    admin = await signedInAdmin(t);
    await elevate(t, admin);
    const created = await call('POST', '/api/instances', {
      pluginId: 'fixture',
      name: 'Box',
      config: { url: `${deviceUrl}/` },
    });
    instanceId = created.json().id;
    expect((await call('POST', `/api/instances/${instanceId}/activate`)).statusCode).toBe(200);
    t.clock.now += 11 * 60_000;
  });

  afterEach(async () => {
    await app.close();
  });

  it('lists actions, all off by default, with high forcing the admin role', async () => {
    setRole('viewer');
    const res = await call('GET', `/api/instances/${instanceId}/actions`);
    expect(res.statusCode).toBe(200);
    const wipe = res.json().actions.find((a: { id: string }) => a.id === 'box.wipe');
    expect(wipe).toMatchObject({ risk: 'high', role: 'admin', cutsAccess: true, enabled: false, target: null });
    expect(res.json().actions.every((a: { enabled: boolean }) => !a.enabled)).toBe(true);
  });

  it('enabling needs an admin with a fresh re-authentication and is audited', async () => {
    const put = (enabled: string[]) => call('PUT', `/api/instances/${instanceId}/actions`, { enabled });
    expect(await code(put(['instance.ping']))).toBe('REAUTH_REQUIRED');
    await elevate(t, admin);
    expect(await code(put(['nope']))).toBe('ACTION_NOT_FOUND');
    const res = await put(['instance.ping', 'box.wipe']);
    const enabled = res.json().actions.filter((a: { enabled: boolean }) => a.enabled);
    expect(enabled.map((a: { id: string }) => a.id)).toEqual(['instance.ping', 'box.wipe']);
    await put(['box.wipe']);
    expect(audits('instance.actions_changed').at(-1)?.detailsJson).toBe(
      JSON.stringify({ enabled: [], disabled: ['instance.ping'] }),
    );
    setRole('operator');
    expect((await put([])).statusCode).toBe(403);
  });

  it('runs an enabled action as a job with progress and an audit row', async () => {
    expect(await code(run('instance.ping'))).toBe('ACTION_DISABLED');
    await enable('instance.ping');
    setRole('operator');
    const started = await run('instance.ping');
    expect(started.statusCode).toBe(202);
    const done = await finished(started.json().id);
    expect(done).toMatchObject({ status: 'succeeded', progress: 100, message: 'pong second line', errorCode: null });
    const audit = audits('action.run').at(-1);
    expect(audit).toMatchObject({ result: 'success', instanceId });
    expect(JSON.parse(audit?.detailsJson ?? '{}')).toMatchObject({
      actionId: 'instance.ping',
      risk: 'low',
      target: null,
    });
    expect(audits('action.run').find((row) => row.result === 'denied')).toBeTruthy();
    setRole('viewer');
    expect((await run('instance.ping')).statusCode).toBe(403);
  });

  it('checks the target and parameters and gives the action only its own requests', async () => {
    await enable('service.restart', 'instance.ping');
    const web = addService('web');
    expect(await code(run('service.restart'))).toBe('TARGET_INVALID');
    expect(await code(run('service.restart', { entityId: 999 }))).toBe('TARGET_INVALID');
    expect(await code(run('instance.ping', { entityId: web }))).toBe('TARGET_INVALID');
    expect((await run('service.restart', { entityId: web, params: { delayS: 99 } })).json().error).toMatchObject({
      code: 'INVALID_PARAMS',
      details: { issues: ['delayS'] },
    });
    const started = await run('service.restart', { entityId: web, params: { delayS: 5 } });
    const done = await finished(started.json().id);
    expect(done).toMatchObject({
      status: 'succeeded',
      message: 'restarted after 5 s',
      targetName: 'web',
      entityId: web,
    });
    expect(deviceCalls).toEqual(['POST /services/web/restart', 'refused REQUEST_NOT_ALLOWED']);
  });

  it('high risk needs an admin, a fresh re-authentication and the typed target name', async () => {
    await enable('box.wipe');
    setRole('operator');
    expect(await code(run('box.wipe', { confirm: 'Box' }))).toBe('FORBIDDEN');
    setRole('admin');
    expect(await code(run('box.wipe', { confirm: 'Box' }))).toBe('REAUTH_REQUIRED');
    await elevate(t, admin);
    expect(await code(run('box.wipe', { confirm: 'box' }))).toBe('CONFIRMATION_MISMATCH');
    const started = await run('box.wipe', { confirm: 'Box' });
    expect(started.statusCode).toBe(202);
    expect(await finished(started.json().id)).toMatchObject({ status: 'succeeded', message: 'wiped' });
  });

  it('records timeouts and device errors by code, without their messages', async () => {
    await enable('slow.thing', 'broken.thing');
    expect(await finished((await run('slow.thing')).json().id)).toMatchObject({
      status: 'failed',
      errorCode: 'TIMEOUT',
      message: null,
    });
    expect(await finished((await run('broken.thing')).json().id)).toMatchObject({
      status: 'failed',
      errorCode: 'CONNECTION_REFUSED',
    });
    await enable('slow.thing', 'broken.thing', 'coded.thing', 'odd.thing');
    expect(await finished((await run('coded.thing')).json().id)).toMatchObject({ errorCode: 'TASK_FAILED' });
    expect(await finished((await run('odd.thing')).json().id)).toMatchObject({ errorCode: 'ACTION_FAILED' });
    const audit = audits('action.run').find(
      (row) => row.detailsJson.includes('broken.thing') && row.result === 'failure',
    );
    expect(audit?.result).toBe('failure');
    expect(audit?.detailsJson).not.toContain('token abc');
  });

  it('runs one job per target at a time and marks jobs cut off by a shutdown', async () => {
    await enable('held.thing');
    const first = await run('held.thing');
    expect(first.statusCode).toBe(202);
    expect(await code(run('held.thing'))).toBe('ACTION_RUNNING');
    release();
    expect(await finished(first.json().id)).toMatchObject({ status: 'succeeded' });

    const cut = await run('held.thing');
    await app.close();
    const row = t.database.sqlite
      .prepare('SELECT status, error_code AS code FROM action_runs WHERE id = ?')
      .get(cut.json().id);
    expect(row).toEqual({ status: 'failed', code: 'INTERRUPTED' });
  });

  it('refuses actions on paused instances and unknown runs', async () => {
    await enable('instance.ping');
    await call('POST', `/api/instances/${instanceId}/pause`);
    expect(await code(run('instance.ping'))).toBe('INVALID_STATE');
    expect((await run('nope')).statusCode).toBe(404);
    expect((await call('GET', '/api/action-runs/00000000-0000-0000-0000-000000000000')).statusCode).toBe(404);
  });
});

describe('interrupted runs from a previous process', () => {
  it('are marked failed when the app starts', async () => {
    const t = testApp(undefined, registry);
    const admin = await signedInAdmin(t);
    await elevate(t, admin);
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/instances',
      headers: { cookie: `__Host-rxf_session=${admin.token}`, 'x-csrf-token': admin.csrf },
      payload: { pluginId: 'fixture', name: 'Box', config: { url: `${deviceUrl}/` } },
    });
    t.database.sqlite
      .prepare(
        "INSERT INTO action_runs (id, instance_id, action_id, status, started_at) VALUES ('r1', ?, 'x', 'running', 1)",
      )
      .run(created.json().id);
    await t.app.close();

    const again = buildApp({
      version: 't',
      database: t.database,
      masterKey: testMasterKey(),
      collectors: false,
      plugins: registry,
    });
    await again.ready();
    expect(
      t.database.sqlite.prepare("SELECT status, error_code AS code FROM action_runs WHERE id = 'r1'").get(),
    ).toEqual({ status: 'failed', code: 'INTERRUPTED' });
    await again.close();
  });
});

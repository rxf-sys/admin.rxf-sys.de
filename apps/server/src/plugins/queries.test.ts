import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import {
  CredentialsRejectedError,
  defineConfig,
  defineServerPlugin,
  field,
  originOf,
  type PluginManifest,
} from '@rxf/sdk';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { Scheduler } from '../collect/scheduler.ts';
import { auditEvents, sessions, users } from '../db/schema.ts';
import type { RegisteredPlugin } from '../plugins.generated.ts';
import { elevate, type SignedInClient, signedInAdmin, type TestApp, testApp } from '../test-support.ts';

let device: Server;
let deviceUrl: string;
const deviceCalls: string[] = [];

beforeAll(async () => {
  device = createServer((req, res) => {
    deviceCalls.push(`${req.method} ${req.url}`);
    res.end('private line');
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

const result = z.object({ text: z.string() });

/** Calls of `service.held`, which ignores its signal and answers when told to. */
const held: { release: () => void; signal: AbortSignal }[] = [];
const waiting = (count: number) => vi.waitFor(() => expect(held).toHaveLength(count));

const fixture = defineServerPlugin({
  config: defineConfig({ url: field(z.string(), { label: { de: 'URL', en: 'URL' }, adminOnly: true }) }),
  targets: (cfg) => [{ origin: originOf(cfg.url), tls: { mode: 'system' } }],
  allowBlockedAddresses: () => true,
  requests: { collect: [{ method: 'GET', path: '/**' }] },
  test: async () => ({ ok: true, capabilities: [] }),
  queries: {
    'service.log': {
      role: 'operator',
      target: 'Service',
      requests: [{ method: 'GET', path: '/logs/*' }],
      result,
      async run(ctx, target) {
        const { body } = await ctx.http.request('GET', `${ctx.config.url}logs/${target.externalId}`);
        return { text: body, env: 'PASSWORD=hunter2' };
      },
    },
    // Covered by the collectors' rules, but not by its own.
    'service.stray': {
      role: 'operator',
      target: 'Service',
      requests: [{ method: 'GET', path: '/logs/*' }],
      result,
      run: async (ctx) => ({ text: (await ctx.http.request('GET', `${ctx.config.url}config`)).body }),
    },
    'service.secret': {
      role: 'admin',
      target: 'Service',
      requests: [],
      result,
      run: async () => ({ text: 'for admins' }),
    },
    'service.broken': {
      role: 'operator',
      target: 'Service',
      requests: [],
      result,
      run: async () => {
        throw new Error('the device said hunter2');
      },
    },
    'service.rejected': {
      role: 'operator',
      target: 'Service',
      requests: [],
      result,
      run: async () => {
        throw new CredentialsRejectedError('AUTH_INVALID', 'wrong password hunter2');
      },
    },
    'service.held': {
      role: 'operator',
      target: 'Service',
      requests: [],
      result,
      run: (ctx) =>
        new Promise((resolve) => {
          held.push({ release: () => resolve({ text: 'late' }), signal: ctx.signal });
        }),
    },
    'service.odd': { role: 'operator', target: 'Service', requests: [], result, run: async () => ({ text: 7 }) },
    'service.huge': {
      role: 'operator',
      target: 'Service',
      requests: [],
      result,
      run: async () => ({ text: 'x'.repeat(600 * 1024) }),
    },
  },
});

const registry: RegisteredPlugin[] = [{ manifest, load: async () => ({ default: fixture as never }) }];

describe('plugin queries', () => {
  let t: TestApp;
  let app: FastifyInstance;
  let admin: SignedInClient;
  let instanceId: string;
  let service: number;
  let logged = '';

  const headers = () => ({ cookie: `__Host-rxf_session=${admin.token}`, 'x-csrf-token': admin.csrf });
  const post = (url: string, payload?: object) =>
    app.inject({ method: 'POST', url, headers: headers(), ...(payload ? { payload } : {}) });
  const query = (queryId: string, entityId = service) =>
    post(`/api/instances/${instanceId}/queries/${queryId}`, { entityId });
  const setRole = (role: 'viewer' | 'operator' | 'admin') => t.database.db.update(users).set({ role }).run();
  const audits = () =>
    t.database.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.event, 'instance.queried'))
      .all()
      .map((row) => ({ result: row.result, userId: row.actorUserId, details: JSON.parse(row.detailsJson ?? '{}') }));
  const addEntity = (kind: string, name: string, owner = instanceId) =>
    (
      t.database.sqlite
        .prepare(
          "INSERT INTO entities (instance_id, kind, external_id, collector_id, name, status, attrs_json, updated_at) VALUES (?, ?, ?, 'c', ?, 'ok', '{}', 0) RETURNING id",
        )
        .get(owner, kind, name, name) as { id: number }
    ).id;
  const addInstance = async () => {
    const created = await post('/api/instances', {
      pluginId: 'fixture',
      name: 'Box',
      config: { url: `${deviceUrl}/` },
    });
    const { id } = created.json();
    expect((await post(`/api/instances/${id}/activate`)).statusCode).toBe(200);
    return id as string;
  };

  beforeEach(async () => {
    deviceCalls.length = 0;
    held.length = 0;
    logged = '';
    const stream = new Writable({
      write(chunk, _encoding, done) {
        logged += String(chunk);
        done();
      },
    });
    t = testApp(undefined, registry, { logger: { level: 'debug', stream } });
    app = t.app;
    admin = await signedInAdmin(t);
    await elevate(t, admin);
    instanceId = await addInstance();
    service = addEntity('Service', 'web');
    setRole('operator');
  });

  afterEach(async () => {
    await app.close();
  });

  it('answers an operator with the fields of the schema and audits it without the content', async () => {
    const res = await query('service.log');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: { text: 'private line' } });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(deviceCalls).toEqual(['GET /logs/web']);
    expect(audits()).toEqual([
      { result: 'success', userId: expect.any(Number), details: { queryId: 'service.log', target: 'web' } },
    ]);
    expect(logged).not.toContain('private line');
  });

  it('refuses viewers, a role below the one of the query, and requests without the CSRF token', async () => {
    const denied = await query('service.secret');
    expect([denied.statusCode, denied.json().error.code]).toEqual([403, 'FORBIDDEN']);
    expect(audits()).toMatchObject([{ result: 'denied', details: { queryId: 'service.secret' } }]);
    const { cookie } = headers();
    const url = `/api/instances/${instanceId}/queries/service.log`;
    const forged = await app.inject({ method: 'POST', url, headers: { cookie }, payload: { entityId: service } });
    expect(forged.json().error.code).toBe('CSRF_TOKEN_INVALID');
    expect((await app.inject({ method: 'POST', url, payload: { entityId: service } })).statusCode).toBe(401);
    setRole('viewer');
    expect((await query('service.log')).statusCode).toBe(403);
    expect(deviceCalls).toEqual([]);
    setRole('admin');
    expect((await query('service.secret')).json()).toEqual({ result: { text: 'for admins' } });
  });

  it('takes only entities of the kind and the instance, known queries and active instances', async () => {
    const codeOf = async (queryId: string, entityId?: number) => (await query(queryId, entityId)).json().error.code;
    expect(await codeOf('service.log', addEntity('Host', 'pve'))).toBe('TARGET_INVALID');
    expect(await codeOf('service.log', 9999)).toBe('TARGET_INVALID');
    setRole('admin');
    const other = await addInstance();
    expect(await codeOf('service.log', addEntity('Service', 'foreign', other))).toBe('TARGET_INVALID');
    expect(await codeOf('service.nope')).toBe('QUERY_NOT_FOUND');
    expect(await codeOf('constructor')).toBe('QUERY_NOT_FOUND');
    expect((await post(`/api/instances/${instanceId}/pause`)).statusCode).toBe(200);
    expect(await codeOf('service.log')).toBe('INVALID_STATE');
    expect(deviceCalls).toEqual([]);
  });

  it('does not try credentials the device has already rejected', async () => {
    const health = vi.spyOn(Scheduler.prototype, 'health').mockReturnValue('credentials-rejected');
    const res = await query('service.log');
    health.mockRestore();
    expect([res.statusCode, res.json().error.code]).toEqual([409, 'CREDENTIALS_REJECTED']);
    expect(deviceCalls).toEqual([]);
    expect(audits()).toMatchObject([{ result: 'failure', details: { code: 'CREDENTIALS_REJECTED' } }]);
  });

  it('tells the scheduler about credentials the device rejects', async () => {
    const report = vi.fn();
    const reporter = vi.spyOn(Scheduler.prototype, 'reporter').mockReturnValue(report);
    const res = await query('service.rejected');
    reporter.mockRestore();
    expect([res.statusCode, res.json().error.code]).toEqual([502, 'AUTH_INVALID']);
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.any(CredentialsRejectedError));
    expect(logged).not.toContain('hunter2');
  });

  it('asks a weak device one thing at a time', async () => {
    fixture.maxConcurrent = 1;
    try {
      const running = query('service.held');
      await waiting(1);
      expect((await query('service.held')).json().error.code).toBe('QUERY_BUSY');
      held[0]?.release();
      expect((await running).statusCode).toBe(200);
    } finally {
      delete fixture.maxConcurrent;
    }
  });

  it('refuses more than three queries at a time for one account instead of queueing them', async () => {
    const running = [1, 2, 3].map(() => query('service.held'));
    await waiting(3);
    const busy = await query('service.held');
    expect([busy.statusCode, busy.json().error.code]).toEqual([429, 'QUERY_BUSY']);
    expect(held).toHaveLength(3);
    for (const { release } of held) release();
    for (const res of await Promise.all(running)) expect(res.json()).toEqual({ result: { text: 'late' } });
    expect((await query('service.log')).statusCode).toBe(200);
  });

  it('gives nothing to a session that ended while the device answered', async () => {
    const running = query('service.held');
    await waiting(1);
    t.database.db.delete(sessions).run();
    held[0]?.release();
    const res = await running;
    expect([res.statusCode, res.json().error.code]).toEqual([401, 'UNAUTHENTICATED']);
    expect(res.body).not.toContain('late');
    expect(audits()).toMatchObject([{ result: 'failure', details: { code: 'UNAUTHENTICATED' } }]);
  });

  it('frees the slot when time is up, even if the plugin ignores it', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(20));
    for (let i = 0; i < 4; i += 1) {
      const res = await query('service.held');
      expect([res.statusCode, res.json().error.code]).toEqual([502, 'TIMEOUT']);
    }
    expect(held.every(({ signal }) => signal.aborted)).toBe(true);
    spy.mockRestore();
  });

  it('stops when the browser goes away', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const leave = new AbortController();
    const url = `http://127.0.0.1:${port}/api/instances/${instanceId}/queries/service.held`;
    const request = fetch(url, {
      method: 'POST',
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ entityId: service }),
      signal: leave.signal,
    }).catch(() => 'left');
    await waiting(1);
    leave.abort();
    expect(await request).toBe('left');
    await vi.waitFor(() => expect(held[0]?.signal.aborted).toBe(true));
    await vi.waitFor(() => expect(audits()).toMatchObject([{ result: 'failure' }]));
  });

  it('limits a query to its own requests', async () => {
    const res = await query('service.stray');
    expect([res.statusCode, res.json().error.code]).toEqual([502, 'REQUEST_NOT_ALLOWED']);
    expect(deviceCalls).toEqual([]);
  });

  it('reports failures by code only, in the answer, the log and the audit log', async () => {
    for (const [queryId, code] of [
      ['service.broken', 'QUERY_FAILED'],
      ['service.odd', 'INVALID_RESULT'],
      ['service.huge', 'INVALID_RESULT'],
    ] as const) {
      const res = await query(queryId);
      expect([res.statusCode, res.json().error.code]).toEqual([502, code]);
      expect(res.body).not.toContain('hunter2');
      expect(audits().at(-1)).toMatchObject({ result: 'failure', details: { queryId, code } });
    }
    expect(logged).toContain('QUERY_FAILED');
    expect(logged).not.toContain('hunter2');
  });
});

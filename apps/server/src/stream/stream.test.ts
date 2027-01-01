import { get, type IncomingMessage } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { type CollectResult, defineConfig, defineServerPlugin, field } from '@rxf/sdk';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import * as OTPAuth from 'otpauth';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as z from 'zod/mini';
import { createSession } from '../auth/sessions.ts';
import type { Scheduler } from '../collect/scheduler.ts';
import { users } from '../db/schema.ts';
import type { RegisteredPlugin } from '../plugins.generated.ts';
import {
  elevate,
  type SignedInClient,
  sessionTokenFrom,
  signedInAdmin,
  type TestApp,
  testApp,
} from '../test-support.ts';
import { EventBus } from './bus.ts';
import { registerStreamRoutes } from './routes.ts';

let collected: CollectResult;
let runs = 0;

const fake = defineServerPlugin({
  config: defineConfig({ label: field(z.string(), { label: { de: 'L', en: 'L' } }) }),
  targets: () => [],
  requests: { collect: [] },
  test: async () => ({ ok: true, capabilities: [] }),
  collectors: [
    {
      id: 'main',
      interval: { activeMs: 60_000, backgroundMs: 600_000 },
      timeoutMs: 1_000,
      run: async () => {
        runs += 1;
        return collected;
      },
    },
  ],
});

const registry: RegisteredPlugin[] = [
  {
    manifest: {
      id: 'fake',
      name: { de: 'Fake', en: 'Fake' },
      description: { de: 'x', en: 'x' },
      version: '0.1.0',
      core: '^2.0.0',
      icon: 'box',
      category: 'monitoring',
      multiInstance: true,
    },
    load: async () => ({ default: fake as never }),
  },
];

let t: TestApp;
let admin: SignedInClient;
let base: string;

const headers = (client: SignedInClient) => ({
  cookie: `__Host-rxf_session=${client.token}`,
  'x-csrf-token': client.csrf,
});

beforeEach(async () => {
  runs = 0;
  collected = {
    entities: [{ kind: 'Service', externalId: 'web', name: 'Web', status: 'ok', attrs: { endpoint: 'https://web/' } }],
    metrics: [{ entity: { kind: 'Service', externalId: 'web' }, name: 'uptime.response_ms', unit: 'ms', value: 42 }],
  };
  t = testApp(undefined, registry, { collectors: true, heartbeatMs: 40 });
  admin = await signedInAdmin(t);
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await t.app.close();
  t.database.sqlite.close();
});

/** Opens the event stream and collects frames until the test is done with it. */
function openStream(client: SignedInClient) {
  let body = '';
  let response: IncomingMessage | undefined;
  const request = get(`${base}/api/stream`, { headers: { cookie: headers(client).cookie } }, (res) => {
    response = res;
    res.setEncoding('utf8');
    res.on('data', (chunk: string) => {
      body += chunk;
    });
    res.on('error', () => {});
  });
  request.on('error', () => {});
  return {
    get body() {
      return body;
    },
    get response() {
      return response;
    },
    events: () =>
      body
        .split('\n\n')
        .filter((block) => block.includes('event: '))
        .map((block) => ({
          type: /^event: (.+)$/m.exec(block)?.[1] as string,
          data: JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? 'null'),
        })),
    close: () => request.destroy(),
  };
}

async function createActiveInstance(): Promise<string> {
  await elevate(t, admin);
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/instances',
    headers: headers(admin),
    payload: { pluginId: 'fake', name: 'Fake', config: { label: 'x' } },
  });
  const id = created.json().id as string;
  const activated = await t.app.inject({
    method: 'POST',
    url: `/api/instances/${id}/activate`,
    headers: headers(admin),
  });
  expect(activated.statusCode).toBe(200);
  return id;
}

describe('instance lifecycle with collectors', () => {
  it('collects after activation, pauses, resumes and removes everything on delete', async () => {
    const id = await createActiveInstance();
    await vi.waitFor(() => expect(runs).toBe(1));

    const list = await t.app.inject({ method: 'GET', url: `/api/entities?instanceId=${id}`, headers: headers(admin) });
    const [entity] = list.json().entities;
    expect(entity).toMatchObject({
      pluginId: 'fake',
      kind: 'Service',
      status: 'ok',
      attrs: { endpoint: 'https://web/' },
    });
    const collectedAt = t.clock.now;
    const instance = await t.app.inject({ method: 'GET', url: `/api/instances/${id}`, headers: headers(admin) });
    expect(instance.json()).toMatchObject({ health: 'ok', collectedAt, overdue: [] });

    // The value counts for the window as soon as its moment has passed.
    t.clock.now += 1;
    const history = async (instanceId: string, name: string) => {
      const url = `/api/metrics/history?instanceId=${instanceId}&name=${name}&spanMs=60000&points=1`;
      return (await t.app.inject({ method: 'GET', url, headers: headers(admin) })).json().series;
    };
    const [{ entityId, unit, values }] = await history(id, 'uptime.response_ms');
    expect({ entityId, unit, value: values.at(-1) }).toEqual({ entityId: entity.id, unit: 'ms', value: 42 });
    expect(await history(id, 'uptime.up')).toEqual([]);
    expect(await history('00000000-0000-4000-8000-000000000009', 'uptime.response_ms')).toEqual([]);

    const pause = await t.app.inject({ method: 'POST', url: `/api/instances/${id}/pause`, headers: headers(admin) });
    // What it shows is still from then.
    expect(pause.json()).toMatchObject({ status: 'paused', health: 'idle', collectedAt, overdue: [] });
    const paused = await t.app.inject({ method: 'GET', url: '/api/entities?kind=Service', headers: headers(admin) });
    expect(paused.json().entities[0].status).toBe('paused');

    await t.app.inject({ method: 'POST', url: `/api/instances/${id}/resume`, headers: headers(admin) });
    await vi.waitFor(() => expect(runs).toBe(2));

    // A config change restarts the collectors, so they run again with the new config.
    await t.app.inject({
      method: 'PATCH',
      url: `/api/instances/${id}`,
      headers: headers(admin),
      payload: { config: { label: 'y' } },
    });
    await vi.waitFor(() => expect(runs).toBe(3));

    await elevate(t, admin);
    await t.app.inject({ method: 'DELETE', url: `/api/instances/${id}`, headers: headers(admin) });
    const after = await t.app.inject({ method: 'GET', url: '/api/entities', headers: headers(admin) });
    expect(after.json().entities).toEqual([]);
    expect(await history(id, 'uptime.response_ms')).toEqual([]);
  });

  it('starts active instances when the server becomes ready', async () => {
    const id = await createActiveInstance();
    await vi.waitFor(() => expect(runs).toBe(1));
    const restarted = testApp(undefined, registry, { collectors: true });
    // Same database file content is not shared between apps; copy the instance row over.
    const row = t.database.sqlite.prepare('SELECT * FROM plugin_instances WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    restarted.database.sqlite
      .prepare(
        'INSERT INTO plugin_instances (id, plugin_id, name, status, config_json, created_at, updated_at) VALUES (@id, @plugin_id, @name, @status, @config_json, @created_at, @updated_at)',
      )
      .run(row);
    await restarted.app.ready();
    await vi.waitFor(() => expect(runs).toBe(2));
    await restarted.app.close();
    restarted.database.sqlite.close();
  });

  it('links across integrations, and does not pass on a state that is no longer collected', async () => {
    collected = {
      entities: [{ kind: 'Guest', externalId: 'g', name: 'nas', status: 'ok', identifiers: ['host:nas'] }],
      metrics: [],
    };
    const id = await createActiveInstance();
    await vi.waitFor(() => expect(runs).toBe(1));
    // Its collectors do not run, so its health is not `ok`.
    const other = '00000000-0000-4000-8000-000000000001';
    t.database.sqlite.exec(`
      INSERT INTO plugin_instances (id, plugin_id, name, status, config_json, created_at, updated_at)
        VALUES ('${other}', 'other', 'Other', 'active', '{}', 0, 0);
      INSERT INTO entities (instance_id, collector_id, kind, external_id, name, status, updated_at)
        VALUES ('${other}', 'c', 'Backup', 'b', 'host/nas', 'ok', 0);
      INSERT INTO entity_identifiers (entity_id, identifier)
        SELECT id, 'host:nas' FROM entities WHERE instance_id = '${other}';
    `);
    const links = async (instanceId: string) => {
      const url = `/api/entity-links?instanceId=${instanceId}`;
      return (await t.app.inject({ method: 'GET', url, headers: headers(admin) })).json().links;
    };
    expect(await links(id)).toMatchObject([
      { relation: 'backed-up-by', target: { instanceId: other, instanceName: 'Other', status: 'unknown' } },
    ]);
    expect(await links(other)).toMatchObject([{ relation: 'backs-up', target: { instanceId: id, status: 'ok' } }]);

    expect((await t.app.inject({ method: 'GET', url: `/api/entity-links?instanceId=${id}` })).statusCode).toBe(401);
    const missing = await t.app.inject({ method: 'GET', url: '/api/entity-links', headers: headers(admin) });
    expect(missing.statusCode).toBe(400);
  });

  it('lists what needs attention across all integrations, and names the icon of each', async () => {
    collected = {
      entities: [
        { kind: 'Service', externalId: 'web', name: 'Web', status: 'ok' },
        { kind: 'Service', externalId: 'mail', name: 'Mail', status: 'crit' },
        { kind: 'Service', externalId: 'wiki', name: 'Wiki', status: 'warn' },
      ],
      metrics: [],
    };
    await createActiveInstance();
    await vi.waitFor(() => expect(runs).toBe(1));
    const call = (url: string) => t.app.inject({ method: 'GET', url, headers: headers(admin) });
    const names = async (status: string) => {
      const { entities } = (await call(`/api/entities?status=${status}`)).json();
      return entities.map(({ name }: { name: string }) => name);
    };
    expect(await names('warn,crit')).toEqual(['Mail', 'Wiki']);
    expect(await names('ok')).toEqual(['Web']);
    for (const status of ['', 'broken', 'warn,broken', 'warn&status=crit']) {
      expect((await call(`/api/entities?status=${status}`)).statusCode, status).toBe(400);
    }
    expect((await call('/api/instances')).json().instances).toMatchObject([{ category: 'monitoring', icon: 'box' }]);
  });

  it('rejects histories without an end, without a metric or in too many steps', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const call = async (query: string) => {
      const url = `/api/metrics/history?instanceId=${id}&${query}`;
      const answer = await t.app.inject({ method: 'GET', url, headers: headers(admin) });
      return answer.statusCode === 200 ? 200 : answer.json().error.code;
    };
    expect(await call('name=x&spanMs=60000&points=1000')).toBe(200);
    expect(await call('name=x&spanMs=0&points=48')).toBe('INVALID_RANGE');
    expect(await call('name=x&spanMs=40000000000&points=48')).toBe('INVALID_RANGE');
    expect(await call('name=x&spanMs=60000&points=0')).toBe('INVALID_RANGE');
    expect(await call('name=x&spanMs=60000&points=1001')).toBe('INVALID_RANGE');
    expect(await call('spanMs=60000&points=48')).toBe('VALIDATION_FAILED');
    expect(await call('name=x&spanMs=-1&points=48')).toBe('VALIDATION_FAILED');
    const kind = await t.app.inject({ method: 'GET', url: '/api/entities?kind=Nope', headers: headers(admin) });
    expect(kind.statusCode).toBe(400);
  });
});

describe('GET /api/stream', () => {
  it('needs a signed-in session', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/stream' });
    expect(res.statusCode).toBe(401);
  });

  it('greets, streams changes without entity data and lets the tab choose what it watches', async () => {
    const stream = openStream(admin);
    await vi.waitFor(() => expect(stream.events()[0]?.type).toBe('hello'));
    expect(stream.events()[0]?.data).toMatchObject({ now: t.clock.now });
    expect(stream.response?.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(stream.response?.headers['cache-control']).toBe('no-store');
    const { connectionId } = (stream.events()[0] as { data: { connectionId: string } }).data;

    const id = await createActiveInstance();
    await vi.waitFor(() => expect(stream.events().some((e) => e.type === 'metrics')).toBe(true));
    const types = stream.events().map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['instance', 'entities', 'metrics']));
    expect(stream.body).not.toContain('https://web/');
    expect(stream.events().find((e) => e.type === 'entities')?.data).toMatchObject({
      instanceId: id,
      kinds: ['Service'],
      problems: false,
    });

    // Watching the instance pulls a run forward.
    const watch = await t.app.inject({
      method: 'POST',
      url: '/api/stream/watch',
      headers: headers(admin),
      payload: { connectionId, instanceIds: [id] },
    });
    expect(watch.statusCode).toBe(200);
    await vi.waitFor(() => expect(runs).toBe(2));

    const unknown = await t.app.inject({
      method: 'POST',
      url: '/api/stream/watch',
      headers: headers(admin),
      payload: { connectionId: 'A'.repeat(22), instanceIds: [] },
    });
    expect(unknown.json().error.code).toBe('STREAM_NOT_FOUND');
    stream.close();
  });

  it('beats as an event: a page never sees comments, and has to notice a connection that went silent', async () => {
    const stream = openStream(admin);
    await vi.waitFor(() => expect(stream.events().filter((e) => e.type === 'ping').length).toBeGreaterThan(1));
    stream.close();
  });

  it('ends the stream within one heartbeat after logout', async () => {
    const stream = openStream(admin);
    await vi.waitFor(() => expect(stream.events().at(-1)?.type).toBe('ping'));
    await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: headers(admin) });
    await vi.waitFor(() => expect(stream.events().at(-1)?.type).toBe('session'));
    expect(stream.events().at(-1)?.data).toEqual({ revoked: true });
    await vi.waitFor(() => expect(stream.response?.complete).toBe(true));
  });

  it('survives a database error in the heartbeat, and only ends the stream', async () => {
    const stream = openStream(admin);
    await vi.waitFor(() => expect(stream.events().at(-1)?.type).toBe('ping'));
    const select = vi.spyOn(t.database.db, 'select').mockImplementation(() => {
      throw new Error('disk I/O error');
    });
    await vi.waitFor(() => expect(stream.response?.destroyed).toBe(true));
    select.mockRestore();

    const next = openStream(admin);
    await vi.waitFor(() => expect(next.events().at(-1)?.type).toBe('ping'));
    next.close();
  });

  it('drops a client that does not even take the end of its stream, and survives it', async () => {
    // Only the stream, on a bus of its own: it takes megabytes until the network accepts nothing more.
    const bus = new EventBus();
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorateRequest('session', null);
    app.addHook('onRequest', async (request) => {
      request.session = { tokenHash: 'any' } as typeof request.session;
    });
    const scheduler = { unwatch: () => undefined } as unknown as Scheduler;
    registerStreamRoutes(app, { db: t.database.db, bus, scheduler, now: () => t.clock.now, heartbeatMs: 40 });
    let stalled: Socket | undefined;
    app.server.on('connection', (socket) => {
      stalled = socket;
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const client = connect((app.server.address() as AddressInfo).port, '127.0.0.1').pause();
    client.on('error', () => undefined);
    onTestFinished(async () => {
      client.destroy();
      await app.close();
    });
    client.write(`GET /api/stream HTTP/1.1\r\nHost: x\r\nCookie: ${headers(admin).cookie}\r\n\r\n`);
    await vi.waitFor(() => {
      bus.publish('entities', { instanceId: 'x'.repeat(64 * 1024), kinds: [], version: 1, problems: false });
      expect(stalled?.writableLength).toBeGreaterThan(0);
    }, 5_000);
    expect(stalled?.destroyed).toBe(false);

    await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: headers(admin) });
    await vi.waitFor(() => expect(stalled?.destroyed).toBe(true));
  });

  it('only lets the session that opened a stream steer it, and caps connections per session', async () => {
    const stream = openStream(admin);
    await vi.waitFor(() => expect(stream.events()[0]?.type).toBe('hello'));
    expect(stream.events()[0]?.data).toMatchObject({ now: t.clock.now });
    const { connectionId } = (stream.events()[0] as { data: { connectionId: string } }).data;

    // Second session of the same account (password + TOTP).
    t.clock.now += 60_000;
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'robin', password: 'correct horse battery staple' },
    });
    const pendingToken = sessionTokenFrom(login) as string;
    const csrfOf = async (token: string) =>
      (
        await t.app.inject({
          method: 'GET',
          url: '/api/auth/session',
          headers: { cookie: `__Host-rxf_session=${token}` },
        })
      ).json().csrfToken as string;
    const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(admin.totpSecret) }).generate({
      timestamp: t.clock.now,
    });
    const verified = await t.app.inject({
      method: 'POST',
      url: '/api/auth/2fa',
      headers: { cookie: `__Host-rxf_session=${pendingToken}`, 'x-csrf-token': await csrfOf(pendingToken) },
      payload: { code },
    });
    const otherToken = sessionTokenFrom(verified) as string;
    const other = { token: otherToken, csrf: await csrfOf(otherToken), totpSecret: admin.totpSecret };
    const foreign = await t.app.inject({
      method: 'POST',
      url: '/api/stream/watch',
      headers: headers(other),
      payload: { connectionId, instanceIds: [] },
    });
    expect(foreign.json().error.code).toBe('STREAM_NOT_FOUND');

    const more = Array.from({ length: 9 }, () => openStream(admin));
    await vi.waitFor(() => expect(more.every((s) => s.events().length > 0)).toBe(true));
    const tooMany = openStream(admin);
    await vi.waitFor(() => expect(tooMany.response?.statusCode).toBe(429));
    for (const s of [stream, ...more, tooMany]) s.close();
  });

  it('leaves connections for the other accounts, however many sessions one of them opens', async () => {
    const { db } = t.database;
    const robin = db.select({ id: users.id }).from(users).get()?.id as number;
    const mara = db.insert(users).values({ username: 'mara', role: 'viewer', createdAt: 1 }).returning().get().id;
    const open = (userId: number, count: number) => {
      const { token } = createSession(db, { userId, mfaDone: true, ip: null, userAgent: null }, t.clock.now);
      return Array.from({ length: count }, () => openStream({ token, csrf: '', totpSecret: '' }));
    };
    const allowed = [10, 10, 10, 10].flatMap((count) => open(robin, count));
    await vi.waitFor(() => expect(allowed.every((s) => s.events().length > 0)).toBe(true));
    const refused = open(robin, 1);
    await vi.waitFor(() => expect(refused[0]?.response?.statusCode).toBe(429));
    const others = open(mara, 1);
    await vi.waitFor(() => expect(others[0]?.response?.statusCode).toBe(200));
    for (const s of [...allowed, ...refused, ...others]) s.close();
  });
});

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { defineConfig, defineServerPlugin, field, originOf, type PluginManifest } from '@rxf/sdk';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as z from 'zod/mini';
import { auditEvents, pluginInstances, secrets, users } from '../db/schema.ts';
import { elevate, type SignedInClient, signedInAdmin, type TestApp, testApp } from '../test-support.ts';

const SECRET = 'secret-token-123';
let device: Server;
let deviceUrl: string;
/** Set by a test to hold the device's answer back, or to change it. */
let gate: Promise<void> = Promise.resolve();
let answer: unknown;
let asked: () => void = () => {};

beforeAll(async () => {
  device = createServer((_req, res) => {
    asked();
    void gate.then(() => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer)));
  });
  await new Promise<void>((resolve) => device.listen(0, '127.0.0.1', resolve));
  deviceUrl = `http://127.0.0.1:${(device.address() as AddressInfo).port}`;
});

afterAll(() => {
  device.close();
});

const manifest = (id: string): PluginManifest => ({
  id,
  name: { de: id, en: id },
  description: { de: 'Test', en: 'Test' },
  version: '0.3.0',
  core: '^2.0.0',
  icon: 'box',
  category: 'monitoring',
  multiInstance: true,
});

const plugin = defineServerPlugin({
  config: defineConfig({
    url: field(z.string(), { label: { de: 'URL', en: 'URL' }, adminOnly: true }),
    token: field(z.string(), { label: { de: 'Token', en: 'Token' }, secret: true }),
  }),
  targets: (cfg) => [{ origin: originOf(cfg.url), tls: { mode: 'system' } }],
  allowBlockedAddresses: () => true,
  requests: { collect: [{ method: 'GET', path: '/state' }] },
  recording: [{ method: 'GET', path: '/state', answer: { state: 'keep' } }],
  test: async () => ({ ok: true, capabilities: [] }),
  collectors: [
    {
      id: 'state',
      interval: { activeMs: 3_600_000, backgroundMs: 3_600_000 },
      timeoutMs: 5_000,
      async run(ctx) {
        await ctx.http.request('GET', `${ctx.config.url}/state`, {
          headers: { authorization: ctx.secrets.token ?? '' },
          signal: ctx.signal,
        });
        return { entities: [], metrics: [] };
      },
    },
  ],
});
const { recording: _, ...silent } = plugin;

describe('POST /api/instances/:id/recording', () => {
  let t: TestApp;
  let admin: SignedInClient;

  beforeEach(async () => {
    gate = Promise.resolve();
    answer = { state: 'up', name: 'nas' };
    asked = () => {};
    t = testApp(undefined, [
      { manifest: manifest('device'), load: async () => ({ default: plugin as never }) },
      { manifest: manifest('silent'), load: async () => ({ default: silent as never }) },
    ]);
    admin = await signedInAdmin(t);
  });

  afterEach(async () => {
    await t.app.close();
  });

  const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
    t.app.inject({
      method,
      url,
      headers: { cookie: `__Host-rxf_session=${admin.token}`, 'x-csrf-token': admin.csrf },
      ...(payload ? { payload } : {}),
    });

  /** Paused, so that only the recording talks to the device. */
  async function create(pluginId = 'device', status: 'draft' | 'paused' = 'paused') {
    await elevate(t, admin);
    const res = await call('POST', '/api/instances', {
      pluginId,
      name: 'Device',
      config: { url: deviceUrl, token: SECRET },
    });
    const { id } = res.json() as { id: string };
    t.database.db.update(pluginInstances).set({ status }).where(eq(pluginInstances.id, id)).run();
    return id;
  }
  const record = (id: string) => call('POST', `/api/instances/${id}/recording`);
  const audited = () =>
    t.database.db.select().from(auditEvents).where(eq(auditEvents.event, 'instance.recorded')).all();

  it('hands out the anonymized answers without host or credentials, and audits it', async () => {
    const id = await create();
    const res = await record(id);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({
      format: 1,
      plugin: { id: 'device', version: '0.3.0' },
      recordedAt: t.clock.now,
      collectors: [{ id: 'state', ok: true }],
      exchanges: [
        {
          collector: 'state',
          method: 'GET',
          path: '/state',
          query: {},
          status: 200,
          headers: { 'content-type': 'application/json' },
          json: { state: 'up', name: 'text-1' },
        },
      ],
    });
    expect(audited()).toMatchObject([{ result: 'success', instanceId: id }]);
    expect((await call('GET', `/api/instances/${id}`)).json().recordable).toBe(true);
  });

  it('needs an admin with a fresh re-authentication', async () => {
    const id = await create();
    t.clock.now += 11 * 60_000; // elevation has expired
    expect((await record(id)).json().error.code).toBe('REAUTH_REQUIRED');
    t.database.db.update(users).set({ role: 'operator' }).run();
    expect((await record(id)).json().error.code).toBe('FORBIDDEN');
    expect(audited()).toEqual([]);
  });

  it('refuses drafts and plugins without a recording', async () => {
    const draft = await record(await create('device', 'draft'));
    expect([draft.statusCode, draft.json().error.code]).toEqual([409, 'INVALID_STATE']);
    const id = await create('silent');
    expect((await record(id)).json().error.code).toBe('NOT_RECORDABLE');
    expect((await call('GET', `/api/instances/${id}`)).json().recordable).toBe(false);
  });

  it('does not stay locked when a secret cannot be read', async () => {
    const id = await create();
    const [stored] = t.database.db.select().from(secrets).all();
    t.database.db
      .update(secrets)
      .set({ ciphertext: Buffer.alloc(32) })
      .run();
    expect((await record(id)).statusCode).toBeGreaterThanOrEqual(400);
    t.database.db
      .update(secrets)
      .set({ ciphertext: stored?.ciphertext as Buffer })
      .run();
    expect((await record(id)).statusCode).toBe(200);
  });

  it('runs once at a time', async () => {
    const id = await create();
    let open = () => {};
    gate = new Promise((resolve) => {
      open = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const first = record(id).then((res) => res.statusCode);
    await reached;
    expect((await record(await create())).json().error.code).toBe('RECORDING_RUNNING');
    open();
    expect(await first).toBe(200);
    expect((await record(id)).statusCode).toBe(200);
  });

  it('discards a recording that would contain a credential', async () => {
    const id = await create();
    answer = { state: SECRET };
    const res = await record(id);
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain(SECRET);
    expect(audited()).toMatchObject([{ result: 'failure' }]);
  });
});

import type { AlertEventResponse } from '@rxf/contracts';
import { type ChannelMessage, defineConfig, defineServerPlugin, field, type PluginManifest } from '@rxf/sdk';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { alertDeliveries, alertEvents, pluginInstances } from '../db/schema.ts';
import type { RegisteredPlugin } from '../plugins.generated.ts';
import { elevate, type SignedInClient, signedInAdmin, type TestApp, testApp } from '../test-support.ts';
import { alertMessage } from './message.ts';

const MIN = 60_000;
const START = Date.UTC(2026, 10, 16, 12);

/** What the channel was asked to send, and how it answers. */
let sent: (ChannelMessage & { password: string | undefined })[];
let answer: (signal: AbortSignal) => Promise<{ refused: number }>;

const text = { de: 'x', en: 'x' };
const channel = defineServerPlugin({
  config: defineConfig({
    to: field(z.string(), { label: text }),
    password: field(z.string(), { label: text, secret: true }),
  }),
  targets: () => [],
  requests: { collect: [] },
  test: async () => ({ ok: true, capabilities: [{ id: 'login', status: 'ok' }] }),
  channel: {
    async send(ctx, message) {
      sent.push({ ...message, password: ctx.secrets.password });
      return answer(ctx.signal);
    },
  },
});
const manifest = (id: string, category: PluginManifest['category']): PluginManifest => ({
  id,
  name: text,
  description: text,
  version: '0.1.0',
  core: '^2.0.0',
  icon: 'box',
  category,
  multiInstance: true,
});
const source = defineServerPlugin({
  config: defineConfig({}),
  targets: () => [],
  requests: { collect: [] },
  test: async () => ({ ok: true, capabilities: [] }),
});
const registry: RegisteredPlugin[] = [
  { manifest: manifest('post', 'channel'), load: async () => ({ default: channel as never }) },
  { manifest: manifest('source', 'monitoring'), load: async () => ({ default: source as never }) },
];
const fail = (code: string) => async () => {
  throw Object.assign(new Error('the server said robin@example.org'), { code });
};

describe('alert messages', () => {
  let t: TestApp;
  let admin: SignedInClient;
  let id: string;

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object, client = admin) =>
    t.app.inject({
      method,
      url,
      headers: { cookie: `__Host-rxf_session=${client.token}`, 'x-csrf-token': client.csrf },
      ...(payload ? { payload } : {}),
    });
  const waiting = () => t.database.db.select().from(alertDeliveries).all();
  const health = async () => (await call('GET', `/api/instances/${id}`)).json().health;
  /** Gives running attempts time to finish. */
  const settle = () => vi.advanceTimersByTimeAsync(0);
  /** Lets the time pass for the app's clock and its timers alike. */
  const pass = async (ms: number) => {
    t.clock.now += ms;
    await vi.advanceTimersByTimeAsync(ms);
  };

  async function createChannel(name = 'Post'): Promise<string> {
    await elevate(t, admin);
    const config = { to: 'robin@example.org', password: 'channel-password' };
    const created = (await call('POST', '/api/instances', { pluginId: 'post', name, config })).json();
    expect((await call('POST', `/api/instances/${created.id}/activate`)).statusCode).toBe(200);
    return created.id;
  }

  /** A rule every named target breaks: each call fires for new names and resolves missing ones. */
  function targets(...names: string[]) {
    const { sqlite } = t.database;
    sqlite.prepare("DELETE FROM entities WHERE instance_id = 'src'").run();
    const insert = sqlite.prepare(
      `INSERT INTO entities (id, instance_id, collector_id, kind, external_id, name, status, last_seen, updated_at)
       VALUES (?, 'src', 'c', 'Service', ?, ?, 'crit', ?, 0)`,
    );
    for (const name of names) insert.run(name.charCodeAt(0), name, name, t.clock.now);
  }
  /** Any change of a rule evaluates everything, like a snapshot would. */
  const evaluate = async (forSeconds = 0) => {
    const condition = { type: 'outage', kinds: ['Service'] };
    const rule = { name: null, enabled: true, severity: 'crit', forSeconds, instanceId: null, condition };
    expect((await call('PUT', '/api/alert-rules/core-outage', rule)).statusCode).toBe(200);
    await settle();
  };

  beforeEach(async () => {
    sent = [];
    answer = async () => ({ refused: 0 });
    t = testApp(START, registry, { collectors: true });
    admin = await signedInAdmin(t);
    const row = { id: 'src', pluginId: 'source', name: 'Dienste', configJson: '{}', createdAt: 0, updatedAt: 0 };
    t.database.db
      .insert(pluginInstances)
      .values({ ...row, status: 'active' })
      .run();
    id = await createChannel();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await t.app.close();
  });

  it('sends one message for alerts that fire together, and one when they are resolved', async () => {
    targets('A', 'B');
    await evaluate();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      title: '[rxf-sys Control] Alarme: 2 neu, 0 behoben',
      password: 'channel-password',
    });
    expect(sent[0]?.text).toContain('Kritisch: A (Ausfall, Dienste)');
    expect(sent[0]?.text).toContain('http://localhost:5173/alerts');
    expect(waiting()).toEqual([]);

    // At most one a minute: what comes meanwhile goes out together.
    targets('A');
    await evaluate();
    targets('A', 'C');
    await evaluate();
    expect(sent).toHaveLength(1);
    await pass(MIN);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.title).toBe('[rxf-sys Control] Alarme: 1 neu, 1 behoben');
    expect(sent[1]?.text).toContain('Behoben: B (Ausfall, Dienste)');
    await pass(5 * MIN);
    expect(sent).toHaveLength(2);
    expect(await health()).toBe('ok');
  });

  it('says nothing when someone takes an alert over', async () => {
    targets('A');
    await evaluate();
    const [alert] = (await call('GET', '/api/alerts')).json().alerts;
    await call('POST', `/api/alerts/${alert.id}/acknowledge`);
    await settle();
    expect(sent).toHaveLength(1);
  });

  it('repeats a failed message with growing pauses, together with what came meanwhile', async () => {
    answer = fail('SMTP_FAILED');
    targets('A');
    await evaluate();
    expect(sent).toHaveLength(1);
    expect(await health()).toBe('failing');

    // A new alert does not bring the next attempt forward.
    targets('A', 'B');
    await evaluate();
    expect(sent).toHaveLength(1);
    await pass(MIN);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.title).toContain('2 neu');
    await pass(MIN);
    expect(sent).toHaveLength(2);
    answer = async () => ({ refused: 0 });
    await pass(MIN);
    expect(sent).toHaveLength(3);
    expect(waiting()).toEqual([]);
    expect(await health()).toBe('ok');
    await pass(24 * 60 * MIN);
    expect(sent).toHaveLength(3);
  });

  it('gives up after a day', async () => {
    answer = fail('SMTP_FAILED');
    targets('A');
    await evaluate();
    for (let hour = 0; hour < 25; hour++) await pass(60 * MIN);
    expect(waiting()).toEqual([]);
    const attempts = sent.length;
    expect(attempts).toBeGreaterThan(20);
    await pass(60 * MIN);
    expect(sent).toHaveLength(attempts);
  });

  it('tries again right away after the channel was changed', async () => {
    answer = fail('SMTP_AUTH_FAILED');
    targets('A');
    await evaluate();
    answer = async () => ({ refused: 0 });
    await call('PATCH', `/api/instances/${id}`, { name: 'Neuer Name' });
    await settle();
    expect(sent).toHaveLength(1);
    await call('PATCH', `/api/instances/${id}`, { config: { password: 'the-right-one' } });
    await settle();
    expect(sent.map((message) => message.password)).toEqual(['channel-password', 'the-right-one']);
    expect(waiting()).toEqual([]);
  });

  it('keeps messages of a paused channel and queues no new ones', async () => {
    answer = fail('SMTP_FAILED');
    targets('A');
    await evaluate();
    await call('POST', `/api/instances/${id}/pause`);
    answer = async () => ({ refused: 0 });
    await pass(10 * MIN);
    targets('A', 'B');
    await evaluate();
    expect(sent).toHaveLength(1);
    expect(waiting()).toHaveLength(1);
    await call('POST', `/api/instances/${id}/resume`);
    await settle();
    expect(sent[1]?.title).toContain('Kritisch: A');
  });

  it('serves channels independently, and drops the queue of a removed one', async () => {
    vi.useRealTimers();
    const second = await createChannel('Zweitpost');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    answer = fail('SMTP_FAILED');
    targets('A');
    await evaluate();
    expect(sent).toHaveLength(2);
    expect(waiting()).toHaveLength(2);
    t.database.db.delete(pluginInstances).where(eq(pluginInstances.id, second)).run();
    expect(waiting()).toHaveLength(1);
  });

  it.each(['pause', 'change', 'remove'] as const)('stops a running attempt on %s', async (how) => {
    let stopped = 0;
    answer = (signal) =>
      new Promise(() => {
        signal.addEventListener('abort', () => stopped++);
      });
    targets('A');
    await evaluate();
    expect(sent).toHaveLength(1);
    answer = async () => ({ refused: 0 });
    if (how === 'pause') await call('POST', `/api/instances/${id}/pause`);
    if (how === 'remove') await call('DELETE', `/api/instances/${id}`);
    if (how === 'change') await call('PATCH', `/api/instances/${id}`, { config: { password: 'another-password' } });
    await settle();
    expect(stopped).toBe(1);
    expect(sent).toHaveLength(how === 'change' ? 2 : 1);
    expect(waiting()).toHaveLength(how === 'pause' ? 1 : 0);
  });

  it('ends a channel that hangs, and keeps the message on shutdown', async () => {
    answer = () => new Promise(() => {});
    targets('A');
    await evaluate();
    expect(sent).toHaveLength(1);
    await t.app.close();
    expect(waiting()).toMatchObject([{ attempts: 0 }]);
  });

  it('sends a test message on request, not on activation, and reports only the code', async () => {
    expect(sent).toEqual([]);
    const ok = (await call('POST', `/api/instances/${id}/test`)).json();
    expect(ok).toEqual({
      ok: true,
      capabilities: [
        { id: 'login', status: 'ok' },
        { id: 'message', status: 'ok' },
      ],
    });
    expect(sent[0]?.title).toBe('[rxf-sys Control] Testnachricht');
    expect((await call('POST', `/api/instances/${id}/test`)).json().error.code).toBe('TEST_TOO_SOON');
    t.clock.now += 10_000;
    answer = async () => ({ refused: 1 });
    expect((await call('POST', `/api/instances/${id}/test`)).json()).toMatchObject({
      ok: false,
      capabilities: [{}, { code: 'RECIPIENT_REFUSED' }],
    });
    t.clock.now += 10_000;
    answer = fail('SMTP_ADDRESS_REJECTED');
    const failed = await call('POST', `/api/instances/${id}/test`);
    expect(failed.json()).toMatchObject({ ok: false, capabilities: [{}, { code: 'SMTP_ADDRESS_REJECTED' }] });
    expect(failed.body).not.toContain('robin@');
  });

  it('shows channels to admins only', async () => {
    const list = async () => (await call('GET', '/api/instances')).json().instances;
    expect((await list()).map((entry: { category: string }) => entry.category)).toEqual(['monitoring', 'channel']);
    t.database.sqlite.prepare("UPDATE users SET role = 'operator'").run();
    expect((await list()).map((entry: { category: string }) => entry.category)).toEqual(['monitoring']);
    expect((await call('GET', `/api/instances/${id}`)).statusCode).toBe(404);
    expect((await call('GET', `/api/instances/${id}/actions`)).statusCode).toBe(404);
  });

  it('forgets nothing when the history entry of an old alert is pruned', async () => {
    answer = fail('SMTP_FAILED');
    targets('A');
    await evaluate();
    t.database.db.delete(alertEvents).run();
    expect(waiting()).toEqual([]);
  });
});

describe('alertMessage', () => {
  const event = (over: Partial<AlertEventResponse> = {}) => ({
    ts: Date.UTC(2026, 6, 1, 10, 5),
    type: 'fired' as const,
    ruleName: 'CPU hoch',
    ruleOrigin: 'user',
    severity: 'warn' as const,
    instanceName: 'PVE',
    targetName: 'pve1',
    ...over,
  });
  const frame = { name: 'Zuhause', timeZone: 'Europe/Berlin', publicOrigin: 'https://admin.example' };

  it('names state, target, rule, integration and the time with its zone', () => {
    expect(alertMessage([event()], frame)).toEqual({
      title: '[Zuhause] Warnung: pve1 (CPU hoch)',
      text: '01.07.2026, 12:05 MESZ · Warnung: pve1 (CPU hoch, PVE)\n\nAlle Alarme: https://admin.example/alerts\n',
    });
  });

  it('names the integration once when the alert is about itself', () => {
    const own = event({ ruleName: null, ruleOrigin: 'core/failing', severity: 'crit', targetName: 'PVE' });
    expect(alertMessage([own], frame).text).toContain('Kritisch: PVE (Abfragen schlagen fehl)\n');
  });

  it('keeps device names on one line and out of the way', () => {
    const { title, text } = alertMessage([event({ targetName: 'a\r\nBcc: x\u202e{rule}' })], frame);
    expect(title).toBe('[Zuhause] Warnung: a Bcc: x {rule} (CPU hoch)');
    expect(text.split('\n')).toHaveLength(4);
  });

  it('defuses links and limits the length of names', () => {
    const { title } = alertMessage([event({ targetName: 'Neu:\u2028https://evil.example/login' })], frame);
    expect(title).toContain('Neu: https: //evil.example/login');
    expect(alertMessage([event({ targetName: 'x'.repeat(200) })], frame).title).toContain(`${'x'.repeat(79)}… (`);
  });

  it('limits the lines', () => {
    const { title, text } = alertMessage(
      Array.from({ length: 53 }, () => event()),
      frame,
    );
    expect(title).toBe('[Zuhause] Alarme: 53 neu, 0 behoben');
    expect(text).toContain('… und 3 weitere');
    expect(text.match(/pve1/g)).toHaveLength(50);
  });
});

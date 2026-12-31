import type { AlertRuleRequest } from '@rxf/contracts';
import {
  type CollectResult,
  defineConfig,
  defineServerPlugin,
  type EntityInput,
  ExcessiveAccessError,
  type MetricInput,
} from '@rxf/sdk';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstanceCheck } from '../collect/scheduler.ts';
import { EntityStore } from '../data/entities.ts';
import { alertEvents, alertRules, alertState, auditEvents, pluginInstances, users } from '../db/schema.ts';
import { pluginRegistry } from '../plugins.generated.ts';
import { EventBus } from '../stream/bus.ts';
import { elevate, type SignedInClient, signedInAdmin, type TestApp, testApp } from '../test-support.ts';
import { AlertEngine, pruneAlertEvents } from './engine.ts';

const MIN = 60_000;
const ID = '00000000-0000-4000-8000-000000000001';

const outage = (over: Partial<AlertRuleRequest> = {}): AlertRuleRequest => ({
  name: null,
  enabled: true,
  severity: 'crit',
  forSeconds: 180,
  instanceId: null,
  condition: { type: 'outage', kinds: ['Service'] },
  ...over,
});
const cpuHigh = outage({
  name: 'CPU',
  severity: 'warn',
  forSeconds: 0,
  condition: { type: 'threshold', metric: 'x.cpu', operator: 'above', value: 90 },
});

describe('alerts', () => {
  let t: TestApp;
  let admin: SignedInClient;
  let store: EntityStore;
  let bus: EventBus;
  let engine: AlertEngine;
  let check: InstanceCheck | null;

  beforeEach(async () => {
    t = testApp();
    admin = await signedInAdmin(t);
    store = new EntityStore(t.database);
    bus = new EventBus();
    check = null;
    engine = newEngine();
    t.database.db
      .insert(pluginInstances)
      .values({
        id: ID,
        pluginId: 'uptime',
        name: 'Dienste',
        status: 'active',
        configJson: '{}',
        createdAt: 0,
        updatedAt: 0,
      })
      .run();
  });

  afterEach(async () => {
    await t.app.close();
  });

  function newEngine() {
    return new AlertEngine({
      database: t.database,
      bus,
      log: t.app.log,
      now: () => t.clock.now,
      manifests: pluginRegistry.map((entry) => entry.manifest),
      check: () => check,
    });
  }

  /** One collector run `afterMs` later, evaluated right away. */
  function run(afterMs: number, entity: Partial<EntityInput>, metrics: Record<string, number> = {}, collector = 'c') {
    t.clock.now += afterMs;
    const base = { kind: 'Service' as const, externalId: 'web' };
    const result: CollectResult = {
      entities: [{ ...base, name: 'Website', status: 'ok', ...entity }],
      metrics: Object.entries(metrics).map(
        ([name, value]): MetricInput => ({
          entity: { kind: entity.kind ?? base.kind, externalId: entity.externalId ?? base.externalId },
          name,
          unit: 'u',
          value,
        }),
      ),
    };
    store.applySnapshot(ID, collector, result, t.clock.now, { graceMs: 2 * MIN });
    engine.evaluate(ID);
  }
  const history = () =>
    engine
      .events()
      .reverse()
      .map((e) => `${e.type} ${e.ruleName ?? e.ruleOrigin} ${e.targetName}`);
  const states = () => t.database.db.select().from(alertState).all();

  const request = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    t.app.inject({
      method,
      url,
      headers: { cookie: `__Host-rxf_session=${admin.token}`, 'x-csrf-token': admin.csrf },
      ...(payload ? { payload } : {}),
    });

  it('fires once an outage was observed for the whole duration, and resolves with the first good run', () => {
    run(0, { status: 'crit' });
    run(MIN, { status: 'crit' });
    // Nobody looked for two minutes: the clock alone does not make it an outage.
    t.clock.now += 5 * MIN;
    engine.evaluate(ID);
    expect(engine.active()).toEqual([]);
    run(0, { status: 'crit' });
    expect(engine.active()).toMatchObject([
      {
        ruleOrigin: 'core/outage',
        ruleName: null,
        severity: 'crit',
        instanceName: 'Dienste',
        targetName: 'Website',
        value: null,
        since: t.clock.now - 6 * MIN,
        acknowledgedAt: null,
      },
    ]);
    run(MIN, { status: 'crit' });
    expect(history()).toEqual(['fired core/outage Website']);
    run(MIN, { status: 'warn' });
    expect(engine.active()).toEqual([]);
    expect(history()).toEqual(['fired core/outage Website', 'resolved core/outage Website']);
  });

  it('starts over after a good run in between', () => {
    run(0, { status: 'crit' });
    run(2 * MIN, { status: 'crit' });
    run(MIN / 2, { status: 'ok' });
    run(MIN / 2, { status: 'crit' });
    run(2 * MIN, { status: 'crit' });
    expect(history()).toEqual([]);
  });

  it('keeps an alert while the state is unknown, and drops it for a target that is gone or paused', () => {
    const fire = () => {
      run(0, { status: 'crit' });
      run(3 * MIN, { status: 'crit' });
      expect(engine.active()).toHaveLength(1);
    };
    fire();
    run(MIN, { status: 'unknown', statusReason: 'NODE_OFFLINE' });
    expect(engine.active()).toHaveLength(1);
    // The next snapshots of the same collector no longer contain it.
    run(5 * MIN, { externalId: 'other', name: 'Other' });
    expect(engine.active()).toEqual([]);
    fire();
    store.markPaused(ID, t.clock.now);
    engine.evaluate(ID);
    expect(engine.active()).toEqual([]);
    expect(history().at(-1)).toBe('resolved core/outage Website');
  });

  it('ends an alert whose target was removed', () => {
    run(0, { status: 'crit' });
    run(3 * MIN, { status: 'crit' });
    store.applySnapshot(ID, 'c', { entities: [], metrics: [] }, t.clock.now, { graceMs: 0, onMissing: 'delete' });
    engine.evaluate(ID);
    expect(states()).toEqual([]);
    expect(history()).toEqual(['fired core/outage Website', 'resolved core/outage Website']);
  });

  it('survives a restart without repeating or forgetting', () => {
    run(0, { status: 'crit' });
    engine = newEngine();
    run(3 * MIN, { status: 'crit' });
    engine = newEngine();
    run(MIN, { status: 'crit' });
    expect(history()).toEqual(['fired core/outage Website']);
    const ids = t.database.db.select({ id: alertRules.id }).from(alertRules).all();
    expect(ids.filter(({ id }) => id === 'core-outage' || id === 'proxmox-ve--cpu')).toHaveLength(2);
  });

  /** Another failed run, or whatever else is known now. */
  const problem = (afterMs: number, next: InstanceCheck['problem']) => {
    t.clock.now += afterMs;
    check = { problem: next, at: t.clock.now };
    engine.evaluate(ID);
  };

  it('reports an integration whose requests keep failing, without its entities', () => {
    run(0, { status: 'ok' });
    problem(MIN, 'failing');
    // Only failed runs count, not the time that passes.
    t.clock.now += 10 * MIN;
    engine.evaluate(ID);
    expect(engine.active()).toEqual([]);
    problem(0, 'failing');
    expect(engine.active()).toMatchObject([
      { ruleOrigin: 'core/failing', ruleName: null, entityId: null, targetName: 'Dienste', value: null },
    ]);
    // Right after a restart nothing is known yet.
    check = null;
    engine = newEngine();
    engine.evaluate(ID);
    expect(engine.active()).toHaveLength(1);
    problem(MIN, null);
    expect(history()).toEqual(['fired core/failing Dienste', 'resolved core/failing Dienste']);
  });

  it('reports at once what only an admin can solve, until the integration is paused', async () => {
    for (const next of ['stopped', 'certificate-changed', 'credentials-rejected', 'insecure'] as const) {
      problem(MIN, next);
      expect(engine.active().map((a) => a.ruleOrigin)).toEqual([`core/${next}`]);
    }
    t.database.db.update(pluginInstances).set({ status: 'paused' }).run();
    // It never had entities, so only this event tells.
    bus.publish('instance', { instanceId: ID, status: 'paused', health: 'idle' });
    await Promise.resolve();
    expect(engine.active()).toEqual([]);
  });

  it('applies the rules of a plugin to its instances only, and copies their names into the history', async () => {
    run(0, { kind: 'StoragePool', status: 'crit' });
    run(5 * MIN, { kind: 'StoragePool', status: 'crit' });
    expect(engine.active()).toEqual([]);
    t.database.db.update(pluginInstances).set({ pluginId: 'proxmox-ve' }).run();
    run(MIN, { kind: 'StoragePool', status: 'crit' });
    run(5 * MIN, { kind: 'StoragePool', status: 'crit' });
    expect(engine.active()).toMatchObject([
      { ruleName: 'Speicher voll oder gestört', ruleOrigin: 'proxmox-ve/storage', severity: 'crit' },
    ]);
    expect(history()).toEqual(['fired Speicher voll oder gestört Website']);

    const {
      id,
      origin: _origin,
      ...rule
    } = (await request('GET', '/api/alert-rules'))
      .json()
      .rules.find((r: { origin: string }) => r.origin === 'proxmox-ve/cpu');
    const put = async (body: object) => (await request('PUT', `/api/alert-rules/${id}`, body)).statusCode;
    const next = { ...rule, name: null, instanceId: ID, condition: { ...rule.condition, value: 80 } };
    expect(await put(next)).toBe(200);
    expect(await put({ ...next, name: 'Mine' })).toBe(400);
    expect(await put({ ...next, condition: { ...next.condition, metric: 'x.cpu' } })).toBe(400);
    t.database.db.update(pluginInstances).set({ pluginId: 'docker' }).run();
    expect(await put(next)).toBe(404);
    // A change survives the next start.
    engine = newEngine();
    const row = t.database.db.select().from(alertRules).where(eq(alertRules.id, id)).get();
    expect(JSON.parse(row?.configJson ?? '')).toMatchObject({ condition: { value: 80 } });
  });

  it('keeps a warning while it gets worse, but does not start one there', () => {
    t.database.db.update(pluginInstances).set({ pluginId: 'proxmox-backup-server' }).run();
    const backup = (status: 'ok' | 'warn' | 'crit') => run(MIN, { kind: 'Backup', status });
    const origins = () => engine.active().map((a) => a.ruleOrigin);
    backup('crit');
    expect(origins()).toEqual(['proxmox-backup-server/backup']);
    backup('warn');
    expect(origins()).toEqual(['proxmox-backup-server/backup-warning']);
    backup('crit');
    expect(origins()).toEqual(['proxmox-backup-server/backup', 'proxmox-backup-server/backup-warning']);
    backup('ok');
    expect(origins()).toEqual([]);
  });

  it('is no all-clear when a device cannot be seen during its alarm', () => {
    run(0, { status: 'crit' });
    run(3 * MIN, { status: 'crit' });
    for (const statusReason of ['UNAVAILABLE', 'ENTITY_NOT_FOUND']) run(MIN, { status: 'warn', statusReason });
    expect(history()).toEqual(['fired core/outage Website']);
    run(MIN, { status: 'crit' });
    run(MIN, { status: 'ok' });
    expect(history()).toEqual(['fired core/outage Website', 'resolved core/outage Website']);
  });

  it('starts again when the clock was set back', () => {
    run(0, { status: 'crit' });
    run(-60 * MIN, { status: 'crit' });
    run(3 * MIN, { status: 'crit' });
    expect(history()).toEqual(['fired core/outage Website']);
  });

  it('warns once about a certificate that runs out, also while the host is down', () => {
    run(0, { status: 'ok' }, { 'uptime.tls_days_left': 14 });
    expect(engine.active()).toEqual([]);
    run(MIN, { status: 'warn', statusReason: 'TLS_EXPIRING' }, { 'uptime.tls_days_left': 13 });
    expect(engine.active()).toMatchObject([{ ruleOrigin: 'core/expiry', severity: 'warn', value: 13, unit: 'u' }]);
    // The check itself turns crit; that is the same certificate, not an outage.
    for (let i = 0; i < 5; i++) {
      run(MIN, { status: 'crit', statusReason: 'TLS_EXPIRING' }, { 'uptime.tls_days_left': 6 });
    }
    expect(engine.active()).toMatchObject([{ ruleOrigin: 'core/expiry', value: 6 }]);
    for (let i = 0; i < 5; i++) run(MIN, { status: 'crit', statusReason: 'CONNECT_FAILED' });
    expect(engine.active().map((a) => a.ruleOrigin)).toEqual(['core/outage', 'core/expiry']);
    run(MIN, { status: 'ok' }, { 'uptime.tls_days_left': 89 });
    expect(engine.active()).toEqual([]);
  });

  it('compares the newest value of a metric, and drops the alert when it is no longer reported', async () => {
    expect((await request('POST', '/api/alert-rules', cpuHigh)).statusCode).toBe(201);
    run(0, {}, { 'x.cpu': 90, 'x.mem': 99 });
    expect(engine.active()).toEqual([]);
    run(MIN, {}, { 'x.cpu': 91 });
    expect(engine.active()).toMatchObject([{ ruleName: 'CPU', value: 91 }]);
    run(MIN, {});
    expect(engine.active()).toHaveLength(1);
    run(2 * MIN, {});
    expect(engine.active()).toEqual([]);
    const rule = t.database.db.select().from(alertRules).where(eq(alertRules.name, 'CPU')).get();
    const below = { ...cpuHigh, condition: { ...cpuHigh.condition, operator: 'below', value: 10 } };
    expect((await request('PUT', `/api/alert-rules/${rule?.id}`, below)).statusCode).toBe(200);
    run(MIN, {}, { 'x.cpu': 9 });
    expect(engine.active()).toMatchObject([{ ruleName: 'CPU', value: 9 }]);
  });

  it('evaluates after every snapshot by itself, and tells the browsers only when something changed', async () => {
    const seen: string[] = [];
    bus.subscribe((event) => seen.push(event.type));
    const snapshot = async (afterMs: number, status: 'ok' | 'crit') => {
      t.clock.now += afterMs;
      const entity = { kind: 'Service' as const, externalId: 'web', name: 'Website', status };
      const { kinds, problems } = store.applySnapshot(ID, 'c', { entities: [entity], metrics: [] }, t.clock.now, {
        graceMs: MIN,
      });
      bus.publish('entities', { instanceId: ID, kinds, version: t.clock.now, problems });
      await Promise.resolve();
    };
    await snapshot(0, 'crit');
    await snapshot(3 * MIN, 'crit');
    await snapshot(MIN, 'crit');
    await snapshot(MIN, 'ok');
    expect(seen).toEqual(['entities', 'entities', 'alerts', 'entities', 'entities', 'alerts']);

    // A failure stays inside the engine.
    const error = vi.spyOn(t.app.log, 'error');
    vi.spyOn(engine, 'evaluate').mockImplementation(() => {
      throw new Error('broken');
    });
    await snapshot(MIN, 'crit');
    expect(error).toHaveBeenCalledOnce();
  });

  it('lists alerts for everyone signed in, and lets operators acknowledge them', async () => {
    run(0, { status: 'crit' });
    run(3 * MIN, { status: 'crit' });
    const { db } = t.database;
    db.update(users).set({ role: 'viewer' }).run();
    const id = (await request('GET', '/api/alerts')).json().alerts[0].id;
    expect((await request('POST', `/api/alerts/${id}/acknowledge`)).statusCode).toBe(403);
    db.update(users).set({ role: 'operator' }).run();
    expect((await request('GET', '/api/alert-rules')).statusCode).toBe(403);
    expect((await request('POST', `/api/alerts/${id}/acknowledge`)).json()).toEqual({ ok: true });
    // Twice is not worth a second entry.
    expect((await request('POST', `/api/alerts/${id}/acknowledge`)).json()).toEqual({ ok: true });
    expect((await request('GET', '/api/alerts')).json().alerts).toMatchObject([
      { acknowledgedAt: t.clock.now, acknowledgedBy: 'robin' },
    ]);
    expect((await request('GET', '/api/alerts/events')).json().events).toMatchObject([
      { type: 'acknowledged', userName: 'robin', targetName: 'Website', instanceName: 'Dienste' },
      { type: 'fired', userName: null },
    ]);
    expect((await request('POST', '/api/alerts/999/acknowledge')).json().error.code).toBe('ALERT_NOT_FOUND');
    // Pending ones are not alerts yet.
    run(MIN, { status: 'ok' });
    run(MIN, { status: 'crit' });
    expect((await request('POST', `/api/alerts/${states()[0]?.id}/acknowledge`)).statusCode).toBe(404);
  });

  it('manages rules: applies changes at once and records them', async () => {
    run(0, { status: 'crit' });
    run(MIN, { status: 'crit' });
    t.database.db.delete(auditEvents).run();
    const shorter = outage({ forSeconds: 30 });
    expect((await request('PUT', '/api/alert-rules/core-outage', shorter)).json()).toEqual({
      ...shorter,
      id: 'core-outage',
      origin: 'core/outage',
    });
    expect(engine.active()).toHaveLength(1);
    await request('PUT', '/api/alert-rules/core-outage', { ...shorter, enabled: false });
    expect(engine.active()).toEqual([]);

    const created = (
      await request('POST', '/api/alert-rules', { ...outage({ name: ' Nur hier ' }), instanceId: ID, forSeconds: 0 })
    ).json();
    expect(created).toMatchObject({ name: 'Nur hier', origin: 'user', instanceId: ID });
    expect(engine.active()).toMatchObject([{ ruleName: 'Nur hier' }]);
    expect((await request('DELETE', `/api/alert-rules/${created.id}`)).json()).toEqual({ ok: true });
    expect(engine.active()).toEqual([]);
    expect(engine.events()[0]).toMatchObject({ type: 'resolved', ruleName: 'Nur hier', ruleId: null });
    const { rules, metrics } = (await request('GET', '/api/alert-rules')).json();
    // Rules of plugins without an instance are left out.
    expect(rules.map((r: { id: string }) => r.id)).toEqual([
      'core-certificate-changed',
      'core-credentials-rejected',
      'core-expiry',
      'core-failing',
      'core-insecure',
      'core-outage',
      'core-stopped',
      'uptime--service-warning',
    ]);
    expect(rules.at(-1)).toMatchObject({ name: 'Dienst eingeschränkt', origin: 'uptime/service-warning' });
    expect(metrics).toEqual([]);
    const audit = t.database.db.select().from(auditEvents).all();
    expect(audit.map((e) => e.event)).toEqual([
      'alert.rule_updated',
      'alert.rule_updated',
      'alert.rule_created',
      'alert.rule_deleted',
    ]);
    expect(JSON.parse(audit[0]?.detailsJson ?? '')).toMatchObject({
      rule: 'core/outage',
      from: { forSeconds: 180 },
      to: { forSeconds: 30 },
    });
  });

  it('refuses rules that make no sense', async () => {
    const codes = async (method: 'POST' | 'PUT' | 'DELETE', url: string, body?: object) => {
      const res = await request(method, url, body);
      return [res.statusCode, res.json().error?.code];
    };
    const rules = '/api/alert-rules';
    expect(await codes('POST', rules, outage())).toEqual([400, 'VALIDATION_FAILED']);
    expect(await codes('POST', rules, outage({ name: '\u202e' }))).toEqual([400, 'VALIDATION_FAILED']);
    expect(await codes('POST', rules, { ...cpuHigh, forSeconds: -1 })).toEqual([400, 'VALIDATION_FAILED']);
    expect(await codes('POST', rules, { ...cpuHigh, condition: { type: 'expiry', days: 0 } })).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(await codes('POST', rules, { ...cpuHigh, instanceId: ID.replace('1', '2') })).toEqual([
      404,
      'INSTANCE_NOT_FOUND',
    ]);
    expect(await codes('PUT', `${rules}/core-outage`, outage({ name: 'Mine' }))).toEqual([400, 'VALIDATION_FAILED']);
    expect(await codes('PUT', `${rules}/core-expiry`, outage())).toEqual([400, 'VALIDATION_FAILED']);
    expect(await codes('PUT', `${rules}/nope`, outage())).toEqual([404, 'ALERT_RULE_NOT_FOUND']);
    expect(await codes('DELETE', `${rules}/core-outage`)).toEqual([409, 'RULE_SHIPPED']);
    const { id: _id, ...row } = t.database.db.select().from(alertRules).get() as typeof alertRules.$inferSelect;
    for (let i = 0; i < 100; i++)
      t.database.db
        .insert(alertRules)
        .values({ ...row, id: `r-${i}`, origin: 'user' })
        .run();
    expect(await codes('POST', rules, cpuHigh)).toEqual([409, 'TOO_MANY_RULES']);
  });

  it('forgets state with its instance, keeps the history, and prunes that after a year', () => {
    run(0, { status: 'crit' });
    run(3 * MIN, { status: 'crit' });
    t.database.db.delete(pluginInstances).run();
    expect(states()).toEqual([]);
    engine.evaluate(ID);
    expect(history()).toEqual(['fired core/outage Website']);
    expect(pruneAlertEvents(t.database.db, t.clock.now + 364 * 24 * 60 * MIN)).toBe(0);
    expect(pruneAlertEvents(t.database.db, t.clock.now + 366 * 24 * 60 * MIN)).toBe(1);
    expect(t.database.db.select().from(alertEvents).all()).toEqual([]);
  });
});

describe('alerts about a running integration', () => {
  it('come from its runs and end when it is paused', async () => {
    const text = { de: 'x', en: 'x' };
    const plugin = defineServerPlugin({
      config: defineConfig({}),
      targets: () => [],
      requests: { collect: [] },
      test: async () => ({ ok: true, capabilities: [] }),
      collectors: [
        {
          id: 'c',
          interval: { activeMs: 60_000, backgroundMs: 60_000 },
          timeoutMs: 1_000,
          run: async () => {
            throw new ExcessiveAccessError('TOO_MUCH', 'x');
          },
        },
      ],
    });
    const manifest = {
      id: 'fake',
      name: text,
      description: text,
      version: '0.1.0',
      core: '^2.0.0',
      icon: 'box',
      category: 'monitoring' as const,
      multiInstance: true,
    };
    const t = testApp(undefined, [{ manifest, load: async () => ({ default: plugin as never }) }], {
      collectors: true,
    });
    const admin = await signedInAdmin(t);
    await elevate(t, admin);
    const call = async (method: 'GET' | 'POST', url: string, payload?: object) =>
      (
        await t.app.inject({
          method,
          url,
          headers: { cookie: `__Host-rxf_session=${admin.token}`, 'x-csrf-token': admin.csrf },
          ...(payload ? { payload } : {}),
        })
      ).json();
    const { id } = await call('POST', '/api/instances', { pluginId: 'fake', name: 'Docker', config: {} });
    await call('POST', `/api/instances/${id}/activate`);
    await vi.waitFor(async () =>
      expect((await call('GET', '/api/alerts')).alerts).toMatchObject([
        { ruleOrigin: 'core/insecure', targetName: 'Docker', entityId: null },
      ]),
    );
    await call('POST', `/api/instances/${id}/pause`);
    expect((await call('GET', '/api/alerts')).alerts).toEqual([]);
    await t.app.close();
  });
});

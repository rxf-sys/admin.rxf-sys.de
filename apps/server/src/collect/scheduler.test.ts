import {
  type CollectResult,
  CredentialsRejectedError,
  defineConfig,
  defineServerPlugin,
  ExcessiveAccessError,
  field,
  type PluginContext,
  PluginHttpError,
} from '@rxf/sdk';
import type { FastifyBaseLogger } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { EntityStore } from '../data/entities.ts';
import type { DatabaseHandle } from '../db/database.ts';
import { PluginHost } from '../plugins/host.ts';
import { type InstanceRow, InstanceStore } from '../plugins/instances.ts';
import { type BusEvent, EventBus } from '../stream/bus.ts';
import { testDatabase, testMasterKey } from '../test-support.ts';
import { BREAKER_THRESHOLD, Scheduler, WATCH_GRACE_MS } from './scheduler.ts';

type Behaviour = (ctx: PluginContext<{ label: string }>) => Promise<CollectResult>;

const snapshot = (status: 'ok' | 'crit' = 'ok'): CollectResult => ({
  entities: [{ kind: 'Service', externalId: 'web', name: 'Web', status }],
  metrics: [{ entity: { kind: 'Service', externalId: 'web' }, name: 'uptime.status', unit: '', value: 1 }],
});

let behaviours: Behaviour[];
/** What a single collector does from now on, ahead of the queue above. */
let answers: Map<string, Behaviour>;
let calls: number;
let concurrent: number;
let maxSeen: number;

interface SetupOptions {
  /** Brings a second collector with it. */
  maxConcurrent?: number;
  timeoutMs?: number;
  enabled?: boolean;
  /** How often the second collector runs; without it as often as the first. */
  second?: { activeMs: number; backgroundMs: number };
  random?: () => number;
}

function plugin({ maxConcurrent, timeoutMs = 5_000, second }: SetupOptions) {
  const often = { activeMs: 10_000, backgroundMs: 60_000 };
  const collector = (id: string, interval = often) => ({
    id,
    interval,
    timeoutMs,
    async run(ctx: PluginContext<{ label: string }>) {
      calls += 1;
      concurrent += 1;
      maxSeen = Math.max(maxSeen, concurrent);
      try {
        const next = answers.get(id) ?? behaviours.shift() ?? (async () => snapshot());
        return await next(ctx);
      } finally {
        concurrent -= 1;
      }
    },
  });
  return defineServerPlugin({
    config: defineConfig({ label: field(z.string(), { label: { de: 'L', en: 'L' } }) }),
    targets: () => [],
    requests: { collect: [] },
    test: async () => ({ ok: true, capabilities: [] }),
    collectors: maxConcurrent ? [collector('a'), collector('b', second)] : [collector('a')],
    ...(maxConcurrent ? { maxConcurrent } : {}),
  });
}

const manifest = {
  id: 'fake',
  name: { de: 'Fake', en: 'Fake' },
  description: { de: 'x', en: 'x' },
  version: '0.1.0',
  core: '^2.0.0',
  icon: 'box',
  category: 'monitoring' as const,
  multiInstance: true,
};

const silent = {
  info() {},
  warn: vi.fn(),
  error: vi.fn(),
  child() {
    return silent;
  },
} as unknown as FastifyBaseLogger;

let database: DatabaseHandle;
let instances: InstanceStore;
let events: BusEvent[];
/** Instances for which the scheduler said that `check()` has news. */
let checked: string[];

function setup(options: SetupOptions = {}) {
  const fake = plugin(options);
  const host = new PluginHost([{ manifest, load: async () => ({ default: fake as never }) }]);
  const bus = new EventBus();
  bus.subscribe((event) => events.push(event));
  const scheduler = new Scheduler({
    host,
    instances,
    entities: new EntityStore(database),
    bus,
    log: silent,
    now: Date.now,
    enabled: options.enabled ?? true,
    random: options.random ?? (() => 0.5),
    onCheck: (id) => checked.push(id),
  });
  const row = instances.setStatus(
    instances.create(fake as never, { pluginId: 'fake', name: 'F', config: { label: 'x' } }, 1),
    'active',
  );
  return { scheduler, row };
}

const statusOf = () =>
  (database.sqlite.prepare('SELECT status FROM entities').get() as { status: string } | undefined)?.status;
const healthEvents = () =>
  events.filter((e) => e.type === 'instance').map((e) => (e.data as { health: string }).health);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.UTC(2026, 10, 17, 12));
  database = testDatabase();
  database.sqlite.prepare("INSERT INTO users (id, username, role, created_at) VALUES (1, 'a', 'admin', 0)").run();
  instances = new InstanceStore(database.db, testMasterKey(), Date.now);
  behaviours = [];
  answers = new Map();
  calls = 0;
  concurrent = 0;
  maxSeen = 0;
  events = [];
  checked = [];
});

afterEach(() => {
  vi.useRealTimers();
  database.sqlite.close();
});

describe('Scheduler', () => {
  it('runs at once, writes the snapshot and then follows the background interval with jitter', async () => {
    const { scheduler, row } = setup();
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    expect(statusOf()).toBe('ok');
    expect(events.map((e) => e.type)).toEqual(['instance', 'entities', 'metrics', 'collected']);
    expect(events[2]?.data).toEqual({ instanceId: row.id });
    expect(scheduler.health(row.id)).toBe('ok');

    // random() = 0.5 → no jitter offset: exactly 60 s.
    await vi.advanceTimersByTimeAsync(59_999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await scheduler.stopAll();
  });

  it('does nothing when disabled or for an instance that is already running', async () => {
    const off = setup({ enabled: false });
    await off.scheduler.start(off.row);
    expect(off.scheduler.isRunning(off.row.id)).toBe(false);

    const { scheduler, row } = setup();
    await scheduler.start(row);
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await scheduler.stopAll();
  });

  it('pulls a run forward when someone starts watching and keeps the active interval for a grace period', async () => {
    const { scheduler, row } = setup();
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);

    scheduler.watch('conn-1', [row.id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(3);

    // A second viewer of the same instance does not pull forward again.
    scheduler.watch('conn-2', [row.id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(3);

    scheduler.unwatch('conn-1');
    scheduler.watch('conn-2', []);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(4);
    // After the grace period the next run waits the background interval.
    await vi.advanceTimersByTimeAsync(WATCH_GRACE_MS);
    const before = calls;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(calls).toBeLessThanOrEqual(before + 1);
    await scheduler.stopAll();
  });

  it('does not ask the device again for a viewer who is back within the grace period', async () => {
    const { scheduler, row } = setup();
    await scheduler.start(row);
    scheduler.watch('conn-1', [row.id]);
    await vi.advanceTimersByTimeAsync(0);
    const before = calls;
    // A line that breaks again and again, or a tab that alternates what it watches.
    for (const connection of ['conn-2', 'conn-3', 'conn-4']) {
      scheduler.unwatch('conn-1');
      scheduler.watch(connection, [row.id]);
      scheduler.watch(connection, []);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(calls).toBe(before);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(WATCH_GRACE_MS + 60_000);
    const later = calls;
    scheduler.watch('conn-5', [row.id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(later + 1);
    await scheduler.stopAll();
  });

  it('keeps nothing about ids that belong to no running instance', async () => {
    const { scheduler, row } = setup();
    scheduler.watch('conn-1', [row.id]);
    scheduler.watch('conn-1', []);
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    // Nobody watched it while it ran, so it follows the background interval.
    await vi.advanceTimersByTimeAsync(59_000);
    expect(calls).toBe(1);
    await scheduler.stopAll();
  });

  it('backs off, opens the circuit after three failures and closes it after a good trial run', async () => {
    const { scheduler, row } = setup();
    const fail = async () => {
      throw new Error('device exploded');
    };
    behaviours = [fail, fail, fail, fail];
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.health(row.id)).toBe('failing');
    await vi.advanceTimersByTimeAsync(120_000); // 60 s × 2¹
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(240_000); // 60 s × 2²
    expect(calls).toBe(BREAKER_THRESHOLD);
    expect(scheduler.health(row.id)).toBe('breaker-open');

    // Half-open after 60 s: the trial fails, the circuit reopens for twice as long.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(4);
    expect(scheduler.health(row.id)).toBe('breaker-open');
    await vi.advanceTimersByTimeAsync(119_999);
    expect(calls).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(5);
    expect(scheduler.health(row.id)).toBe('ok');
    expect(healthEvents()).toEqual(['ok', 'failing', 'breaker-open', 'ok']);
    // Only the error class reaches the log, never the message from the device.
    expect(JSON.stringify((silent.warn as ReturnType<typeof vi.fn>).mock.calls)).not.toContain('exploded');
    await scheduler.stopAll();
  });

  it('counts an invalid snapshot as a failure and writes nothing', async () => {
    const { scheduler, row } = setup();
    behaviours = [
      async () =>
        ({ entities: [{ kind: 'Service', externalId: 'x', name: 'X', status: 'paused' }], metrics: [] }) as never,
    ];
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.health(row.id)).toBe('failing');
    expect(statusOf()).toBeUndefined();
    await scheduler.stopAll();
  });

  it('aborts running collectors on stop and discards their result', async () => {
    const { scheduler, row } = setup();
    let seen: AbortSignal | undefined;
    behaviours = [
      (ctx) => {
        seen = ctx.signal;
        return new Promise((resolve) => setTimeout(() => resolve(snapshot()), 1_000));
      },
    ];
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    await scheduler.stop(row.id);
    expect(seen?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(statusOf()).toBeUndefined();
    expect(scheduler.isRunning(row.id)).toBe(false);
    expect(scheduler.health(row.id)).toBe('idle');
  });

  it('restarts with the current row', async () => {
    const { scheduler, row } = setup();
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    await scheduler.restart(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    await scheduler.stopAll();
  });

  it('keeps the access token between runs and forgets it on restart', async () => {
    const { scheduler, row } = setup();
    const tokens: string[] = [];
    const run: Behaviour = async (ctx) => {
      tokens.push(await ctx.tokens.get(async () => ({ value: `token-${calls}`, expiresInMs: 3_600_000 })));
      return snapshot();
    };
    behaviours = [run, run, run];
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    await scheduler.restart(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(tokens).toEqual(['token-1', 'token-1', 'token-3']);
    await scheduler.stopAll();
  });

  it('does not start an instance that was paused, removed or started while the plugin was loading', async () => {
    const { scheduler, row } = setup();
    const starting = scheduler.start(row);
    instances.setStatus(row, 'paused');
    await starting;
    expect(scheduler.isRunning(row.id)).toBe(false);

    const active = instances.setStatus(row, 'active');
    await Promise.all([scheduler.start(active), scheduler.start(active)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await scheduler.stop(row.id);

    const removed = scheduler.start(active);
    instances.delete(active);
    await removed;
    expect(scheduler.isRunning(row.id)).toBe(false);
  });

  it('limits concurrent runs per instance', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 1 });
    const slow = () => new Promise<CollectResult>((resolve) => setTimeout(() => resolve(snapshot()), 500));
    behaviours = [slow, slow];
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);
    expect(maxSeen).toBe(1);
    await scheduler.stopAll();
  });

  it('starts all active instances and logs those that cannot start', async () => {
    const { scheduler, row } = setup();
    const broken: InstanceRow = { ...row, id: '00000000-0000-0000-0000-000000000000', pluginId: 'missing' };
    database.sqlite
      .prepare(
        "INSERT INTO plugin_instances (id, plugin_id, name, status, config_json, created_at, updated_at) VALUES (?, 'missing', 'M', 'active', '{}', 0, 0)",
      )
      .run(broken.id);
    await scheduler.startAll();
    expect(scheduler.isRunning(row.id)).toBe(true);
    expect(silent.error).toHaveBeenCalled();
    expect(scheduler.check(broken.id)).toEqual({ problem: 'stopped', at: Date.now() });
    expect(scheduler.health(broken.id)).toBe('failing');
    expect(checked).toEqual([broken.id]);
    await scheduler.stop(broken.id);
    expect(scheduler.check(broken.id)).toBeNull();
    await scheduler.stopAll();
  });
});

describe('Scheduler check', () => {
  const failed = async () => {
    throw new Error('x');
  };

  it('knows nothing before every collector has run, and does not hide one that keeps failing', async () => {
    let finish = () => {};
    behaviours = [failed, () => new Promise((resolve) => (finish = () => resolve(snapshot())))];
    const { scheduler, row } = setup({ maxConcurrent: 2 });
    await scheduler.start(row);
    expect(scheduler.check(row.id)).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    const at = Date.now();
    expect(scheduler.check(row.id)).toEqual({ problem: 'failing', at });
    await vi.advanceTimersByTimeAsync(1_000);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    // The good run of the other collector is no second observation of the failure.
    expect(scheduler.check(row.id)).toEqual({ problem: 'failing', at });
    expect(scheduler.health(row.id)).toBe('failing');
    expect(checked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(scheduler.check(row.id)).toMatchObject({ problem: null });
    expect(scheduler.health(row.id)).toBe('ok');
    // First good run, then the recovery; the runs in between bring no news.
    expect(checked).toHaveLength(3);
    await scheduler.stopAll();
    expect(scheduler.check(row.id)).toBeNull();
  });

  it('tells an access with too many rights from a failure', async () => {
    behaviours = [
      async () => {
        throw new ExcessiveAccessError('TOO_MUCH', 'x');
      },
    ];
    const { scheduler, row } = setup();
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.check(row.id)).toMatchObject({ problem: 'insecure' });
    await scheduler.stopAll();
  });
});

describe('Scheduler and how old the data is', () => {
  const MINUTE = 60_000;
  const of =
    (id: string): Behaviour =>
    async () => ({ entities: [{ kind: 'Service', externalId: id, name: id, status: 'ok' }], metrics: [] });
  const hang: Behaviour = () => new Promise(() => {});
  const fail: Behaviour = async () => {
    throw new Error('x');
  };
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const sent = (type: BusEvent['type']) => events.filter((e) => e.type === type).map((e) => e.data);

  beforeEach(() => {
    answers.set('a', of('a')).set('b', of('b'));
  });

  it('knows when a query last succeeded and tells the browsers, also when there was nothing to write', async () => {
    answers.set('a', async () => ({ entities: [], metrics: [] }));
    const { scheduler, row } = setup();
    expect(scheduler.freshness(row.id)).toEqual({ collectedAt: null, overdue: [] });
    await scheduler.start(row);
    await wait(0);
    const at = Date.now();
    expect(sent('collected')).toEqual([{ instanceId: row.id, at }]);
    expect(scheduler.freshness(row.id)).toEqual({ collectedAt: at, overdue: [] });

    answers.set('a', fail);
    await wait(10 * MINUTE);
    expect(sent('collected')).toHaveLength(1);
    expect(scheduler.freshness(row.id).collectedAt).toBe(at);
    await scheduler.stopAll();
  });

  it('goes by what is stored while nothing runs, and until the first query after a start', async () => {
    const { scheduler, row } = setup();
    await scheduler.start(row);
    await wait(0);
    const at = Date.now();
    await scheduler.stop(row.id);
    await wait(60 * MINUTE);
    expect(scheduler.freshness(row.id)).toEqual({ collectedAt: at, overdue: [] });
    answers.set('a', hang);
    await scheduler.start(row);
    await wait(0);
    expect(scheduler.freshness(row.id)).toEqual({ collectedAt: at, overdue: [] });
    await scheduler.stopAll();
  });

  it('names the part that hangs while another delivers, until it delivers again', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 2 });
    await scheduler.start(row);
    await wait(0);
    const at = Date.now();
    let release = () => {};
    answers.set('b', (ctx) => new Promise((resolve) => (release = () => resolve(of('b')(ctx)))));
    events = [];
    await wait(4 * MINUTE);
    expect(scheduler.freshness(row.id).overdue).toEqual([]);
    expect(sent('instance')).toEqual([]);
    await wait(MINUTE);
    expect(scheduler.freshness(row.id)).toEqual({ collectedAt: Date.now(), overdue: [{ id: 'b', collectedAt: at }] });
    await wait(5 * MINUTE);
    // Once, not after every run.
    expect(sent('instance')).toHaveLength(1);
    release();
    await wait(0);
    expect(scheduler.freshness(row.id).overdue).toEqual([]);
    expect(sent('instance')).toHaveLength(2);
    await scheduler.stopAll();
  });

  it('names a part that has never delivered', async () => {
    answers.set('b', fail);
    const { scheduler, row } = setup({ maxConcurrent: 2 });
    await scheduler.start(row);
    await wait(6 * MINUTE);
    expect(scheduler.freshness(row.id).overdue).toEqual([{ id: 'b', collectedAt: null }]);
    await scheduler.stopAll();
  });

  it('blames no part while nothing comes at all, however often each of them is asked for', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 2, second: { activeMs: MINUTE, backgroundMs: 15 * MINUTE } });
    scheduler.watch('conn-1', [row.id]);
    await scheduler.start(row);
    await wait(0);
    // The age of the whole says it.
    const at = Date.now();
    answers.set('a', fail).set('b', fail);
    for (let minute = 0; minute < 90; minute += 1) {
      await wait(MINUTE);
      expect(scheduler.freshness(row.id)).toEqual({ collectedAt: at, overdue: [] });
    }
    // One of them is back, but not yet the other, whose values are still as old as before.
    answers.set('b', of('b'));
    for (let minute = 0; minute < 30 && scheduler.freshness(row.id).collectedAt === at; minute += 1) await wait(MINUTE);
    expect(scheduler.freshness(row.id).overdue).toEqual([{ id: 'a', collectedAt: at }]);
    await scheduler.stopAll();
  });

  it('forgives one failed run, however late the next one comes', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 2, random: () => 1 });
    scheduler.watch('conn-1', [row.id]);
    await scheduler.start(row);
    await wait(0);
    let runs = 0;
    answers.set('b', (ctx) => (++runs === 1 ? fail(ctx) : of('b')(ctx)));
    for (let second = 0; second < 60; second += 1) {
      await wait(1_000);
      expect(scheduler.freshness(row.id).overdue).toEqual([]);
    }
    expect(runs).toBeGreaterThan(1);
    await scheduler.stopAll();
  });

  it('tells the browsers once when a part is back, not once for its state and once for its age', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 2 });
    await scheduler.start(row);
    await wait(0);
    answers.set('b', fail);
    await wait(10 * MINUTE);
    expect(scheduler.freshness(row.id).overdue).toHaveLength(1);
    answers.set('b', of('b'));
    events = [];
    await wait(15 * MINUTE);
    expect(scheduler.freshness(row.id).overdue).toEqual([]);
    expect(healthEvents()).toEqual(['ok']);
    await scheduler.stopAll();
  });

  it.each([0, 120])('counts from then on when the clock is set back after %i minutes', async (minutes) => {
    const { scheduler, row } = setup({ maxConcurrent: 2, second: { activeMs: MINUTE, backgroundMs: 5 * MINUTE } });
    await scheduler.start(row);
    await wait(minutes * MINUTE);
    vi.setSystemTime(Date.now() - 60 * MINUTE);
    const at = Date.now();
    events = [];
    await wait(4 * MINUTE);
    // The second one has not run again yet. What it brought is neither new nor the other one's fault.
    expect(sent('collected')).toHaveLength(4);
    expect(scheduler.freshness(row.id).overdue).toEqual([]);

    answers.set('a', hang);
    await wait(30 * MINUTE);
    expect(scheduler.freshness(row.id).overdue).toEqual([{ id: 'a', collectedAt: at + 4 * MINUTE }]);
    await scheduler.stopAll();
  });

  it('names a part in time when the clock is set back while someone watches', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 2 });
    await scheduler.start(row);
    await wait(0);
    scheduler.watch('conn-1', [row.id]);
    await wait(10_000);
    vi.setSystemTime(Date.now() - 60 * MINUTE);
    const next = Date.now() + 10_000;
    answers.set('b', hang);
    await wait(60_000);
    // It notices the clock with the next query.
    expect(scheduler.freshness(row.id).overdue).toEqual([{ id: 'b', collectedAt: next }]);
    await scheduler.stopAll();
  });

  it('shows no age from the future after the clock was set back', async () => {
    const { scheduler, row } = setup();
    await scheduler.start(row);
    await wait(0);
    vi.setSystemTime(Date.now() - 60 * MINUTE);
    const at = Date.now();
    expect(scheduler.freshness(row.id).collectedAt).toBe(at);
    answers.set('a', fail);
    await wait(10 * MINUTE);
    expect(scheduler.freshness(row.id).collectedAt).toBe(at);
    await scheduler.stopAll();
  });

  it('blames no part that had no chance yet: after a start, and when someone has just begun to watch', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 2 });
    await scheduler.start(row);
    await wait(0);
    await scheduler.stop(row.id);
    await wait(60 * MINUTE);
    const slow: Behaviour = (ctx) => new Promise((resolve) => setTimeout(() => resolve(of('b')(ctx)), 2_000));
    answers.set('b', slow);
    events = [];
    await scheduler.start(row);
    await wait(50_000);
    // Three active intervals are over, but only now does the active one count.
    scheduler.watch('conn-1', [row.id]);
    await wait(25_000);
    expect(sent('instance')).toHaveLength(1);
    expect(scheduler.freshness(row.id).overdue).toEqual([]);
    await scheduler.stopAll();
  });

  it('goes by the shorter interval while someone watches, and does not forget it afterwards', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 2 });
    await scheduler.start(row);
    await wait(0);
    const at = Date.now();
    answers.set('b', hang);
    scheduler.watch('conn-1', [row.id]);
    await wait(40_000);
    expect(scheduler.freshness(row.id).overdue).toEqual([]);
    await wait(10_000);
    const overdue = [{ id: 'b', collectedAt: at }];
    expect(scheduler.freshness(row.id).overdue).toEqual(overdue);
    scheduler.unwatch('conn-1');
    // By the longer interval it would not be overdue yet.
    await wait(WATCH_GRACE_MS + 30_000);
    expect(scheduler.freshness(row.id).overdue).toEqual(overdue);
    await scheduler.stopAll();
  });

  it('counts no run that was still waiting for its turn when the instance stopped or was halted', async () => {
    answers.set('a', hang);
    const { scheduler, row } = setup({ maxConcurrent: 1 });
    await scheduler.start(row);
    await wait(0);
    await scheduler.stop(row.id);
    answers.set('a', async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new CredentialsRejectedError('AUTH_INVALID', 'user name or password was rejected');
    });
    await scheduler.start(row);
    await wait(100);
    expect(scheduler.health(row.id)).toBe('credentials-rejected');
    expect(sent('collected')).toEqual([]);
    await scheduler.stopAll();
  });
});

describe('Scheduler timeouts', () => {
  it('ends a collector that ignores its signal after timeoutMs', async () => {
    vi.useRealTimers();
    const { scheduler, row } = setup({ timeoutMs: 20 });
    behaviours = [() => new Promise(() => {})];
    await scheduler.start(row);
    await vi.waitFor(() => expect(scheduler.health(row.id)).toBe('failing'));
    const logged = JSON.stringify((silent.warn as ReturnType<typeof vi.fn>).mock.calls.at(-1));
    expect(logged).toContain('TIMEOUT');
    await scheduler.stopAll();
  });
});

describe('Scheduler with collectors from the config', () => {
  it('builds collectors per config, hands them the net client and removes entities of vanished ones', async () => {
    const seenNet: boolean[] = [];
    const derived = defineServerPlugin({
      config: defineConfig({ label: field(z.string(), { label: { de: 'L', en: 'L' } }) }),
      targets: () => [],
      requests: { collect: [] },
      test: async () => ({ ok: true, capabilities: [] }),
      collectors: (cfg) =>
        cfg.label.split(',').map((id) => ({
          id,
          interval: { activeMs: 10_000, backgroundMs: 60_000 },
          timeoutMs: 5_000,
          async run(ctx: PluginContext<{ label: string }>) {
            seenNet.push(typeof ctx.net.tcp === 'function');
            return {
              entities: [{ kind: 'Service' as const, externalId: id, name: id, status: 'ok' as const }],
              metrics: [],
            };
          },
        })),
    });
    const host = new PluginHost([{ manifest, load: async () => ({ default: derived as never }) }]);
    const bus = new EventBus();
    bus.subscribe((event) => events.push(event));
    const entities = new EntityStore(database);
    const scheduler = new Scheduler({ host, instances, entities, bus, log: silent, now: Date.now, enabled: true });
    const row = instances.setStatus(
      instances.create(derived as never, { pluginId: 'fake', name: 'F', config: { label: 'a,b' } }, 1),
      'active',
    );
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(entities.list({}).map((e) => e.externalId)).toEqual(['a', 'b']);
    expect(seenNet).toEqual([true, true]);

    const updated = instances.update(derived as never, row, { config: { label: 'a' } });
    events = [];
    await scheduler.restart(updated);
    expect(entities.list({}).map((e) => e.externalId)).toEqual(['a']);
    expect(events.find((e) => e.type === 'entities')?.data).toMatchObject({
      instanceId: row.id,
      kinds: ['Service'],
      // What went away may have needed attention.
      problems: true,
    });
    await scheduler.stopAll();
  });
});

describe('Scheduler and problems only an admin can solve', () => {
  it('stops after credentials rejected in a query, but not when they were changed meanwhile', async () => {
    const { scheduler, row } = setup();
    const rejected = new CredentialsRejectedError('AUTH_INVALID', 'user name or password was rejected');
    await scheduler.start(row);
    const late = scheduler.reporter(row.id);
    await scheduler.restart(row);
    late(rejected);
    scheduler.reporter(row.id)(new Error('timeout'));
    expect(scheduler.health(row.id)).not.toBe('credentials-rejected');
    scheduler.reporter(row.id)(rejected);
    expect(scheduler.health(row.id)).toBe('credentials-rejected');
    await scheduler.stopAll();
    // Without a running instance there is nothing to stop.
    scheduler.reporter(row.id)(rejected);
  });

  it('stops after rejected credentials instead of locking the account out, until a restart', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 1 });
    behaviours = [
      async () => {
        // Long enough for the other collector to queue up behind this one.
        await new Promise((resolve) => setTimeout(resolve, 50));
        throw new CredentialsRejectedError('AUTH_INVALID', 'user name or password was rejected');
      },
    ];
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(100);
    expect(scheduler.health(row.id)).toBe('credentials-rejected');
    expect(scheduler.check(row.id)).toMatchObject({ problem: 'credentials-rejected' });
    // The other collector was waiting for its turn and must not try the password again.
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    scheduler.refresh(row.id);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(1);

    await scheduler.restart(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.health(row.id)).toBe('ok');
    await scheduler.stopAll();
  });

  it('stops all collectors of the instance when a pinned certificate changed, until a restart', async () => {
    const { scheduler, row } = setup({ maxConcurrent: 2 });
    behaviours = [
      async () => {
        throw new PluginHttpError('TLS_PIN_MISMATCH', 'certificate of https://pve:8006 does not match the stored pin');
      },
    ];
    await scheduler.start(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.health(row.id)).toBe('certificate-changed');
    expect(scheduler.check(row.id)).toMatchObject({ problem: 'certificate-changed' });
    expect(checked.at(-1)).toBe(row.id);
    expect(healthEvents()).toContain('certificate-changed');
    const after = calls;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls).toBe(after);
    // Watching does not pull a halted instance forward either.
    scheduler.watch('c'.repeat(22), [row.id]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(after);

    await scheduler.restart(row);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBeGreaterThan(after);
    expect(scheduler.health(row.id)).toBe('ok');
    await scheduler.stopAll();
  });
});

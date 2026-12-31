import {
  type CollectResult,
  CredentialsRejectedError,
  type DeviceSocketOptions,
  defineConfig,
  defineServerPlugin,
  ExcessiveAccessError,
  field,
  PluginHttpError,
  type StreamContext,
  StreamError,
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
import { Scheduler } from './scheduler.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const state = (value: number, status: 'ok' | 'crit' = 'ok'): CollectResult => ({
  entities: [{ kind: 'Service', externalId: 'door', name: 'Door', status, attrs: { value } }],
  metrics: [{ entity: { kind: 'Service', externalId: 'door' }, name: 'ha.value', unit: '', value }],
});

/** One connection as the core sees it, driven by the test in place of a device. */
interface Line {
  options: DeviceSocketOptions;
  sent: unknown[];
  closed: boolean;
}

let lines: Line[];
let contexts: StreamContext<{ label: string }>[];
let pings: number;
/** What the plugin does with a message; by default it is the new state. */
let onMessage: (data: unknown, ctx: StreamContext<{ label: string }>) => void;
let poll: (() => Promise<CollectResult>) | null;
let pollEvery: number;
let database: DatabaseHandle;
let instances: InstanceStore;
let events: BusEvent[];
let checked: number;
let warn: ReturnType<typeof vi.fn>;
let scheduler: Scheduler;
let row: InstanceRow;

function fakePlugin() {
  return defineServerPlugin({
    config: defineConfig({ label: field(z.string(), { label: { de: 'L', en: 'L' } }) }),
    targets: () => [{ origin: 'http://ha.test:8123', tls: { mode: 'system' } }],
    requests: { collect: [], stream: [{ path: '/api/websocket', messages: ['auth', 'ping'] }] },
    test: async () => ({ ok: true, capabilities: [] }),
    ...(poll
      ? {
          collectors: [
            {
              id: 'poll',
              interval: { activeMs: pollEvery, backgroundMs: pollEvery },
              timeoutMs: SECOND,
              run: () => (poll as () => Promise<CollectResult>)(),
            },
          ],
        }
      : {}),
    stream: {
      id: 'live',
      url: () => 'http://ha.test:8123/api/websocket',
      open(ctx) {
        contexts.push(ctx);
        return {
          message: (data) => onMessage(data, ctx),
          ping: () => {
            pings += 1;
            ctx.send({ type: 'ping' });
          },
        };
      },
    },
  });
}

async function start(): Promise<void> {
  const fake = fakePlugin();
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
  const log = {
    info() {},
    warn,
    error: warn,
    child: () => log,
  } as unknown as FastifyBaseLogger;
  const bus = new EventBus();
  bus.subscribe((event) => events.push(event));
  scheduler = new Scheduler({
    host: new PluginHost([{ manifest, load: async () => ({ default: fake as never }) }]),
    instances,
    entities: new EntityStore(database),
    bus,
    log,
    now: Date.now,
    enabled: true,
    random: () => 0.5,
    onCheck: () => {
      checked += 1;
    },
    openSocket: (options) => {
      const line: Line = { options, sent: [], closed: false };
      lines.push(line);
      return {
        send: (message) => line.sent.push(message),
        close: () => {
          line.closed = true;
        },
      };
    },
  });
  const create = (name: string) =>
    instances.setStatus(
      instances.create(fake as never, { pluginId: 'fake', name, config: { label: 'x' } }, 1),
      'active',
    );
  row = create('F');
  await scheduler.start(row);
}

const line = () => lines.at(-1) as Line;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const entity = () =>
  database.sqlite
    .prepare(
      "SELECT status, status_reason AS reason, last_seen AS seen, attrs_json AS attrs FROM entities WHERE collector_id = 'live'",
    )
    .get() as { status: string; reason: string | null; seen: number; attrs: string } | undefined;
const metricCount = () => (database.sqlite.prepare('SELECT count(*) AS n FROM metric_raw').get() as { n: number }).n;
const writes = () => events.filter((event) => event.type === 'entities').length;
const loggedCodes = () => warn.mock.calls.map(([object]) => (object as { code: string }).code);

/** Opens the current connection and delivers a first state. */
async function connected(value = 1): Promise<void> {
  line().options.onOpen();
  line().options.onMessage(state(value));
  await wait(0);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(Date.UTC(2026, 11, 26, 12));
  database = testDatabase();
  database.sqlite.prepare("INSERT INTO users (id, username, role, created_at) VALUES (1, 'a', 'admin', 0)").run();
  instances = new InstanceStore(database.db, testMasterKey(), Date.now);
  lines = [];
  contexts = [];
  events = [];
  pings = 0;
  checked = 0;
  poll = null;
  pollEvery = MINUTE;
  warn = vi.fn();
  onMessage = (data, ctx) => ctx.emit(data as CollectResult);
});

afterEach(async () => {
  await scheduler.stopAll();
  vi.useRealTimers();
  database.sqlite.close();
});

describe('live connection: writing', () => {
  it('connects by the rules of the plugin and writes the first state at once', async () => {
    await start();
    expect(line().options).toMatchObject({
      url: 'http://ha.test:8123/api/websocket',
      targets: [{ origin: 'http://ha.test:8123' }],
      rules: [{ path: '/api/websocket', messages: ['auth', 'ping'] }],
      allowBlockedAddresses: false,
    });
    expect(scheduler.check(row.id)).toBeNull();
    await connected();
    expect(entity()).toMatchObject({ status: 'ok', attrs: '{"value":1}' });
    expect(scheduler.health(row.id)).toBe('ok');
    expect(scheduler.check(row.id)).toEqual({ problem: null, at: Date.now() });
    expect(checked).toBe(1);
  });

  it('turns a flood of changes into one write every 2 s, and the last state wins', async () => {
    await start();
    await connected();
    expect(writes()).toBe(1);
    for (let i = 0; i < 1000; i++) {
      line().options.onMessage(state(i));
      if (i % 100 === 0) await wait(100);
    }
    expect(writes()).toBe(1);
    await wait(SECOND);
    expect(writes()).toBe(2);
    expect(entity()?.attrs).toBe('{"value":999}');
  });

  it('writes measured values once a minute and keeps an unchanged state fresh', async () => {
    await start();
    await connected();
    for (let i = 0; i < 25; i++) {
      line().options.onMessage(state(i));
      await wait(2 * SECOND);
    }
    expect(metricCount()).toBe(1);
    await wait(10 * SECOND);
    expect(metricCount()).toBe(2);
    // Only signs of life from here on.
    onMessage = () => {};
    for (let i = 0; i < 12; i++) {
      line().options.onMessage({ type: 'pong' });
      await wait(10 * SECOND);
    }
    expect(metricCount()).toBe(4);
    expect(Date.now() - (entity()?.seen ?? 0)).toBeLessThan(MINUTE);
    expect(lines).toHaveLength(1);
  });

  it('ends the connection when the plugin emits something invalid', async () => {
    onMessage = (_data, ctx) => ctx.emit({ entities: [{ kind: 'Nope' }], metrics: [] } as never);
    await start();
    await connected();
    expect(entity()).toBeUndefined();
    expect(line().closed).toBe(true);
    expect(scheduler.health(row.id)).toBe('failing');
    expect(loggedCodes()).toEqual(['INVALID_SNAPSHOT']);
  });
});

describe('live connection: dead or broken', () => {
  it('asks after 30 s of silence and gives up 10 s later', async () => {
    await start();
    await connected();
    await wait(30 * SECOND);
    expect(pings).toBe(1);
    expect(line().sent).toEqual([{ type: 'ping' }]);
    onMessage = () => {};
    line().options.onMessage({ type: 'pong' });
    await wait(30 * SECOND);
    expect(pings).toBe(2);
    await wait(9 * SECOND);
    expect(line().closed).toBe(false);
    await wait(SECOND);
    expect(line().closed).toBe(true);
    expect(loggedCodes()).toEqual(['STREAM_SILENT']);
    expect(scheduler.check(row.id)).toEqual({ problem: 'failing', at: Date.now() });
  });

  it('gives up when no state arrives within 30 s, even while the device talks', async () => {
    onMessage = () => {};
    await start();
    line().options.onOpen();
    for (let i = 0; i < 3; i++) {
      await wait(10 * SECOND);
      line().options.onMessage({ type: 'auth_required' });
    }
    expect(lines[0]?.closed).toBe(true);
    expect(loggedCodes()).toEqual(['STREAM_NO_STATE']);
  });

  it('doubles the pause up to 5 min and starts over only after a connection that lasted a minute', async () => {
    await start();
    const refuse = () => line().options.onClose(new PluginHttpError('CONNECTION_REFUSED', 'x'));
    const pauses: number[] = [];
    const nextLine = async () => {
      const [count, from] = [lines.length, Date.now()];
      while (lines.length === count) await wait(500);
      pauses.push((Date.now() - from) / SECOND);
    };
    for (let i = 0; i < 11; i++) {
      refuse();
      await nextLine();
    }
    expect(pauses).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
    pauses.length = 0;
    await connected();
    refuse();
    await nextLine();
    await connected();
    for (let i = 0; i < 6; i++) {
      line().options.onMessage(state(i));
      await wait(10 * SECOND);
    }
    refuse();
    await nextLine();
    expect(pauses).toEqual([300, 1]);
  });

  it('calls the state unknown after 2 min without a connection, and never as gone', async () => {
    await start();
    await connected();
    line().options.onClose(new StreamError('STREAM_CLOSED', 'x'));
    // Every further attempt hangs or fails.
    await wait(2 * MINUTE - SECOND);
    expect(entity()?.status).toBe('ok');
    const before = writes();
    await wait(SECOND);
    expect(entity()).toMatchObject({ status: 'unknown', reason: 'NO_CONNECTION' });
    expect(writes()).toBe(before + 1);
    // Unknown is no problem, but one of them may have been.
    expect(events.findLast((event) => event.type === 'entities')?.data).toMatchObject({ problems: true });
    await connected(5);
    expect(entity()).toMatchObject({ status: 'ok', reason: null });
    expect(scheduler.health(row.id)).toBe('ok');
  });

  it('counts a write as an answer, but not that the connection is gone', async () => {
    await start();
    await connected();
    const answers = () => events.filter((event) => event.type === 'collected').map((event) => event.data);
    const at = Date.now();
    expect(answers()).toEqual([{ instanceId: row.id, at }]);
    line().options.onClose(new StreamError('STREAM_CLOSED', 'gone'));
    await wait(5 * MINUTE);
    expect(entity()?.reason).toBe('NO_CONNECTION');
    expect(answers()).toHaveLength(1);
    expect(scheduler.freshness(row.id)).toEqual({ collectedAt: at, overdue: [] });
    // Until the first state after a start, what is stored counts.
    await scheduler.restart(row);
    expect(scheduler.freshness(row.id)).toEqual({ collectedAt: at, overdue: [] });
    await scheduler.stopAll();
  });

  it('tells which of the two is overdue, the connection or a query beside it', async () => {
    poll = async () => ({ entities: [], metrics: [] });
    await start();
    await connected();
    const at = Date.now();
    line().options.onClose(new StreamError('STREAM_CLOSED', 'gone'));
    // The query has delivered three times by then.
    await wait(3.5 * MINUTE);
    expect(scheduler.freshness(row.id).overdue).toEqual([]);
    await wait(2.5 * MINUTE);
    expect(scheduler.freshness(row.id).overdue).toEqual([{ id: 'live', collectedAt: at }]);

    const polledAt = Date.now();
    poll = async () => {
      throw new Error('x');
    };
    // Until it dials again.
    while (line().closed) await wait(SECOND);
    await connected();
    // Something arrives every now and then, or the connection would count as dead.
    for (let i = 0; i < 20; i += 1) {
      await wait(20 * SECOND);
      line().options.onMessage(state(i));
    }
    expect(scheduler.freshness(row.id).overdue).toEqual([{ id: 'poll', collectedAt: polledAt }]);
    await scheduler.stopAll();
  });

  it('calls the connection overdue only once something else has come without it', async () => {
    poll = async () => ({ entities: [], metrics: [] });
    pollEvery = 20 * MINUTE;
    await start();
    await connected();
    const at = Date.now();
    line().options.onClose(new StreamError('STREAM_CLOSED', 'gone'));
    await wait(18 * MINUTE);
    expect(scheduler.health(row.id)).toBe('failing');
    expect(scheduler.freshness(row.id)).toEqual({ collectedAt: at, overdue: [] });
    await wait(4 * MINUTE);
    expect(scheduler.freshness(row.id).overdue).toEqual([{ id: 'live', collectedAt: at }]);
    await scheduler.stopAll();
  });

  it('writes the last state before the device went away', async () => {
    await start();
    await connected();
    line().options.onMessage(state(2, 'crit'));
    line().options.onClose(new StreamError('STREAM_CLOSED', 'x'));
    expect(entity()).toMatchObject({ status: 'crit', attrs: '{"value":2}' });
    expect(scheduler.health(row.id)).toBe('failing');
    await wait(2 * MINUTE);
    expect(entity()?.status).toBe('unknown');
  });

  it('counts nothing as missing until the connection has delivered for 2 min', async () => {
    await start();
    await connected();
    line().options.onClose(new StreamError('STREAM_CLOSED', 'x'));
    await wait(5 * MINUTE);
    while (line().closed) await wait(SECOND);
    // The device is back but has not loaded everything yet.
    const partial: CollectResult = { entities: [], metrics: [] };
    line().options.onOpen();
    for (let i = 0; i < 12; i++) {
      line().options.onMessage(partial);
      await wait(10 * SECOND);
      if (i < 11) expect(entity()?.reason).toBe('NO_CONNECTION');
    }
    line().options.onMessage(partial);
    await wait(2 * SECOND);
    expect(entity()?.reason).toBe('MISSING');
  });

  it('keeps writing measured values when the clock is set back', async () => {
    await start();
    await connected();
    vi.setSystemTime(Date.now() - HOUR);
    line().options.onMessage(state(2));
    await wait(2 * SECOND);
    expect(metricCount()).toBe(2);
  });

  it('survives a database that refuses every write, and catches up', async () => {
    await start();
    await connected();
    database.sqlite.pragma('query_only = ON');
    line().options.onMessage(state(2));
    await wait(5 * MINUTE);
    expect(scheduler.health(row.id)).toBe('failing');
    database.sqlite.pragma('query_only = OFF');
    await wait(2 * MINUTE);
    expect(entity()).toMatchObject({ status: 'unknown', reason: 'NO_CONNECTION' });
  });

  it('reconnects every 6 h without calling it a failure', async () => {
    await start();
    await connected();
    for (let passed = 0; passed < 6 * HOUR; passed += 20 * SECOND) {
      expect(lines).toHaveLength(1);
      line().options.onMessage(state(1));
      await wait(20 * SECOND);
    }
    await wait(SECOND);
    expect(lines).toHaveLength(2);
    expect(lines[0]?.closed).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    expect(scheduler.health(row.id)).toBe('ok');
  });

  it('survives a plugin that throws and logs no more than the class of the error', async () => {
    onMessage = () => {
      throw new Error('token abc');
    };
    await start();
    await connected();
    expect(line().closed).toBe(true);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('abc');
    onMessage = () => {
      throw new ExcessiveAccessError('ADMIN_TOKEN', 'too much');
    };
    await wait(SECOND);
    await connected();
    expect(scheduler.check(row.id)?.problem).toBe('insecure');
  });
});

describe('live connection: stopping', () => {
  it.each([
    ['credentials-rejected', new CredentialsRejectedError('AUTH_INVALID', 'x')],
    ['certificate-changed', new PluginHttpError('TLS_PIN_MISMATCH', 'x')],
  ])('stops the whole instance on %s and does not try again', async (health, error) => {
    let polls = 0;
    poll = async () => {
      polls += 1;
      return { entities: [], metrics: [] };
    };
    await start();
    await connected();
    if (error instanceof CredentialsRejectedError) {
      onMessage = () => {
        throw error;
      };
      line().options.onMessage({ type: 'auth_invalid' });
    } else line().options.onClose(error);
    expect(line().closed).toBe(true);
    expect(scheduler.health(row.id)).toBe(health);
    const before = polls;
    await wait(HOUR);
    expect([lines.length, polls]).toEqual([1, before]);
    expect(scheduler.health(row.id)).toBe(health);
    // Nobody looks any more, so nobody knows.
    expect(entity()).toMatchObject({ status: 'unknown', reason: 'NO_CONNECTION' });
  });

  it('stops as well when an async handler finds the credentials rejected', async () => {
    onMessage = (async () => {
      throw new CredentialsRejectedError('AUTH_INVALID', 'x');
    }) as never;
    await start();
    await connected();
    expect(line().closed).toBe(true);
    await wait(HOUR);
    expect(lines).toHaveLength(1);
    expect(scheduler.health(row.id)).toBe('credentials-rejected');
  });

  it('is cut when a collector of the instance finds the credentials rejected', async () => {
    poll = async () => {
      throw new CredentialsRejectedError('AUTH_INVALID', 'x');
    };
    await start();
    await wait(0);
    expect(line().closed).toBe(true);
    await wait(HOUR);
    expect(lines).toHaveLength(1);
  });

  it('is cut on pause; what comes later is not written', async () => {
    await start();
    await connected();
    line().options.onMessage(state(7));
    await scheduler.stop(row.id);
    expect(line().closed).toBe(true);
    expect(contexts[0]?.signal.aborted).toBe(true);
    contexts[0]?.emit(state(8));
    line().options.onMessage(state(9));
    line().options.onClose(new StreamError('STREAM_CLOSED', 'x'));
    await wait(HOUR);
    expect(entity()).toMatchObject({ status: 'ok', attrs: '{"value":1}' });
    expect(lines).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('live connection next to polling', () => {
  it('takes no slot, and its failures neither open the circuit nor hide behind a good run', async () => {
    let polls = 0;
    poll = async () => {
      polls += 1;
      return { entities: [], metrics: [] };
    };
    await start();
    for (let i = 0; i < 5; i++) {
      line().options.onClose(new StreamError('STREAM_REFUSED', 'x'));
      await wait(30 * SECOND);
    }
    expect(scheduler.health(row.id)).toBe('failing');
    expect(polls).toBe(3);
  });

  it('leaves an open circuit open', async () => {
    poll = async () => {
      throw new PluginHttpError('CONNECTION_REFUSED', 'x');
    };
    await start();
    for (let i = 0; i < 40; i++) {
      if (!line().closed && contexts.length < lines.length) line().options.onOpen();
      line().options.onMessage(state(i));
      await wait(15 * SECOND);
    }
    expect(scheduler.health(row.id)).toBe('breaker-open');
    expect(entity()?.status).toBe('ok');
  });

  it('allows 20 connections in total', async () => {
    await start();
    const plugin = fakePlugin();
    const more = Array.from({ length: 20 }, (_, i) =>
      instances.setStatus(
        instances.create(plugin as never, { pluginId: 'fake', name: `F${i}`, config: { label: 'x' } }, 1),
        'active',
      ),
    );
    await scheduler.startAll();
    expect(lines).toHaveLength(20);
    expect(loggedCodes()).toEqual(['STREAM_LIMIT']);
    expect(more.filter(({ id }) => scheduler.check(id)?.problem === 'stopped')).toHaveLength(1);
  });
});

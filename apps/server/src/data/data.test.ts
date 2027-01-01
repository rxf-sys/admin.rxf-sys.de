import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseHandle } from '../db/database.ts';
import { testDatabase } from '../test-support.ts';
import { EntityStore, InvalidSnapshotError } from './entities.ts';
import { pruneMetrics, queryHistory, type Retention, rollUpMetrics } from './metrics.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 10, 17, 12);
const PBS = 'proxmox-backup-server';
const RETENTION: Retention = { rawMs: 2 * DAY, fiveMinMs: 30 * DAY, hourMs: 365 * DAY };

let database: DatabaseHandle;
let store: EntityStore;

function addInstance(id: string) {
  database.sqlite
    .prepare(
      "INSERT INTO plugin_instances (id, plugin_id, name, status, config_json, created_at, updated_at) VALUES (?, 'uptime', 'U', 'active', '{}', 0, 0)",
    )
    .run(id);
}

const service = (externalId: string, status: 'ok' | 'warn' | 'crit' = 'ok') => ({
  kind: 'Service' as const,
  externalId,
  name: externalId.toUpperCase(),
  status,
});
const metric = (externalId: string, value: number, ts?: number) => ({
  entity: { kind: 'Service' as const, externalId },
  name: 'uptime.response_ms',
  unit: 'ms',
  value,
  ...(ts === undefined ? {} : { ts }),
});

beforeEach(() => {
  database = testDatabase();
  store = new EntityStore(database);
  addInstance('i1');
  addInstance('i2');
});

afterEach(() => {
  database.sqlite.close();
});

describe('EntityStore.applySnapshot', () => {
  it('upserts entities, appends metrics and reports kinds and series', () => {
    const first = store.applySnapshot(
      'i1',
      'http',
      { entities: [service('a'), service('b', 'crit')], metrics: [metric('a', 12), metric('b', 30)] },
      T0,
      { graceMs: MIN },
    );
    expect(first.kinds).toEqual(['Service']);
    expect(first.seriesIds).toHaveLength(2);

    const second = store.applySnapshot(
      'i1',
      'http',
      {
        entities: [{ ...service('a', 'warn'), statusReason: 'HTTP_SLOW', attrs: { endpoint: 'https://x/' } }],
        metrics: [metric('a', 900)],
      },
      T0 + 1_000,
      { graceMs: MIN },
    );
    expect(second.seriesIds).toEqual([first.seriesIds[0]]);
    const [a, b] = store.list({ instanceId: 'i1' });
    expect(a).toMatchObject({
      externalId: 'a',
      pluginId: 'uptime',
      status: 'warn',
      statusReason: 'HTTP_SLOW',
      attrs: { endpoint: 'https://x/' },
      lastSeen: T0 + 1_000,
    });
    // Missing, but still inside the grace period.
    expect(b).toMatchObject({ externalId: 'b', status: 'crit', lastSeen: T0 });
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM metric_raw').get()).toEqual({ n: 3 });
  });

  it('marks entities of the same collector unknown once they are missing longer than the grace period', () => {
    store.applySnapshot('i1', 'http', { entities: [service('a'), service('b')], metrics: [] }, T0, { graceMs: MIN });
    store.applySnapshot('i1', 'tcp', { entities: [service('c')], metrics: [] }, T0, { graceMs: MIN });
    const later = store.applySnapshot('i1', 'http', { entities: [service('a')], metrics: [] }, T0 + 2 * MIN, {
      graceMs: MIN,
    });
    expect(later.kinds).toEqual(['Service']);
    const byId = Object.fromEntries(store.list({ instanceId: 'i1' }).map((e) => [e.externalId, e]));
    expect(byId.b).toMatchObject({ status: 'unknown', statusReason: 'MISSING' });
    // Another collector's entity is not touched.
    expect(byId.c?.status).toBe('ok');

    // An empty snapshot ages out everything of that collector.
    store.applySnapshot('i1', 'http', { entities: [], metrics: [] }, T0 + 4 * MIN, { graceMs: MIN });
    expect(store.list({ instanceId: 'i1' }).filter((e) => e.status === 'unknown')).toHaveLength(2);
  });

  it.each([
    ['a status only the core may set', { entities: [{ ...service('a'), status: 'paused' }], metrics: [] }],
    ['a duplicate entity', { entities: [service('a'), service('a')], metrics: [] }],
    ['a metric for an entity outside the snapshot', { entities: [service('a')], metrics: [metric('zzz', 1)] }],
    ['oversized attrs', { entities: [{ ...service('a'), attrs: { blob: 'x'.repeat(20_000) } }], metrics: [] }],
    ['a non-finite value', { entities: [service('a')], metrics: [metric('a', Number.NaN)] }],
    ['a bad reason code', { entities: [{ ...service('a'), statusReason: 'see http://evil' }], metrics: [] }],
    ['no arrays at all', { nope: true }],
  ])('rejects %s without writing anything', (_label, snapshot) => {
    expect(() => store.applySnapshot('i1', 'http', snapshot, T0, { graceMs: MIN })).toThrow(InvalidSnapshotError);
    expect(store.list({})).toEqual([]);
  });

  it('pauses all entities of an instance and filters lists', () => {
    store.applySnapshot('i1', 'http', { entities: [service('a')], metrics: [] }, T0, { graceMs: MIN });
    store.applySnapshot('i2', 'http', { entities: [service('a')], metrics: [] }, T0, { graceMs: MIN });
    expect(store.markPaused('i1', T0 + 1)).toEqual(['Service']);
    expect(store.list({ instanceId: 'i1' })[0]?.status).toBe('paused');
    expect(store.list({ instanceId: 'i2' })[0]?.status).toBe('ok');
    expect(store.list({ kind: 'Host' })).toEqual([]);
    expect(store.list({ kind: 'Service' })).toHaveLength(2);
    expect(store.markPaused('missing', T0)).toEqual([]);
  });

  it('lists what has one of the asked states, across instances or within one', () => {
    const entities = [service('a'), service('b', 'warn'), service('c', 'crit')];
    store.applySnapshot('i1', 'http', { entities, metrics: [] }, T0, { graceMs: MIN });
    store.applySnapshot('i2', 'http', { entities: [service('d', 'crit')], metrics: [] }, T0, { graceMs: MIN });
    const names = (filter: Parameters<typeof store.list>[0]) => store.list(filter).map((e) => e.externalId);
    expect(names({ status: ['warn', 'crit'] })).toEqual(['b', 'c', 'd']);
    expect(names({ status: ['crit'], instanceId: 'i1' })).toEqual(['c']);
    expect(names({ status: ['paused'] })).toEqual([]);
  });

  it('knows when each collector of an instance last reported anything', () => {
    const report = (instanceId: string, collector: string, ids: string[], at: number) =>
      store.applySnapshot(instanceId, collector, { entities: ids.map((id) => service(id)), metrics: [] }, at, {
        graceMs: DAY,
      });
    report('i1', 'http', ['a', 'b', 'c'], T0);
    report('i1', 'http', ['b'], T0 + MIN);
    report('i1', 'tls', ['d'], T0 + 1_000);
    report('i2', 'http', ['a'], T0 + HOUR);
    expect(store.lastSeen('i1')).toEqual(
      new Map([
        ['http', T0 + MIN],
        ['tls', T0 + 1_000],
      ]),
    );
    expect(store.lastSeen('i3')).toEqual(new Map());
  });

  describe('says whether the list of what needs attention has changed', () => {
    const run = (collector: string, entities: object[], ts = T0) =>
      store.applySnapshot('i1', collector, { entities, metrics: [] }, ts, { graceMs: MIN }).problems;

    it('when an object joins it, leaves it or says something else, and not while a problem just lasts', () => {
      expect(run('http', [service('a')])).toBe(false);
      expect(run('http', [service('a', 'warn')])).toBe(true);
      expect(run('http', [service('a', 'warn')])).toBe(false);
      expect(run('http', [{ ...service('a', 'warn'), statusReason: 'HTTP_SLOW' }])).toBe(true);
      expect(run('http', [{ ...service('a', 'warn'), statusReason: 'HTTP_SLOW', name: 'b' }])).toBe(true);
      expect(run('http', [{ ...service('a', 'crit'), statusReason: 'HTTP_SLOW', name: 'b' }])).toBe(true);
      expect(run('http', [service('a')])).toBe(true);
      expect(run('http', [service('a')])).toBe(false);
    });

    it('when another takes the place of the only one', () => {
      expect(run('http', [service('a', 'crit'), service('b')])).toBe(true);
      expect(run('http', [service('a'), service('b', 'crit')])).toBe(true);
    });

    it('when an object goes missing, once that is certain', () => {
      expect(run('http', [service('a', 'crit')])).toBe(true);
      expect(run('http', [], T0 + 1)).toBe(false);
      expect(run('http', [], T0 + 2 * MIN)).toBe(true);
      expect(run('http', [], T0 + 3 * MIN)).toBe(false);
    });

    it('when another collector takes an object over and finds nothing wrong', () => {
      expect(run('checks', [service('a', 'crit')])).toBe(true);
      expect(run('checks-60s', [service('a')])).toBe(true);
      expect(run('checks', [])).toBe(false);
    });

    it('for its own instance only', () => {
      store.applySnapshot('i2', 'http', { entities: [service('x', 'crit')], metrics: [] }, T0, { graceMs: MIN });
      expect(run('http', [service('a')])).toBe(false);
    });
  });
});

describe('removing entities', () => {
  const seriesCount = () =>
    (database.sqlite.prepare('SELECT count(*) AS n FROM metric_series').get() as { n: number }).n;

  it('deletes entities a delete-on-missing collector no longer reports, with their series', () => {
    const snapshot = (...names: string[]) => ({
      entities: names.map((name) => service(name)),
      metrics: names.map((name) => metric(name, 1, T0)),
    });
    store.applySnapshot('i1', 'checks', snapshot('a', 'b'), T0, { graceMs: MIN, onMissing: 'delete' });
    store.applySnapshot('i1', 'other', snapshot('c'), T0, { graceMs: MIN });
    expect(seriesCount()).toBe(3);
    const outcome = store.applySnapshot('i1', 'checks', snapshot('a'), T0 + 1000, {
      graceMs: MIN,
      onMissing: 'delete',
    });
    expect(outcome.kinds).toEqual(['Service']);
    expect(store.list({ instanceId: 'i1' }).map((e) => e.externalId)).toEqual(['a', 'c']);
    expect(seriesCount()).toBe(2);
    store.applySnapshot('i1', 'checks', { entities: [], metrics: [] }, T0 + 2000, {
      graceMs: MIN,
      onMissing: 'delete',
    });
    expect(store.list({ instanceId: 'i1' }).map((e) => e.externalId)).toEqual(['c']);
  });

  it('removes the entities of collectors that no longer exist', () => {
    store.applySnapshot('i1', 'checks', { entities: [service('a')], metrics: [metric('a', 1, T0)] }, T0, {
      graceMs: MIN,
    });
    store.applySnapshot('i1', 'checks-300s', { entities: [service('b')], metrics: [] }, T0, { graceMs: MIN });
    store.applySnapshot('i2', 'checks-300s', { entities: [service('b')], metrics: [] }, T0, { graceMs: MIN });
    expect(store.removeOrphans('i1', ['checks'])).toEqual(['Service']);
    expect(store.list({}).map((e) => `${e.instanceId}/${e.externalId}`)).toEqual(['i1/a', 'i2/b']);
    expect(store.removeOrphans('i1', ['checks'])).toEqual([]);
    expect(store.removeOrphans('i1', [])).toEqual(['Service']);
    expect(seriesCount()).toBe(0);
  });
});

describe('metric tiers', () => {
  function seed(values: [ts: number, value: number][]) {
    store.applySnapshot(
      'i1',
      'http',
      { entities: [service('a')], metrics: values.map(([ts, value]) => metric('a', value, ts)) },
      T0,
      { graceMs: DAY },
    );
    return (database.sqlite.prepare('SELECT id FROM metric_series').get() as { id: number }).id;
  }

  it('rolls raw values into weighted 5-minute and hourly buckets, idempotently', async () => {
    const base = Date.UTC(2026, 10, 17, 10); // full hour
    const id = seed([
      [base, 10],
      [base + MIN, 20],
      [base + 5 * MIN, 30],
      [base + HOUR + MIN, 99], // in the current, open hour/bucket at "now"
    ]);
    const now = base + HOUR + 2 * MIN;
    expect(rollUpMetrics(database.sqlite, now)).toEqual({ fiveMin: 2, hour: 1 });
    const five = database.sqlite.prepare('SELECT bucket, avg, min, max, count FROM metric_5m ORDER BY bucket').all();
    expect(five).toEqual([
      { bucket: base, avg: 15, min: 10, max: 20, count: 2 },
      { bucket: base + 5 * MIN, avg: 30, min: 30, max: 30, count: 1 },
    ]);
    // Hourly mean is weighted by count: (15 × 2 + 30) / 3 = 20.
    expect(database.sqlite.prepare('SELECT bucket, avg, count FROM metric_1h').all()).toEqual([
      { bucket: base, avg: 20, count: 3 },
    ]);

    // Running again changes nothing; later runs also pick up the bucket that was open before.
    rollUpMetrics(database.sqlite, now);
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM metric_5m').get()).toEqual({ n: 2 });
    rollUpMetrics(database.sqlite, base + HOUR + 10 * MIN);
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM metric_5m').get()).toEqual({ n: 3 });

    expect(await queryHistory(database.sqlite, [id], base, base + 7 * MIN, 7)).toEqual({
      from: base,
      stepMs: MIN,
      values: [[10, 20, null, null, null, 30, null]],
    });
  });

  it('does nothing on empty tables', () => {
    expect(rollUpMetrics(database.sqlite, T0)).toEqual({ fiveMin: 0, hour: 0 });
  });

  it('reads the coarsest tier that is fine enough for the steps', async () => {
    const id = seed([[T0 - 3 * HOUR, 1]]);
    rollUpMetrics(database.sqlite, T0);
    // Tells the tiers apart.
    database.sqlite.exec('UPDATE metric_5m SET avg = 5; UPDATE metric_1h SET avg = 60;');
    const value = async (stepMs: number) => {
      const history = await queryHistory(database.sqlite, [id], T0 - 4 * HOUR, T0, (4 * HOUR) / stepMs);
      expect(history.stepMs).toBe(stepMs);
      return history.values[0]?.find((v) => v !== null);
    };
    expect(await Promise.all([MIN, 5 * MIN, 30 * MIN, HOUR, 2 * HOUR].map(value))).toEqual([1, 5, 5, 60, 60]);
  });

  it('answers for several series at once, in the same steps, with short numbers', async () => {
    store.applySnapshot(
      'i1',
      'http',
      {
        entities: [service('a'), service('b'), service('c')],
        metrics: [metric('a', 1 / 3, T0 - 10 * MIN), metric('b', 1_234_567, T0 - 1), metric('c', 9, T0 - 2 * HOUR)],
      },
      T0,
      { graceMs: DAY },
    );
    rollUpMetrics(database.sqlite, T0);
    const ids = database.sqlite.prepare('SELECT id FROM metric_series ORDER BY id').pluck().all() as number[];
    // The window starts within a step; that step counts in full.
    expect(await queryHistory(database.sqlite, ids, T0 - 19 * MIN, T0, 2)).toEqual({
      from: T0 - 20 * MIN,
      stepMs: 10 * MIN,
      values: [
        [null, 0.33333],
        [null, 1_234_600],
        [null, null],
      ],
    });
    expect(await queryHistory(database.sqlite, [], T0 - DAY, T0, 48)).toEqual({
      from: T0 - DAY,
      stepMs: 30 * MIN,
      values: [],
    });
  });

  it('gives very many series coarser steps, and lets the server do other work in between', async () => {
    const many = Array.from({ length: 500 }, (_, i) => i + 1);
    let turns = 0;
    let done = false;
    const history = queryHistory(database.sqlite, many, T0 - DAY, T0, 1_000).finally(() => {
      done = true;
    });
    while (!done) {
      await nextTurn();
      turns += 1;
    }
    const { stepMs, values } = await history;
    expect(stepMs).toBe(15 * MIN);
    expect(values).toHaveLength(500);
    expect(turns).toBeGreaterThanOrEqual(500);
  });

  it('answers from the next coarser tier once the finer rows have expired', async () => {
    const id = seed([
      [T0 - 100 * DAY, 1],
      [T0 - 10 * DAY, 2],
      [T0 - 2 * DAY, 3],
      [T0 - 10 * MIN, 4],
    ]);
    const answer = async (from: number, to: number) => {
      const { stepMs, values } = await queryHistory(database.sqlite, [id], from, to, 1_000);
      return [stepMs, ...(values[0] ?? []).filter((value) => value !== null)];
    };
    // Nothing has expired yet: the width of the steps decides alone.
    rollUpMetrics(database.sqlite, T0);
    expect(await answer(T0 - 10 * DAY, T0 - 9 * DAY)).toEqual([87_000, 2]);
    pruneMetrics(database.sqlite, T0, RETENTION);
    while (pruneMetrics(database.sqlite, T0, RETENTION) > 0);
    // The rows decide, not the setting: a longer retention does not bring back what is gone.
    expect(await answer(T0 - 10 * DAY, T0 - 9 * DAY)).toEqual([5 * MIN, 2]);
    expect(await answer(T0 - 100 * DAY, T0 - 99 * DAY)).toEqual([HOUR, 1]);
    expect(await answer(T0 - 2 * DAY, T0)).toEqual([173_000, 3, 4]);
    expect(await answer(T0 - 8 * DAY, T0 - 7 * DAY)).toEqual([87_000]);
    while (pruneMetrics(database.sqlite, T0, { rawMs: DAY, fiveMinMs: 14 * DAY, hourMs: 90 * DAY }) > 0);
    expect(await answer(T0 - 2 * DAY, T0)).toEqual([5 * MIN, 3, 4]);
  });

  it('goes on rolling up after the clock ran ahead for a while', () => {
    seed([
      [T0 + 400 * DAY, 9],
      [T0 - HOUR, 1],
      [T0 - 10 * MIN, 2],
    ]);
    rollUpMetrics(database.sqlite, T0 + 400 * DAY + HOUR);
    database.sqlite.prepare('DELETE FROM metric_5m WHERE bucket < ?').run(T0 + DAY);
    rollUpMetrics(database.sqlite, T0);
    expect(database.sqlite.prepare('SELECT avg FROM metric_5m WHERE bucket < ? ORDER BY bucket').all(T0)).toEqual([
      { avg: 1 },
      { avg: 2 },
    ]);
  });

  it('keeps a bucket whose sources have expired in part', () => {
    const base = T0 - HOUR;
    seed([
      [base, 10],
      [base + MIN, 20],
    ]);
    rollUpMetrics(database.sqlite, T0);
    database.sqlite.prepare('DELETE FROM metric_raw WHERE ts = ?').run(base);
    rollUpMetrics(database.sqlite, T0);
    expect(database.sqlite.prepare('SELECT avg, count FROM metric_5m').get()).toEqual({ avg: 15, count: 2 });
  });

  it('works off a shortened retention in slices', () => {
    const values: [number, number][] = [];
    for (let h = 0; h < 48; h++) values.push([T0 - 2 * DAY + h * HOUR, h]);
    seed(values);
    const short = { ...RETENTION, rawMs: DAY };
    expect(pruneMetrics(database.sqlite, T0, short)).toBe(6);
    let runs = 1;
    while (pruneMetrics(database.sqlite, T0, short) > 0) runs += 1;
    expect(runs).toBe(4);
    expect(database.sqlite.prepare('SELECT min(ts) AS ts, count(*) AS n FROM metric_raw').get()).toEqual({
      ts: T0 - DAY,
      n: 24,
    });
  });

  it('weighs the averages of a step by how many values are behind them', async () => {
    const id = seed([
      [T0 - 10 * MIN, 1],
      [T0 - 9 * MIN, 1],
      [T0 - 8 * MIN, 1],
      [T0 - 4 * MIN, 5],
    ]);
    rollUpMetrics(database.sqlite, T0);
    expect((await queryHistory(database.sqlite, [id], T0 - 10 * MIN, T0, 1)).values).toEqual([[2]]);
  });

  it('prunes each tier after its retention', () => {
    const id = seed([
      [T0 - RETENTION.rawMs - 1, 1],
      [T0 - 1_000, 2],
    ]);
    const insert = (table: string, bucket: number) =>
      database.sqlite
        .prepare(`INSERT INTO ${table} (series_id, bucket, avg, min, max, count) VALUES (?, ?, 1, 1, 1, 1)`)
        .run(id, bucket);
    insert('metric_5m', T0 - RETENTION.fiveMinMs - 1);
    insert('metric_5m', T0 - DAY);
    insert('metric_1h', T0 - RETENTION.hourMs - 1);
    insert('metric_1h', T0 - DAY);
    expect(pruneMetrics(database.sqlite, T0, RETENTION)).toBe(3);
    for (const table of ['metric_raw', 'metric_5m', 'metric_1h']) {
      expect(database.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 1 });
    }
  });
});

describe('links between integrations', () => {
  const named = (
    kind: 'Guest' | 'Host' | 'Client' | 'Backup',
    externalId: string,
    identifiers: string[],
    more = {},
  ) => ({
    kind,
    externalId,
    name: externalId,
    status: 'ok' as const,
    identifiers,
    ...more,
  });
  const add = (id: string, pluginId: string) =>
    database.sqlite
      .prepare(
        "INSERT INTO plugin_instances (id, plugin_id, name, status, config_json, created_at, updated_at) VALUES (?, ?, ?, 'active', '{}', 0, 0)",
      )
      .run(id, pluginId, id.toUpperCase());
  const report = (id: string, list: object[], now = T0) =>
    store.applySnapshot(id, 'c', { entities: list, metrics: [] }, now, { graceMs: MIN });
  const seen = (id: string) => store.links(id).map((l) => [l.relation, l.target.instanceName, l.target.name]);

  beforeEach(() => {
    add('pve', 'proxmox-ve');
    add('pbs', 'proxmox-backup-server');
    add('docker', 'docker');
    report('pve', [named('Guest', 'lxc/102', ['pve-guest:102', 'host:gitea']), named('Guest', 'lxc/103', [])]);
    report('pbs', [
      named('Backup', 'main/ct/102', ['pve-guest:102'], { status: 'crit' }),
      named('Backup', 'offsite/ct/102', ['pve-guest:102']),
    ]);
    report('docker', [named('Host', 'engine', ['host:gitea'])]);
  });

  it('finds backups and the same machine elsewhere, from both sides', () => {
    expect(seen('pve')).toEqual([
      ['same-as', 'DOCKER', 'engine'],
      ['backed-up-by', 'PBS', 'main/ct/102'],
      ['backed-up-by', 'PBS', 'offsite/ct/102'],
    ]);
    expect(store.links('pve')[1]?.target).toMatchObject({ kind: 'Backup', status: 'crit', pluginId: PBS });
    // Two backups of one guest are not linked to each other.
    expect(seen('pbs')).toEqual([
      ['backs-up', 'PVE', 'lxc/102'],
      ['backs-up', 'PVE', 'lxc/102'],
    ]);
    expect(seen('docker')).toEqual([['same-as', 'PVE', 'lxc/102']]);
    expect(seen('i1')).toEqual([]);
  });

  it('links nothing when an identifier fits two machines of one plugin', () => {
    add('pve2', 'proxmox-ve');
    report('pve2', [named('Guest', 'lxc/102', ['pve-guest:102'])]);
    expect(seen('pve')).toEqual([['same-as', 'DOCKER', 'engine']]);
    expect(seen('pbs')).toEqual([]);
  });

  it('follows renames, and leaves out what a device no longer reports', () => {
    report('docker', [named('Host', 'engine', ['host:other'])]);
    expect(seen('docker')).toEqual([]);
    report('docker', [named('Host', 'engine', ['host:gitea'])]);
    expect(seen('docker')).toHaveLength(1);
    // The number went to a new VM; the old container is only remembered.
    report('pve', [named('Guest', 'qemu/102', ['pve-guest:102'])], T0 + HOUR);
    expect(seen('pbs')).toEqual([
      ['backs-up', 'PVE', 'qemu/102'],
      ['backs-up', 'PVE', 'qemu/102'],
    ]);
    // A deleted backup is worth knowing about.
    report('pbs', [named('Backup', 'main/ct/102', ['pve-guest:102'])], T0 + HOUR);
    expect(store.links('pve').map((l) => [l.target.name, l.target.status])).toEqual([
      ['main/ct/102', 'ok'],
      ['offsite/ct/102', 'unknown'],
    ]);
  });

  it('writes identifiers only when they change', () => {
    const changes = () => (database.sqlite.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = changes();
    report('docker', [named('Host', 'engine', ['host:gitea'])]);
    // The entity itself, nothing else.
    expect(changes() - before).toBe(1);
  });

  it('refuses identifiers the helpers of the SDK do not make', () => {
    expect(() => report('docker', [named('Host', 'engine', ['Host:Gitea'])])).toThrow(InvalidSnapshotError);
  });
});

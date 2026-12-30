import { setImmediate as nextTurn } from 'node:timers/promises';
import type Database from 'better-sqlite3';
import { pruneAlertEvents } from '../alerts/engine.ts';
import { pruneAudit } from '../audit.ts';
import { Throttle } from '../auth/throttle.ts';
import type { DatabaseHandle, Db } from '../db/database.ts';
import { readSettings } from '../settings.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long each tier keeps its rows (ADR 0004). */
export interface Retention {
  rawMs: number;
  fiveMinMs: number;
  hourMs: number;
}

export function readRetention(db: Db): Retention {
  const { raw, fiveMinutes, hourly } = readSettings(db).retentionDays;
  return { rawMs: raw * DAY, fiveMinMs: fiveMinutes * DAY, hourMs: hourly * DAY };
}

const FIVE_MIN = 5 * MINUTE;
/** With more values than this in one answer, every series gets coarser steps. */
const MAX_VALUES = 50_000;

interface MetricWrite {
  entityId: number;
  name: string;
  unit: string;
  value: number;
  ts: number;
}

const statements = new WeakMap<Database.Database, ReturnType<typeof prepare>>();

function prepare(sqlite: Database.Database) {
  return {
    findSeries: sqlite.prepare<[number, string], { id: number }>(
      'SELECT id FROM metric_series WHERE entity_id = ? AND name = ?',
    ),
    insertSeries: sqlite.prepare<[number, string, string], { id: number }>(
      'INSERT INTO metric_series (entity_id, name, unit) VALUES (?, ?, ?) RETURNING id',
    ),
    insertRaw: sqlite.prepare<[number, number, number]>(
      'INSERT INTO metric_raw (series_id, ts, value) VALUES (?, ?, ?) ON CONFLICT (series_id, ts) DO UPDATE SET value = excluded.value',
    ),
  };
}

function statementsFor(sqlite: Database.Database) {
  let prepared = statements.get(sqlite);
  if (!prepared) {
    prepared = prepare(sqlite);
    statements.set(sqlite, prepared);
  }
  return prepared;
}

/** Appends raw values, creating series on first use. Runs inside the caller's transaction. */
export function writeMetrics(sqlite: Database.Database, values: readonly MetricWrite[]): number[] {
  const s = statementsFor(sqlite);
  const seriesIds = new Set<number>();
  for (const value of values) {
    const id =
      s.findSeries.get(value.entityId, value.name)?.id ??
      (s.insertSeries.get(value.entityId, value.name, value.unit) as { id: number }).id;
    s.insertRaw.run(id, value.ts, value.value);
    seriesIds.add(id);
  }
  return [...seriesIds];
}

/**
 * Folds completed buckets into the 5-minute and hourly tiers (ADR 0004), series by series along the primary
 * key. Idempotent: it recomputes from the newest completed bucket on, so a repeated or interrupted run
 * converges to the same rows. Buckets in the future, left behind by a clock that ran ahead, do not count as
 * the newest. A bucket is never replaced by one from fewer values: its sources may have expired in part.
 */
export function rollUpMetrics(sqlite: Database.Database, now: number): { fiveMin: number; hour: number } {
  const series = sqlite.prepare('SELECT id FROM metric_series').pluck().all() as number[];
  const tier = (table: string, step: number, source: string, column: string, aggregates: string) => {
    const end = Math.floor(now / step) * step;
    const start = sqlite
      .prepare<{ id: number; end: number }, number | null>(
        `SELECT coalesce(
           (SELECT max(bucket) FROM ${table} WHERE series_id = @id AND bucket < @end),
           (SELECT min(${column}) FROM ${source} WHERE series_id = @id))`,
      )
      .pluck();
    const fold = sqlite.prepare(
      `INSERT INTO ${table} (series_id, bucket, avg, min, max, count)
       SELECT series_id, (${column} / ${step}) * ${step} AS b, ${aggregates}
       FROM ${source} WHERE series_id = ? AND ${column} >= ? AND ${column} < ? GROUP BY b
       ON CONFLICT (series_id, bucket) DO UPDATE SET
         avg = excluded.avg, min = excluded.min, max = excluded.max, count = excluded.count
       WHERE excluded.count >= count`,
    );
    let written = 0;
    for (const id of series) {
      const from = start.get({ id, end });
      if (from === null || from === undefined || from >= end) continue;
      written += fold.run(id, Math.floor(from / step) * step, end).changes;
    }
    return written;
  };

  return sqlite.transaction(() => ({
    fiveMin: tier('metric_5m', FIVE_MIN, 'metric_raw', 'ts', 'avg(value), min(value), max(value), count(*)'),
    hour: tier(
      'metric_1h',
      HOUR,
      'metric_5m',
      'bucket',
      'sum(avg * count) / sum(count), min(min), max(max), sum(count)',
    ),
  }))();
}

/**
 * Deletes expired rows series by series, so each statement walks the primary key and stays short
 * (there is no index on `ts` alone). One run removes at most a slice of about 800 rows per series and tier:
 * after a shorter retention was set, the rest goes in the next runs instead of blocking the server.
 */
export function pruneMetrics(sqlite: Database.Database, now: number, retention: Retention): number {
  const series = sqlite.prepare('SELECT id FROM metric_series').pluck().all() as number[];
  const tier = (table: string, column: string, cutoff: number, slice: number) => {
    const statement = sqlite.prepare(
      `DELETE FROM ${table} WHERE series_id = @id
       AND ${column} < min(@cutoff, (SELECT min(${column}) FROM ${table} WHERE series_id = @id) + @slice)`,
    );
    return (id: number) => statement.run({ id, cutoff, slice }).changes;
  };
  const tiers = [
    tier('metric_raw', 'ts', now - retention.rawMs, 6 * HOUR),
    tier('metric_5m', 'bucket', now - retention.fiveMinMs, 3 * DAY),
    tier('metric_1h', 'bucket', now - retention.hourMs, 30 * DAY),
  ];
  let removed = 0;
  for (const id of series) {
    for (const prune of tiers) removed += prune(id);
  }
  return removed;
}

const WEIGHTED = 'sum(avg * count) / sum(count)';

/** Finest first. */
const TIERS = [
  { table: 'metric_raw', column: 'ts', average: 'avg(value)', step: 1_000 },
  { table: 'metric_5m', column: 'bucket', average: WEIGHTED, step: FIVE_MIN },
  { table: 'metric_1h', column: 'bucket', average: WEIGHTED, step: HOUR },
] as const;

/** True when a coarser tier still has rows from the start of the window that have expired in this one. */
function hasExpired(sqlite: Database.Database, index: number, seriesId: number, from: number, to: number): boolean {
  const { table, column } = TIERS[index] as (typeof TIERS)[number];
  const oldest = sqlite
    .prepare(`SELECT min(${column}) FROM ${table} WHERE series_id = ? AND ${column} >= ?`)
    .pluck()
    .get(seriesId, from) as number | null;
  return TIERS.slice(index + 1).some((coarser) => {
    const before = Math.min(to, oldest === null ? to : Math.floor(oldest / coarser.step) * coarser.step);
    return (
      sqlite
        .prepare(`SELECT 1 FROM ${coarser.table} WHERE series_id = ? AND bucket >= ? AND bucket < ? LIMIT 1`)
        .get(seriesId, from, before) !== undefined
    );
  });
}

/**
 * The averages of several series over a window, in the same steps for all of them and null where a step has no
 * value (ADR 0004). `points` steps cover the window, plus the rest of the step it starts in. The coarsest tier
 * that is fine enough answers, unless rows of one series have expired there; then the next coarser one does.
 * SQLite answers synchronously and a year of 500 series takes a second, so the server gets a turn after each.
 */
export async function queryHistory(
  sqlite: Database.Database,
  seriesIds: readonly number[],
  from: number,
  to: number,
  points: number,
): Promise<{ from: number; stepMs: number; values: (number | null)[][] }> {
  const wanted = (to - from) / Math.min(points, Math.ceil(MAX_VALUES / Math.max(seriesIds.length, 1)));
  const index = TIERS.findIndex((_tier, i) => {
    const coarser = TIERS[i + 1];
    return !coarser || (coarser.step > wanted && !seriesIds.some((id) => hasExpired(sqlite, i, id, from, to)));
  });
  const { table, column, average, step } = TIERS[index] as (typeof TIERS)[number];
  const stepMs = Math.ceil(wanted / step) * step;
  const start = Math.floor(from / stepMs) * stepMs;
  const length = Math.ceil((to - start) / stepMs);
  // Bound JS numbers arrive as REAL; the casts keep the division integral.
  const averages = sqlite.prepare<[number, number, number, number, number], { step: number; value: number }>(
    `SELECT (${column} - CAST(? AS INTEGER)) / CAST(? AS INTEGER) AS step, ${average} AS value
     FROM ${table} WHERE series_id = ? AND ${column} >= ? AND ${column} < ? GROUP BY 1`,
  );
  const values: (number | null)[][] = [];
  for (const id of seriesIds) {
    const row = new Array<number | null>(length).fill(null);
    // Five digits are plenty for a chart and keep the answer small.
    for (const { step, value } of averages.all(start, stepMs, id, start, to)) row[step] = Number(value.toPrecision(5));
    values.push(row);
    await nextTurn();
  }
  return { from: start, stepMs, values };
}

/** Rolls up and prunes metrics, and removes expired audit rows, alert events and failed sign-ins every five minutes; returns a stop function. */
export function startMaintenance(
  { db, sqlite }: DatabaseHandle,
  now: () => number,
  onError: (error: unknown) => void,
): () => void {
  const metrics = () => {
    rollUpMetrics(sqlite, now());
    pruneMetrics(sqlite, now(), readRetention(db));
  };
  const audit = () => pruneAudit(db, now());
  const alerts = () => pruneAlertEvents(db, now());
  const throttle = new Throttle(db, now);
  const attempts = () => throttle.prune();
  const timer = setInterval(() => {
    // One failing job must not keep the others from running.
    for (const job of [metrics, audit, alerts, attempts]) {
      try {
        job();
      } catch (error) {
        onError(error);
      }
    }
  }, FIVE_MIN);
  timer.unref();
  return () => clearInterval(timer);
}

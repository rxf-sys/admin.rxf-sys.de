import type { InstanceHealth, InstanceProblem, InstanceResponse } from '@rxf/contracts';
import {
  type Collector,
  type CollectResult,
  CredentialsRejectedError,
  createHttpClient,
  createNetClient,
  createTokenCache,
  type DeviceSocketOptions,
  ExcessiveAccessError,
  type HttpClient,
  type NetClient,
  openDeviceSocket,
  PluginHttpError,
  type ServerPlugin,
  type StreamCollector,
  StreamError,
  type TokenCache,
} from '@rxf/sdk';
import type { FastifyBaseLogger } from 'fastify';
import { type EntityStore, InvalidSnapshotError } from '../data/entities.ts';
import type { PluginHost } from '../plugins/host.ts';
import type { InstanceRow, InstanceStore } from '../plugins/instances.ts';
import type { EventBus } from '../stream/bus.ts';
import { Semaphore } from '../util/semaphore.ts';
import { FULL_WRITE_EVERY_MS, LiveConnection, LOST_AFTER_MS } from './live.ts';

/** Consecutive failed runs after which the instance's circuit opens (ADR 0003). */
export const BREAKER_THRESHOLD = 3;
const BREAKER_FIRST_MS = 60_000;
const BACKOFF_MAX_MS = 15 * 60_000;
/** A part is overdue when it is this many of its intervals late. One failed run already makes it two of them late. */
const OVERDUE_INTERVALS = 3;
/** After the last viewer leaves, collectors stay on the active interval this long (ADR 0007). */
export const WATCH_GRACE_MS = 60_000;
const HTTP_TIMEOUT_CAP_MS = 60_000;
const DEFAULT_GLOBAL_CONCURRENCY = 8;
/** Live connections of all instances together (ADR 0010); they take none of the slots above. */
const MAX_STREAMS = 20;
const STREAM_CONNECT_MS = 10_000;

type AnyCollector = Collector<unknown>;

/** What a run or a live connection last showed; null before that. */
type Outcome = { problem: 'failing' | 'insecure' | null; at: number } | null;

/** Something that brings data: a collector or a live connection. */
interface Source {
  def: Pick<AnyCollector, 'id' | 'interval'>;
  last: Outcome;
  /** When it last delivered; before its first run, what is stored with its objects. */
  collectedAt: number | null;
  /** Stays until it delivers, also when nobody watches any more and its interval grows. */
  overdue: boolean;
}

interface CollectorState extends Source {
  def: AnyCollector;
  timer: NodeJS.Timeout | null;
  running: boolean;
}

interface StreamState extends Source {
  connection: LiveConnection;
}

/** What is known about an instance right now; `at` is when it was observed. */
export interface InstanceCheck {
  problem: InstanceProblem | null;
  at: number;
}

/** Problems no further attempt can solve, only an admin. */
type HaltProblem = 'certificate-changed' | 'credentials-rejected';

function haltProblem(error: unknown): HaltProblem | null {
  if (error instanceof PluginHttpError && error.code === 'TLS_PIN_MISMATCH') return 'certificate-changed';
  return error instanceof CredentialsRejectedError ? 'credentials-rejected' : null;
}

interface Runtime {
  row: InstanceRow;
  plugin: ServerPlugin;
  config: unknown;
  secrets: Readonly<Record<string, string>>;
  http: HttpClient;
  net: NetClient;
  tokens: TokenCache;
  controller: AbortController;
  /** Ends the runs still under way when the instance halts. */
  halt: AbortController;
  limiter: Semaphore | null;
  collectors: CollectorState[];
  stream: StreamState | null;
  failures: number;
  /** Set while the circuit is open; the first run after it is the half-open trial. */
  openUntil: number | null;
  /** Set when going on would do harm; nothing runs until the instance restarts. */
  halted: { problem: HaltProblem; at: number } | null;
  breakerMs: number;
  trialRunning: boolean;
  health: InstanceHealth;
  startedAt: number;
  /** When the active interval last began to count. */
  watchedSince: number;
  /** Ids of what is overdue, as the browsers know it. */
  overdue: string;
}

export interface SchedulerDeps {
  host: PluginHost;
  instances: InstanceStore;
  entities: EntityStore;
  bus: EventBus;
  log: FastifyBaseLogger;
  now: () => number;
  /** False in tests that do not exercise collectors: start() then does nothing. */
  enabled: boolean;
  globalConcurrency?: number;
  random?: () => number;
  /** For tests. */
  openSocket?: typeof openDeviceSocket;
  /** Called whenever `check()` may answer something new. */
  onCheck?: (instanceId: string) => void;
}

/** ±10 % so instances with the same interval do not fire in lockstep (ADR 0003). */
function jitter(ms: number, random: () => number): number {
  return Math.round(ms * (0.9 + random() * 0.2));
}

/** Only codes and short messages reach the log; device answers and secrets never do (ADR 0006). */
function describeFailure(error: unknown): { code: string; message: string } {
  if (error instanceof PluginHttpError || error instanceof CredentialsRejectedError || error instanceof StreamError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof InvalidSnapshotError) return { code: 'INVALID_SNAPSHOT', message: error.message };
  if (error instanceof Error && error.name === 'CollectorTimeout') return { code: 'TIMEOUT', message: error.message };
  // Of an error of a plugin only the code, if it has one: the message could quote the device.
  const code = error instanceof Error && 'code' in error ? error.code : null;
  return {
    code: typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'COLLECTOR_FAILED',
    message: error instanceof Error ? error.name : 'non-error thrown',
  };
}

/** A plugin's collectors, fixed or derived from the instance's config (ADR 0003). */
export function collectorsOf(plugin: ServerPlugin, config: unknown): AnyCollector[] {
  const collectors = typeof plugin.collectors === 'function' ? plugin.collectors(config as never) : plugin.collectors;
  return (collectors ?? []) as AnyCollector[];
}

/** Everything of the instance that brings data. */
const sourcesOf = ({ collectors, stream }: Runtime): readonly Source[] =>
  stream ? [...collectors, stream] : collectors;

const overdueOf = (runtime: Runtime): readonly Source[] => sourcesOf(runtime).filter(({ overdue }) => overdue);

const latest = (times: readonly (number | null)[]): number | null =>
  times.reduce((a, b) => (a === null || (b !== null && b > a) ? b : a), null);

const newestOf = (runtime: Runtime): number | null => latest(sourcesOf(runtime).map(({ collectedAt }) => collectedAt));

/** One source that works does not hide another that keeps failing, nor an open circuit. */
function healthOf(runtime: Runtime): InstanceHealth {
  // A run that finishes after the halt must not hide its reason.
  if (runtime.halted) return runtime.halted.problem;
  if (runtime.openUntil !== null) return 'breaker-open';
  return sourcesOf(runtime).some(({ last }) => last?.problem) ? 'failing' : 'ok';
}

/** When the clock is set back, times from before lie ahead of it, and what they belong to would never get old. */
function dropFuture(runtime: Runtime, now: number): void {
  runtime.startedAt = Math.min(runtime.startedAt, now);
  runtime.watchedSince = Math.min(runtime.watchedSince, now);
  for (const source of sourcesOf(runtime)) {
    if (source.collectedAt !== null) source.collectedAt = Math.min(source.collectedAt, now);
  }
}

/**
 * Runs the collectors of active instances (ADR 0003, 0007): jittered intervals, timeout, exponential backoff,
 * a circuit breaker per instance, a concurrency limit per instance and globally, and active vs. background
 * intervals depending on whether someone watches. Runs of one collector never overlap: the next run is only
 * scheduled when the previous one has finished.
 */
export class Scheduler {
  readonly #deps: SchedulerDeps;
  readonly #global: Semaphore;
  readonly #random: () => number;
  readonly #runtimes = new Map<string, Runtime>();
  /** Active instances that could not start, with the time of the attempt. */
  readonly #notStarted = new Map<string, number>();
  readonly #watchers = new Map<string, ReadonlySet<string>>();
  readonly #lastWatched = new Map<string, number>();

  constructor(deps: SchedulerDeps) {
    this.#deps = deps;
    this.#global = new Semaphore(deps.globalConcurrency ?? DEFAULT_GLOBAL_CONCURRENCY);
    this.#random = deps.random ?? Math.random;
  }

  health(instanceId: string): InstanceHealth {
    return this.#runtimes.get(instanceId)?.health ?? (this.#notStarted.has(instanceId) ? 'failing' : 'idle');
  }

  /** What is wrong with the instance itself; null while nothing is known, e.g. right after a restart. */
  check(instanceId: string): InstanceCheck | null {
    const notStarted = this.#notStarted.get(instanceId);
    if (notStarted !== undefined) return { problem: 'stopped', at: notStarted };
    const runtime = this.#runtimes.get(instanceId);
    if (!runtime) return null;
    if (runtime.halted) return runtime.halted;
    const sources = sourcesOf(runtime);
    const runs = sources.flatMap(({ last }) => (last ? [last] : []));
    // Only failed runs count as an observation, so one that succeeds does not prolong the failure of another.
    for (const problem of ['insecure', 'failing'] as const) {
      const at = Math.max(...runs.filter((run) => run.problem === problem).map((run) => run.at));
      if (Number.isFinite(at)) return { problem, at };
    }
    if (runs.length < sources.length) return null;
    return { problem: null, at: Math.max(...runs.map((run) => run.at)) };
  }

  /** How old the data of the instance is, and which part of it is older than the rest. */
  freshness(instanceId: string): Pick<InstanceResponse, 'collectedAt' | 'overdue'> {
    const runtime = this.#runtimes.get(instanceId);
    if (!runtime) return { collectedAt: latest([...this.#deps.entities.lastSeen(instanceId).values()]), overdue: [] };
    dropFuture(runtime, this.#deps.now());
    return {
      collectedAt: newestOf(runtime),
      overdue: overdueOf(runtime).map(({ def, collectedAt }) => ({ id: def.id, collectedAt })),
    };
  }

  /**
   * Reports an error of a request someone made outside the collectors, e.g. a query: a rejected password halts the
   * instance there as well. It only ever halts what runs now, so a late error cannot stop an instance whose
   * password was changed in between.
   */
  reporter(instanceId: string): (error: unknown) => void {
    const runtime = this.#runtimes.get(instanceId);
    return (error) => {
      const problem = haltProblem(error);
      if (runtime && problem && !runtime.halted && !runtime.controller.signal.aborted) {
        this.#halt(runtime, problem, error);
      }
    };
  }

  isRunning(instanceId: string): boolean {
    return this.#runtimes.has(instanceId);
  }

  async startAll(): Promise<void> {
    for (const row of this.#deps.instances.list()) {
      if (row.status !== 'active') continue;
      try {
        await this.start(row);
      } catch (error) {
        this.#deps.log.error({ instanceId: row.id, ...describeFailure(error) }, 'instance could not start');
      }
    }
  }

  /** Loads the plugin and schedules its collectors; the first run follows right away. */
  async start(row: InstanceRow): Promise<void> {
    if (!this.#deps.enabled || this.#runtimes.has(row.id)) return;
    try {
      await this.#start(row);
      this.#notStarted.delete(row.id);
    } catch (error) {
      this.#notStarted.set(row.id, this.#deps.now());
      this.#deps.onCheck?.(row.id);
      throw error;
    }
  }

  async #start({ id, pluginId }: InstanceRow): Promise<void> {
    const plugin = await this.#deps.host.load(pluginId);
    // Another request may have paused, removed, changed or started it meanwhile. No await follows until the
    // runtime is registered, so this check holds.
    const row = this.#deps.instances.find(id);
    if (row?.status !== 'active' || this.#runtimes.has(id)) return;
    const { config: rawConfig, secretValues } = this.#deps.instances.runtimeConfig(row);
    const config = plugin.config.schema.parse(rawConfig);
    const collectors = collectorsOf(plugin, config);
    const stream = plugin.stream as StreamCollector<unknown> | undefined;
    this.#removeOrphans(row.id, [...collectors, ...(stream ? [stream] : [])]);
    if (collectors.length === 0 && !stream) return;
    if (stream && [...this.#runtimes.values()].filter((other) => other.stream).length >= MAX_STREAMS) {
      throw new StreamError('STREAM_LIMIT', `more than ${MAX_STREAMS} live connections`);
    }
    const timeouts = [...collectors.map((c) => c.timeoutMs), ...(stream ? [STREAM_CONNECT_MS] : [])];
    const timeoutMs = Math.min(Math.max(...timeouts), HTTP_TIMEOUT_CAP_MS);
    const targets = this.#deps.instances.targets(plugin, row, config);
    const allowBlockedAddresses = plugin.allowBlockedAddresses?.(config) ?? false;
    const stored = this.#deps.entities.lastSeen(row.id);
    const now = this.#deps.now();
    const runtime: Runtime = {
      row,
      plugin,
      config,
      secrets: secretValues,
      http: createHttpClient({ targets, requests: plugin.requests.collect, timeoutMs, allowBlockedAddresses }),
      net: createNetClient({ targets, timeoutMs, allowBlockedAddresses }),
      tokens: createTokenCache(this.#deps.now),
      controller: new AbortController(),
      halt: new AbortController(),
      limiter: plugin.maxConcurrent ? new Semaphore(plugin.maxConcurrent) : null,
      collectors: collectors.map((def) => ({
        def,
        timer: null,
        running: false,
        last: null,
        collectedAt: stored.get(def.id) ?? null,
        overdue: false,
      })),
      stream: null,
      failures: 0,
      openUntil: null,
      halted: null,
      breakerMs: BREAKER_FIRST_MS,
      trialRunning: false,
      health: 'ok',
      startedAt: now,
      watchedSince: now,
      overdue: '',
    };
    this.#runtimes.set(row.id, runtime);
    for (const state of runtime.collectors) this.#schedule(runtime, state, 0);
    if (stream) {
      this.#startStream(runtime, stream, { targets, allowBlockedAddresses }, stored.get(stream.id) ?? null);
    }
    this.#publishInstance(runtime);
  }

  /** Aborts running collectors, cancels timers and drops decrypted secrets from memory. */
  async stop(instanceId: string): Promise<void> {
    this.#notStarted.delete(instanceId);
    const runtime = this.#runtimes.get(instanceId);
    if (!runtime) return;
    this.#runtimes.delete(instanceId);
    runtime.controller.abort();
    runtime.stream?.connection.stop();
    for (const state of runtime.collectors) {
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
    }
    await runtime.http.close();
  }

  async restart(row: InstanceRow): Promise<void> {
    await this.stop(row.id);
    await this.start(row);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.#runtimes.keys()].map((id) => this.stop(id)));
  }

  /** Replaces the set of instances one stream connection watches (ADR 0007). */
  watch(connectionId: string, instanceIds: readonly string[]): void {
    // Within the grace period the collectors still run at the active interval, so there is nothing to catch up on.
    const idle = instanceIds.filter((id) => !this.#isWatched(id));
    this.unwatch(connectionId);
    this.#watchers.set(connectionId, new Set(instanceIds));
    for (const id of idle) {
      const runtime = this.#runtimes.get(id);
      if (runtime) runtime.watchedSince = this.#deps.now();
      this.#pullForward(id);
    }
  }

  unwatch(connectionId: string): void {
    for (const id of this.#watchers.get(connectionId) ?? []) {
      // The ids come from the browser; only those of running instances are worth remembering.
      if (this.#runtimes.has(id)) this.#lastWatched.set(id, this.#deps.now());
    }
    this.#watchers.delete(connectionId);
  }

  #isWatched(instanceId: string): boolean {
    if ([...this.#watchers.values()].some((ids) => ids.has(instanceId))) return true;
    const last = this.#lastWatched.get(instanceId);
    return last !== undefined && this.#deps.now() - last < WATCH_GRACE_MS;
  }

  /** Runs the instance's idle collectors now, e.g. after an action changed something (ADR 0003). */
  refresh(instanceId: string): void {
    this.#pullForward(instanceId);
  }

  /** A viewer arrived: run now instead of waiting for the background interval. */
  #pullForward(instanceId: string): void {
    const runtime = this.#runtimes.get(instanceId);
    if (!runtime || runtime.openUntil !== null || runtime.halted) return;
    for (const state of runtime.collectors) {
      if (state.running || !state.timer) continue;
      clearTimeout(state.timer);
      this.#schedule(runtime, state, 0);
    }
  }

  #schedule(runtime: Runtime, state: CollectorState, delayMs: number): void {
    if (this.#runtimes.get(runtime.row.id) !== runtime || runtime.halted) return;
    state.timer = setTimeout(() => {
      state.timer = null;
      void this.#run(runtime, state);
    }, delayMs);
    state.timer.unref();
  }

  #interval(runtime: Runtime, def: AnyCollector): number {
    return this.#isWatched(runtime.row.id) ? def.interval.activeMs : def.interval.backgroundMs;
  }

  async #run(runtime: Runtime, state: CollectorState): Promise<void> {
    const { now } = this.#deps;
    const trial = runtime.openUntil !== null;
    if (runtime.openUntil !== null) {
      if (now() < runtime.openUntil) return this.#schedule(runtime, state, runtime.openUntil - now());
      // Half-open: exactly one trial run; the other collectors wait for its outcome.
      if (runtime.trialRunning) return this.#schedule(runtime, state, this.#interval(runtime, state.def));
      runtime.trialRunning = true;
    }
    state.running = true;
    /** Stopped or halted in between, maybe before it was this run's turn. */
    const over = () => runtime.controller.signal.aborted || runtime.halted !== null;
    let delay: number;
    try {
      await this.#global.run(() =>
        runtime.limiter ? runtime.limiter.run(() => this.#attempt(runtime, state)) : this.#attempt(runtime, state),
      );
      if (over()) return;
      delay = this.#succeeded(runtime, state);
    } catch (error) {
      if (over()) return;
      delay = this.#failed(runtime, state, error);
    } finally {
      state.running = false;
      if (trial) runtime.trialRunning = false;
    }
    this.#schedule(runtime, state, delay);
  }

  /**
   * Halts the instance while the run still holds its slot. The run waiting for that slot starts before the caller
   * of this one hears of the failure, and would try the rejected password once more.
   */
  async #attempt(runtime: Runtime, state: CollectorState): Promise<void> {
    if (runtime.halted) return;
    try {
      await this.#collect(runtime, state);
    } catch (error) {
      const problem = haltProblem(error);
      if (problem && !runtime.halted && !runtime.controller.signal.aborted) this.#halt(runtime, problem, error);
      throw error;
    }
  }

  async #collect(runtime: Runtime, state: CollectorState): Promise<void> {
    if (runtime.controller.signal.aborted) return;
    const { def } = state;
    const timeout = AbortSignal.timeout(def.timeoutMs);
    const signal = AbortSignal.any([runtime.controller.signal, runtime.halt.signal, timeout]);
    const log = this.#deps.log.child({ instanceId: runtime.row.id, pluginId: runtime.row.pluginId, collector: def.id });
    // A collector that ignores its signal must not hold the slot: the race ends with the timeout.
    const aborted = new Promise<never>((_resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          const error = new Error(`collector ${def.id} took longer than ${def.timeoutMs} ms`);
          error.name = 'CollectorTimeout';
          reject(error);
        },
        { once: true },
      );
    });
    const result = await Promise.race([
      def.run({
        config: runtime.config,
        secrets: runtime.secrets,
        http: runtime.http,
        net: runtime.net,
        tokens: runtime.tokens,
        log,
        now: this.#deps.now,
        signal,
      }),
      aborted,
    ]);
    if (runtime.controller.signal.aborted || runtime.halted) return;
    this.#store(runtime, def, result, 2 * def.interval.backgroundMs);
  }

  /** Writes a snapshot and tells the browsers what changed. */
  #store(
    runtime: Runtime,
    { id, onMissing = 'unknown' }: Pick<AnyCollector, 'id' | 'onMissing'>,
    result: CollectResult,
    graceMs: number,
  ): void {
    const outcome = this.#deps.entities.applySnapshot(runtime.row.id, id, result, this.#deps.now(), {
      graceMs,
      onMissing,
    });
    const version = this.#deps.now();
    const { kinds, problems } = outcome;
    if (kinds.length > 0) {
      this.#deps.bus.publish('entities', { instanceId: runtime.row.id, kinds, version, problems });
    }
    if (outcome.seriesIds.length > 0) {
      this.#deps.bus.publish('metrics', { instanceId: runtime.row.id });
    }
  }

  /**
   * Opens the instance's live connection (ADR 0010). It counts for the health of the instance but not for the
   * circuit breaker and the concurrency limits, since it has its own pauses and never ends.
   */
  #startStream(
    runtime: Runtime,
    def: StreamCollector<unknown>,
    access: Pick<DeviceSocketOptions, 'targets' | 'allowBlockedAddresses'>,
    collectedAt: number | null,
  ): void {
    const { row, plugin, config, secrets, http, net, tokens } = runtime;
    const { now } = this.#deps;
    const log = this.#deps.log.child({ instanceId: row.id, pluginId: row.pluginId, collector: def.id });
    const connection = new LiveConnection({
      connect: (events) =>
        (this.#deps.openSocket ?? openDeviceSocket)({
          url: def.url(config),
          rules: plugin.requests.stream ?? [],
          timeoutMs: STREAM_CONNECT_MS,
          ...access,
          ...events,
        }),
      open: (io) => def.open({ config, secrets, http, net, tokens, log, now, ...io }),
      write: (snapshot, settled) => {
        // Before that nothing counts as missing: it would clear alerts that an outage must not clear.
        if (settled) this.#store(runtime, def, snapshot, LOST_AFTER_MS);
        else this.#store(runtime, { id: def.id }, snapshot, Number.MAX_SAFE_INTEGER);
        this.#delivered(runtime, state);
      },
      failed: (error) => {
        const problem = haltProblem(error);
        if (problem) return this.#halt(runtime, problem, error);
        state.last = { problem: error instanceof ExcessiveAccessError ? 'insecure' : 'failing', at: now() };
        log.warn(describeFailure(error), 'live connection failed');
        this.#settle(runtime);
        this.#deps.onCheck?.(row.id);
      },
      lost: () => {
        const kinds = this.#deps.entities.markUnreachable(row.id, def.id, now());
        if (kinds.length === 0) return;
        this.#deps.bus.publish('entities', { instanceId: row.id, kinds, version: now(), problems: true });
      },
      now,
      random: this.#random,
    });
    // It writes at least this often, even when nothing changes.
    const interval = { activeMs: FULL_WRITE_EVERY_MS, backgroundMs: FULL_WRITE_EVERY_MS };
    const state: StreamState = { def: { id: def.id, interval }, connection, last: null, collectedAt, overdue: false };
    runtime.stream = state;
    connection.start();
  }

  /**
   * Looks for what stays away while other data comes. When nothing comes at all, the age of the whole says it. A
   * source has time from the start of the instance as well, and from the arrival of a viewer, because only then
   * does it run at the shorter interval.
   */
  #markOverdue(runtime: Runtime): void {
    dropFuture(runtime, this.#deps.now());
    const newest = newestOf(runtime) ?? 0;
    const watched = this.#isWatched(runtime.row.id);
    for (const source of sourcesOf(runtime)) {
      const { activeMs, backgroundMs } = source.def.interval;
      const late = (since: number, intervalMs: number) => newest - since > (1 + OVERDUE_INTERVALS) * intervalMs;
      const since = Math.max(source.collectedAt ?? 0, runtime.startedAt);
      if (late(since, backgroundMs)) source.overdue = true;
      if (watched && late(Math.max(since, runtime.watchedSince), activeMs)) source.overdue = true;
    }
  }

  /** Works out how the instance is doing, and tells the browsers once if any of it is new. */
  #settle(runtime: Runtime): void {
    this.#markOverdue(runtime);
    const health = healthOf(runtime);
    const overdue = overdueOf(runtime)
      .map(({ def }) => def.id)
      .join();
    if (health === runtime.health && overdue === runtime.overdue) return;
    runtime.health = health;
    runtime.overdue = overdue;
    this.#publishInstance(runtime);
  }

  #delivered(runtime: Runtime, source: Source): void {
    const { bus, now, onCheck } = this.#deps;
    const news = source.last?.problem !== null;
    const at = now();
    source.last = { problem: null, at };
    source.collectedAt = at;
    source.overdue = false;
    bus.publish('collected', { instanceId: runtime.row.id, at });
    this.#settle(runtime);
    if (news) onCheck?.(runtime.row.id);
  }

  #succeeded(runtime: Runtime, state: CollectorState): number {
    runtime.failures = 0;
    runtime.openUntil = null;
    runtime.breakerMs = BREAKER_FIRST_MS;
    this.#delivered(runtime, state);
    return jitter(this.#interval(runtime, state.def), this.#random);
  }

  #failed(runtime: Runtime, state: CollectorState, error: unknown): number {
    const interval = this.#interval(runtime, state.def);
    runtime.failures += 1;
    state.last = { problem: error instanceof ExcessiveAccessError ? 'insecure' : 'failing', at: this.#deps.now() };
    let wait = Math.min(jitter(interval * 2 ** runtime.failures, this.#random), BACKOFF_MAX_MS);
    if (runtime.failures >= BREAKER_THRESHOLD) {
      wait = runtime.openUntil === null ? runtime.breakerMs : Math.min(runtime.breakerMs * 2, BACKOFF_MAX_MS);
      runtime.breakerMs = wait;
      runtime.openUntil = this.#deps.now() + wait;
    }
    this.#settle(runtime);
    this.#deps.onCheck?.(runtime.row.id);
    this.#deps.log.warn(
      { instanceId: runtime.row.id, collector: state.def.id, failures: runtime.failures, ...describeFailure(error) },
      'collector run failed',
    );
    return wait;
  }

  /** Entities of collectors that no longer exist (a removed check interval, a plugin update) go away. */
  #removeOrphans(instanceId: string, collectors: readonly { id: string }[]): void {
    const kinds = this.#deps.entities.removeOrphans(
      instanceId,
      collectors.map((c) => c.id),
    );
    if (kinds.length === 0) return;
    this.#deps.bus.publish('entities', { instanceId, kinds, version: this.#deps.now(), problems: true });
  }

  /**
   * No more runs until an admin restarts the instance, by trusting the new certificate (ADR 0008, T10), changing
   * the credentials, or pausing and resuming. Retrying would hammer a device that may be impersonated, or lock
   * the account out.
   */
  #halt(runtime: Runtime, problem: HaltProblem, error: unknown): void {
    for (const state of runtime.collectors) {
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
    }
    runtime.halted = { problem, at: this.#deps.now() };
    runtime.halt.abort();
    runtime.stream?.connection.halt();
    this.#deps.log.warn({ instanceId: runtime.row.id, problem, ...describeFailure(error) }, 'collectors stopped');
    this.#settle(runtime);
    this.#deps.onCheck?.(runtime.row.id);
  }

  #publishInstance(runtime: Runtime): void {
    this.#deps.bus.publish('instance', {
      instanceId: runtime.row.id,
      status: runtime.row.status,
      health: runtime.health,
    });
  }
}

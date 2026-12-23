import type { InstanceHealth } from '@rxf/contracts';
import type { ChannelMessage } from '@rxf/sdk';
import { and, eq, gt, inArray, lt, max } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { failureCode } from '../actions/runner.ts';
import type { Db } from '../db/database.ts';
import { alertDeliveries, alertEvents, pluginInstances } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { callContext } from '../plugins/context.ts';
import type { PluginHost } from '../plugins/host.ts';
import type { InstanceRow, InstanceStore } from '../plugins/instances.ts';
import { readSettings } from '../settings.ts';
import type { EventBus } from '../stream/bus.ts';
import { alertMessage, testMessage } from './message.ts';

const SEND_TIMEOUT_MS = 30_000;
/** At most one message a minute per channel; what comes meanwhile waits and goes out together. */
const GAP_MS = 60_000;
/** Every test signs in twice and sends a message. */
const TEST_GAP_MS = 10_000;
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;
/** Nobody needs to hear a day later that something was down; the history has it. */
const MAX_AGE_MS = 24 * 60 * 60_000;

interface DispatcherDeps {
  db: Db;
  host: PluginHost;
  instances: InstanceStore;
  bus: EventBus;
  log: FastifyBaseLogger;
  now: () => number;
  publicOrigin: string;
  /** False in tests that do not exercise channels: nothing is sent then. */
  enabled: boolean;
}

/**
 * Hands alerts to the notification channels (ADR 0003, 0004). What is not delivered yet is stored, so neither
 * a restart nor a mail server that is down loses a message. A message counts as delivered once the channel
 * accepted it: if the process dies in between, it goes out twice rather than never.
 */
export class AlertDispatcher {
  readonly #deps: DispatcherDeps;
  readonly #running = new Map<string, { controller: AbortController; done: Promise<void> }>();
  readonly #lastSent = new Map<string, number>();
  /** End of the last test per channel; infinite while one runs. */
  readonly #lastTest = new Map<string, number>();
  #timer: NodeJS.Timeout | null = null;
  #stopped = false;

  constructor(deps: DispatcherDeps) {
    this.#deps = deps;
    deps.bus.subscribe((event) => {
      if (event.type === 'alerts') queueMicrotask(() => this.wake());
    });
  }

  /** Queues an entry of the history for every active channel; runs inside the engine's transaction. */
  enqueue(eventId: number): void {
    const { db, host } = this.#deps;
    const channels = host.catalog().filter((manifest) => manifest.category === 'channel');
    const pluginIds = channels.map((manifest) => manifest.id);
    const rows = db
      .select({ instanceId: pluginInstances.id })
      .from(pluginInstances)
      .where(and(eq(pluginInstances.status, 'active'), inArray(pluginInstances.pluginId, pluginIds)))
      .all();
    if (rows.length === 0) return;
    db.insert(alertDeliveries)
      .values(rows.map(({ instanceId }) => ({ instanceId, eventId, attempts: 0, nextAttemptAt: 0 })))
      .run();
  }

  /** Sends what is due and plans the next attempt. */
  wake(): void {
    if (!this.#deps.enabled || this.#stopped) return;
    try {
      this.#dropOld();
      const now = this.#deps.now();
      let next = Number.POSITIVE_INFINITY;
      for (const { instanceId, due } of this.#waiting()) {
        if (this.#running.has(instanceId)) continue;
        const gap = (this.#lastSent.get(instanceId) ?? Number.NEGATIVE_INFINITY) + GAP_MS;
        const wait = Math.max(due ?? 0, gap) - now;
        // Further away than any planned attempt: the clock has been set back since.
        if (wait <= 0 || wait > RETRY_MAX_MS) this.#start(instanceId);
        else next = Math.min(next, wait);
      }
      if (this.#timer) clearTimeout(this.#timer);
      this.#timer = Number.isFinite(next) ? setTimeout(() => this.wake(), next) : null;
      this.#timer?.unref();
    } catch (error) {
      this.#deps.log.error({ err: error }, 'alert messages could not be processed');
    }
  }

  /** The channel was paused, removed or changed: nothing goes out with the old settings any more. */
  async cancel(instanceId: string): Promise<void> {
    const run = this.#running.get(instanceId);
    run?.controller.abort();
    await run?.done;
  }

  /** After an admin changed or resumed the channel: do not wait for the next planned attempt. */
  retry(instanceId: string): void {
    this.#deps.db
      .update(alertDeliveries)
      .set({ nextAttemptAt: 0 })
      .where(eq(alertDeliveries.instanceId, instanceId))
      .run();
    this.wake();
  }

  /** `failing` while messages wait after a failed attempt. */
  health(instanceId: string): InstanceHealth {
    const failed = this.#deps.db
      .select({ id: alertDeliveries.id })
      .from(alertDeliveries)
      .where(and(eq(alertDeliveries.instanceId, instanceId), gt(alertDeliveries.attempts, 0)))
      .limit(1)
      .get();
    return failed ? 'failing' : 'ok';
  }

  /** Runs a test of a channel, one at a time and with a pause, so nobody locks the mail account by clicking. */
  async limitTests<T>(instanceId: string, test: () => Promise<T>): Promise<T> {
    const now = this.#deps.now();
    const last = this.#lastTest.get(instanceId) ?? Number.NEGATIVE_INFINITY;
    if (last === Number.POSITIVE_INFINITY || Math.abs(now - last) < TEST_GAP_MS) {
      throw new AppError(429, 'TEST_TOO_SOON', 'Wait a few seconds between two tests');
    }
    this.#lastTest.set(instanceId, Number.POSITIVE_INFINITY);
    try {
      return await test();
    } finally {
      this.#lastTest.set(instanceId, this.#deps.now());
    }
  }

  /** Sends one message right away; returns the error code when someone does not get it. */
  async sendTest(row: InstanceRow): Promise<string | null> {
    try {
      const { refused } = await this.#send(row, testMessage(this.#frame()), new AbortController().signal);
      return refused > 0 ? 'RECIPIENT_REFUSED' : null;
    } catch (error) {
      return failureCode(error, 'SEND_FAILED');
    }
  }

  /** Aborts running attempts; their messages stay stored and go out after the next start. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    for (const { controller } of this.#running.values()) controller.abort();
    await Promise.all([...this.#running.values()].map((run) => run.done));
  }

  #frame() {
    const { name, timeZone } = readSettings(this.#deps.db);
    return { name, timeZone, publicOrigin: this.#deps.publicOrigin };
  }

  /** Channels with waiting messages. New ones share the pause after a failure, so no login is tried early. */
  #waiting() {
    return this.#deps.db
      .select({ instanceId: alertDeliveries.instanceId, due: max(alertDeliveries.nextAttemptAt) })
      .from(alertDeliveries)
      .innerJoin(pluginInstances, eq(pluginInstances.id, alertDeliveries.instanceId))
      .where(eq(pluginInstances.status, 'active'))
      .groupBy(alertDeliveries.instanceId)
      .all();
  }

  #dropOld(): void {
    const { db, log, now } = this.#deps;
    const old = db
      .select({ id: alertEvents.id })
      .from(alertEvents)
      .where(lt(alertEvents.ts, now() - MAX_AGE_MS));
    const dropped = db.delete(alertDeliveries).where(inArray(alertDeliveries.eventId, old)).run().changes;
    if (dropped > 0) log.warn({ dropped }, 'alert messages given up after a day');
  }

  #start(instanceId: string): void {
    const controller = new AbortController();
    const done = this.#deliver(instanceId, controller.signal)
      .catch((error: unknown) => {
        this.#deps.log.error({ err: error, instanceId }, 'alert messages could not be processed');
        return false;
      })
      .then((settled) => {
        this.#running.delete(instanceId);
        // Something may have been queued meanwhile. Not after an unexpected error: it would loop.
        if (settled) this.wake();
      });
    this.#running.set(instanceId, { controller, done });
  }

  async #deliver(instanceId: string, signal: AbortSignal): Promise<boolean> {
    const { db, bus, instances, log, now } = this.#deps;
    const rows = db
      .select({ id: alertDeliveries.id, attempts: alertDeliveries.attempts, event: alertEvents })
      .from(alertDeliveries)
      .innerJoin(alertEvents, eq(alertEvents.id, alertDeliveries.eventId))
      .where(eq(alertDeliveries.instanceId, instanceId))
      .orderBy(alertEvents.id)
      .all();
    const mine = inArray(
      alertDeliveries.id,
      rows.map((row) => row.id),
    );
    const attempts = Math.max(...rows.map((row) => row.attempts));
    let health: InstanceHealth = 'ok';
    try {
      const message = alertMessage(
        rows.map((row) => row.event),
        this.#frame(),
      );
      const { refused } = await this.#send(instances.get(instanceId), message, signal);
      this.#lastSent.set(instanceId, now());
      db.delete(alertDeliveries).where(mine).run();
      log[refused > 0 ? 'warn' : 'info']({ instanceId, alerts: rows.length, refused }, 'alert message sent');
    } catch (error) {
      if (signal.aborted) return false;
      health = 'failing';
      const pause = Math.min(RETRY_FIRST_MS * 2 ** attempts, RETRY_MAX_MS);
      db.update(alertDeliveries)
        .set({ attempts: attempts + 1, nextAttemptAt: now() + pause })
        .where(mine)
        .run();
      const code = failureCode(error, 'SEND_FAILED');
      log.warn({ instanceId, code, attempts: attempts + 1 }, 'alert message could not be sent');
    }
    // Tell the web app when the channel starts or stops failing.
    if (attempts > 0 !== (health === 'failing')) bus.publish('instance', { instanceId, status: 'active', health });
    return true;
  }

  async #send(row: InstanceRow, message: ChannelMessage, outer: AbortSignal): Promise<{ refused: number }> {
    const { host, instances: store, log, now } = this.#deps;
    const plugin = await host.load(row.pluginId);
    const { channel } = plugin;
    if (!channel) throw new Error(`plugin ${row.pluginId} is no channel`);
    const signal = AbortSignal.any([outer, AbortSignal.timeout(SEND_TIMEOUT_MS)]);
    const { ctx } = callContext(row, plugin, { store, log, now, timeoutMs: SEND_TIMEOUT_MS, signal });
    // A channel that ignores its signal must not block the queue.
    const aborted = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'TIMEOUT' })), {
        once: true,
      });
    });
    try {
      return await Promise.race([channel.send(ctx, message), aborted]);
    } finally {
      await ctx.http.close();
    }
  }
}

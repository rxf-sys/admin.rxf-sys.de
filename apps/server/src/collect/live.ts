import {
  type CollectResult,
  type DeviceSocket,
  type DeviceSocketOptions,
  StreamError,
  type StreamHandler,
} from '@rxf/sdk';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** The rules of ADR 0010. */
const WRITE_EVERY_MS = 2 * SECOND;
/** Measured values, and the unchanged state so that `lastSeen` stays true. */
export const FULL_WRITE_EVERY_MS = MINUTE;
const SILENCE_MS = 30 * SECOND;
const PONG_MS = 10 * SECOND;
/** From dialling to the first state. */
const FIRST_STATE_MS = 30 * SECOND;
const STABLE_MS = MINUTE;
const SETTLED_MS = 2 * MINUTE;
const MAX_AGE_MS = 6 * 60 * MINUTE;
export const LOST_AFTER_MS = 2 * MINUTE;
const RETRY_FIRST_MS = SECOND;
const RETRY_MAX_MS = 5 * MINUTE;

/** Timers by name; setting one again replaces it. */
class Timers {
  readonly #timers = new Map<string, NodeJS.Timeout>();

  set(name: string, delayMs: number, run: () => void): void {
    this.clear(name);
    const timer = setTimeout(() => {
      this.#timers.delete(name);
      run();
    }, delayMs);
    timer.unref();
    this.#timers.set(name, timer);
  }

  has(name: string): boolean {
    return this.#timers.has(name);
  }

  clear(name: string): void {
    clearTimeout(this.#timers.get(name));
    this.#timers.delete(name);
  }

  clearAll(): void {
    for (const name of [...this.#timers.keys()]) this.clear(name);
  }
}

export interface LiveConnectionDeps {
  connect(events: Pick<DeviceSocketOptions, 'onOpen' | 'onMessage' | 'onClose'>): DeviceSocket;
  /** Starts the plugin's side of one connection; `signal` ends with that connection. */
  open(io: {
    send: (message: Readonly<Record<string, unknown>>) => void;
    emit: (snapshot: CollectResult) => void;
    signal: AbortSignal;
  }): StreamHandler;
  /**
   * Throws for an invalid snapshot, which ends the connection. `settled`: the connection has been delivering for a
   * while. Before that, what a snapshot lacks may only not have arrived yet, e.g. while the device still starts.
   */
  write(snapshot: CollectResult, settled: boolean): void;
  /** An attempt failed or a connection broke. May call `halt()` when trying again would do harm. */
  failed(error: unknown): void;
  /** Nothing has been written for `LOST_AFTER_MS` without a connection. */
  lost(): void;
  now(): number;
  random(): number;
}

const between = (value: number, max: number) => Math.min(Math.max(value, 0), max);

/**
 * Keeps the live connection of one instance (ADR 0010): connects, bundles what the plugin emits, notices a dead
 * connection, reconnects with growing pauses and says so when the state is no longer known.
 */
export class LiveConnection {
  readonly #deps: LiveConnectionDeps;
  /** Retry and loss outlive a single connection. */
  readonly #timers = new Timers();
  #end: ((error: unknown) => void) | null = null;
  #attempts = 0;
  #halted = false;

  constructor(deps: LiveConnectionDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#expectLoss();
    this.#connect();
  }

  /** Ends the connection for good; nothing emitted afterwards is written. */
  stop(): void {
    this.halt();
    this.#timers.clearAll();
  }

  /** Like `stop()`, but the entities still turn `unknown`, since the instance stays active. */
  halt(): void {
    this.#halted = true;
    this.#timers.clear('retry');
    this.#end?.(null);
  }

  #expectLoss(): void {
    if (this.#timers.has('lost')) return;
    this.#timers.set('lost', LOST_AFTER_MS, () => {
      try {
        this.#deps.lost();
      } catch (error) {
        // E.g. a full disk. Nothing above this timer would catch it, and the state still has to be marked.
        this.#expectLoss();
        this.#deps.failed(error);
      }
    });
  }

  #connect(): void {
    const { now } = this.#deps;
    /** A clock that was set back must not hold anything up. */
    const passed = (since: number, ms: number) => now() < since || now() - since >= ms;
    const timers = new Timers();
    const controller = new AbortController();
    let socket: DeviceSocket | null = null;
    let handler: StreamHandler | null = null;
    let latest: CollectResult | null = null;
    let openedAt: number | null = null;
    let lastWrite = Number.NEGATIVE_INFINITY;
    let lastFull = Number.NEGATIVE_INFINITY;
    let firstWrite: number | null = null;

    const store = (snapshot: CollectResult) => {
      firstWrite ??= now();
      const full = passed(lastFull, FULL_WRITE_EVERY_MS);
      this.#deps.write(full ? snapshot : { entities: snapshot.entities, metrics: [] }, passed(firstWrite, SETTLED_MS));
      lastWrite = now();
      if (full) lastFull = lastWrite;
      this.#timers.clear('lost');
    };

    const end = (cause: unknown) => {
      if (controller.signal.aborted) return;
      this.#end = null;
      let error = cause;
      // The last thing a device says before it goes away can be the reason why.
      if (latest && timers.has('write') && !this.#halted) {
        try {
          store(latest);
        } catch (writeError) {
          error = writeError;
        }
      }
      timers.clearAll();
      socket?.close();
      controller.abort();
      if (openedAt !== null && passed(openedAt, STABLE_MS)) this.#attempts = 0;
      this.#expectLoss();
      if (this.#halted) return;
      const pause = Math.min(RETRY_FIRST_MS * 2 ** this.#attempts, RETRY_MAX_MS);
      if (error !== null) this.#attempts += 1;
      const delay = error === null ? 0 : Math.round(pause * (0.9 + this.#deps.random() * 0.2));
      this.#timers.set('retry', delay, () => this.#connect());
      // Last, because it may halt the connection and with it the retry.
      if (error !== null) this.#deps.failed(error);
    };
    /** Code of the plugin runs from timers and socket events, where an exception would end the process. */
    const guarded = (run: () => unknown) => {
      if (controller.signal.aborted) return;
      try {
        // An `async` handler fits the contract as well; its error must stop the connection like any other.
        const result = run();
        if (result instanceof Promise) result.catch(end);
      } catch (error) {
        end(error);
      }
    };

    const write = () =>
      guarded(() => {
        if (!latest) return;
        store(latest);
        timers.set('full', between(lastFull + FULL_WRITE_EVERY_MS - now(), FULL_WRITE_EVERY_MS), write);
      });
    const emit = (snapshot: CollectResult) => {
      if (controller.signal.aborted) return;
      latest = snapshot;
      timers.clear('first-state');
      if (!timers.has('write')) timers.set('write', between(lastWrite + WRITE_EVERY_MS - now(), WRITE_EVERY_MS), write);
    };
    const heard = () => {
      timers.clear('pong');
      timers.set('silence', SILENCE_MS, () =>
        guarded(() => {
          timers.set('pong', PONG_MS, () => end(new StreamError('STREAM_SILENT', 'the device no longer answers')));
          return handler?.ping() as unknown;
        }),
      );
    };

    this.#end = end;
    timers.set('first-state', FIRST_STATE_MS, () =>
      end(new StreamError('STREAM_NO_STATE', 'no state arrived on the live connection')),
    );
    guarded(() => {
      socket = this.#deps.connect({
        onOpen: () =>
          guarded(() => {
            openedAt = now();
            heard();
            // A fresh start now and then heals whatever a missed message left behind.
            timers.set('age', MAX_AGE_MS, () => end(null));
            handler = this.#deps.open({
              // Late sends of a plugin must not reach a connection that is gone; the socket ignores them.
              send: (message) => socket?.send(message),
              emit,
              signal: controller.signal,
            });
          }),
        onMessage: (data) =>
          guarded(() => {
            heard();
            return handler?.message(data) as unknown;
          }),
        onClose: end,
      });
    });
  }
}

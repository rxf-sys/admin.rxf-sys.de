import { randomUUID } from 'node:crypto';
import type { ActionRunResponse } from '@rxf/contracts';
import {
  type ActionDefinition,
  type ActionTarget,
  createHttpClient,
  createNetClient,
  createTokenCache,
  type HttpClient,
  type NetClient,
  PluginHttpError,
  type ServerPlugin,
} from '@rxf/sdk';
import { and, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { recordAudit } from '../audit.ts';
import type { Scheduler } from '../collect/scheduler.ts';
import type { Db } from '../db/database.ts';
import { actionRuns } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import type { InstanceRow, InstanceStore } from '../plugins/instances.ts';
import type { EventBus } from '../stream/bus.ts';

/** ADR 0003: long actions run as a job with progress and at most 5 minutes. */
const ACTION_TIMEOUT_MAX_MS = 5 * 60_000;
const ACTION_TIMEOUT_DEFAULT_MS = 60_000;
const HTTP_TIMEOUT_CAP_MS = 60_000;
const MAX_MESSAGE = 200;

type AnyAction = ActionDefinition<unknown>;
type RunRow = typeof actionRuns.$inferSelect;

interface Prepared {
  config: unknown;
  secretValues: Readonly<Record<string, string>>;
  http: HttpClient;
  net: NetClient;
}

export interface StartRun {
  row: InstanceRow;
  plugin: ServerPlugin;
  action: AnyAction;
  target: (ActionTarget & { entityId: number }) | null;
  params: Record<string, unknown>;
  actor: { userId: number; ip: string };
}

interface ActionRunnerDeps {
  db: Db;
  instances: InstanceStore;
  scheduler: Scheduler;
  bus: EventBus;
  log: FastifyBaseLogger;
  now: () => number;
}

function runView(row: RunRow): ActionRunResponse {
  return {
    id: row.id,
    instanceId: row.instanceId,
    actionId: row.actionId,
    entityId: row.entityId,
    targetName: row.targetName,
    status: row.status,
    progress: row.progress,
    errorCode: row.errorCode,
    message: row.message,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

/** Plugin result texts end up in the UI and the audit log: one short line, no control characters. */
function cleanMessage(message: unknown): string | null {
  if (typeof message !== 'string') return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
  const line = message.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return line ? line.slice(0, MAX_MESSAGE) : null;
}

/** A stable code for the log and the UI; never the error's own text. */
export function failureCode(error: unknown, fallback = 'ACTION_FAILED'): string {
  if (error instanceof PluginHttpError) return error.code;
  if (error instanceof Error && error.name === 'ActionTimeout') return 'TIMEOUT';
  if (error instanceof Error && error.name === 'ActionAborted') return 'INTERRUPTED';
  // A plugin's own errors may carry a stable code (e.g. Proxmox `TASK_FAILED`); anything else stays generic.
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)) return code;
  return fallback;
}

/**
 * Runs plugin actions as jobs (ADR 0003): one run per instance, action and target at a time, a timeout of
 * at most 5 minutes, progress over the event stream, and an audit row for every outcome. The HTTP client
 * of a run knows only the action's own request rules (ADR 0008, T9).
 */
export class ActionRunner {
  readonly #deps: ActionRunnerDeps;
  readonly #running = new Map<string, { key: string; controller: AbortController; done: Promise<void> }>();

  constructor(deps: ActionRunnerDeps) {
    this.#deps = deps;
  }

  /** Runs that were still going when the process ended can never finish; they are marked once at start. */
  markInterrupted(): number {
    return this.#deps.db
      .update(actionRuns)
      .set({ status: 'failed', errorCode: 'INTERRUPTED', finishedAt: this.#deps.now() })
      .where(eq(actionRuns.status, 'running'))
      .run().changes;
  }

  get(runId: string): ActionRunResponse {
    const row = this.#deps.db.select().from(actionRuns).where(eq(actionRuns.id, runId)).get();
    if (!row) throw new AppError(404, 'ACTION_RUN_NOT_FOUND', 'There is no such action run');
    return runView(row);
  }

  start(input: StartRun): ActionRunResponse {
    const { row, action, target } = input;
    const key = `${row.id}\u0000${action.id}\u0000${target?.entityId ?? ''}`;
    if ([...this.#running.values()].some((run) => run.key === key)) {
      throw new AppError(409, 'ACTION_RUNNING', 'This action is already running for this target');
    }
    const timeoutMs = Math.min(action.timeoutMs ?? ACTION_TIMEOUT_DEFAULT_MS, ACTION_TIMEOUT_MAX_MS);
    const prepared = this.#prepare(input, timeoutMs);
    const id = randomUUID();
    const inserted = this.#deps.db
      .insert(actionRuns)
      .values({
        id,
        instanceId: row.id,
        actionId: action.id,
        entityId: target?.entityId ?? null,
        targetName: target?.name ?? null,
        userId: input.actor.userId,
        status: 'running',
        progress: 0,
        startedAt: this.#deps.now(),
      })
      .returning()
      .get();
    const controller = new AbortController();
    const done = this.#execute(input, id, controller, timeoutMs, prepared).finally(() => this.#running.delete(id));
    this.#running.set(id, { key, controller, done });
    this.#publish(inserted);
    return runView(inserted);
  }

  /** Aborts running jobs on shutdown; they end as `INTERRUPTED`. */
  async stopAll(): Promise<void> {
    const runs = [...this.#running.values()];
    for (const run of runs) run.controller.abort();
    await Promise.all(runs.map((run) => run.done));
  }

  /** Config and clients are built before the run row exists, so a broken config fails the request instead. */
  #prepare(input: StartRun, timeoutMs: number): Prepared {
    const { row, plugin, action } = input;
    const { config: rawConfig, secretValues } = this.#deps.instances.runtimeConfig(row);
    const config = plugin.config.schema.parse(rawConfig);
    const targets = this.#deps.instances.targets(plugin, row, config);
    const allowBlockedAddresses = plugin.allowBlockedAddresses?.(config) ?? false;
    const clientTimeout = Math.min(timeoutMs, HTTP_TIMEOUT_CAP_MS);
    return {
      config,
      secretValues,
      http: createHttpClient({
        targets,
        requests: action.requests ?? [],
        timeoutMs: clientTimeout,
        allowBlockedAddresses,
      }),
      net: createNetClient({ targets, timeoutMs: clientTimeout, allowBlockedAddresses }),
    };
  }

  async #execute(
    input: StartRun,
    runId: string,
    controller: AbortController,
    timeoutMs: number,
    prepared: Prepared,
  ): Promise<void> {
    const { row, action, target, params, actor } = input;
    const { now, log } = this.#deps;
    const { config, secretValues, http, net } = prepared;
    const started = now();
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([controller.signal, timeout]);
    const ended = new Promise<never>((_resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          const error = new Error(`action ${action.id} ended early`);
          error.name = controller.signal.aborted ? 'ActionAborted' : 'ActionTimeout';
          reject(error);
        },
        { once: true },
      );
    });
    let lastProgress = 0;
    const progress = (percent: number) => {
      const value = Math.max(0, Math.min(99, Math.round(Number.isFinite(percent) ? percent : 0)));
      if (signal.aborted || value <= lastProgress) return;
      lastProgress = value;
      this.#update(runId, { progress: value });
    };

    let outcome: { status: 'succeeded'; message: string | null } | { status: 'failed'; code: string };
    try {
      const result = await Promise.race([
        action.run(
          {
            config,
            secrets: secretValues,
            http,
            net,
            tokens: createTokenCache(now),
            log: log.child({ instanceId: row.id, pluginId: row.pluginId, action: action.id, runId }),
            now,
            signal,
            progress,
            refresh: () => this.#deps.scheduler.refresh(row.id),
          },
          target,
          params,
        ),
        ended,
      ]);
      outcome = { status: 'succeeded', message: cleanMessage(result?.message) };
    } catch (error) {
      outcome = { status: 'failed', code: failureCode(error) };
      // Name and code only: messages may quote device answers (ADR 0006).
      log.warn(
        { instanceId: row.id, action: action.id, runId, code: outcome.code, error: (error as Error)?.name },
        'action failed',
      );
    } finally {
      await http.close();
    }

    const finishedAt = now();
    this.#update(
      runId,
      outcome.status === 'succeeded'
        ? { status: 'succeeded', progress: 100, message: outcome.message, finishedAt }
        : { status: 'failed', errorCode: outcome.code, finishedAt },
    );
    recordAudit(
      this.#deps.db,
      {
        event: 'action.run',
        result: outcome.status === 'succeeded' ? 'success' : 'failure',
        actorUserId: actor.userId,
        actorIp: actor.ip,
        targetType: target ? 'entity' : 'plugin_instance',
        targetId: target ? String(target.entityId) : row.id,
        instanceId: row.id,
        details: {
          runId,
          actionId: action.id,
          risk: action.risk,
          target: target?.name ?? null,
          params,
          durationMs: finishedAt - started,
          ...(outcome.status === 'failed' ? { errorCode: outcome.code } : {}),
        },
      },
      now,
    );
  }

  #update(runId: string, values: Partial<RunRow>): void {
    const updated = this.#deps.db
      .update(actionRuns)
      .set(values)
      .where(and(eq(actionRuns.id, runId), eq(actionRuns.status, 'running')))
      .returning()
      .get();
    if (updated) this.#publish(updated);
  }

  #publish(row: RunRow): void {
    this.#deps.bus.publish('action', {
      runId: row.id,
      instanceId: row.instanceId,
      status: row.status,
      progress: row.progress,
    });
  }
}

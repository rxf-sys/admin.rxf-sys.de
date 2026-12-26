import { pluginQueryRequest, pluginQueryResponse } from '@rxf/contracts';
import type { ActionTarget, QueryDefinition, ServerPlugin } from '@rxf/sdk';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import * as z from 'zod/mini';
import { failureCode } from '../actions/runner.ts';
import { recordAudit } from '../audit.ts';
import { assertSessionLive } from '../auth/sessions.ts';
import type { Scheduler } from '../collect/scheduler.ts';
import type { EntityStore } from '../data/entities.ts';
import type { Db } from '../db/database.ts';
import { AppError } from '../http/errors.ts';
import { roleAtLeast } from '../http/route-auth.ts';
import { callContext } from './context.ts';
import type { PluginHost } from './host.ts';
import type { InstanceRow, InstanceStore } from './instances.ts';

export interface QueryRouteDeps {
  db: Db;
  store: InstanceStore;
  host: PluginHost;
  entities: EntityStore;
  scheduler: Pick<Scheduler, 'health' | 'reporter'>;
  now: () => number;
}

const REQUEST_TIMEOUT_MS = 10_000;
const QUERY_TOTAL_MS = 20_000;
/** Running queries; each holds up to 1 MiB in memory, and a dead device must not block those of others. */
const MAX_RUNNING = { user: 3, instance: 4, total: 8 } as const;
/** JSON characters; a page of text, not a download. */
const MAX_RESULT = 512 * 1024;

const queryParams = z.object({
  id: z.string().check(z.regex(/^[0-9a-f-]{36}$/)),
  queryId: z.string().check(z.regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/), z.maxLength(64)),
});

/** An error for `failureCode`; the message never leaves the server. */
const coded = (code: string) => Object.assign(new Error(`query ended with ${code}`), { code });

/** Counts running queries. There is no queue: a waiting one would run with rights and settings of the past. */
class Slots {
  readonly #running = new Set<{ userId: number; instanceId: string }>();

  /** Null when a limit is reached, else the function that frees the slot. */
  take(userId: number, instanceId: string, perInstance: number): (() => void) | null {
    const all = [...this.#running];
    if (
      all.length >= MAX_RUNNING.total ||
      all.filter((slot) => slot.userId === userId).length >= MAX_RUNNING.user ||
      all.filter((slot) => slot.instanceId === instanceId).length >= Math.min(MAX_RUNNING.instance, perInstance)
    ) {
      return null;
    }
    const slot = { userId, instanceId };
    this.#running.add(slot);
    return () => void this.#running.delete(slot);
  }
}

/**
 * Plugin queries (ADR 0003): what a person asks the device for at this moment, e.g. the log of a container.
 * The answer goes to that person only: it is neither stored nor logged, and the audit log names the query
 * and its target, not the content.
 */
export function registerQueryRoutes(app: FastifyInstance, deps: QueryRouteDeps): void {
  const { db, store, host, entities, scheduler, now } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const running = new Slots();

  /** Runs the plugin's part with a client of its own and returns only what the schema names. */
  async function runQuery(input: {
    row: InstanceRow;
    plugin: ServerPlugin;
    query: QueryDefinition<unknown>;
    target: ActionTarget;
    signal: AbortSignal;
    log: FastifyBaseLogger;
  }): Promise<Record<string, unknown>> {
    const { row, plugin, query, signal, log } = input;
    const { kind, externalId, name, attrs } = input.target;
    const report = scheduler.reporter(row.id);
    const { ctx } = callContext(row, plugin, {
      store,
      log,
      now,
      timeoutMs: REQUEST_TIMEOUT_MS,
      signal,
      requests: query.requests,
    });
    // A plugin that ignores the signal must not keep its slot.
    const ended = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(coded('TIMEOUT')), { once: true });
    });
    try {
      const run = query.run(ctx as never, { kind, externalId, name, attrs });
      // Apart from the race: a rejection counts for the device even when nobody waits for the answer any more.
      run.catch(report);
      const answer = await Promise.race([run, ended]);
      const parsed = query.result.safeParse(answer);
      if (!parsed.success || JSON.stringify(parsed.data).length > MAX_RESULT) throw coded('INVALID_RESULT');
      return parsed.data;
    } finally {
      await ctx.http.close();
    }
  }

  // POST although it only reads: the CSRF token keeps other sites from making the server ask devices.
  api.post(
    '/api/instances/:id/queries/:queryId',
    {
      config: { auth: { role: 'operator' } },
      schema: { params: queryParams, body: pluginQueryRequest, response: { 200: pluginQueryResponse } },
    },
    async (request, reply) => {
      const { id, queryId } = request.params;
      const { session } = request;
      if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
      const plugin = await host.load(store.get(id).pluginId);
      // Read after the last wait, so the query runs with what holds now.
      const row = store.get(id);
      const queries = (plugin.queries ?? {}) as Record<string, QueryDefinition<unknown>>;
      const query = Object.hasOwn(queries, queryId) ? queries[queryId] : undefined;
      if (!query) throw new AppError(404, 'QUERY_NOT_FOUND', 'The plugin has no such query');
      if (row.status !== 'active') {
        throw new AppError(409, 'INVALID_STATE', `The instance is ${row.status}, not active`);
      }
      const target = entities.get(request.body.entityId);
      if (!target || target.instanceId !== row.id || target.kind !== query.target) {
        throw new AppError(400, 'TARGET_INVALID', `The query needs a ${query.target} of this instance`);
      }
      const audit = (result: 'success' | 'failure' | 'denied', code?: string) =>
        recordAudit(
          db,
          {
            event: 'instance.queried',
            result,
            actorIp: request.ip,
            actorUserId: session.userId,
            targetType: 'plugin_instance',
            targetId: row.id,
            instanceId: row.id,
            details: { queryId, target: target.name, ...(code ? { code } : {}) },
          },
          now,
        );
      if (!roleAtLeast(session.role, query.role)) {
        audit('denied');
        throw new AppError(403, 'FORBIDDEN', 'Your role does not allow this query');
      }

      // Each click would be another failed sign-in, and devices lock an account after a few.
      if (scheduler.health(row.id) === 'credentials-rejected') {
        audit('failure', 'CREDENTIALS_REJECTED');
        throw new AppError(409, 'CREDENTIALS_REJECTED', 'The device rejected the stored credentials');
      }
      const release = running.take(session.userId, row.id, plugin.maxConcurrent ?? MAX_RUNNING.instance);
      if (!release) throw new AppError(429, 'QUERY_BUSY', 'Too many queries are running, try again shortly');
      const gone = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableEnded) gone.abort();
      };
      reply.raw.once('close', onClose);
      const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(QUERY_TOTAL_MS)]);
      try {
        const result = await runQuery({ row, plugin, query, target, signal, log: request.log });
        // The query took a while: the session may have ended or lost its role since.
        assertSessionLive(db, session);
        audit('success');
        return { result };
      } catch (error) {
        if (error instanceof AppError) {
          audit('failure', error.code);
          throw error;
        }
        // Only the code: the text of an error can quote what the device sent.
        const code = failureCode(error, 'QUERY_FAILED');
        request.log.warn({ instanceId: row.id, queryId, code }, 'plugin query failed');
        audit('failure', code);
        throw new AppError(502, code, 'The device did not give an answer');
      } finally {
        reply.raw.off('close', onClose);
        release();
      }
    },
  );
}

import {
  catalogResponse,
  createInstanceRequest,
  instanceListResponse,
  instanceResponse,
  optionsResponse,
  recordingResponse,
  testResultResponse,
  trustCertificateRequest,
  updateInstanceRequest,
} from '@rxf/contracts';
import {
  type Capability,
  CredentialsRejectedError,
  originOf,
  PluginHttpError,
  type ServerPlugin,
  type TestResult,
} from '@rxf/sdk';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import * as z from 'zod/mini';
import type { AlertDispatcher } from '../alerts/dispatcher.ts';
import { recordAudit } from '../audit.ts';
import type { Session } from '../auth/sessions.ts';
import { collectorsOf, type Scheduler } from '../collect/scheduler.ts';
import type { EntityStore } from '../data/entities.ts';
import type { Db } from '../db/database.ts';
import { AppError } from '../http/errors.ts';
import type { EventBus } from '../stream/bus.ts';
import { callContext } from './context.ts';
import type { PluginHost } from './host.ts';
import type { InstanceRow, InstanceStore } from './instances.ts';
import { leaks, recordCollectors, recordingRules } from './recording.ts';

export interface PluginRouteDeps {
  db: Db;
  store: InstanceStore;
  host: PluginHost;
  scheduler: Scheduler;
  dispatcher: AlertDispatcher;
  entities: EntityStore;
  bus: EventBus;
  now: () => number;
}

const TEST_TIMEOUT_MS = 10_000;
const TEST_TOTAL_MS = 60_000;
const OPTIONS_TOTAL_MS = 15_000;
const RECORDING_TOTAL_MS = 60_000;
const optionParams = z.object({
  id: z.string().check(z.regex(/^[0-9a-f-]{36}$/)),
  providerId: z.string().check(z.regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/), z.maxLength(64)),
});
/** What a provider may return: at most 500 short choices (ADR 0003). */
const optionList = z
  .array(z.object({ value: z.string().check(z.maxLength(200)), label: z.string().check(z.maxLength(200)) }))
  .check(z.maxLength(500));
const idParams = z.object({ id: z.string().check(z.regex(/^[0-9a-f-]{36}$/)) });
const ok = z.object({ ok: z.literal(true) });

export function registerPluginRoutes(app: FastifyInstance, deps: PluginRouteDeps): void {
  const { db, host, now, store, scheduler, dispatcher, entities, bus } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();

  const session = (request: FastifyRequest): Session => {
    if (!request.session) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    return request.session;
  };
  const elevated = (s: Session) => s.elevatedUntil !== null && s.elevatedUntil > now();
  const audit = (request: FastifyRequest, entry: Parameters<typeof recordAudit>[1]) =>
    recordAudit(
      db,
      { actorIp: request.ip, actorUserId: request.session?.userId ?? null, targetType: 'plugin_instance', ...entry },
      now,
    );

  async function withPlugin(row: InstanceRow): Promise<ServerPlugin> {
    return host.load(row.pluginId);
  }
  const view = (plugin: ServerPlugin, row: InstanceRow) => {
    const channel = host.isChannel(row.pluginId) && row.status === 'active';
    const { category, icon } = host.manifest(row.pluginId);
    const health = channel ? dispatcher.health(row.id) : scheduler.health(row.id);
    return store.view(plugin, row, { health, category, icon, ...scheduler.freshness(row.id) });
  };
  const visible = (request: FastifyRequest, row: InstanceRow) =>
    session(request).role === 'admin' || !host.isChannel(row.pluginId);
  /** Addresses, account names and check URLs of the config are for those who can change them. */
  const viewFor = async (request: FastifyRequest, row: InstanceRow) => {
    const full = view(await withPlugin(row), row);
    return session(request).role === 'admin' ? full : { ...full, config: {}, secrets: {} };
  };

  /** Starts collectors, or sends what waits for a channel; a failure is logged and leaves the instance active but idle. */
  async function startCollectors(request: FastifyRequest, row: InstanceRow): Promise<void> {
    try {
      await scheduler.start(row);
      dispatcher.retry(row.id);
    } catch (error) {
      request.log.error({ instanceId: row.id, err: error }, 'collectors could not start');
    }
  }

  /** New targets, secrets or pins take effect with fresh collectors; the change itself is stored already. */
  async function restartCollectors(request: FastifyRequest, row: InstanceRow): Promise<void> {
    try {
      await scheduler.restart(row);
      await dispatcher.cancel(row.id);
      dispatcher.retry(row.id);
    } catch (error) {
      request.log.error({ instanceId: row.id, err: error }, 'collectors could not restart');
    }
  }

  const contextOf = (request: FastifyRequest, row: InstanceRow, plugin: ServerPlugin, totalMs: number) =>
    callContext(row, plugin, {
      store,
      log: request.log,
      now,
      timeoutMs: TEST_TIMEOUT_MS,
      signal: AbortSignal.timeout(totalMs),
    });

  /**
   * Runs the plugin's test() through clients limited to the instance's own targets and requests. Certificates
   * of `tofu` targets are marked `pinnable`: the core can store their pin (ADR 0008, T10).
   */
  async function runTest(request: FastifyRequest, row: InstanceRow): Promise<TestResult> {
    const plugin = await withPlugin(row);
    const { ctx, targets } = contextOf(request, row, plugin, TEST_TOTAL_MS);
    try {
      const result = await plugin.test(ctx);
      if (!result.tls) return result;
      const tofu = new Set(targets.filter((t) => t.tls.mode === 'tofu').map((t) => originOf(t.origin)));
      return {
        ...result,
        tls: result.tls.map((info) => (tofu.has(originOf(info.origin)) ? { ...info, pinnable: true } : info)),
      };
    } finally {
      await ctx.http.close();
    }
  }

  /** Adds a real message, but not on activation: the admin has just seen this one arrive. */
  async function runChannelTest(request: FastifyRequest, row: InstanceRow): Promise<TestResult> {
    const result = await runTest(request, row);
    if (!result.ok) return result;
    const code = await dispatcher.sendTest(row);
    const message: Capability = code ? { id: 'message', status: 'failed', code } : { id: 'message', status: 'ok' };
    return { ...result, ok: code === null, capabilities: [...result.capabilities, message] };
  }

  api.get(
    '/api/plugins/catalog',
    { config: { auth: { role: 'viewer' } }, schema: { response: { 200: catalogResponse } } },
    async () => ({
      plugins: host.catalog().map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
        category: m.category,
        icon: m.icon,
        version: m.version,
        multiInstance: m.multiInstance,
      })),
    }),
  );

  api.get(
    '/api/instances',
    { config: { auth: { role: 'viewer' } }, schema: { response: { 200: instanceListResponse } } },
    async (request) => {
      const rows = store.list().filter((row) => visible(request, row));
      return { instances: await Promise.all(rows.map((row) => viewFor(request, row))) };
    },
  );

  api.get(
    '/api/instances/:id',
    { config: { auth: { role: 'viewer' } }, schema: { params: idParams, response: { 200: instanceResponse } } },
    async (request) => {
      const row = store.get(request.params.id);
      if (!visible(request, row)) throw new AppError(404, 'INSTANCE_NOT_FOUND', 'There is no such instance');
      return viewFor(request, row);
    },
  );

  api.post(
    '/api/instances',
    {
      // A new instance brings targets and secrets: admin with a fresh re-authentication (ADR 0005, 0008).
      config: { auth: { role: 'admin', elevated: true } },
      schema: { body: createInstanceRequest, response: { 201: instanceResponse } },
    },
    async (request, reply) => {
      const { pluginId } = request.body;
      const manifest = host.manifest(pluginId);
      if (!manifest.multiInstance && store.countFor(pluginId) > 0) {
        throw new AppError(409, 'SINGLE_INSTANCE', `${manifest.name.en} can only be added once`);
      }
      const plugin = await host.load(pluginId);
      const row = store.create(plugin, request.body, session(request).userId);
      audit(request, {
        event: 'instance.created',
        result: 'success',
        targetId: row.id,
        instanceId: row.id,
        details: { pluginId },
      });
      return reply.code(201).send(view(plugin, row));
    },
  );

  api.patch(
    '/api/instances/:id',
    {
      config: { auth: { role: 'admin' } },
      schema: { params: idParams, body: updateInstanceRequest, response: { 200: instanceResponse } },
    },
    async (request) => {
      const row = store.get(request.params.id);
      const plugin = await withPlugin(row);
      const fields = store.changedFields(plugin, row, request.body.config);
      if (fields.sensitive.length > 0 && !elevated(session(request))) {
        throw new AppError(403, 'REAUTH_REQUIRED', 'Changing targets or secrets needs a fresh confirmation', {
          fields: fields.sensitive,
        });
      }
      const updated = store.update(plugin, row, request.body);
      // Audited before anything else can fail: the change is stored at this point.
      audit(request, {
        event: 'instance.updated',
        result: 'success',
        targetId: row.id,
        instanceId: row.id,
        details: { changed: [...(updated.name !== row.name ? ['name'] : []), ...fields.all] },
      });
      // A channel keeps its pause after a failure unless something it sends with has changed.
      const restart = !host.isChannel(row.pluginId) || fields.all.length > 0;
      if (updated.status === 'active' && restart) await restartCollectors(request, updated);
      return view(plugin, updated);
    },
  );

  api.post(
    '/api/instances/:id/test',
    { config: { auth: { role: 'admin' } }, schema: { params: idParams, response: { 200: testResultResponse } } },
    async (request) => {
      const row = store.get(request.params.id);
      const result = host.isChannel(row.pluginId)
        ? await dispatcher.limitTests(row.id, () => runChannelTest(request, row))
        : await runTest(request, row);
      audit(request, {
        event: 'instance.tested',
        result: result.ok ? 'success' : 'failure',
        targetId: row.id,
        instanceId: row.id,
      });
      return result;
    },
  );

  api.post(
    '/api/instances/:id/activate',
    { config: { auth: { role: 'admin' } }, schema: { params: idParams, response: { 200: instanceResponse } } },
    async (request) => {
      const row = store.get(request.params.id);
      if (row.status !== 'draft')
        throw new AppError(409, 'INVALID_STATE', `The instance is ${row.status}, not a draft`);
      // draft → active only after a successful test (ADR 0003).
      const result = await runTest(request, row);
      if (!result.ok) {
        audit(request, { event: 'instance.activated', result: 'failure', targetId: row.id, instanceId: row.id });
        throw new AppError(409, 'TEST_FAILED', 'The connection test failed', { capabilities: result.capabilities });
      }
      const active = store.setStatus(row, 'active');
      audit(request, { event: 'instance.activated', result: 'success', targetId: row.id, instanceId: row.id });
      await startCollectors(request, active);
      return view(await withPlugin(row), active);
    },
  );

  for (const [action, from, to] of [
    ['pause', 'active', 'paused'],
    ['resume', 'paused', 'active'],
  ] as const) {
    api.post(
      `/api/instances/:id/${action}`,
      { config: { auth: { role: 'admin' } }, schema: { params: idParams, response: { 200: instanceResponse } } },
      async (request) => {
        const row = store.get(request.params.id);
        if (row.status !== from) throw new AppError(409, 'INVALID_STATE', `The instance is ${row.status}, not ${from}`);
        const updated = store.setStatus(row, to);
        audit(request, { event: `instance.${action}d`, result: 'success', targetId: row.id, instanceId: row.id });
        if (to === 'paused') {
          // Collectors stop and the entities show "paused" (ADR 0003).
          await scheduler.stop(row.id);
          await dispatcher.cancel(row.id);
          const kinds = entities.markPaused(row.id, now());
          if (kinds.length > 0) {
            bus.publish('entities', { instanceId: row.id, kinds, version: now(), problems: true });
          }
          bus.publish('instance', { instanceId: row.id, status: 'paused', health: 'idle' });
        } else {
          await startCollectors(request, updated);
        }
        return view(await withPlugin(row), updated);
      },
    );
  }

  api.post(
    '/api/instances/:id/trust',
    {
      config: { auth: { role: 'admin', elevated: true } },
      schema: { params: idParams, body: trustCertificateRequest, response: { 200: instanceResponse } },
    },
    async (request) => {
      const row = store.get(request.params.id);
      const plugin = await withPlugin(row);
      const { ctx, targets } = contextOf(request, row, plugin, TEST_TIMEOUT_MS);
      try {
        const origin = URL.canParse(request.body.origin) ? originOf(request.body.origin) : '';
        const target = targets.find((t) => originOf(t.origin) === origin);
        if (target?.tls.mode !== 'tofu') {
          throw new AppError(400, 'NOT_PINNABLE', 'The core stores pins only for trust-on-first-use targets');
        }
        // Read the certificate again: the pin must be the one the admin saw, not whatever answers now.
        const seen = await ctx.http.inspectTls(origin).catch((error: unknown) => {
          if (error instanceof PluginHttpError) throw new AppError(502, error.code, 'The device did not answer');
          throw error;
        });
        if (seen.leafSha256 !== request.body.leafSha256) {
          audit(request, {
            event: 'instance.certificate_trusted',
            result: 'denied',
            targetId: row.id,
            instanceId: row.id,
            details: { origin, offered: request.body.leafSha256, seen: seen.leafSha256 },
          });
          throw new AppError(409, 'CERTIFICATE_CHANGED', 'The device now presents a different certificate');
        }
        const previous = store.tlsPins(row)[origin]?.sha256 ?? null;
        const updated = store.setTlsPin(row, origin, {
          sha256: seen.leafSha256,
          trustedAt: now(),
          trustedBy: session(request).userId,
        });
        audit(request, {
          event: 'instance.certificate_trusted',
          result: 'success',
          targetId: row.id,
          instanceId: row.id,
          details: { origin, previous, current: seen.leafSha256 },
        });
        // A halted instance starts again with the new pin.
        if (updated.status === 'active') await restartCollectors(request, updated);
        return view(plugin, updated);
      } finally {
        await ctx.http.close();
      }
    },
  );

  api.post(
    '/api/instances/:id/options/:providerId',
    {
      config: { auth: { role: 'admin' } },
      schema: { params: optionParams, response: { 200: optionsResponse } },
    },
    async (request) => {
      const row = store.get(request.params.id);
      const plugin = await withPlugin(row);
      const provider = plugin.options?.[request.params.providerId];
      if (!provider || !Object.hasOwn(plugin.options ?? {}, request.params.providerId)) {
        throw new AppError(404, 'OPTIONS_NOT_FOUND', 'The plugin has no such options provider');
      }
      // Opening the form must not count as another failed sign-in on the device.
      if (scheduler.health(row.id) === 'credentials-rejected') {
        throw new AppError(409, 'CREDENTIALS_REJECTED', 'The device rejected the stored credentials');
      }
      const { ctx } = contextOf(request, row, plugin, OPTIONS_TOTAL_MS);
      try {
        const listed = await provider(ctx);
        const parsed = optionList.safeParse(listed);
        if (!parsed.success) throw new AppError(502, 'INVALID_OPTIONS', 'The plugin returned unusable options');
        return { options: parsed.data };
      } catch (error) {
        if (error instanceof PluginHttpError) throw new AppError(502, error.code, 'The device did not answer');
        if (error instanceof CredentialsRejectedError) {
          throw new AppError(502, error.code, 'The device rejected the credentials');
        }
        throw error;
      } finally {
        await ctx.http.close();
      }
    },
  );

  /** One recording at a time for all instances: it holds every answer in memory. */
  let recording = false;

  /**
   * One run of the collectors as anonymized test data. The answer describes the network even without names,
   * so it takes a fresh re-authentication; nothing of it is stored here.
   */
  api.post(
    '/api/instances/:id/recording',
    {
      config: { auth: { role: 'admin', elevated: true } },
      schema: { params: idParams, response: { 200: recordingResponse } },
    },
    async (request) => {
      const row = store.get(request.params.id);
      const plugin = await withPlugin(row);
      const rules = recordingRules(plugin);
      if (rules.length === 0) throw new AppError(409, 'NOT_RECORDABLE', 'The plugin offers no recording');
      if (row.status === 'draft') throw new AppError(409, 'INVALID_STATE', 'The instance is a draft');
      if (recording) throw new AppError(409, 'RECORDING_RUNNING', 'A recording is running already');
      const { ctx } = callContext(row, plugin, {
        store,
        log: request.log,
        now,
        timeoutMs: TEST_TIMEOUT_MS,
        signal: AbortSignal.timeout(RECORDING_TOTAL_MS),
        requests: rules,
      });
      // Only now: the context cannot be built when a secret is unreadable, and that must not keep the lock.
      recording = true;
      try {
        const recordedAt = now();
        const recorded = await recordCollectors(rules, collectorsOf(plugin, ctx.config), ctx);
        const leaked = leaks(recorded, ctx);
        const failed = recorded.collectors.filter((collector) => !collector.ok).map((collector) => collector.id);
        audit(request, {
          event: 'instance.recorded',
          result: leaked || failed.length > 0 ? 'failure' : 'success',
          targetId: row.id,
          instanceId: row.id,
          details: { requests: recorded.exchanges.length, failed },
        });
        // Every string is replaced or released by the plugin, so this never happens; if it does, nothing leaves.
        if (leaked) throw new AppError(500, 'RECORDING_UNSAFE', 'The recording was discarded');
        const { id, version } = host.manifest(row.pluginId);
        return { format: 1 as const, plugin: { id, version }, recordedAt, ...recorded };
      } finally {
        recording = false;
        await ctx.http.close();
      }
    },
  );

  api.delete(
    '/api/instances/:id',
    { config: { auth: { role: 'admin', elevated: true } }, schema: { params: idParams, response: { 200: ok } } },
    async (request) => {
      const row = store.get(request.params.id);
      await scheduler.stop(row.id);
      // Entities, series and values go with the instance through the foreign keys (ADR 0004).
      store.delete(row);
      await dispatcher.cancel(row.id);
      bus.publish('instance', { instanceId: row.id, status: 'deleted', health: 'idle' });
      audit(request, {
        event: 'instance.deleted',
        result: 'success',
        targetId: row.id,
        details: { pluginId: row.pluginId, name: row.name },
      });
      return { ok: true as const };
    },
  );
}

import {
  type ActionSummary,
  actionListResponse,
  actionRunResponse,
  enableActionsRequest,
  runActionRequest,
} from '@rxf/contracts';
import type { ActionDefinition, ServerPlugin } from '@rxf/sdk';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import * as z from 'zod/mini';
import { recordAudit } from '../audit.ts';
import type { Session } from '../auth/sessions.ts';
import type { EntityStore } from '../data/entities.ts';
import type { Db } from '../db/database.ts';
import { AppError } from '../http/errors.ts';
import { roleAtLeast } from '../http/route-auth.ts';
import type { PluginHost } from '../plugins/host.ts';
import type { InstanceRow, InstanceStore } from '../plugins/instances.ts';
import type { ActionRunner } from './runner.ts';

export interface ActionRouteDeps {
  db: Db;
  store: InstanceStore;
  host: PluginHost;
  entities: EntityStore;
  runner: ActionRunner;
  now: () => number;
}

type AnyAction = ActionDefinition<unknown>;

const idParams = z.object({ id: z.string().check(z.regex(/^[0-9a-f-]{36}$/)) });
const runParams = z.object({
  id: z.string().check(z.regex(/^[0-9a-f-]{36}$/)),
  actionId: z.string().check(z.regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/), z.maxLength(64)),
});

/** `risk: high` always needs an admin (ADR 0003, 0008 T7), whatever the plugin declares. */
const requiredRole = (action: AnyAction) => (action.risk === 'high' ? 'admin' : action.role);

function summary(action: AnyAction, enabled: boolean): ActionSummary {
  return {
    id: action.id,
    label: action.label,
    description: action.description ?? null,
    risk: action.risk,
    role: requiredRole(action),
    cutsAccess: action.cutsAccess ?? false,
    target: action.target,
    enabled,
  };
}

/**
 * Plugin actions (ADR 0003): listing, enabling per instance (admin, re-authentication) and running. A run
 * is checked here, in this order: instance active, action enabled, role, target, parameters, and for
 * `risk: high` a fresh re-authentication plus the target's name typed by the user.
 */
export function registerActionRoutes(app: FastifyInstance, deps: ActionRouteDeps): void {
  const { db, store, host, entities, runner, now } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();

  const session = (request: FastifyRequest): Session => {
    if (!request.session) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    return request.session;
  };
  const elevated = (s: Session) => s.elevatedUntil !== null && s.elevatedUntil > now();
  const audit = (request: FastifyRequest, row: InstanceRow, entry: Parameters<typeof recordAudit>[1]) =>
    recordAudit(
      db,
      {
        actorIp: request.ip,
        actorUserId: request.session?.userId ?? null,
        targetType: 'plugin_instance',
        targetId: row.id,
        instanceId: row.id,
        ...entry,
      },
      now,
    );

  async function actionsOf(row: InstanceRow): Promise<{ plugin: ServerPlugin; actions: AnyAction[] }> {
    const plugin = await host.load(row.pluginId);
    return { plugin, actions: (plugin.actions ?? []) as AnyAction[] };
  }

  api.get(
    '/api/instances/:id/actions',
    {
      config: { auth: { role: 'viewer' } },
      schema: { params: idParams, response: { 200: actionListResponse } },
    },
    async (request) => {
      const row = store.get(request.params.id);
      if (host.isChannel(row.pluginId) && request.session?.role !== 'admin') {
        throw new AppError(404, 'INSTANCE_NOT_FOUND', 'There is no such instance');
      }
      const { actions } = await actionsOf(row);
      const enabled = new Set(store.enabledActions(row));
      return { actions: actions.map((action) => summary(action, enabled.has(action.id))) };
    },
  );

  api.put(
    '/api/instances/:id/actions',
    {
      config: { auth: { role: 'admin', elevated: true } },
      schema: { params: idParams, body: enableActionsRequest, response: { 200: actionListResponse } },
    },
    async (request) => {
      const row = store.get(request.params.id);
      const { actions } = await actionsOf(row);
      const known = new Set(actions.map((action) => action.id));
      const unknown = request.body.enabled.filter((id) => !known.has(id));
      if (unknown.length > 0) {
        throw new AppError(400, 'ACTION_NOT_FOUND', 'The plugin has no such action', { actions: unknown });
      }
      const before = new Set(store.enabledActions(row));
      const after = new Set(request.body.enabled);
      store.setEnabledActions(row, [...after]);
      audit(request, row, {
        event: 'instance.actions_changed',
        result: 'success',
        details: {
          enabled: [...after].filter((id) => !before.has(id)),
          disabled: [...before].filter((id) => !after.has(id)),
        },
      });
      return { actions: actions.map((action) => summary(action, after.has(action.id))) };
    },
  );

  api.post(
    '/api/instances/:id/actions/:actionId/run',
    {
      config: { auth: { role: 'operator' } },
      schema: { params: runParams, body: runActionRequest, response: { 202: actionRunResponse } },
    },
    async (request, reply) => {
      const s = session(request);
      const row = store.get(request.params.id);
      const { plugin, actions } = await actionsOf(row);
      const action = actions.find((a) => a.id === request.params.actionId);
      if (!action) throw new AppError(404, 'ACTION_NOT_FOUND', 'The plugin has no such action');
      const deny = (code: string, reason: string, status = 403) => {
        audit(request, row, {
          event: 'action.run',
          result: 'denied',
          details: { actionId: action.id, reason: code },
        });
        return new AppError(status, code, reason);
      };
      if (row.status !== 'active') {
        throw new AppError(409, 'INVALID_STATE', `The instance is ${row.status}, not active`);
      }
      if (!store.enabledActions(row).includes(action.id)) {
        throw deny('ACTION_DISABLED', 'An admin has to enable this action for the instance first');
      }
      if (!roleAtLeast(s.role, requiredRole(action))) throw deny('FORBIDDEN', 'Your role does not allow this action');

      const { entityId } = request.body;
      let target: NonNullable<ReturnType<EntityStore['get']>> | null = null;
      if (action.target !== null) {
        const entity = entityId === undefined ? null : entities.get(entityId);
        if (!entity || entity.instanceId !== row.id || entity.kind !== action.target) {
          throw new AppError(400, 'TARGET_INVALID', `The action needs a ${action.target} of this instance`);
        }
        target = entity;
      } else if (entityId !== undefined) {
        throw new AppError(400, 'TARGET_INVALID', 'The action works on the instance, not on an entity');
      }

      let params: Record<string, unknown> = {};
      if (action.params) {
        const parsed = action.params.safeParse(request.body.params ?? {});
        if (!parsed.success) {
          // Paths only; the values came from the user and are echoed nowhere.
          throw new AppError(400, 'INVALID_PARAMS', 'The parameters do not fit this action', {
            issues: parsed.error.issues.map((issue) => issue.path.join('.')),
          });
        }
        params = parsed.data;
      }

      if (action.risk === 'high') {
        if (!elevated(s)) throw new AppError(403, 'REAUTH_REQUIRED', 'Confirm your identity again to do this');
        const expected = target?.name ?? row.name;
        if (request.body.confirm !== expected) {
          throw deny('CONFIRMATION_MISMATCH', 'Type the name of the target to confirm', 400);
        }
      }

      const run = runner.start({
        row,
        plugin,
        action,
        target: target
          ? {
              entityId: target.id,
              kind: target.kind,
              externalId: target.externalId,
              name: target.name,
              attrs: target.attrs,
            }
          : null,
        params,
        actor: { userId: s.userId, ip: request.ip },
      });
      return reply.code(202).send(run);
    },
  );

  api.get(
    '/api/action-runs/:id',
    {
      config: { auth: { role: 'operator' } },
      schema: { params: idParams, response: { 200: actionRunResponse } },
    },
    async (request) => runner.get(request.params.id),
  );
}

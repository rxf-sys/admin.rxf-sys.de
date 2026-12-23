import { randomUUID } from 'node:crypto';
import {
  type AlertCondition,
  type AlertRuleRequest,
  type AlertRuleResponse,
  alertEventListResponse,
  alertListResponse,
  alertRuleListResponse,
  alertRuleRequest,
  alertRuleResponse,
} from '@rxf/contracts';
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import * as z from 'zod/mini';
import { recordAudit } from '../audit.ts';
import type { Db } from '../db/database.ts';
import { alertRules, metricSeries, pluginInstances } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { type AlertEngine, pluginOfRule, type RuleConfig, ruleConfig } from './engine.ts';

const MAX_RULES = 100;
const ok = z.object({ ok: z.literal(true) });
const alertParams = z.object({ id: z.string().check(z.regex(/^\d{1,15}$/)) });
const ruleParams = z.object({ id: z.string().check(z.regex(/^[a-z0-9-]{1,64}$/)) });

type RuleRow = typeof alertRules.$inferSelect;

/** What a shipped rule is about; the rest of its condition may be changed. */
function subject(condition: AlertCondition): string {
  if (condition.type === 'threshold') return `threshold ${condition.metric}`;
  if (condition.type === 'instance') return `instance ${condition.problem}`;
  return condition.type === 'outage' ? `outage ${condition.status ?? 'crit'}` : condition.type;
}

function columns(rule: AlertRuleRequest) {
  const { condition, forSeconds, ...rest } = rule;
  return { ...rest, configJson: JSON.stringify({ condition, forSeconds } satisfies RuleConfig) };
}

export function registerAlertRoutes(
  app: FastifyInstance,
  deps: { db: Db; alerts: AlertEngine; now: () => number },
): void {
  const { db, alerts, now } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();

  const ruleView = (row: RuleRow): AlertRuleResponse => {
    const { id, origin, enabled, severity, instanceId } = row;
    return { id, origin, name: alerts.nameOf(row), enabled, severity, instanceId, ...ruleConfig(row) };
  };

  const audit = (request: FastifyRequest, event: string, targetId: string, details: Record<string, unknown>) =>
    recordAudit(
      db,
      {
        event,
        result: 'success',
        actorUserId: request.session?.userId ?? null,
        actorIp: request.ip,
        targetType: 'alert_rule',
        targetId,
        details,
      },
      now,
    );

  const findRule = (id: string): RuleRow => {
    const row = db.select().from(alertRules).where(eq(alertRules.id, id)).get();
    if (!row) throw new AppError(404, 'ALERT_RULE_NOT_FOUND', 'There is no such alert rule');
    return row;
  };

  const checkInstance = (id: string | null, plugin: string | null) => {
    if (id === null) return;
    const row = db.select().from(pluginInstances).where(eq(pluginInstances.id, id)).get();
    if (!row || (plugin !== null && row.pluginId !== plugin))
      throw new AppError(404, 'INSTANCE_NOT_FOUND', 'There is no such instance');
  };

  api.get(
    '/api/alerts',
    { config: { auth: { role: 'viewer' } }, schema: { response: { 200: alertListResponse } } },
    async () => ({ alerts: alerts.active() }),
  );

  api.get(
    '/api/alerts/events',
    { config: { auth: { role: 'viewer' } }, schema: { response: { 200: alertEventListResponse } } },
    async () => ({ events: alerts.events() }),
  );

  // The history of the alert records who did it; the audit log is for changes to the rules.
  api.post(
    '/api/alerts/:id/acknowledge',
    { config: { auth: { role: 'operator' } }, schema: { params: alertParams, response: { 200: ok } } },
    async (request) => {
      const userId = request.session?.userId;
      if (userId === undefined) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
      alerts.acknowledge(Number(request.params.id), userId);
      return { ok: true as const };
    },
  );

  api.get(
    '/api/alert-rules',
    { config: { auth: { role: 'admin' } }, schema: { response: { 200: alertRuleListResponse } } },
    async () => {
      // Rules of plugins nobody uses would only be in the way.
      const used = new Set<string | null>(
        db
          .selectDistinct({ id: pluginInstances.pluginId })
          .from(pluginInstances)
          .all()
          .map((row) => row.id),
      );
      const rules = db.select().from(alertRules).orderBy(asc(alertRules.origin), asc(alertRules.name)).all();
      const [plugins, others] = [
        rules.filter((rule) => used.has(pluginOfRule(rule.origin))),
        rules.filter((rule) => pluginOfRule(rule.origin) === null),
      ];
      return {
        rules: [...others, ...plugins].map(ruleView),
        metrics: db
          .selectDistinct({ name: metricSeries.name, unit: metricSeries.unit })
          .from(metricSeries)
          .orderBy(asc(metricSeries.name))
          .all(),
      };
    },
  );

  api.post(
    '/api/alert-rules',
    {
      config: { auth: { role: 'admin' } },
      schema: { body: alertRuleRequest, response: { 201: alertRuleResponse } },
    },
    async (request, reply) => {
      if (request.body.name === null) throw new AppError(400, 'VALIDATION_FAILED', 'The rule needs a name');
      checkInstance(request.body.instanceId, null);
      const own = db.select({ id: alertRules.id }).from(alertRules).where(eq(alertRules.origin, 'user')).all();
      if (own.length >= MAX_RULES) {
        throw new AppError(409, 'TOO_MANY_RULES', `There can be at most ${MAX_RULES} own alert rules`);
      }
      const row = db
        .insert(alertRules)
        .values({ id: randomUUID(), origin: 'user', ...columns(request.body) })
        .returning()
        .get();
      audit(request, 'alert.rule_created', row.id, { ...request.body });
      alerts.evaluateAll();
      return reply.code(201).send(ruleView(row));
    },
  );

  api.put(
    '/api/alert-rules/:id',
    {
      config: { auth: { role: 'admin' } },
      schema: { params: ruleParams, body: alertRuleRequest, response: { 200: alertRuleResponse } },
    },
    async (request) => {
      const before = ruleView(findRule(request.params.id));
      const next = request.body;
      const shipped = before.origin !== 'user';
      // A shipped rule stays recognisable: its name and what it looks for are fixed.
      if ((next.name === null) !== shipped || (shipped && subject(next.condition) !== subject(before.condition))) {
        throw new AppError(400, 'VALIDATION_FAILED', 'Shipped rules keep name and subject; other rules need a name');
      }
      checkInstance(next.instanceId, pluginOfRule(before.origin));
      const row = db
        .update(alertRules)
        .set(columns(next))
        .where(eq(alertRules.id, before.id))
        .returning()
        .get() as RuleRow;
      const { id: _id, origin, ...old } = before;
      audit(request, 'alert.rule_updated', row.id, { rule: before.name ?? origin, from: old, to: next });
      alerts.evaluateAll();
      return ruleView(row);
    },
  );

  api.delete(
    '/api/alert-rules/:id',
    { config: { auth: { role: 'admin' } }, schema: { params: ruleParams, response: { 200: ok } } },
    async (request) => {
      const row = findRule(request.params.id);
      if (row.origin !== 'user') throw new AppError(409, 'RULE_SHIPPED', 'Shipped rules can only be switched off');
      // Switched off first, so the history shows that its alerts have ended.
      db.update(alertRules).set({ enabled: false }).where(eq(alertRules.id, row.id)).run();
      alerts.evaluateAll();
      db.delete(alertRules).where(eq(alertRules.id, row.id)).run();
      audit(request, 'alert.rule_deleted', row.id, { name: row.name });
      return { ok: true as const };
    },
  );
}

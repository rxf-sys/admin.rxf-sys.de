import * as z from 'zod/mini';
import { entityKind } from './entities.ts';
import { displayName } from './names.ts';

export const alertSeverities = ['warn', 'crit'] as const;
/** Types an admin can start a rule with; rules about the integration itself are shipped. */
export const alertRuleTypes = ['outage', 'threshold', 'expiry'] as const;
export type AlertRuleType = (typeof alertRuleTypes)[number];

/**
 * What can be wrong with an integration itself, whatever its entities say:
 * - `failing`: a collector's last run failed
 * - `stopped`: it could not start, e.g. because its stored configuration is no longer valid
 * - `certificate-changed`: a pinned certificate no longer matches; nothing runs until it is trusted again
 * - `credentials-rejected`: the device refused the stored credentials; nothing runs until an admin steps in
 * - `insecure`: the access allows more than it should, so the plugin refuses to use it
 */
export const instanceProblems = [
  'failing',
  'stopped',
  'certificate-changed',
  'credentials-rejected',
  'insecure',
] as const;
export type InstanceProblem = (typeof instanceProblems)[number];

/**
 * What a rule looks for (ADR 0004):
 * - `outage`: entities of these kinds are `crit`, or `warn` where `status` says so
 * - `threshold`: the newest value of a metric is above or below a limit
 * - `expiry`: a metric whose name ends in `days_left` is below this many days
 * - `instance`: the integration itself has this problem
 */
export const alertCondition = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('outage'),
    kinds: z.array(entityKind).check(z.minLength(1), z.maxLength(8)),
    /** Without it `crit`. */
    status: z.optional(z.enum(alertSeverities)),
  }),
  z.object({
    type: z.literal('threshold'),
    metric: z.string().check(z.regex(/^[a-z0-9_]+(\.[a-z0-9_]+)*$/), z.maxLength(64)),
    operator: z.enum(['above', 'below']),
    value: z.number().check(z.gte(-1e15), z.lte(1e15)),
  }),
  z.object({ type: z.literal('expiry'), days: z.int().check(z.gte(1), z.lte(365)) }),
  z.object({ type: z.literal('instance'), problem: z.enum(instanceProblems) }),
]);
export type AlertCondition = z.infer<typeof alertCondition>;

const instanceId = z.string().check(z.regex(/^[0-9a-f-]{36}$/));

/** Part an admin edits; shipped rules keep their name and type. */
export const alertRuleRequest = z.object({
  /** Null for shipped rules, whose name is fixed. */
  name: z.nullable(displayName(60)),
  enabled: z.boolean(),
  severity: z.enum(alertSeverities),
  /** How long the condition has to hold before the alert fires. */
  forSeconds: z.int().check(z.gte(0), z.lte(86_400)),
  /** Only this instance, or null for all. */
  instanceId: z.nullable(instanceId),
  condition: alertCondition,
});
export type AlertRuleRequest = z.infer<typeof alertRuleRequest>;

export const alertRuleResponse = z.extend(alertRuleRequest, {
  id: z.string(),
  /** Null only for rules of the core, which the UI names itself. */
  name: z.nullable(z.string()),
  /**
   * `core/<id>` and `<plugin>/<id>` for shipped rules, which can be switched off but not removed; those of a
   * plugin apply to its instances only. `user` for all others.
   */
  origin: z.string(),
});
export type AlertRuleResponse = z.infer<typeof alertRuleResponse>;

export const alertRuleListResponse = z.object({
  rules: z.array(alertRuleResponse),
  /** Metrics that exist right now, as choices for thresholds. */
  metrics: z.array(z.object({ name: z.string(), unit: z.string() })),
});

const ruleRef = {
  /** Null once the rule was removed. */
  ruleId: z.nullable(z.string()),
  ruleName: z.nullable(z.string()),
  ruleOrigin: z.string(),
  severity: z.enum(alertSeverities),
};

/** An alert that is firing now. */
const alertResponse = z.object({
  ...ruleRef,
  id: z.number(),
  condition: alertCondition,
  instanceId: z.string(),
  instanceName: z.string(),
  entityId: z.nullable(z.number()),
  targetName: z.string(),
  /** Newest value for thresholds and expiry, else null. */
  value: z.nullable(z.number()),
  unit: z.nullable(z.string()),
  since: z.number(),
  acknowledgedAt: z.nullable(z.number()),
  acknowledgedBy: z.nullable(z.string()),
});
export type AlertResponse = z.infer<typeof alertResponse>;
export const alertListResponse = z.object({ alerts: z.array(alertResponse) });

export const alertEventTypes = ['fired', 'acknowledged', 'resolved'] as const;
const alertEventResponse = z.object({
  ...ruleRef,
  id: z.number(),
  ts: z.number(),
  type: z.enum(alertEventTypes),
  instanceName: z.string(),
  targetName: z.string(),
  userName: z.nullable(z.string()),
});
export type AlertEventResponse = z.infer<typeof alertEventResponse>;
export const alertEventListResponse = z.object({ events: z.array(alertEventResponse) });

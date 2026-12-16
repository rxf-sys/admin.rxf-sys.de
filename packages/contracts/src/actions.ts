import * as z from 'zod/mini';
import { entityKind } from './entities.ts';

const localized = z.object({ de: z.string(), en: z.string() });

export const actionRisks = ['low', 'medium', 'high'] as const;
export const actionRisk = z.enum(actionRisks);
export type ActionRisk = z.infer<typeof actionRisk>;

/** One action of an instance as the browser sees it (ADR 0003). */
export const actionSummary = z.object({
  id: z.string(),
  label: localized,
  description: z.nullable(localized),
  risk: actionRisk,
  /** Minimum role; `high` always needs `admin`. */
  role: z.enum(['operator', 'admin']),
  /** Can cut the way to this dashboard (gateway reboot, reconnect); the dialog warns about it. */
  cutsAccess: z.boolean(),
  /** Entity kind the action works on; null for the whole instance. */
  target: z.nullable(entityKind),
  enabled: z.boolean(),
});

export const actionListResponse = z.object({ actions: z.array(actionSummary) });

export const actionIdPattern = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

export const enableActionsRequest = z.object({
  enabled: z.array(z.string().check(z.regex(actionIdPattern), z.maxLength(64))).check(z.maxLength(100)),
});

export const runActionRequest = z.object({
  entityId: z.optional(z.number().check(z.int(), z.positive())),
  params: z.optional(z.record(z.string(), z.unknown())),
  /** For `risk: high`: the target's name (the instance's name without target), typed by the user. */
  confirm: z.optional(z.string().check(z.maxLength(200))),
});

export const actionRunStatus = z.enum(['running', 'succeeded', 'failed']);

export const actionRunResponse = z.object({
  id: z.string(),
  instanceId: z.string(),
  actionId: z.string(),
  entityId: z.nullable(z.number()),
  targetName: z.nullable(z.string()),
  status: actionRunStatus,
  progress: z.number(),
  errorCode: z.nullable(z.string()),
  message: z.nullable(z.string()),
  startedAt: z.number(),
  finishedAt: z.nullable(z.number()),
});

export type ActionSummary = z.infer<typeof actionSummary>;
export type ActionRunResponse = z.infer<typeof actionRunResponse>;

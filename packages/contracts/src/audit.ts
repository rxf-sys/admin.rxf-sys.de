import * as z from 'zod/mini';

/** First part of the event names (`auth.login` → `auth`), offered as a filter. */
export const auditAreas = [
  'auth',
  'user',
  'instance',
  'action',
  'alert',
  'settings',
  'setup',
  'audit',
  'uptime',
] as const;
export const auditResults = ['success', 'failure', 'denied'] as const;

const integerString = z.string().check(z.regex(/^\d{1,15}$/));

/** Times are Unix milliseconds, `from` inclusive and `to` exclusive. */
const auditFilter = z.object({
  area: z.optional(z.enum(auditAreas)),
  result: z.optional(z.enum(auditResults)),
  actor: z.optional(integerString),
  from: z.optional(integerString),
  to: z.optional(integerString),
});
/** `before` continues below the entry with this id, newest first. */
export const auditQuery = z.extend(auditFilter, { before: z.optional(integerString) });
export const auditExportQuery = z.extend(auditFilter, { format: z.enum(['csv', 'json']) });

const auditEntry = z.object({
  id: z.number(),
  ts: z.number(),
  event: z.string(),
  result: z.enum(auditResults),
  actorId: z.nullable(z.number()),
  actorName: z.nullable(z.string()),
  actorIp: z.nullable(z.string()),
  targetType: z.nullable(z.string()),
  targetId: z.nullable(z.string()),
  /** Name of the target account or of the instance, when it still exists. */
  targetName: z.nullable(z.string()),
  details: z.record(z.string(), z.unknown()),
});
export const auditListResponse = z.object({ entries: z.array(auditEntry), nextBefore: z.nullable(z.number()) });

export type AuditFilter = z.infer<typeof auditFilter>;
export type AuditEntryResponse = z.infer<typeof auditEntry>;

import { lt } from 'drizzle-orm';
import type { Db } from './db/database.ts';
import { auditEvents } from './db/schema.ts';
import { redactValue } from './log/redact.ts';

export interface AuditEntry {
  event: string;
  result: 'success' | 'failure' | 'denied';
  actorUserId?: number | null;
  actorIp?: string | null;
  targetType?: string;
  targetId?: string;
  instanceId?: string;
  details?: Record<string, unknown>;
}

/** ADR 0004: one year. The rows hold IP addresses and names, so they do not stay for good. */
const AUDIT_RETENTION_MS = 365 * 24 * 60 * 60_000;

/** Deletes expired rows; returns how many. */
export function pruneAudit(db: Db, now: number): number {
  return db
    .delete(auditEvents)
    .where(lt(auditEvents.ts, now - AUDIT_RETENTION_MS))
    .run().changes;
}

/** Writes one audit row. Details pass through the log redaction, so a secret can never land here. */
export function recordAudit(db: Db, entry: AuditEntry, now: () => number = Date.now): void {
  db.insert(auditEvents)
    .values({
      ts: now(),
      event: entry.event,
      result: entry.result,
      actorUserId: entry.actorUserId ?? null,
      actorIp: entry.actorIp ?? null,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      instanceId: entry.instanceId ?? null,
      detailsJson: JSON.stringify(redactValue(entry.details ?? {})),
    })
    .run();
}

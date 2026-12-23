import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import {
  type AuditEntryResponse,
  type AuditFilter,
  auditExportQuery,
  auditListResponse,
  auditQuery,
} from '@rxf/contracts';
import { and, desc, eq, gte, like, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { recordAudit } from './audit.ts';
import { assertSessionLive, type Session } from './auth/sessions.ts';
import type { Db } from './db/database.ts';
import { auditEvents, pluginInstances, users } from './db/schema.ts';
import { AppError } from './http/errors.ts';
import { assertSameOrigin } from './http/route-auth.ts';

const PAGE_SIZE = 50;
const EXPORT_BATCH = 500;

const targetUsers = alias(users, 'target_users');

function listEntries(db: Db, filter: AuditFilter, before: number | null, limit: number): AuditEntryResponse[] {
  const { area, result, actor, from, to } = filter;
  return db
    .select({
      id: auditEvents.id,
      ts: auditEvents.ts,
      event: auditEvents.event,
      result: auditEvents.result,
      actorId: auditEvents.actorUserId,
      actorName: users.username,
      actorIp: auditEvents.actorIp,
      targetType: auditEvents.targetType,
      targetId: auditEvents.targetId,
      targetName: sql<string | null>`coalesce(${targetUsers.username}, ${pluginInstances.name})`,
      detailsJson: auditEvents.detailsJson,
    })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.actorUserId))
    .leftJoin(
      targetUsers,
      and(eq(auditEvents.targetType, 'user'), eq(targetUsers.id, sql`cast(${auditEvents.targetId} as integer)`)),
    )
    .leftJoin(pluginInstances, eq(pluginInstances.id, auditEvents.instanceId))
    .where(
      and(
        before === null ? undefined : lt(auditEvents.id, before),
        area ? like(auditEvents.event, `${area}.%`) : undefined,
        result ? eq(auditEvents.result, result) : undefined,
        actor ? eq(auditEvents.actorUserId, Number(actor)) : undefined,
        from ? gte(auditEvents.ts, Number(from)) : undefined,
        to ? lt(auditEvents.ts, Number(to)) : undefined,
      ),
    )
    .orderBy(desc(auditEvents.id))
    .limit(limit)
    .all()
    .map(({ detailsJson, ...row }) => ({ ...row, details: JSON.parse(detailsJson) as Record<string, unknown> }));
}

const CSV_COLUMNS = [
  'id',
  'time',
  'event',
  'result',
  'actorId',
  'actorName',
  'actorIp',
  'targetType',
  'targetId',
  'targetName',
  'details',
] as const;

/**
 * RFC 4180 with every cell quoted. A quote mark defuses text a spreadsheet would run as a formula, at the start
 * and after every character that some spreadsheet splits cells at: Excel in German splits CSV at ";".
 */
function csvCell(value: unknown): string {
  const text = value === null ? '' : String(value);
  const safe = text.replace(/(^|[;\t\r\n])(\s*)(?=[=+\-@＝＋－＠])/g, "$1$2'");
  return `"${safe.replaceAll('"', '""')}"`;
}

function csvRow(entry: AuditEntryResponse): string {
  // The escape is still the same JSON, but leaves no ";" to split at.
  const details = JSON.stringify(entry.details).replaceAll(';', '\\u003b');
  const row = { ...entry, time: new Date(entry.ts).toISOString(), details };
  return `${CSV_COLUMNS.map((column) => csvCell(row[column])).join(',')}\r\n`;
}

/**
 * Reads in batches, so a long log neither fills the memory nor holds a statement open between chunks. Between
 * batches other requests get their turn, and a session that has ended meanwhile breaks the download off.
 */
async function* exportChunks(
  db: Db,
  session: Session,
  filter: AuditFilter,
  format: 'csv' | 'json',
  before: number,
): AsyncGenerator<string> {
  // The byte order mark makes Excel read the file as UTF-8.
  yield format === 'csv' ? `\uFEFF${CSV_COLUMNS.join(',')}\r\n` : '[';
  let cursor = before;
  let first = true;
  for (;;) {
    await setImmediate();
    assertSessionLive(db, session);
    const batch = listEntries(db, filter, cursor, EXPORT_BATCH);
    const last = batch.at(-1);
    if (!last) break;
    if (format === 'csv') yield batch.map(csvRow).join('');
    else yield `${first ? '' : ','}\n${batch.map((entry) => JSON.stringify(entry)).join(',\n')}`;
    first = false;
    cursor = last.id;
  }
  if (format === 'json') yield '\n]\n';
}

/** Reading and exporting the audit log (ADR 0004), admins only. */
export function registerAuditRoutes(app: FastifyInstance, deps: { db: Db; now: () => number }): void {
  const { db, now } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();

  api.get(
    '/api/audit',
    { config: { auth: { role: 'admin' } }, schema: { querystring: auditQuery, response: { 200: auditListResponse } } },
    async (request) => {
      const { before, ...filter } = request.query;
      const found = listEntries(db, filter, before ? Number(before) : null, PAGE_SIZE + 1);
      const entries = found.slice(0, PAGE_SIZE);
      return { entries, nextBefore: found.length > PAGE_SIZE ? (entries.at(-1)?.id ?? null) : null };
    },
  );

  api.get(
    '/api/audit/export',
    // No HEAD twin: it would read the whole log and record an export for nothing.
    { config: { auth: { role: 'admin' } }, exposeHeadRoute: false, schema: { querystring: auditExportQuery } },
    async (request, reply) => {
      // A plain link starts the download, and it leaves an audit row: other sites must not be able to trigger it.
      assertSameOrigin(request);
      const session = request.session;
      if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
      const { format, ...filter } = request.query;
      const newest = db.select({ id: auditEvents.id }).from(auditEvents).orderBy(desc(auditEvents.id)).limit(1).get();
      recordAudit(
        db,
        {
          event: 'audit.exported',
          result: 'success',
          actorUserId: session.userId,
          actorIp: request.ip,
          details: { format, ...filter },
        },
        now,
      );
      const day = new Date(now()).toISOString().slice(0, 10);
      return reply
        .type(format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
        .header('content-disposition', `attachment; filename="audit-${day}.${format}"`)
        .send(Readable.from(exportChunks(db, session, filter, format, (newest?.id ?? 0) + 1)));
    },
  );
}

import { type EntityKind, type EntityLink, type EntityResponse, type EntityStatus, entityKind } from '@rxf/contracts';
import type { CollectResult } from '@rxf/sdk';
import { and, eq, inArray, isNull, lt, max, ne, notInArray, or, type SQL, sql } from 'drizzle-orm';
import * as z from 'zod/mini';
import type { DatabaseHandle } from '../db/database.ts';
import { entities, entityIdentifiers, pluginInstances } from '../db/schema.ts';
import { writeMetrics } from './metrics.ts';

const MAX_ATTRS_BYTES = 16_384;
const MAX_ENTITIES = 5_000;
const MAX_METRICS = 20_000;

const entityInput = z.object({
  kind: entityKind,
  externalId: z.string().check(z.minLength(1), z.maxLength(200)),
  name: z.string().check(z.minLength(1), z.maxLength(200)),
  // `paused` belongs to the core (ADR 0003).
  status: z.enum(['ok', 'warn', 'crit', 'unknown']),
  statusReason: z.optional(z.string().check(z.regex(/^[A-Z0-9_]{1,64}$/))),
  attrs: z.optional(z.record(z.string(), z.unknown())),
  identifiers: z.optional(z.array(z.string().check(z.regex(/^[a-z-]{1,20}:[a-z0-9-]{1,63}$/))).check(z.maxLength(5))),
});

const metricInput = z.object({
  entity: z.object({ kind: entityKind, externalId: z.string() }),
  name: z.string().check(z.regex(/^[a-z0-9_]+(\.[a-z0-9_]+)*$/), z.maxLength(64)),
  unit: z.string().check(z.maxLength(16)),
  value: z.number().check(z.refine(Number.isFinite, 'finite')),
  ts: z.optional(z.number().check(z.int())),
});

const collectResult = z.object({
  entities: z.array(entityInput).check(z.maxLength(MAX_ENTITIES)),
  metrics: z.array(metricInput).check(z.maxLength(MAX_METRICS)),
});

/** A collector returned something the core does not accept; counts as a failed run. */
export class InvalidSnapshotError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`invalid collector snapshot: ${issues.slice(0, 5).join('; ')}`);
    this.name = 'InvalidSnapshotError';
    this.issues = issues;
  }
}

const keyOf = (kind: string, externalId: string) => `${kind}\u0000${externalId}`;

/** Checks shape, sizes and references of a snapshot before anything is written (ADR 0004). */
function validate(result: unknown): CollectResult {
  const parsed = collectResult.safeParse(result);
  if (!parsed.success) {
    // Paths only; values come from devices and may hold anything.
    throw new InvalidSnapshotError(parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`));
  }
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const [i, entity] of parsed.data.entities.entries()) {
    const key = keyOf(entity.kind, entity.externalId);
    if (seen.has(key)) issues.push(`entities.${i}: duplicate ${entity.kind} ${entity.externalId}`);
    seen.add(key);
    if (entity.attrs && JSON.stringify(entity.attrs).length > MAX_ATTRS_BYTES) {
      issues.push(`entities.${i}.attrs: larger than ${MAX_ATTRS_BYTES} bytes`);
    }
  }
  for (const [i, metric] of parsed.data.metrics.entries()) {
    if (!seen.has(keyOf(metric.entity.kind, metric.entity.externalId))) {
      issues.push(`metrics.${i}.entity: not part of this snapshot`);
    }
  }
  if (issues.length > 0) throw new InvalidSnapshotError(issues);
  return parsed.data as CollectResult;
}

/** States that need attention. */
const problemStates: EntityStatus[] = ['warn', 'crit'];

export interface SnapshotOutcome {
  kinds: EntityKind[];
  /** Whether the list of what needs attention has changed: who is on it, or their names, states and reasons. */
  problems: boolean;
  seriesIds: number[];
}

export class EntityStore {
  readonly #handle: DatabaseHandle;

  constructor(handle: DatabaseHandle) {
    this.#handle = handle;
  }

  /**
   * Writes one collector run in a single transaction: upserts its entities, handles entities of the same
   * collector that the run no longer reports and appends the metrics. Missing entities turn `unknown` once
   * they have been missing longer than `graceMs`, or are deleted with their series (`onMissing: 'delete'`).
   */
  applySnapshot(
    instanceId: string,
    collectorId: string,
    raw: unknown,
    now: number,
    options: { graceMs: number; onMissing?: 'unknown' | 'delete' },
  ): SnapshotOutcome {
    const { graceMs } = options;
    const result = validate(raw);
    const db = this.#handle.db;
    const sameCollector = and(eq(entities.instanceId, instanceId), eq(entities.collectorId, collectorId));
    // Of the whole instance: a run can take over what another collector reported before.
    const listProblems = () =>
      JSON.stringify(
        db
          .select({ id: entities.id, name: entities.name, status: entities.status, reason: entities.statusReason })
          .from(entities)
          .where(and(eq(entities.instanceId, instanceId), inArray(entities.status, problemStates)))
          .orderBy(entities.id)
          .all(),
      );
    return db.transaction(() => {
      const problemsBefore = listProblems();
      const ids = new Map<string, number>();
      for (const entity of result.entities) {
        const values = {
          collectorId,
          name: entity.name,
          status: entity.status,
          statusReason: entity.statusReason ?? null,
          lastSeen: now,
          attrsJson: JSON.stringify(entity.attrs ?? {}),
          updatedAt: now,
        };
        const row = db
          .insert(entities)
          .values({ instanceId, kind: entity.kind, externalId: entity.externalId, ...values })
          .onConflictDoUpdate({ target: [entities.instanceId, entities.kind, entities.externalId], set: values })
          .returning({ id: entities.id })
          .get();
        ids.set(keyOf(entity.kind, entity.externalId), row.id);
      }
      this.#writeIdentifiers(instanceId, result.entities, ids);

      const present = [...ids.values()];
      const notPresent = present.length > 0 ? notInArray(entities.id, present) : undefined;
      // Series and points follow through ON DELETE CASCADE.
      const missing =
        options.onMissing === 'delete'
          ? db.delete(entities).where(and(sameCollector, notPresent)).returning({ kind: entities.kind }).all()
          : db
              .update(entities)
              .set({ status: 'unknown', statusReason: 'MISSING', updatedAt: now })
              .where(
                and(
                  sameCollector,
                  // Also those that were `unknown` for another reason before they went away.
                  sql`${entities.statusReason} IS NOT 'MISSING'`,
                  or(lt(entities.lastSeen, now - graceMs), sql`${entities.lastSeen} IS NULL`),
                  notPresent,
                ),
              )
              .returning({ kind: entities.kind })
              .all();

      const seriesIds = writeMetrics(
        this.#handle.sqlite,
        result.metrics.map((metric) => ({
          entityId: ids.get(keyOf(metric.entity.kind, metric.entity.externalId)) as number,
          name: metric.name,
          unit: metric.unit,
          value: metric.value,
          ts: metric.ts ?? now,
        })),
      );
      const kinds = new Set<EntityKind>([...result.entities.map((e) => e.kind), ...missing.map((m) => m.kind)]);
      return { kinds: [...kinds], problems: listProblems() !== problemsBefore, seriesIds };
    });
  }

  /** Collectors run every few seconds and names hardly ever change, so only differences are written. */
  #writeIdentifiers(instanceId: string, inputs: CollectResult['entities'], ids: ReadonlyMap<string, number>): void {
    const db = this.#handle.db;
    const stored = new Map<number, Set<string>>();
    const rows = db
      .select({ entityId: entityIdentifiers.entityId, identifier: entityIdentifiers.identifier })
      .from(entityIdentifiers)
      .innerJoin(entities, eq(entities.id, entityIdentifiers.entityId))
      .where(eq(entities.instanceId, instanceId))
      .all();
    for (const { entityId, identifier } of rows) {
      stored.set(entityId, (stored.get(entityId) ?? new Set()).add(identifier));
    }
    for (const input of inputs) {
      const entityId = ids.get(keyOf(input.kind, input.externalId)) as number;
      const before = stored.get(entityId) ?? new Set<string>();
      const after = new Set(input.identifiers ?? []);
      if (before.size === after.size && [...after].every((identifier) => before.has(identifier))) continue;
      db.delete(entityIdentifiers).where(eq(entityIdentifiers.entityId, entityId)).run();
      for (const identifier of after) db.insert(entityIdentifiers).values({ entityId, identifier }).run();
    }
  }

  /**
   * Entities of other instances that stand for the same thing as one of this instance, or are its backup. A
   * wrong link is worse than none: an identifier two machines of one plugin share, e.g. the same VMID on two
   * clusters, links nothing.
   */
  links(instanceId: string): EntityLink[] {
    const db = this.#handle.db;
    const own = db
      .select({ identifier: entityIdentifiers.identifier })
      .from(entityIdentifiers)
      .innerJoin(entities, eq(entities.id, entityIdentifiers.entityId))
      .where(eq(entities.instanceId, instanceId));
    const rows = db
      .select({
        identifier: entityIdentifiers.identifier,
        id: entities.id,
        instanceId: entities.instanceId,
        instanceName: pluginInstances.name,
        pluginId: pluginInstances.pluginId,
        kind: entities.kind,
        name: entities.name,
        status: entities.status,
      })
      .from(entityIdentifiers)
      .innerJoin(entities, eq(entities.id, entityIdentifiers.entityId))
      .innerJoin(pluginInstances, eq(pluginInstances.id, entities.instanceId))
      .where(
        and(
          inArray(entityIdentifiers.identifier, own),
          // A machine that is no longer reported may have been replaced by another with its name or number. A
          // backup that is gone still says something about its guest.
          or(isNull(entities.statusReason), ne(entities.statusReason, 'MISSING'), eq(entities.kind, 'Backup')),
        ),
      )
      .orderBy(pluginInstances.name, entities.name, entities.id)
      .all();

    const links = new Map<string, EntityLink>();
    for (const group of Map.groupBy(rows, (row) => row.identifier).values()) {
      const machines = group.filter((row) => row.kind !== 'Backup');
      if (new Set(machines.map((row) => row.pluginId)).size < machines.length) continue;
      for (const from of group) {
        if (from.instanceId !== instanceId) continue;
        for (const { identifier: _, ...target } of group) {
          if (target.instanceId === instanceId || (from.kind === 'Backup' && target.kind === 'Backup')) continue;
          const relation = target.kind === 'Backup' ? 'backed-up-by' : from.kind === 'Backup' ? 'backs-up' : 'same-as';
          links.set(`${from.id}:${target.id}`, { entityId: from.id, relation, target });
        }
      }
    }
    return [...links.values()];
  }

  /** Deletes the entities (and series) of collectors the instance no longer has. Returns the affected kinds. */
  removeOrphans(instanceId: string, collectorIds: readonly string[]): EntityKind[] {
    const rows = this.#handle.db
      .delete(entities)
      .where(
        and(
          eq(entities.instanceId, instanceId),
          collectorIds.length > 0 ? notInArray(entities.collectorId, [...collectorIds]) : undefined,
        ),
      )
      .returning({ kind: entities.kind })
      .all();
    return [...new Set(rows.map((row) => row.kind))];
  }

  /** When each collector of the instance last reported anything. */
  lastSeen(instanceId: string): Map<string, number> {
    const rows = this.#handle.db
      .select({ collectorId: entities.collectorId, at: max(entities.lastSeen) })
      .from(entities)
      .where(eq(entities.instanceId, instanceId))
      .groupBy(entities.collectorId)
      .all();
    return new Map(rows.flatMap(({ collectorId, at }) => (at === null ? [] : [[collectorId, at]])));
  }

  /** One entity by id, or null. */
  get(id: number): EntityResponse | null {
    return this.#rows(eq(entities.id, id))[0] ?? null;
  }

  /**
   * The live connection has been gone for a while (ADR 0010). Unlike `MISSING`, this neither raises nor clears an
   * alert: nobody knows how the device is doing.
   */
  markUnreachable(instanceId: string, collectorId: string, now: number): EntityKind[] {
    const rows = this.#handle.db
      .update(entities)
      .set({ status: 'unknown', statusReason: 'NO_CONNECTION', updatedAt: now })
      .where(
        and(
          eq(entities.instanceId, instanceId),
          eq(entities.collectorId, collectorId),
          sql`${entities.statusReason} IS NOT 'MISSING'`,
          sql`${entities.statusReason} IS NOT 'NO_CONNECTION'`,
        ),
      )
      .returning({ kind: entities.kind })
      .all();
    return [...new Set(rows.map((row) => row.kind))];
  }

  /** Paused instances keep their entities, shown as `paused` (ADR 0003). Returns the affected kinds. */
  markPaused(instanceId: string, now: number): EntityKind[] {
    const rows = this.#handle.db
      .update(entities)
      .set({ status: 'paused', statusReason: null, updatedAt: now })
      .where(eq(entities.instanceId, instanceId))
      .returning({ kind: entities.kind })
      .all();
    return [...new Set(rows.map((row) => row.kind))];
  }

  list(filter: {
    instanceId?: string | undefined;
    kind?: EntityKind | undefined;
    status?: EntityStatus[] | undefined;
  }): EntityResponse[] {
    return this.#rows(
      and(
        filter.instanceId ? eq(entities.instanceId, filter.instanceId) : undefined,
        filter.kind ? eq(entities.kind, filter.kind) : undefined,
        filter.status ? inArray(entities.status, filter.status) : undefined,
      ),
    );
  }

  #rows(where: SQL | undefined): EntityResponse[] {
    const rows = this.#handle.db
      .select({ entity: entities, pluginId: pluginInstances.pluginId })
      .from(entities)
      .innerJoin(pluginInstances, eq(pluginInstances.id, entities.instanceId))
      .where(where)
      .orderBy(entities.instanceId, entities.kind, entities.name)
      .all();
    return rows.map(({ entity, pluginId }) => ({
      id: entity.id,
      instanceId: entity.instanceId,
      pluginId,
      kind: entity.kind,
      externalId: entity.externalId,
      name: entity.name,
      status: entity.status,
      statusReason: entity.statusReason,
      lastSeen: entity.lastSeen,
      attrs: JSON.parse(entity.attrsJson) as Record<string, unknown>,
      updatedAt: entity.updatedAt,
    }));
  }
}

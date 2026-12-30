import {
  type EntityLink,
  entityLinksQuery,
  entityLinksResponse,
  entityListResponse,
  entityQuery,
  type InstanceHealth,
  metricHistoryQuery,
  metricHistoryResponse,
} from '@rxf/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DatabaseHandle } from '../db/database.ts';
import { entities as entityTable, metricSeries } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import type { EntityStore } from './entities.ts';
import { queryHistory, readRetention } from './metrics.ts';

export interface DataRouteDeps {
  database: DatabaseHandle;
  entities: EntityStore;
  health: (instanceId: string) => InstanceHealth;
  now: () => number;
}

const MAX_POINTS = 1_000;

/** Read API for widgets (ADR 0003: widgets read only through the core). Every role may read. */
export function registerDataRoutes(app: FastifyInstance, deps: DataRouteDeps): void {
  const { database, entities, health, now } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();

  /**
   * An integration that cannot collect keeps the last state it saw. Next to its own card that is explained; a
   * link would pass it on as current, e.g. "backup up to date" while the backup server has been down for days.
   */
  const withFreshStatus = (link: EntityLink): EntityLink =>
    health(link.target.instanceId) === 'ok' ? link : { ...link, target: { ...link.target, status: 'unknown' } };

  api.get(
    '/api/entities',
    {
      config: { auth: { role: 'viewer' } },
      schema: { querystring: entityQuery, response: { 200: entityListResponse } },
    },
    async (request) => ({ entities: entities.list(request.query) }),
  );

  api.get(
    '/api/entity-links',
    {
      config: { auth: { role: 'viewer' } },
      schema: { querystring: entityLinksQuery, response: { 200: entityLinksResponse } },
    },
    async (request) => ({ links: entities.links(request.query.instanceId).map(withFreshStatus) }),
  );

  api.get(
    '/api/metrics/history',
    {
      config: { auth: { role: 'viewer' } },
      schema: { querystring: metricHistoryQuery, response: { 200: metricHistoryResponse } },
    },
    async (request) => {
      const { instanceId, name } = request.query;
      const spanMs = Number(request.query.spanMs);
      const points = Number(request.query.points);
      if (spanMs < 1 || spanMs > readRetention(database.db).hourMs) {
        throw new AppError(400, 'INVALID_RANGE', 'The time range is empty or longer than the retention');
      }
      if (points < 1 || points > MAX_POINTS) {
        throw new AppError(400, 'INVALID_RANGE', `The history has between 1 and ${MAX_POINTS} points`);
      }
      const series = database.db
        .select({ id: metricSeries.id, entityId: metricSeries.entityId, unit: metricSeries.unit })
        .from(metricSeries)
        .innerJoin(entityTable, eq(entityTable.id, metricSeries.entityId))
        .where(and(eq(entityTable.instanceId, instanceId), eq(metricSeries.name, name)))
        .orderBy(metricSeries.id)
        .all();
      const to = now();
      const ids = series.map(({ id }) => id);
      const { from, stepMs, values } = await queryHistory(database.sqlite, ids, to - spanMs, to, points);
      return {
        from,
        stepMs,
        series: series.map(({ entityId, unit }, i) => ({ entityId, unit, values: values[i] ?? [] })),
      };
    },
  );
}

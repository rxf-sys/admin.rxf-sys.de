/**
 * Query keys shared by the web shell and plugin widgets (ADR 0007). Stream events invalidate by prefix:
 * `entities` → `['entities', instanceId]`, `metrics` → `['metrics']`, `instance` → `['instances']`,
 * `alerts` → `['alerts']`.
 */
export const queryKeys = {
  instances: ['instances'] as const,
  catalog: ['catalog'] as const,
  accounts: ['accounts'] as const,
  settings: ['settings'] as const,
  board: ['board'] as const,
  alerts: ['alerts', 'active'] as const,
  alertEvents: ['alerts', 'events'] as const,
  alertRules: ['alerts', 'rules'] as const,
  audit: (filter: object) => ['audit', filter] as const,
  entities: (instanceId: string, kind = 'all') => ['entities', instanceId, kind] as const,
  /** Under `entities`, so news of the instance refresh its links as well. */
  entityLinks: (instanceId: string) => ['entities', instanceId, 'links'] as const,
  actions: (instanceId: string) => ['instances', instanceId, 'actions'] as const,
  availableActions: (instanceId: string) => ['instances', instanceId, 'actions', 'available'] as const,
  actionRun: (runId: string) => ['action-runs', runId] as const,
  /** On its own, so stream events never repeat a request to the device. */
  pluginQuery: (instanceId: string, queryId: string, entityId: number) =>
    ['plugin-query', instanceId, queryId, entityId] as const,
  metricSeries: (entityId: number) => ['metrics', 'series', entityId] as const,
  metricPoints: (seriesId: number, from: number, to: number) => ['metrics', 'points', seriesId, from, to] as const,
};

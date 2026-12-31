/**
 * Query keys shared by the web shell and plugin widgets (ADR 0007). Stream events invalidate by prefix:
 * `entities` → `['entities', instanceId]`, and `['problems']` if it says so; `metrics` →
 * `['metrics', instanceId]`; `instance` → `['instances']`, `['alerts']` and `['problems']`; `alerts` → `['alerts']`.
 * `collected` sets `['collected-at', instanceId]`, the only value that comes with an event.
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
  /** Not under `entities`: only an event that says that this list has changed makes it load again. */
  problems: ['problems'] as const,
  /** On its own, so that a new time does not concern everyone who uses the list of instances. */
  collectedAt: (instanceId: string) => ['collected-at', instanceId] as const,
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
  metricHistory: (instanceId: string, metric: object) => ['metrics', instanceId, metric] as const,
};

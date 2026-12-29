import {
  entityLinksResponse,
  entityListResponse,
  metricPointsResponse,
  metricSeriesListResponse,
  pluginQueryResponse,
} from '@rxf/contracts';
import type { DataAccess, WebPlugin } from '@rxf/web-sdk';
import { queryOptions } from '@tanstack/react-query';
import { getJson, sendJson } from './api.ts';
import { webPluginRegistry } from './plugins.generated.ts';

/** Imports a plugin's web module on first use; plugins without a web part resolve to null. */
export const webPluginQuery = (pluginId: string) =>
  queryOptions({
    queryKey: ['web-plugin', pluginId],
    queryFn: async (): Promise<WebPlugin | null> => {
      const load = Object.hasOwn(webPluginRegistry, pluginId) ? webPluginRegistry[pluginId] : undefined;
      return load ? (await load()).default : null;
    },
    staleTime: Number.POSITIVE_INFINITY,
    // A file that is gone stays gone; better to say so at once.
    retry: false,
  });

/** What widgets may read: the core API, validated against the shared contracts (ADR 0002, 0003). */
export const dataAccess: DataAccess = {
  async entities(instanceId, kind) {
    const query = new URLSearchParams({ instanceId, ...(kind ? { kind } : {}) });
    return (await getJson(`/api/entities?${query}`, entityListResponse)).entities;
  },
  async links(instanceId) {
    const query = new URLSearchParams({ instanceId });
    return (await getJson(`/api/entity-links?${query}`, entityLinksResponse)).links;
  },
  async series(entityId) {
    const query = new URLSearchParams({ entityId: String(entityId) });
    return (await getJson(`/api/metrics/series?${query}`, metricSeriesListResponse)).series;
  },
  points(seriesId, range) {
    const query = new URLSearchParams({ from: String(range.from), to: String(range.to) });
    return getJson(`/api/metrics/series/${seriesId}/points?${query}`, metricPointsResponse);
  },
  async query(instanceId, queryId, entityId) {
    const path = `/api/instances/${instanceId}/queries/${encodeURIComponent(queryId)}`;
    return (await sendJson('POST', path, pluginQueryResponse, { entityId })).result;
  },
};

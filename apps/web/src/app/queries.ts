import {
  alertListResponse,
  entityListResponse,
  type InstanceResponse,
  instanceListResponse,
  queryKeys,
} from '@rxf/contracts';
import { queryOptions } from '@tanstack/react-query';
import { getJson } from '../api.ts';

/** What several parts of the app show at the same time; they share one request. */

export const instancesQuery = queryOptions({
  queryKey: queryKeys.instances,
  queryFn: () => getJson('/api/instances', instanceListResponse),
});

/** Drafts have nothing to show yet, and channels never do; those are listed with the alerts. */
export const hasPage = ({ status, category }: InstanceResponse): boolean =>
  status !== 'draft' && category !== 'channel';

export const alertsQuery = queryOptions({
  queryKey: queryKeys.alerts,
  queryFn: () => getJson('/api/alerts', alertListResponse),
});

/** The objects that need attention, across all integrations. */
export const problemsQuery = queryOptions({
  queryKey: queryKeys.problems,
  queryFn: () => getJson('/api/entities?status=warn,crit', entityListResponse),
});

import type { RecordingRule } from '@rxf/sdk';

/** What stays readable in recorded test data (docs/PLUGINS.md); names, addresses and ids are replaced. */
export const recording: readonly RecordingRule[] = [
  { method: 'GET', path: '/api2/json/status/datastore-usage', answer: { data: [{ 'gc-status': {} }] } },
  { method: 'GET', path: '/api2/json/admin/datastore/*/groups', answer: { data: [{ 'backup-type': 'keep' }] } },
  {
    method: 'GET',
    path: '/api2/json/nodes/localhost/status',
    answer: { data: { memory: {}, root: {}, swap: {} } },
  },
  { method: 'GET', path: '/api2/json/admin/verify', answer: { data: [{ 'last-run-state': 'result' }] } },
  { method: 'GET', path: '/api2/json/admin/prune', answer: { data: [{ 'last-run-state': 'result' }] } },
  {
    method: 'GET',
    path: '/api2/json/admin/gc',
    answer: { data: [{ 'last-run-state': 'result', 'cache-stats': {} }] },
  },
  { method: 'GET', path: '/api2/json/access/permissions', answer: { data: { '/system/tasks': {} } } },
  {
    method: 'GET',
    path: '/api2/json/nodes/localhost/tasks',
    answer: { data: [{ worker_type: 'keep', status: 'result' }] },
  },
];

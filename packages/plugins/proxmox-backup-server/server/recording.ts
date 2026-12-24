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
];

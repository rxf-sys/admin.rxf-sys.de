import type { RecordingRule } from '@rxf/sdk';

/** What stays readable in recorded test data (docs/PLUGINS.md); names, addresses and ids are replaced. */
export const recording: readonly RecordingRule[] = [
  {
    method: 'GET',
    path: '/api2/json/cluster/resources',
    answer: { data: [{ type: 'keep', status: 'keep', plugintype: 'keep' }] },
  },
  { method: 'GET', path: '/api2/json/nodes/*/tasks', answer: { data: [{ type: 'keep', status: 'result' }] } },
];

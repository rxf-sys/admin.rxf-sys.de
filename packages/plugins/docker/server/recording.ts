import type { RecordingRule, RecordingShape } from '@rxf/sdk';

const cpu: RecordingShape = { cpu_usage: {}, throttling_data: {} };

/** What stays readable in recorded test data (docs/PLUGINS.md); names, addresses and ids are replaced. */
export const recording: readonly RecordingRule[] = [
  { method: 'GET', path: '/_ping', answer: 'keep' },
  {
    method: 'GET',
    path: '/*/version',
    answer: { Version: 'keep', ApiVersion: 'keep', MinAPIVersion: 'keep', Os: 'keep', Arch: 'keep' },
  },
  {
    method: 'GET',
    path: '/*/info',
    answer: { ServerVersion: 'keep', OSType: 'keep', Architecture: 'keep' },
  },
  {
    method: 'GET',
    path: '/*/containers/json',
    answer: [
      {
        State: 'keep',
        Status: 'keep',
        Health: { Status: 'keep' },
        // Labels and networks are maps with free keys; the plugin reads these three labels.
        Labels: {
          '*': 'mask',
          'com.docker.compose.project': 'mask',
          'com.docker.compose.service': 'mask',
          'com.docker.compose.container-number': 'number',
        },
        NetworkSettings: { Networks: { '*': {} } },
        Ports: [{ Type: 'keep' }],
        Mounts: [{ Type: 'keep' }],
      },
    ],
  },
  {
    method: 'GET',
    path: '/*/containers/*/stats',
    answer: { cpu_stats: cpu, precpu_stats: cpu, memory_stats: { stats: {} }, networks: { '*': {} } },
  },
  // Every run checks that the proxy refuses images; the answer is an error page or proves the opposite.
  { method: 'GET', path: '/*/images/json', answer: 'mask' },
];

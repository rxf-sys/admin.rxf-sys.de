import type { RecordingRule } from '@rxf/sdk';
import { BASE } from './api.ts';

/** What stays readable in recorded test data (docs/PLUGINS.md); names, addresses and ids are replaced. */
export const recording: readonly RecordingRule[] = [
  { method: 'GET', path: `${BASE}/sites`, answer: { data: [{}] } },
  {
    method: 'GET',
    path: `${BASE}/sites/*/devices`,
    answer: {
      data: [{ model: 'keep', state: 'keep', firmwareVersion: 'keep', features: ['keep'], interfaces: ['keep'] }],
    },
  },
  {
    method: 'GET',
    path: `${BASE}/sites/*/devices/*`,
    answer: {
      model: 'keep',
      state: 'keep',
      firmwareVersion: 'keep',
      uplink: {},
      interfaces: {
        ports: [{ state: 'keep', connector: 'keep', poe: { standard: 'keep', state: 'keep' } }],
        radios: [{ wlanStandard: 'keep', frequencyGHz: 'keep' }],
      },
    },
  },
  {
    method: 'GET',
    path: `${BASE}/sites/*/devices/*/statistics/latest`,
    answer: { uplink: {}, interfaces: { radios: [{}] } },
  },
  { method: 'GET', path: `${BASE}/sites/*/clients`, answer: { data: [{ type: 'keep', access: { type: 'keep' } }] } },
];

import type { RecordingRule } from '@rxf/sdk';
import { DEVICES_PATH, TOKEN_PATH } from './api.ts';

/** What stays readable in recorded test data (docs/PLUGINS.md); names, owners, addresses and keys are replaced. */
export const recording: readonly RecordingRule[] = [
  // Signing in only; the token itself is replaced like every other text.
  {
    method: 'POST',
    path: TOKEN_PATH,
    answer: { access_token: 'mask', token_type: 'mask', scope: 'keep', expires_in: 'mask' },
  },
  {
    method: 'GET',
    path: DEVICES_PATH,
    answer: {
      devices: [{ os: 'keep', clientVersion: 'keep', created: 'day', expires: 'day', lastSeen: 'day' }],
    },
  },
];

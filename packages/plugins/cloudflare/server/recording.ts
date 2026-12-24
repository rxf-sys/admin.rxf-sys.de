import type { RecordingRule, RecordingShape } from '@rxf/sdk';

const list = (result: RecordingShape): RecordingShape => ({ result: [result], result_info: {}, errors: [{}] });

/** What stays readable in recorded test data (docs/PLUGINS.md); names, addresses and ids are replaced. */
export const recording: readonly RecordingRule[] = [
  { method: 'GET', path: '/client/v4/zones', answer: list({ status: 'keep', type: 'keep' }) },
  {
    method: 'GET',
    path: '/client/v4/zones/*/ssl/certificate_packs',
    // Rounded: the exact second of an expiry leads to the domain in public certificate logs.
    answer: list({
      status: 'keep',
      type: 'keep',
      certificates: [{ status: 'keep', expires_on: 'day' }],
    }),
  },
  {
    method: 'GET',
    path: '/client/v4/accounts/*/cfd_tunnel',
    answer: list({ status: 'keep', tun_type: 'keep', created_at: 'day', conns_active_at: 'day' }),
  },
  {
    method: 'GET',
    path: '/client/v4/accounts/*/cfd_tunnel/*/connections',
    // The data centre stays out: it tells where the server stands.
    answer: list({ version: 'keep', arch: 'keep', conns: [{}] }),
  },
  // GraphQL is read-only; POST is just how it takes the query.
  {
    method: 'POST',
    path: '/client/v4/graphql',
    answer: {
      data: {
        viewer: { zones: [{ httpRequestsAdaptiveGroups: [{ sum: {}, dimensions: { cacheStatus: 'keep' } }] }] },
      },
      errors: [{}],
    },
  },
];

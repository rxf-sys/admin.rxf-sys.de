import { defineConfig } from 'vitest/config';

const sourceConditions = ['@rxf/source'];

export default defineConfig({
  resolve: { conditions: sourceConditions },
  ssr: { resolve: { conditions: sourceConditions } },
  test: {
    projects: [
      { extends: true, test: { name: 'contracts', root: 'packages/contracts', environment: 'node' } },
      { extends: true, test: { name: 'i18n', root: 'packages/i18n', environment: 'node' } },
      { extends: true, test: { name: 'sdk', root: 'packages/sdk', environment: 'node' } },
      { extends: true, test: { name: 'ui', root: 'packages/ui', environment: 'jsdom' } },
      { extends: true, test: { name: 'plugin-uptime', root: 'packages/plugins/uptime', environment: 'node' } },
      {
        extends: true,
        test: { name: 'plugin-proxmox-ve', root: 'packages/plugins/proxmox-ve', environment: 'node' },
      },
      {
        extends: true,
        test: {
          name: 'plugin-proxmox-backup-server',
          root: 'packages/plugins/proxmox-backup-server',
          environment: 'node',
        },
      },
      { extends: true, test: { name: 'plugin-cloudflare', root: 'packages/plugins/cloudflare', environment: 'node' } },
      {
        extends: true,
        test: { name: 'plugin-unifi-network', root: 'packages/plugins/unifi-network', environment: 'node' },
      },
      { extends: true, test: { name: 'plugin-docker', root: 'packages/plugins/docker', environment: 'node' } },
      { extends: true, test: { name: 'plugin-tailscale', root: 'packages/plugins/tailscale', environment: 'node' } },
      { extends: true, test: { name: 'plugin-fritzbox', root: 'packages/plugins/fritzbox', environment: 'node' } },
      {
        extends: true,
        test: { name: 'plugin-home-assistant', root: 'packages/plugins/home-assistant', environment: 'node' },
      },
      { extends: true, test: { name: 'plugin-email', root: 'packages/plugins/email', environment: 'node' } },
      { extends: true, test: { name: 'server', root: 'apps/server', environment: 'node' } },
      { extends: true, test: { name: 'web', root: 'apps/web', environment: 'jsdom' } },
    ],
    coverage: {
      provider: 'v8',
      include: [
        'apps/*/src/**',
        'packages/*/src/**',
        'packages/plugins/*/server/**',
        'packages/plugins/*/shared/**',
        'packages/plugins/*/web/**',
      ],
      // Entry points only wire modules together; their behaviour is covered by the e2e suite.
      exclude: ['**/*.test.{ts,tsx}', 'apps/server/src/main.ts', 'apps/web/src/main.tsx'],
      // ADR 0009: core ≥ 80 %. Plugins get their own ≥ 70 % gate when the first one lands.
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});

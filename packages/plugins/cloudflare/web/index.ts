import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'cloudflare',
  collectors: {
    tunnels: { de: 'Tunnel', en: 'Tunnels' },
    zones: { de: 'Zonen', en: 'Zones' },
  },
  widgets: {
    edge: {
      title: { de: 'Cloudflare', en: 'Cloudflare' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/edge.tsx'),
    },
  },
  onboarding: { configForm: () => import('./config-form.tsx') },
});

import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'tailscale',
  widgets: {
    devices: {
      title: { de: 'Tailnet-Geräte', en: 'Tailnet devices' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/devices.tsx'),
    },
  },
  onboarding: { configForm: () => import('./config-form.tsx') },
});

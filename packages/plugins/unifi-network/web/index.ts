import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'unifi-network',
  widgets: {
    devices: {
      title: { de: 'UniFi-Geräte', en: 'UniFi devices' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/devices.tsx'),
    },
  },
  // The certificate is pinned by the core (`tofu` target): no trustCertificate hook needed.
  onboarding: { configForm: () => import('./config-form.tsx') },
});

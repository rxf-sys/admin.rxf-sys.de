import { defineWebPlugin } from '@rxf/web-sdk';
import * as z from 'zod/mini';

export default defineWebPlugin({
  id: 'unifi-network',
  widgets: {
    devices: {
      title: { de: 'UniFi-Geräte', en: 'UniFi devices' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/devices.tsx'),
    },
  },
  pages: [
    {
      path: 'devices/$externalId',
      params: z.object({ externalId: z.string().check(z.maxLength(200)) }),
      component: () => import('./pages/device.tsx'),
    },
    {
      path: 'clients',
      title: { de: 'Clients', en: 'Clients' },
      component: () => import('./pages/clients.tsx'),
    },
  ],
  // The certificate is pinned by the core (`tofu` target): no trustCertificate hook needed.
  onboarding: { configForm: () => import('./config-form.tsx') },
});

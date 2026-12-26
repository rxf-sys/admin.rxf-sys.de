import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'home-assistant',
  widgets: {
    entities: {
      title: { de: 'Smart Home', en: 'Smart home' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/entities.tsx'),
    },
  },
  pages: [
    { path: 'entities', title: { de: 'Geräte', en: 'Devices' }, component: () => import('./pages/entities.tsx') },
  ],
  // A self-signed certificate is pinned by the core (`tofu` target): no trustCertificate hook needed.
  onboarding: { configForm: () => import('./config-form.tsx') },
});

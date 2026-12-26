import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'fritzbox',
  widgets: {
    internet: {
      title: { de: 'Internetverbindung', en: 'Internet connection' },
      sizes: ['S', 'M'],
      component: () => import('./widgets/internet.tsx'),
    },
  },
  pages: [
    {
      path: 'calls',
      title: { de: 'Anrufe', en: 'Calls' },
      component: () => import('./pages/calls.tsx'),
    },
  ],
  // The certificate is pinned by the core (`tofu` target): no trustCertificate hook needed.
  onboarding: { configForm: () => import('./config-form.tsx') },
});

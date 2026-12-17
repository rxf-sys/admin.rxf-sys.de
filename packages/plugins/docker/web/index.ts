import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'docker',
  widgets: {
    containers: {
      title: { de: 'Docker-Container', en: 'Docker containers' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/containers.tsx'),
    },
  },
  onboarding: { configForm: () => import('./config-form.tsx') },
});

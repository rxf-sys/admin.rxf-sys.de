import { defineWebPlugin } from '@rxf/web-sdk';
import * as z from 'zod/mini';

export default defineWebPlugin({
  id: 'docker',
  widgets: {
    containers: {
      title: { de: 'Docker-Container', en: 'Docker containers' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/containers.tsx'),
    },
  },
  pages: [
    {
      path: 'containers/$externalId',
      params: z.object({ externalId: z.string().check(z.maxLength(255)) }),
      component: () => import('./pages/container.tsx'),
    },
  ],
  onboarding: { configForm: () => import('./config-form.tsx') },
});

import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'proxmox-ve',
  collectors: {
    resources: { de: 'Knoten und Gäste', en: 'Nodes and guests' },
    tasks: { de: 'Aufgaben', en: 'Tasks' },
  },
  widgets: {
    nodes: {
      title: { de: 'Knoten und Speicher', en: 'Nodes and storage' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/nodes.tsx'),
    },
    guests: {
      title: { de: 'VMs und Container', en: 'VMs and containers' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/guests.tsx'),
    },
  },
  pages: [
    {
      path: 'guests',
      title: { de: 'Gäste', en: 'Guests' },
      component: () => import('./pages/guests.tsx'),
    },
    {
      path: 'tasks',
      title: { de: 'Aufgaben', en: 'Tasks' },
      component: () => import('./pages/tasks.tsx'),
    },
  ],
  // The certificate is pinned by the core (`tofu` target): no trustCertificate hook needed.
  onboarding: { configForm: () => import('./config-form.tsx') },
});

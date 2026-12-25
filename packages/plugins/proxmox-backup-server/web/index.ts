import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'proxmox-backup-server',
  widgets: {
    backups: {
      title: { de: 'Sicherungen', en: 'Backups' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/backups.tsx'),
    },
    datastores: {
      title: { de: 'Backup-Server und Datastores', en: 'Backup server and datastores' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/datastores.tsx'),
    },
  },
  pages: [
    {
      path: 'jobs',
      title: { de: 'Jobs und Aufgaben', en: 'Jobs and tasks' },
      component: () => import('./pages/jobs.tsx'),
    },
  ],
  // The certificate is pinned by the core (`tofu` target): no trustCertificate hook needed.
  onboarding: { configForm: () => import('./config-form.tsx') },
});

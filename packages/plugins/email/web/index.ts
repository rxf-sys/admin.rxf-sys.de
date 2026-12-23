import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'email',
  widgets: {},
  onboarding: { configForm: () => import('./config-form.tsx') },
});

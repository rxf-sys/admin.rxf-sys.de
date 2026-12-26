import type { InstanceResponse } from '@rxf/contracts';
import { t } from '../i18n.ts';

/** What needs attention on an instance, in words; null while everything runs. */
export function healthNote(instance: InstanceResponse): string | null {
  if (instance.status === 'paused') return t('dashboard.paused');
  if (instance.health === 'failing') {
    return t(instance.category === 'channel' ? 'channels.failing' : 'dashboard.failing');
  }
  if (instance.health === 'breaker-open') return t('dashboard.breakerOpen');
  if (instance.health === 'certificate-changed') return t('dashboard.certificateChanged');
  if (instance.health === 'credentials-rejected') return t('dashboard.credentialsRejected');
  return null;
}

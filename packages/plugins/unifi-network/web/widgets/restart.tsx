import type { ActionSummary, EntityResponse } from '@rxf/contracts';
import type { ActionAccess, Locale } from '@rxf/web-sdk';
import { useMutation } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import styles from '../unifi.module.css';
import { roleOf } from './device.ts';

/** The restart that fits the device: the gateway has its own high-risk action; the server checks again. */
export function DeviceActions({
  entity,
  available,
  actions,
  locale,
}: {
  entity: EntityResponse;
  available: readonly ActionSummary[];
  actions: ActionAccess;
  locale: Locale;
}) {
  const t = translator(locale);
  const run = useMutation({
    mutationFn: (action: ActionSummary) =>
      actions.run(entity.instanceId, action, { entityId: entity.id, name: entity.name }),
  });
  const role = roleOf(entity);
  if (entity.attrs.state !== 'ONLINE' || role === 'other') return null;
  const action = available.find((a) => a.id === (role === 'gateway' ? 'gateway.restart' : 'device.restart'));
  if (!action) return null;
  const outcome = run.isError
    ? t('action.failed')
    : run.data
      ? run.data.status === 'succeeded'
        ? t('action.done')
        : t('action.failedCode', { code: run.data.errorCode ?? '' })
      : '';
  return (
    <span className={styles.actions}>
      <button
        type="button"
        className={styles.actionButton}
        disabled={run.isPending}
        aria-label={t('action.for', { action: action.label[locale], name: entity.name })}
        onClick={() => run.mutate(action)}
      >
        {action.label[locale]}
      </button>
      <span className={styles.actionResult} role="status">
        {run.isPending ? t('action.running') : outcome}
      </span>
    </span>
  );
}

import type { ActionSummary, EntityResponse } from '@rxf/contracts';
import { Actions, Button } from '@rxf/ui';
import type { ActionAccess, Locale } from '@rxf/web-sdk';
import { useMutation } from '@tanstack/react-query';
import { translator } from '../i18n.ts';

/** The restart that fits the container: protected ones have their own high-risk action. */
export function RestartButton({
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
  const action = available.find(
    (a) => a.id === (entity.attrs.protected === true ? 'container.restart-protected' : 'container.restart'),
  );
  if (!action) return null;
  const outcome = run.isError
    ? t('action.failed')
    : run.data
      ? run.data.status === 'succeeded'
        ? t('action.done')
        : t('action.failedCode', { code: run.data.errorCode ?? '' })
      : '';
  return (
    <Actions result={run.isPending ? t('action.running') : outcome}>
      <Button
        disabled={run.isPending}
        aria-label={t('action.for', { action: action.label[locale], name: entity.name })}
        onClick={() => run.mutate(action)}
      >
        {action.label[locale]}
      </Button>
    </Actions>
  );
}

import { type InstanceResponse, queryKeys } from '@rxf/contracts';
import { Icon } from '@rxf/ui';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { formatAge, formatDateTime, localized, t } from '../i18n.ts';
import { webPluginQuery } from '../plugins.ts';
import { serverNow } from '../server-clock.ts';
import ui from '../ui/ui.module.css';
import styles from './freshness.module.css';

const clocks = new Set<() => void>();
let ticking: ReturnType<typeof setInterval> | undefined;

/** One clock for all ages on the page, so they change at the same moment. It stops with the last of them. */
function onSecond(changed: () => void) {
  clocks.add(changed);
  ticking ??= setInterval(() => {
    for (const clock of clocks) clock();
  }, 1000);
  return () => {
    clocks.delete(changed);
    if (clocks.size > 0) return;
    clearInterval(ticking);
    ticking = undefined;
  };
}

function Age({ at }: { at: number }) {
  // Rendered again only when the text changes.
  const text = useSyncExternalStore(onSecond, () => formatAge(at, serverNow()));
  return (
    <time dateTime={new Date(at).toISOString()} title={formatDateTime(at)}>
      {text}
    </time>
  );
}

/** How old the data of an instance is. Parts that have not come for long stand beside it with their own age. */
export function Freshness({ instance }: { instance: InstanceResponse }) {
  // Set by the live connection. The list knows the time when it was loaded.
  const { data: heard = 0 } = useQuery<number>({ queryKey: queryKeys.collectedAt(instance.id), queryFn: skipToken });
  const at = Math.max(heard, instance.collectedAt ?? 0);
  // It has the names of the parts. The card or the page around this loads it.
  const plugin = useQuery({ ...webPluginQuery(instance.pluginId), enabled: false });
  const overdue = plugin.isPending ? [] : instance.overdue;
  if (at === 0 && overdue.length === 0) return null;
  return (
    <p className={styles.line}>
      {at > 0 ? (
        <span className={styles.whole}>
          <span className={ui.visuallyHidden}>{t('age.label')}</span> <Age at={at} />
        </span>
      ) : null}
      {overdue.map(({ id, collectedAt }) => {
        const name = plugin.data?.collectors?.[id];
        return (
          <span key={id} className={styles.overdue}>
            {' '}
            <span className={ui.visuallyHidden}>{t('age.overdue')} </span>
            <Icon name="warn" small />
            {name ? localized(name) : t('age.part')}: {collectedAt ? <Age at={collectedAt} /> : t('age.never')}
          </span>
        );
      })}
    </p>
  );
}

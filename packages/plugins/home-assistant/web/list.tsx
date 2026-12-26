import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { DataAccess, Locale } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import styles from './ha.module.css';
import { translator } from './i18n.ts';
import { detailOf, stateOf } from './state.ts';

export function EntityList({ entities, locale }: { entities: readonly EntityResponse[]; locale: Locale }) {
  return (
    <ul className={styles.list}>
      {entities.map((entity) => {
        const detail = detailOf(entity, locale);
        return (
          <li key={entity.id} className={styles.row}>
            <span className={styles.dot} data-status={entity.status} aria-hidden="true" />
            <span className={styles.name}>
              <span className={styles.title}>{entity.name}</span>
              {detail ? <span className={styles.sub}>{detail}</span> : null}
            </span>
            <span className={styles.state}>{stateOf(entity, locale)}</span>
          </li>
        );
      })}
    </ul>
  );
}

function HomeNote({ home, locale }: { home: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const { version } = home.attrs;
  if (home.statusReason === 'NO_CONNECTION') return <p className={styles.note}>{t('home.lost')}</p>;
  if (home.statusReason === 'RECOVERY_MODE') return <p className={styles.note}>{t('home.recovery')}</p>;
  if (home.statusReason === 'SAFE_MODE') return <p className={styles.note}>{t('home.safe')}</p>;
  return typeof version === 'string' ? <p className={styles.help}>{t('home.version', { version })}</p> : null;
}

/** Loads what the widget and the page share and explains when there is nothing to show. */
export function Home({
  instanceId,
  data,
  locale,
  children,
}: {
  instanceId: string;
  data: DataAccess;
  locale: Locale;
  children: (entities: EntityResponse[]) => ReactNode;
}) {
  const t = translator(locale);
  const services = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Service'),
    queryFn: () => data.entities(instanceId, 'Service'),
  });
  const hosts = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Host'),
    queryFn: () => data.entities(instanceId, 'Host'),
  });
  if (services.isPending || hosts.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (services.isError || hosts.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  const [home] = hosts.data;
  if (!home && services.data.length === 0) return <p className={styles.help}>{t('widget.empty')}</p>;
  return (
    <div className={styles.widget}>
      {home ? <HomeNote home={home} locale={locale} /> : null}
      {children(services.data)}
    </div>
  );
}

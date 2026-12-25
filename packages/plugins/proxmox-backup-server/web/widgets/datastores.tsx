import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import styles from '../pbs.module.css';
import { percent, UsageMeter } from './usage.tsx';

const dates = {
  de: new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium' }),
  en: new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }),
};

function storeState(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  switch (entity.statusReason) {
    case 'DATASTORE_ERROR':
      return t('store.error');
    case 'DATASTORE_FULL':
      return t('store.full');
    case 'DATASTORE_FULL_SOON':
      return t('store.fullSoon');
    default:
      return t('store.ok');
  }
}

function StoreRow({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const a = entity.attrs;
  const fullAt =
    typeof a.fullAt === 'string' ? t('store.fullAt', { date: dates[locale].format(new Date(a.fullAt)) }) : '';
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={entity.status}>
        <span className={styles.dot} aria-hidden="true" />
        {storeState(entity, t)}
      </span>
      <span className={styles.name}>
        <span className={styles.title}>{entity.name}</span>
        {fullAt ? <span className={styles.sub}>{fullAt}</span> : null}
      </span>
      <span className={styles.usage}>
        <UsageMeter
          what="disk"
          pct={percent(a.used, a.total)}
          used={a.used as number}
          total={a.total as number}
          locale={locale}
        />
      </span>
    </li>
  );
}

function HostRow({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const a = entity.attrs;
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={entity.status}>
        <span className={styles.dot} aria-hidden="true" />
        {entity.status === 'warn' ? t('host.high') : t('store.ok')}
      </span>
      <span className={styles.name}>
        <span className={styles.title}>{t('host.title')}</span>
        <span className={styles.sub}>{entity.name}</span>
      </span>
      <span className={styles.usage}>
        <UsageMeter what="cpu" pct={typeof a.cpuPct === 'number' ? a.cpuPct : null} locale={locale} />
        <UsageMeter
          what="mem"
          pct={percent(a.memUsed, a.memTotal)}
          used={a.memUsed as number}
          total={a.memTotal as number}
          locale={locale}
        />
        <UsageMeter
          what="disk"
          pct={percent(a.diskUsed, a.diskTotal)}
          used={a.diskUsed as number}
          total={a.diskTotal as number}
          locale={locale}
        />
      </span>
    </li>
  );
}

/** The backup server and its datastores, with PBS's own forecast of when each will be full. */
export default function DatastoresWidget({ instanceId, data, locale }: WidgetProps) {
  const t = translator(locale);
  const stores = useQuery({
    queryKey: queryKeys.entities(instanceId, 'StoragePool'),
    queryFn: () => data.entities(instanceId, 'StoragePool'),
  });
  const host = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Host'),
    queryFn: () => data.entities(instanceId, 'Host'),
  });
  if (stores.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (stores.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  if (stores.data.length === 0) return <p className={styles.help}>{t('widget.empty')}</p>;
  return (
    <div className={styles.widget}>
      <ul className={styles.list}>
        {host.data?.map((entity) => (
          <HostRow key={entity.id} entity={entity} locale={locale} />
        ))}
        {stores.data.map((entity) => (
          <StoreRow key={entity.id} entity={entity} locale={locale} />
        ))}
      </ul>
    </div>
  );
}

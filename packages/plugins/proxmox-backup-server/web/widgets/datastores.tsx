import { type EntityResponse, queryKeys } from '@rxf/contracts';
import { List, Meter, Meters, Note, Row } from '@rxf/ui';
import type { Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import { percent, usedOf } from '../usage.ts';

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
  return (
    <Row
      status={entity.status}
      state={storeState(entity, t)}
      title={entity.name}
      sub={typeof a.fullAt === 'string' && t('store.fullAt', { date: dates[locale].format(new Date(a.fullAt)) })}
    >
      <Meters>
        <Meter label={t('usage.disk')} pct={percent(a.used, a.total)} detail={usedOf(a.used, a.total, locale)} />
      </Meters>
    </Row>
  );
}

function HostRow({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const a = entity.attrs;
  return (
    <Row
      status={entity.status}
      state={entity.status === 'warn' ? t('host.high') : t('store.ok')}
      title={t('host.title')}
      sub={entity.name}
    >
      <Meters>
        <Meter label={t('usage.cpu')} pct={a.cpuPct} />
        <Meter
          label={t('usage.mem')}
          pct={percent(a.memUsed, a.memTotal)}
          detail={usedOf(a.memUsed, a.memTotal, locale)}
        />
        <Meter
          label={t('usage.disk')}
          pct={percent(a.diskUsed, a.diskTotal)}
          detail={usedOf(a.diskUsed, a.diskTotal, locale)}
        />
      </Meters>
    </Row>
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
  if (stores.isPending) return <Note>{t('widget.loading')}</Note>;
  if (stores.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  if (stores.data.length === 0) return <Note>{t('widget.empty')}</Note>;
  return (
    <List>
      {host.data?.map((entity) => (
        <HostRow key={entity.id} entity={entity} locale={locale} />
      ))}
      {stores.data.map((entity) => (
        <StoreRow key={entity.id} entity={entity} locale={locale} />
      ))}
    </List>
  );
}

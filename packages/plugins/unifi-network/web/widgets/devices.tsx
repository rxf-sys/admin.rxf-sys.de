import { type ActionSummary, type EntityResponse, queryKeys } from '@rxf/contracts';
import type { ActionAccess, Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import styles from '../unifi.module.css';
import { byRole, roleOf, stateText } from './device.ts';
import { DeviceActions } from './restart.tsx';
import { UsageMeter } from './usage.tsx';

function DeviceRow({
  entity,
  locale,
  available,
  actions,
  PageLink,
}: {
  entity: EntityResponse;
  locale: Locale;
  available: readonly ActionSummary[];
  actions: ActionAccess;
  PageLink: WidgetProps['PageLink'];
}) {
  const t = translator(locale);
  const a = entity.attrs;
  const sub = [t(`role.${roleOf(entity)}`), typeof a.model === 'string' ? a.model : null];
  if (roleOf(entity) !== 'switch' && typeof a.clients === 'number' && a.state === 'ONLINE') {
    sub.push(t('device.clients', { count: a.clients }));
  }
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={entity.status}>
        <span className={styles.dot} aria-hidden="true" />
        {stateText(entity, t)}
      </span>
      <span className={styles.name}>
        <PageLink
          page="devices/$externalId"
          params={{ externalId: entity.externalId }}
          className={`${styles.title} ${styles.link}`}
        >
          {entity.name}
        </PageLink>
        <span className={styles.sub}>{sub.filter(Boolean).join(' · ')}</span>
        {a.firmwareUpdatable === true ? <span className={styles.sub}>{t('device.update')}</span> : null}
      </span>
      <span className={styles.usage}>
        <UsageMeter what="cpu" pct={a.cpuPct} locale={locale} />
        <UsageMeter what="mem" pct={a.memPct} locale={locale} />
      </span>
      <DeviceActions entity={entity} available={available} actions={actions} locale={locale} />
    </li>
  );
}

/** Site summary, then gateway, switches and access points with state, load, clients and restart. */
export default function DevicesWidget({ instanceId, data, actions, locale, PageLink }: WidgetProps) {
  const t = translator(locale);
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  const devices = useQuery({
    queryKey: queryKeys.entities(instanceId, 'NetworkDevice'),
    queryFn: () => data.entities(instanceId, 'NetworkDevice'),
  });
  const sites = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Service'),
    queryFn: () => data.entities(instanceId, 'Service'),
  });
  if (devices.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (devices.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  if (devices.data.length === 0) return <p className={styles.help}>{t('widget.empty')}</p>;
  const site = sites.data?.find((s) => s.attrs.kind === 'site');
  const online = devices.data.filter((d) => d.status === 'ok').length;
  const sorted = [...devices.data].sort(byRole);
  const num = (value: unknown) => (typeof value === 'number' ? value : 0);
  return (
    <div className={styles.widget}>
      <p className={styles.summary}>
        {t('site.summary', { online, total: devices.data.length, clients: num(site?.attrs.clients) })}
      </p>
      {site ? (
        <p className={styles.help}>
          {t('site.split', { wired: num(site.attrs.wired), wireless: num(site.attrs.wireless) })}
        </p>
      ) : null}
      <ul className={styles.list}>
        {sorted.map((entity) => (
          <DeviceRow
            key={entity.id}
            entity={entity}
            locale={locale}
            available={available.data ?? []}
            actions={actions}
            PageLink={PageLink}
          />
        ))}
      </ul>
    </div>
  );
}

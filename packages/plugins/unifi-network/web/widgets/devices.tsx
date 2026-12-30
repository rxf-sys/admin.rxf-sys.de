import { type ActionSummary, type EntityResponse, queryKeys } from '@rxf/contracts';
import { List, Meter, Meters, Note, Row, Stack, titleLink } from '@rxf/ui';
import type { ActionAccess, Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import { byRole, roleOf, stateText } from './device.ts';
import { DeviceActions } from './restart.tsx';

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
    <Row
      status={entity.status}
      state={stateText(entity, t)}
      title={
        <PageLink page="devices/$externalId" params={{ externalId: entity.externalId }} className={titleLink}>
          {entity.name}
        </PageLink>
      }
      sub={[sub.filter(Boolean).join(' · '), a.firmwareUpdatable === true && t('device.update')]}
    >
      <Meters>
        <Meter label={t('usage.cpu')} pct={a.cpuPct} />
        <Meter label={t('usage.mem')} pct={a.memPct} />
      </Meters>
      <DeviceActions entity={entity} available={available} actions={actions} locale={locale} />
    </Row>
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
  if (devices.isPending) return <Note>{t('widget.loading')}</Note>;
  if (devices.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  if (devices.data.length === 0) return <Note>{t('widget.empty')}</Note>;
  const site = sites.data?.find((s) => s.attrs.kind === 'site');
  const online = devices.data.filter((d) => d.status === 'ok').length;
  const sorted = [...devices.data].sort(byRole);
  const num = (value: unknown) => (typeof value === 'number' ? value : 0);
  return (
    <Stack>
      <Note>{t('site.summary', { online, total: devices.data.length, clients: num(site?.attrs.clients) })}</Note>
      {site ? (
        <Note>{t('site.split', { wired: num(site.attrs.wired), wireless: num(site.attrs.wireless) })}</Note>
      ) : null}
      <List>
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
      </List>
    </Stack>
  );
}

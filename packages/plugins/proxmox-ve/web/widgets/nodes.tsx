import { type EntityResponse, queryKeys } from '@rxf/contracts';
import { List, Meter, Meters, Note, Row, Stack } from '@rxf/ui';
import type { Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import { percent, usedOf } from '../usage.ts';

function nodeState(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  if (entity.statusReason === 'NODE_OFFLINE') return t('state.offline');
  if (entity.statusReason === 'NODE_CPU_HIGH' || entity.statusReason === 'NODE_MEM_HIGH') return t('state.high');
  return entity.status === 'ok' ? t('state.online') : t('state.unknown');
}

function storageState(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  if (entity.statusReason === 'STORAGE_UNAVAILABLE') return t('state.unavailable');
  if (entity.statusReason === 'STORAGE_FULL') return t('state.full');
  if (entity.statusReason === 'NODE_OFFLINE') return t('state.offline');
  return t('state.ok');
}

function NodeRow({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const a = entity.attrs;
  return (
    <Row status={entity.status} state={nodeState(entity, t)} title={entity.name}>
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

function StorageRow({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const a = entity.attrs;
  return (
    <Row status={entity.status} state={storageState(entity, t)} title={entity.name}>
      <Meters>
        <Meter label={t('usage.disk')} pct={percent(a.used, a.total)} detail={usedOf(a.used, a.total, locale)} />
      </Meters>
    </Row>
  );
}

/** Nodes with CPU, RAM and root disk, then the storage pools with their fill level. */
export default function NodesWidget({ instanceId, data, locale }: WidgetProps) {
  const t = translator(locale);
  const hosts = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Host'),
    queryFn: () => data.entities(instanceId, 'Host'),
  });
  const pools = useQuery({
    queryKey: queryKeys.entities(instanceId, 'StoragePool'),
    queryFn: () => data.entities(instanceId, 'StoragePool'),
  });
  if (hosts.isPending) return <Note>{t('widget.loading')}</Note>;
  if (hosts.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  if (hosts.data.length === 0) return <Note>{t('widget.empty')}</Note>;
  const online = hosts.data.filter((h) => h.statusReason !== 'NODE_OFFLINE' && h.status !== 'unknown').length;
  return (
    <Stack>
      <Note>{t('nodes.summary', { online, total: hosts.data.length })}</Note>
      <List>
        {hosts.data.map((entity) => (
          <NodeRow key={entity.id} entity={entity} locale={locale} />
        ))}
        {pools.data?.map((entity) => (
          <StorageRow key={entity.id} entity={entity} locale={locale} />
        ))}
      </List>
    </Stack>
  );
}

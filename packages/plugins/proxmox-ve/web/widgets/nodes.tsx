import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import styles from '../pve.module.css';
import { percent, UsageMeter } from './usage.tsx';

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

function Row({ entity, state, children }: { entity: EntityResponse; state: string; children: React.ReactNode }) {
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={entity.status}>
        <span className={styles.dot} aria-hidden="true" />
        {state}
      </span>
      <span className={styles.name}>
        <span className={styles.title}>{entity.name}</span>
      </span>
      <span className={styles.usage}>{children}</span>
    </li>
  );
}

function NodeRow({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const a = entity.attrs;
  return (
    <Row entity={entity} state={nodeState(entity, t)}>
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
    </Row>
  );
}

function StorageRow({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const a = entity.attrs;
  return (
    <Row entity={entity} state={storageState(entity, t)}>
      <UsageMeter
        what="disk"
        pct={percent(a.used, a.total)}
        used={a.used as number}
        total={a.total as number}
        locale={locale}
      />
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
  if (hosts.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (hosts.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  if (hosts.data.length === 0) return <p className={styles.help}>{t('widget.empty')}</p>;
  const online = hosts.data.filter((h) => h.statusReason !== 'NODE_OFFLINE' && h.status !== 'unknown').length;
  return (
    <div className={styles.widget}>
      <p className={styles.summary}>{t('nodes.summary', { online, total: hosts.data.length })}</p>
      <ul className={styles.list}>
        {hosts.data.map((entity) => (
          <NodeRow key={entity.id} entity={entity} locale={locale} />
        ))}
        {pools.data?.map((entity) => (
          <StorageRow key={entity.id} entity={entity} locale={locale} />
        ))}
      </ul>
    </div>
  );
}

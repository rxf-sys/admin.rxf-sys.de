import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import styles from '../pve.module.css';
import { percent, UsageMeter } from './usage.tsx';

const STATES = ['running', 'stopped', 'paused'] as const;

function stateText(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  const state = entity.attrs.state;
  if (entity.statusReason === 'NODE_OFFLINE') return t('state.unknown');
  return STATES.includes(state as (typeof STATES)[number])
    ? t(`state.${state as (typeof STATES)[number]}`)
    : t('state.unknown');
}

function GuestRow({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const a = entity.attrs;
  const kind = a.type === 'lxc' ? 'type.lxc' : 'type.qemu';
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={entity.status} data-state={String(a.state)}>
        <span className={styles.dot} aria-hidden="true" />
        {stateText(entity, t)}
      </span>
      <span className={styles.name}>
        <span className={styles.title}>{entity.name}</span>
        <span className={styles.sub}>{t(kind, { vmid: String(a.vmid ?? '') })}</span>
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
      </span>
    </li>
  );
}

/** VMs and containers: running first, then by name; status in words, CPU and RAM while running. */
export default function GuestsWidget({ instanceId, data, locale }: WidgetProps) {
  const t = translator(locale);
  const guests = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Guest'),
    queryFn: () => data.entities(instanceId, 'Guest'),
  });
  if (guests.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (guests.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  if (guests.data.length === 0) return <p className={styles.help}>{t('widget.empty')}</p>;
  const running = guests.data.filter((g) => g.attrs.state === 'running' && g.statusReason !== 'NODE_OFFLINE');
  const sorted = [...guests.data].sort(
    (a, b) => Number(b.attrs.state === 'running') - Number(a.attrs.state === 'running') || a.name.localeCompare(b.name),
  );
  return (
    <div className={styles.widget}>
      <p className={styles.summary}>{t('guests.summary', { running: running.length, total: guests.data.length })}</p>
      <ul className={styles.list}>
        {sorted.map((entity) => (
          <GuestRow key={entity.id} entity={entity} locale={locale} />
        ))}
      </ul>
    </div>
  );
}

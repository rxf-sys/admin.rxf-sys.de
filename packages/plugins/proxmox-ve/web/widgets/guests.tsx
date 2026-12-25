import { type ActionSummary, type EntityLink, type EntityResponse, queryKeys } from '@rxf/contracts';
import type { ActionAccess, Locale, WidgetProps } from '@rxf/web-sdk';
import { useMutation, useQuery } from '@tanstack/react-query';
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

/** Which power actions fit the guest's state; the server checks role and enablement again. */
const FOR_STATE: Record<string, readonly string[]> = {
  running: ['guest.shutdown', 'guest.reboot', 'guest.stop'],
  stopped: ['guest.start'],
  paused: ['guest.stop'],
};

function GuestActions({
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
  if (entity.statusReason === 'NODE_OFFLINE') return null;
  const fitting = (FOR_STATE[String(entity.attrs.state)] ?? [])
    .map((id) => available.find((a) => a.id === id))
    .filter((a): a is ActionSummary => a !== undefined);
  if (fitting.length === 0) return null;
  const outcome = run.isError
    ? t('action.failed')
    : run.data
      ? run.data.status === 'succeeded'
        ? t('action.done')
        : t('action.failedCode', { code: run.data.errorCode ?? '' })
      : '';
  return (
    <span className={styles.actions}>
      {fitting.map((action) => (
        <button
          key={action.id}
          type="button"
          className={styles.actionButton}
          disabled={run.isPending}
          aria-label={t('action.for', { action: action.label[locale], name: entity.name })}
          onClick={() => run.mutate(action)}
        >
          {action.label[locale]}
        </button>
      ))}
      <span className={styles.actionResult} role="status">
        {run.isPending ? t('action.running') : outcome}
      </span>
    </span>
  );
}

/** Which of several backups counts: an overdue one first, one nobody knows about only if there is no other. */
const BACKUP_ORDER = ['crit', 'warn', 'ok', 'unknown', 'paused'] as const;

/** What other integrations know about the guest: the state of its backups and where else it shows up. */
function linkText(links: readonly EntityLink[], t: ReturnType<typeof translator>): string[] {
  const backups = links.filter((link) => link.relation === 'backed-up-by').map((link) => link.target.status);
  const backup = BACKUP_ORDER.find((status) => backups.includes(status));
  const elsewhere = links.filter((link) => link.relation === 'same-as').map((link) => link.target.instanceName);
  return [
    ...(backup
      ? [t(backup === 'ok' ? 'backup.ok' : backup === 'crit' || backup === 'warn' ? 'backup.late' : 'backup.unknown')]
      : []),
    ...(elsewhere.length > 0 ? [t('guests.alsoIn', { names: [...new Set(elsewhere)].join(', ') })] : []),
  ];
}

function GuestRow({
  entity,
  links,
  locale,
  available,
  actions,
}: {
  entity: EntityResponse;
  links: readonly EntityLink[];
  locale: Locale;
  available: readonly ActionSummary[];
  actions: ActionAccess;
}) {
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
        <span className={styles.sub}>
          {[t(kind, { vmid: String(a.vmid ?? '') }), ...linkText(links, t)].join(' · ')}
        </span>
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
      <GuestActions entity={entity} available={available} actions={actions} locale={locale} />
    </li>
  );
}

/** VMs and containers: running first, then by name; status in words, CPU and RAM while running. */
export default function GuestsWidget({ instanceId, data, actions, locale }: WidgetProps) {
  const t = translator(locale);
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  const guests = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Guest'),
    queryFn: () => data.entities(instanceId, 'Guest'),
  });
  // An extra: without it the guests still show.
  const links = useQuery({ queryKey: queryKeys.entityLinks(instanceId), queryFn: () => data.links(instanceId) });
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
          <GuestRow
            key={entity.id}
            entity={entity}
            links={links.data?.filter((link) => link.entityId === entity.id) ?? []}
            locale={locale}
            available={available.data ?? []}
            actions={actions}
          />
        ))}
      </ul>
    </div>
  );
}

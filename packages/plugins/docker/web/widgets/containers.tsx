import { type ActionSummary, type EntityResponse, queryKeys } from '@rxf/contracts';
import type { ActionAccess, Locale, WidgetProps } from '@rxf/web-sdk';
import { useMutation, useQuery } from '@tanstack/react-query';
import styles from '../docker.module.css';
import { formatBytes, translator } from '../i18n.ts';
import { UsageMeter } from './usage.tsx';

type T = ReturnType<typeof translator>;

function stateText(entity: EntityResponse, t: T): string {
  const a = entity.attrs;
  switch (a.state) {
    case 'running':
      if (a.health === 'unhealthy') return t('state.unhealthy');
      if (a.health === 'starting') return t('state.starting');
      return a.health === 'healthy' ? t('state.healthy') : t('state.running');
    case 'restarting':
      return t('state.restarting');
    case 'paused':
      return t('state.paused');
    case 'exited':
      return a.exitCode === 0 ? t('state.exitedOk') : t('state.exited', { code: String(a.exitCode ?? '?') });
    case 'dead':
      return t('state.dead');
    default:
      return t('state.unknown');
  }
}

const RANK: Record<string, number> = { crit: 0, warn: 1, unknown: 2, ok: 3 };

/** The restart that fits the container: protected ones have their own high-risk action. */
function RestartButton({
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
  const action = available.find(
    (a) => a.id === (entity.attrs.protected === true ? 'container.restart-protected' : 'container.restart'),
  );
  if (!action) return null;
  const outcome = run.isError
    ? t('action.failed')
    : run.data
      ? run.data.status === 'succeeded'
        ? t('action.done')
        : t('action.failedCode', { code: run.data.errorCode ?? '' })
      : '';
  return (
    <span className={styles.actions}>
      <button
        type="button"
        className={styles.actionButton}
        disabled={run.isPending}
        aria-label={t('action.for', { action: action.label[locale], name: entity.name })}
        onClick={() => run.mutate(action)}
      >
        {action.label[locale]}
      </button>
      <span className={styles.actionResult} role="status">
        {run.isPending ? t('action.running') : outcome}
      </span>
    </span>
  );
}

function ContainerRow(props: {
  entity: EntityResponse;
  locale: Locale;
  available: readonly ActionSummary[];
  actions: ActionAccess;
}) {
  const { entity, locale } = props;
  const t = translator(locale);
  const a = entity.attrs;
  const sub = [typeof a.image === 'string' ? a.image : null, a.protected === true ? t('protected') : null];
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={entity.status}>
        <span className={styles.dot} aria-hidden="true" />
        {stateText(entity, t)}
      </span>
      <span className={styles.name}>
        <span className={styles.title}>{entity.name}</span>
        <span className={styles.sub}>{sub.filter(Boolean).join(' · ')}</span>
      </span>
      <span className={styles.usage}>
        <UsageMeter what="cpu" pct={a.cpuPct} locale={locale} />
        {typeof a.memBytes === 'number' ? (
          <span className={styles.value}>{t('usage.mem', { value: formatBytes(a.memBytes, locale) })}</span>
        ) : null}
      </span>
      <RestartButton {...props} />
    </li>
  );
}

/** Containers of one Docker host: problems first, then by name; state in words, CPU and RAM. */
export default function ContainersWidget({ instanceId, data, actions, locale }: WidgetProps) {
  const t = translator(locale);
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  const guests = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Guest'),
    queryFn: () => data.entities(instanceId, 'Guest'),
  });
  const hosts = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Host'),
    queryFn: () => data.entities(instanceId, 'Host'),
  });
  if (guests.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (guests.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  const containers = guests.data.filter((g) => g.attrs.type === 'container');
  if (containers.length === 0) return <p className={styles.help}>{t('widget.empty')}</p>;
  const engine = hosts.data?.find((h) => h.attrs.type === 'docker');
  const running = containers.filter((c) => c.attrs.state === 'running').length;
  const problems = containers.filter((c) => c.status === 'crit' || c.status === 'warn').length;
  const sorted = [...containers].sort(
    (a, b) => (RANK[a.status] ?? 2) - (RANK[b.status] ?? 2) || a.name.localeCompare(b.name),
  );
  const summary = [
    t('summary', { running, total: containers.length }),
    problems > 0 ? t('summary.problems', { count: problems }) : null,
    typeof engine?.attrs.engineVersion === 'string' ? t('engine', { version: engine.attrs.engineVersion }) : null,
  ];
  return (
    <div className={styles.widget}>
      <p className={styles.summary}>{summary.filter(Boolean).join(' · ')}</p>
      <ul className={styles.list}>
        {sorted.map((entity) => (
          <ContainerRow
            key={entity.id}
            entity={entity}
            locale={locale}
            available={available.data ?? []}
            actions={actions}
          />
        ))}
      </ul>
    </div>
  );
}

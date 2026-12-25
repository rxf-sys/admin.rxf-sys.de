import { type ActionSummary, type EntityResponse, queryKeys } from '@rxf/contracts';
import type { ActionAccess, Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import styles from '../docker.module.css';
import { formatBytes, translator } from '../i18n.ts';
import { RestartButton } from './restart.tsx';
import { stateText } from './state.ts';
import { UsageMeter } from './usage.tsx';

const RANK: Record<string, number> = { crit: 0, warn: 1, unknown: 2, ok: 3 };

function ContainerRow(props: {
  entity: EntityResponse;
  locale: Locale;
  available: readonly ActionSummary[];
  actions: ActionAccess;
  PageLink: WidgetProps['PageLink'];
}) {
  const { entity, locale, PageLink } = props;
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
        <PageLink
          page="containers/$externalId"
          params={{ externalId: entity.externalId }}
          className={`${styles.title} ${styles.link}`}
        >
          {entity.name}
        </PageLink>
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
export default function ContainersWidget({ instanceId, data, actions, locale, PageLink }: WidgetProps) {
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
            PageLink={PageLink}
          />
        ))}
      </ul>
    </div>
  );
}

import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { DataAccess, Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import styles from '../docker.module.css';
import { failureText, formatBytes, formatTime, translator } from '../i18n.ts';
import { RestartButton } from '../widgets/restart.tsx';
import { stateText } from '../widgets/state.ts';
import { UsageMeter } from '../widgets/usage.tsx';

interface HealthResult {
  defined: boolean;
  failingStreak: number;
  /** Newest first. */
  checks: { startedAt: number | null; durationMs: number | null; exitCode: number | null; output: string }[];
}

interface LogResult {
  /** Oldest first. */
  lines: { time: number | null; stream: 'stdout' | 'stderr' | null; text: string }[];
  tail: number;
}

interface DetailProps {
  entity: EntityResponse;
  data: DataAccess;
  locale: Locale;
}

/** Each run asks the Docker host and is audited, so nothing repeats on its own; the answer goes with the page. */
const ONCE = {
  staleTime: Number.POSITIVE_INFINITY,
  gcTime: 0,
  retry: false,
  // Without data a query counts as stale whatever `staleTime` says.
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

function HealthHistory({ health, locale }: { health: HealthResult; locale: Locale }) {
  const t = translator(locale);
  if (!health.defined) return <p className={styles.help}>{t('health.none')}</p>;
  if (health.checks.length === 0) return <p className={styles.help}>{t('health.empty')}</p>;
  return (
    <>
      {health.failingStreak > 0 ? (
        <p className={styles.help}>{t('health.streak', { count: health.failingStreak })}</p>
      ) : null}
      <ul className={styles.list}>
        {health.checks.map((check) => (
          <li key={check.startedAt} className={styles.check}>
            <span className={styles.status} data-status={check.exitCode === 0 ? 'ok' : 'crit'}>
              <span className={styles.dot} aria-hidden="true" />
              {check.exitCode === 0 ? t('health.passed') : t('health.failed', { code: String(check.exitCode ?? '?') })}
            </span>
            <span className={styles.name}>
              <span className={styles.sub}>
                {formatTime(check.startedAt, locale, 'seconds')}
                {check.durationMs !== null ? ` · ${check.durationMs} ms` : null}
              </span>
              {check.output ? <span className={styles.output}>{check.output}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      <p className={styles.help}>{t('health.kept')}</p>
    </>
  );
}

/** The end of the log; loaded on request only, because it can hold personal data. */
function LogSection({ entity, data, locale }: DetailProps) {
  const t = translator(locale);
  const log = useQuery({
    queryKey: queryKeys.pluginQuery(entity.instanceId, 'container.logs', entity.id),
    queryFn: async () => (await data.query(entity.instanceId, 'container.logs', entity.id)) as unknown as LogResult,
    enabled: false,
    ...ONCE,
  });
  const lines = log.data?.lines ?? [];
  return (
    <section className={styles.section}>
      <div className={styles.head}>
        <h2 className={styles.heading}>{t('log.title')}</h2>
        <button
          type="button"
          className={styles.actionButton}
          disabled={log.isFetching}
          onClick={() => void log.refetch()}
        >
          {log.isFetched ? t('log.reload') : t('log.load')}
        </button>
      </div>
      <p className={styles.help}>{t('log.help')}</p>
      <p className={log.isError ? styles.error : styles.actionResult} role="status">
        {log.isFetching ? t('widget.loading') : log.isError ? failureText(log.error, locale) : ''}
      </p>
      {log.data && lines.length === 0 ? <p className={styles.help}>{t('log.empty')}</p> : null}
      {lines.length > 0 ? (
        <>
          <ol
            key={log.dataUpdatedAt}
            className={styles.log}
            aria-label={t('log.title')}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable area has to be reachable by keyboard
            tabIndex={0}
            // The newest lines are at the end, as in a terminal.
            ref={(element) => {
              if (element) element.scrollTop = element.scrollHeight;
            }}
          >
            {lines.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat and the list is replaced as a whole
              <li key={index} className={styles.line}>
                <span className={styles.lineMeta}>
                  {formatTime(line.time, locale, 'seconds')}
                  {line.stream === 'stderr' ? ' · stderr' : null}
                </span>
                <span className={styles.output}>{line.text}</span>
              </li>
            ))}
          </ol>
          {lines.length === log.data?.tail ? (
            <p className={styles.help}>{t('log.more', { count: lines.length })}</p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** What the Docker host tells on request. The server refuses viewers, and the page then says so once. */
function Details(props: DetailProps) {
  const { entity, data, locale } = props;
  const t = translator(locale);
  const health = useQuery({
    queryKey: queryKeys.pluginQuery(entity.instanceId, 'container.health', entity.id),
    queryFn: async () =>
      (await data.query(entity.instanceId, 'container.health', entity.id)) as unknown as HealthResult,
    ...ONCE,
  });
  if (health.isError && (health.error as { code?: unknown }).code === 'FORBIDDEN') {
    return <p className={styles.help}>{t('page.operatorsOnly')}</p>;
  }
  return (
    <>
      <section className={styles.section}>
        <h2 className={styles.heading}>{t('health.title')}</h2>
        {health.isPending ? <p className={styles.help}>{t('widget.loading')}</p> : null}
        {health.isError ? <p className={styles.error}>{failureText(health.error, locale)}</p> : null}
        {health.data ? <HealthHistory health={health.data} locale={locale} /> : null}
      </section>
      <LogSection {...props} />
    </>
  );
}

/** One container: state and usage from the last run, health checks and log from the Docker host on request. */
export default function ContainerPage({ instanceId, params, data, actions, locale }: PageProps) {
  const t = translator(locale);
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  const guests = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Guest'),
    queryFn: () => data.entities(instanceId, 'Guest'),
  });
  if (guests.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (guests.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  const entity = guests.data.find(({ externalId }) => externalId === params.externalId);
  if (!entity) {
    return (
      <>
        <h1>{t('page.missingTitle')}</h1>
        <p className={styles.help}>{t('page.missing')}</p>
      </>
    );
  }
  const { image, compose, createdAt, cpuPct, memBytes } = entity.attrs;
  const facts = [
    typeof image === 'string' ? image : null,
    typeof compose === 'string' ? compose : null,
    entity.attrs.protected === true ? t('protected') : null,
    typeof createdAt === 'number' ? t('page.created', { time: formatTime(createdAt, locale, 'minutes') }) : null,
  ];
  return (
    <>
      <h1 className={styles.pageTitle}>{entity.name}</h1>
      <section className={styles.section}>
        <span className={styles.status} data-status={entity.status}>
          <span className={styles.dot} aria-hidden="true" />
          {stateText(entity, t)}
        </span>
        <span className={styles.sub}>{facts.filter(Boolean).join(' · ')}</span>
        <UsageMeter what="cpu" pct={cpuPct} locale={locale} />
        {typeof memBytes === 'number' ? (
          <span className={styles.sub}>{t('usage.mem', { value: formatBytes(memBytes, locale) })}</span>
        ) : null}
        <RestartButton entity={entity} available={available.data ?? []} actions={actions} locale={locale} />
      </section>
      <Details key={entity.id} entity={entity} data={data} locale={locale} />
    </>
  );
}

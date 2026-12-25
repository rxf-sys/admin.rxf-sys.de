import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { formatBytes, formatTime, taskType, translator } from '../i18n.ts';
import styles from '../pbs.module.css';

const KINDS = ['verify', 'prune', 'gc'] as const;
const STATES = ['ok', 'failed', 'warning', 'unknown', 'running', 'never', 'disabled'] as const;

interface FailedTask {
  type: string;
  id: string | null;
  endedAt: number;
  result: 'failed' | 'warning' | 'unknown';
  message: string | null;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

function Status({ status, children }: { status: string; children: string }) {
  return (
    <span className={styles.status} data-status={status}>
      <span className={styles.dot} aria-hidden="true" />
      {children}
    </span>
  );
}

function JobEntry({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const a = entity.attrs;
  const state = STATES.find((known) => known === a.state) ?? 'unknown';
  const details = [
    a.lastRun ? t('job.last', { time: formatTime(a.lastRun, locale) }) : '',
    a.nextRun ? t('job.next', { time: formatTime(a.nextRun, locale) }) : '',
    !a.schedule && state !== 'disabled' ? t('job.noSchedule') : '',
  ];
  const sizes = [
    typeof a.removedBytes === 'number' && typeof a.pendingBytes === 'number'
      ? t('job.gcSizes', {
          removed: formatBytes(a.removedBytes, locale),
          pending: formatBytes(a.pendingBytes, locale),
        })
      : '',
    typeof a.dedupFactor === 'number' ? t('job.dedup', { factor: a.dedupFactor }) : '',
  ];
  return (
    <li className={styles.entry}>
      <Status status={state === 'never' || state === 'disabled' ? 'unknown' : entity.status}>
        {t(`job.${state}`)}
      </Status>
      <span className={styles.name}>
        <span className={styles.entryTitle}>{[text(a.store), text(a.comment)].filter(Boolean).join(' · ')}</span>
        {a.message ? <span className={styles.sub}>{text(a.message)}</span> : null}
        <span className={styles.sub}>{details.filter(Boolean).join(' · ')}</span>
        {a.job === 'gc' && a.lastRun ? <span className={styles.sub}>{sizes.filter(Boolean).join(' · ')}</span> : null}
      </span>
    </li>
  );
}

function Jobs({ entities, locale }: { entities: EntityResponse[]; locale: Locale }) {
  const t = translator(locale);
  return KINDS.map((kind) => {
    const jobs = entities.filter((entity) => entity.attrs.job === kind);
    return (
      <section key={kind} className={styles.section}>
        <h2 className={styles.heading}>{t(`job.${kind}`)}</h2>
        {jobs.length === 0 ? (
          <p className={styles.help}>{t(`job.${kind}None`)}</p>
        ) : (
          <ul className={styles.list}>
            {jobs.map((entity) => (
              <JobEntry key={entity.id} entity={entity} locale={locale} />
            ))}
          </ul>
        )}
      </section>
    );
  });
}

function Tasks({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const { days, complete, more } = entity.attrs;
  const failed = entity.attrs.failed as FailedTask[];
  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>{t('tasks.title', { days: Number(days) })}</h2>
      {complete ? null : <p className={styles.help}>{t('tasks.limited')}</p>}
      {failed.length === 0 && complete ? <p className={styles.help}>{t('tasks.none')}</p> : null}
      {failed.length > 0 ? (
        <ul className={styles.list}>
          {failed.map((task) => (
            <li key={`${task.endedAt} ${task.type} ${task.id}`} className={styles.entry}>
              <Status status={task.result === 'failed' ? 'crit' : 'warn'}>{t(`tasks.${task.result}`)}</Status>
              <span className={styles.name}>
                <span className={styles.entryTitle}>
                  {[taskType(task.type, locale), task.id].filter(Boolean).join(' · ')}
                </span>
                {task.message ? <span className={styles.sub}>{task.message}</span> : null}
                <span className={styles.sub}>{formatTime(task.endedAt, locale)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {more ? <p className={styles.help}>{t('tasks.more')}</p> : null}
      <p className={styles.help}>{t('page.asOf', { time: formatTime(entity.lastSeen, locale) })}</p>
    </section>
  );
}

/** Whether the backups are checked, thinned out and cleaned up, and which tasks failed lately. */
export default function JobsPage({ instanceId, data, locale }: PageProps) {
  const t = translator(locale);
  const jobs = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Backup'),
    queryFn: () => data.entities(instanceId, 'Backup'),
    select: (entities) => entities.filter((entity) => entity.attrs.job !== undefined),
  });
  const service = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Service'),
    queryFn: () => data.entities(instanceId, 'Service'),
  });
  if (jobs.isPending || service.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (jobs.isError || service.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  const tasks = service.data.find((entity) => entity.externalId === 'tasks');
  if (jobs.data.length === 0 && !tasks) return <p className={styles.help}>{t('widget.empty')}</p>;
  return (
    <div className={styles.page}>
      {jobs.data.length > 0 ? <Jobs entities={jobs.data} locale={locale} /> : null}
      {tasks ? <Tasks entity={tasks} locale={locale} /> : null}
    </div>
  );
}

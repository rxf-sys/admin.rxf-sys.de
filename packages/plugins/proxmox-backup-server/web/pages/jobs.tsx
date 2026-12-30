import { type EntityResponse, queryKeys } from '@rxf/contracts';
import { Entry, List, Note, Section } from '@rxf/ui';
import type { Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { formatBytes, formatTime, taskType, translator } from '../i18n.ts';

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
    <Entry
      status={state === 'never' || state === 'disabled' ? 'unknown' : entity.status}
      state={t(`job.${state}`)}
      title={[text(a.store), text(a.comment)].filter(Boolean).join(' · ')}
      sub={[
        text(a.message),
        details.filter(Boolean).join(' · '),
        a.job === 'gc' && a.lastRun ? sizes.filter(Boolean).join(' · ') : '',
      ]}
    />
  );
}

function Jobs({ entities, locale }: { entities: EntityResponse[]; locale: Locale }) {
  const t = translator(locale);
  return KINDS.map((kind) => {
    const jobs = entities.filter((entity) => entity.attrs.job === kind);
    return (
      <Section key={kind} title={t(`job.${kind}`)}>
        {jobs.length === 0 ? (
          <Note>{t(`job.${kind}None`)}</Note>
        ) : (
          <List>
            {jobs.map((entity) => (
              <JobEntry key={entity.id} entity={entity} locale={locale} />
            ))}
          </List>
        )}
      </Section>
    );
  });
}

function Tasks({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const { days, complete, more } = entity.attrs;
  const failed = entity.attrs.failed as FailedTask[];
  return (
    <Section title={t('tasks.title', { days: Number(days) })}>
      {complete ? null : <Note>{t('tasks.limited')}</Note>}
      {failed.length === 0 && complete ? <Note>{t('tasks.none')}</Note> : null}
      {failed.length > 0 ? (
        <List>
          {failed.map((task) => (
            <Entry
              key={`${task.endedAt} ${task.type} ${task.id}`}
              status={task.result === 'failed' ? 'crit' : 'warn'}
              state={t(`tasks.${task.result}`)}
              title={[taskType(task.type, locale), task.id].filter(Boolean).join(' · ')}
              sub={[task.message, formatTime(task.endedAt, locale)]}
            />
          ))}
        </List>
      ) : null}
      {more ? <Note>{t('tasks.more')}</Note> : null}
      <Note>{t('page.asOf', { time: formatTime(entity.lastSeen, locale) })}</Note>
    </Section>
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
  if (jobs.isPending || service.isPending) return <Note>{t('widget.loading')}</Note>;
  if (jobs.isError || service.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  const tasks = service.data.find((entity) => entity.externalId === 'tasks');
  if (jobs.data.length === 0 && !tasks) return <Note>{t('widget.empty')}</Note>;
  return (
    <>
      {jobs.data.length > 0 ? <Jobs entities={jobs.data} locale={locale} /> : null}
      {tasks ? <Tasks entity={tasks} locale={locale} /> : null}
    </>
  );
}

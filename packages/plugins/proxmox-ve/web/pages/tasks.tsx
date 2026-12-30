import { type EntityResponse, queryKeys } from '@rxf/contracts';
import { Entry, List, Note, Section } from '@rxf/ui';
import type { PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { formatTime, taskType, translator } from '../i18n.ts';

interface FailedTask {
  node: string;
  type: string;
  /** The guest's number for most tasks; empty for backups of several guests. */
  id: string | null;
  endedAt: number | null;
  result: 'failed' | 'warning' | 'unknown';
  message: string | null;
}

/** Tasks of the node that did not end well, with the name of the guest they were about. */
export default function TasksPage({ instanceId, data, locale }: PageProps) {
  const t = translator(locale);
  const service = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Service'),
    queryFn: () => data.entities(instanceId, 'Service'),
  });
  const guests = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Guest'),
    queryFn: () => data.entities(instanceId, 'Guest'),
  });
  if (service.isPending) return <Note>{t('widget.loading')}</Note>;
  if (service.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  const entity: EntityResponse | undefined = service.data.find(({ externalId }) => externalId === 'tasks');
  if (!entity) return <Note>{t('widget.empty')}</Note>;

  const { days, more } = entity.attrs;
  const failed = entity.attrs.failed as FailedTask[];
  const skipped = entity.attrs.skipped as string[];
  const about = ({ id }: FailedTask) => {
    const guest = guests.data?.find(({ attrs }) => id !== null && String(attrs.vmid) === id);
    return guest ? `${guest.name} (${id})` : id;
  };
  return (
    <Section title={t('tasks.title', { days: Number(days) })}>
      {skipped.length > 0 ? <Note>{t('tasks.skipped', { nodes: skipped.join(', ') })}</Note> : null}
      {failed.length === 0 && skipped.length === 0 ? <Note>{t('tasks.none')}</Note> : null}
      {failed.length > 0 ? (
        <List>
          {failed.map((task) => (
            <Entry
              key={`${task.node} ${task.endedAt} ${task.type} ${task.id}`}
              status={task.result === 'failed' ? 'crit' : 'warn'}
              state={t(`tasks.${task.result}`)}
              title={[taskType(task.type, locale), about(task)].filter(Boolean).join(' · ')}
              sub={[task.message, `${formatTime(task.endedAt, locale)} · ${task.node}`]}
            />
          ))}
        </List>
      ) : null}
      {more ? <Note>{t('tasks.more')}</Note> : null}
      <Note>{t('page.asOf', { time: formatTime(entity.lastSeen, locale) })}</Note>
    </Section>
  );
}

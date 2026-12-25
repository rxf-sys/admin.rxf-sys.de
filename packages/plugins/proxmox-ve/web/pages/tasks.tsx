import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { formatTime, taskType, translator } from '../i18n.ts';
import styles from '../pve.module.css';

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
  if (service.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (service.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  const entity: EntityResponse | undefined = service.data.find(({ externalId }) => externalId === 'tasks');
  if (!entity) return <p className={styles.help}>{t('widget.empty')}</p>;

  const { days, more } = entity.attrs;
  const failed = entity.attrs.failed as FailedTask[];
  const skipped = entity.attrs.skipped as string[];
  const about = ({ id }: FailedTask) => {
    const guest = guests.data?.find(({ attrs }) => id !== null && String(attrs.vmid) === id);
    return guest ? `${guest.name} (${id})` : id;
  };
  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>{t('tasks.title', { days: Number(days) })}</h2>
      {skipped.length > 0 ? <p className={styles.help}>{t('tasks.skipped', { nodes: skipped.join(', ') })}</p> : null}
      {failed.length === 0 && skipped.length === 0 ? <p className={styles.help}>{t('tasks.none')}</p> : null}
      {failed.length > 0 ? (
        <ul className={styles.list}>
          {failed.map((task) => (
            <li key={`${task.node} ${task.endedAt} ${task.type} ${task.id}`} className={styles.entry}>
              <span className={styles.status} data-status={task.result === 'failed' ? 'crit' : 'warn'}>
                <span className={styles.dot} aria-hidden="true" />
                {t(`tasks.${task.result}`)}
              </span>
              <span className={styles.name}>
                <span className={styles.entryTitle}>
                  {[taskType(task.type, locale), about(task)].filter(Boolean).join(' · ')}
                </span>
                {task.message ? <span className={styles.sub}>{task.message}</span> : null}
                <span className={styles.sub}>
                  {formatTime(task.endedAt, locale)} · {task.node}
                </span>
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

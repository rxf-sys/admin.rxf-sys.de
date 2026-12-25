import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import styles from '../pbs.module.css';

function ageText(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  const hours = entity.attrs.ageHours;
  if (typeof hours !== 'number') return t('backups.never');
  return hours < 48
    ? t('backups.age', { hours: Math.round(hours) })
    : t('backups.ageDays', { days: Math.floor(hours / 24) });
}

function stateText(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  if (entity.statusReason === 'BACKUP_NEVER') return t('state.never');
  if (entity.statusReason === 'BACKUP_OVERDUE') return t('state.overdue');
  return t('state.ok');
}

function BackupRow({ entity, locale }: { entity: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const comment = typeof entity.attrs.comment === 'string' ? entity.attrs.comment : '';
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={entity.status}>
        <span className={styles.dot} aria-hidden="true" />
        {stateText(entity, t)}
      </span>
      <span className={styles.name}>
        <span className={styles.title}>{comment || entity.name}</span>
        <span className={styles.sub}>
          {comment ? `${entity.name} · ` : ''}
          {String(entity.attrs.store ?? '')}
        </span>
      </span>
      <span className={styles.value}>{ageText(entity, t)}</span>
    </li>
  );
}

const RANK: Record<string, number> = { crit: 0, warn: 1, unknown: 2, ok: 3, paused: 4 };

/** "What is overdue?": groups ordered by urgency, then by age; the age in words, never colour alone. */
export default function BackupsWidget({ instanceId, data, locale }: WidgetProps) {
  const t = translator(locale);
  const backups = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Backup'),
    queryFn: () => data.entities(instanceId, 'Backup'),
    // Verify, prune and garbage collection share the kind and have their own page.
    select: (entities) => entities.filter((entity) => entity.attrs.job === undefined),
  });
  if (backups.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (backups.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  if (backups.data.length === 0) return <p className={styles.help}>{t('widget.empty')}</p>;
  const overdue = backups.data.filter((b) => b.status === 'warn' || b.status === 'crit').length;
  const hours = (e: EntityResponse) =>
    typeof e.attrs.ageHours === 'number' ? e.attrs.ageHours : Number.POSITIVE_INFINITY;
  const sorted = [...backups.data].sort(
    (a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || hours(b) - hours(a) || a.name.localeCompare(b.name),
  );
  return (
    <div className={styles.widget}>
      <p className={styles.summary}>
        {overdue > 0
          ? t('backups.summary', { overdue, total: backups.data.length })
          : t('backups.allFine', { total: backups.data.length })}
      </p>
      <ul className={styles.list}>
        {sorted.map((entity) => (
          <BackupRow key={entity.id} entity={entity} locale={locale} />
        ))}
      </ul>
    </div>
  );
}

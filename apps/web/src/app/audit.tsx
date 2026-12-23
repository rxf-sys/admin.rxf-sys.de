import {
  type AuditEntryResponse,
  type AuditFilter,
  accountListResponse,
  auditAreas,
  auditListResponse,
  auditResults,
  queryKeys,
} from '@rxf/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { getJson } from '../api.ts';
import { formatDateTime, hasMessage, t } from '../i18n.ts';
import { errorText } from '../ui/errors.ts';
import { FormError } from '../ui/Field.tsx';
import ui from '../ui/ui.module.css';
import styles from './app.module.css';

const DAY = 24 * 60 * 60_000;
const periods = ['1', '7', '30'] as const;

function Select(props: {
  label: string;
  value: string;
  options: readonly (readonly [value: string, label: string])[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className={ui.field}>
      <label className={ui.label} htmlFor={id}>
        {props.label}
      </label>
      <select id={id} className={ui.input} value={props.value} onChange={(event) => props.onChange(event.target.value)}>
        <option value="">{t('audit.all')}</option>
        {props.options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

function eventLabel(event: string): string {
  const key = `audit.event.${event}`;
  return hasMessage(key) ? t(key) : event;
}

function Entry({ entry }: { entry: AuditEntryResponse }) {
  const details = Object.entries(entry.details);
  // Failed sign-ins have no actor; the details name the account, if it exists.
  const actor = entry.actorName ?? (entry.actorId === null ? t('audit.nobody') : `#${entry.actorId}`);
  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle}>
          {eventLabel(entry.event)}
          {entry.result === 'success' ? null : (
            <span className={styles.badge}>{t(`audit.result.${entry.result}`)}</span>
          )}
        </span>
        <span className={styles.rowMeta}>
          {[formatDateTime(entry.ts), actor, entry.actorIp, entry.targetName && `→ ${entry.targetName}`]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {details.length > 0 ? (
          <details className={styles.details}>
            <summary>{t('audit.details')}</summary>
            <dl>
              {details.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
                </div>
              ))}
            </dl>
          </details>
        ) : null}
      </div>
    </li>
  );
}

/** Who did what and when (admins only), with filters and a download of the filtered log. */
export function AuditPage() {
  const [filter, setFilter] = useState<AuditFilter>({});
  const [period, setPeriod] = useState('');
  const accounts = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: () => getJson('/api/users', accountListResponse),
  });
  const search = (extra: Record<string, string>) =>
    new URLSearchParams({ ...(filter as Record<string, string>), ...extra }).toString();
  const log = useInfiniteQuery({
    queryKey: queryKeys.audit(filter),
    queryFn: ({ pageParam }) =>
      getJson(`/api/audit?${search(pageParam === null ? {} : { before: String(pageParam) })}`, auditListResponse),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.nextBefore,
  });
  const set = (key: keyof AuditFilter, value: string) =>
    setFilter(({ [key]: _, ...rest }) => (value === '' ? rest : { ...rest, [key]: value }));
  const entries = log.data?.pages.flatMap((page) => page.entries) ?? [];
  const failure = log.error ?? accounts.error;

  return (
    <>
      <h1>{t('audit.title')}</h1>
      <section className={ui.card}>
        <p className={ui.muted}>{t('audit.intro')}</p>
        <div className={styles.filters}>
          <Select
            label={t('audit.period')}
            value={period}
            options={periods.map((days) => [days, t(`audit.period.${days}`)])}
            onChange={(days) => {
              setPeriod(days);
              set('from', days === '' ? '' : String(Date.now() - Number(days) * DAY));
            }}
          />
          <Select
            label={t('audit.area')}
            value={filter.area ?? ''}
            options={auditAreas.map((area) => [area, t(`audit.area.${area}`)])}
            onChange={(area) => set('area', area)}
          />
          <Select
            label={t('audit.result')}
            value={filter.result ?? ''}
            options={auditResults.map((result) => [result, t(`audit.result.${result}`)])}
            onChange={(result) => set('result', result)}
          />
          <Select
            label={t('audit.actor')}
            value={filter.actor ?? ''}
            options={(accounts.data?.users ?? []).map((user) => [String(user.id), user.username])}
            onChange={(actor) => set('actor', actor)}
          />
        </div>
        <FormError message={failure ? errorText(failure) : null} />
        {log.isPending ? <p className={ui.muted}>{t('app.loading')}</p> : null}
        {log.data && entries.length === 0 ? <p role="status">{t('audit.empty')}</p> : null}
        {entries.length > 0 ? (
          <ul className={styles.list} aria-label={t('audit.title')}>
            {entries.map((entry) => (
              <Entry key={entry.id} entry={entry} />
            ))}
          </ul>
        ) : null}
        <div className={ui.actions}>
          {(['csv', 'json'] as const).map((format) => (
            <a
              key={format}
              className={`${ui.btn} ${ui.ghost} ${ui.small}`}
              href={`/api/audit/export?${search({ format })}`}
              download
            >
              {t(`audit.export.${format}`)}
            </a>
          ))}
          {log.hasNextPage ? (
            <button
              type="button"
              className={`${ui.btn} ${ui.outline} ${ui.small}`}
              disabled={log.isFetchingNextPage}
              onClick={() => void log.fetchNextPage()}
            >
              {t('audit.more')}
            </button>
          ) : null}
        </div>
      </section>
    </>
  );
}

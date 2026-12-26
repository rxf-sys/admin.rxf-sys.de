import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import styles from '../fritz.module.css';
import { failureText, formatBoxTime, translator } from '../i18n.ts';

const FILTERS = {
  all: null,
  missed: ['missed', 'rejected'],
  incoming: ['incoming', 'incomingActive'],
  outgoing: ['outgoing', 'outgoingActive'],
} as const satisfies Record<string, readonly CallType[] | null>;

type Filter = keyof typeof FILTERS;
type CallType = 'incoming' | 'missed' | 'outgoing' | 'rejected' | 'incomingActive' | 'outgoingActive' | 'other';

interface Call {
  type: CallType;
  name: string | null;
  number: string | null;
  device: string | null;
  at: string | null;
  minutes: number | null;
}

function CallRow({ call, locale }: { call: Call; locale: Locale }) {
  const t = translator(locale);
  const { type, name, number, device, at, minutes } = call;
  const sub = [
    name === null ? null : number,
    at === null ? null : formatBoxTime(at, locale),
    minutes === null ? null : t('calls.minutes', { minutes }),
    device,
  ];
  return (
    <li className={styles.row}>
      <span className={styles.status}>{t(`type.${type}`)}</span>
      <span className={styles.name}>
        <span className={styles.title}>
          {name ?? number ?? t(type === 'other' ? 'calls.unknown' : 'calls.withheld')}
        </span>
        <span className={styles.sub}>{sub.filter(Boolean).join(' · ')}</span>
      </span>
    </li>
  );
}

function CallList({ calls, locale }: { calls: readonly Call[]; locale: Locale }) {
  const t = translator(locale);
  const id = useId();
  const [filter, setFilter] = useState<Filter>('all');
  if (calls.length === 0) return <p className={styles.help}>{t('calls.empty')}</p>;
  const types: readonly CallType[] | null = FILTERS[filter];
  const shown = types ? calls.filter((call) => types.includes(call.type)) : calls;
  return (
    <>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={id}>
          {t('calls.filter')}
        </label>
        <select
          id={id}
          className={styles.input}
          value={filter}
          onChange={(event) => setFilter(event.target.value as Filter)}
        >
          {(Object.keys(FILTERS) as Filter[]).map((name) => (
            <option key={name} value={name}>
              {t(`filter.${name}`)}
            </option>
          ))}
        </select>
      </div>
      <p className={styles.help} role="status">
        {shown.length === 0 ? t('calls.noMatch') : t('calls.shown', { shown: shown.length, total: calls.length })}
      </p>
      <ul className={styles.list}>
        {shown.map((call, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: calls have no id here, and the rows hold no state
          <CallRow key={index} call={call} locale={locale} />
        ))}
      </ul>
    </>
  );
}

function Calls({ box, data, locale }: { box: EntityResponse } & Pick<PageProps, 'data' | 'locale'>) {
  const t = translator(locale);
  const calls = useQuery({
    queryKey: queryKeys.pluginQuery(box.instanceId, 'box.calls', box.id),
    queryFn: async () =>
      (await data.query(box.instanceId, 'box.calls', box.id)) as unknown as { calls: readonly Call[] },
    // Each run asks the box and is audited, so nothing repeats on its own; the answer goes with the page.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    // Without data a query counts as stale whatever `staleTime` says.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (calls.isError && (calls.error as { code?: unknown }).code === 'FORBIDDEN') {
    return <p className={styles.help}>{t('page.operatorsOnly')}</p>;
  }
  return (
    <section className={styles.section}>
      <div className={styles.head}>
        <p className={styles.help}>{t('calls.help')}</p>
        <button
          type="button"
          className={styles.button}
          disabled={calls.isFetching}
          onClick={() => void calls.refetch()}
        >
          {t('calls.reload')}
        </button>
      </div>
      <p className={`${calls.isError ? styles.error : styles.help} ${styles.message}`} role="status">
        {calls.isFetching ? t('widget.loading') : calls.isError ? failureText(calls.error, locale) : ''}
      </p>
      {calls.data ? <CallList calls={calls.data.calls} locale={locale} /> : null}
    </section>
  );
}

/** The last calls. Names and numbers come from the box on request, for operators and admins. */
export default function CallsPage({ instanceId, data, locale }: PageProps) {
  const t = translator(locale);
  const hosts = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Host'),
    queryFn: () => data.entities(instanceId, 'Host'),
  });
  if (hosts.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (hosts.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  const [box] = hosts.data;
  if (!box) return <p className={styles.help}>{t('widget.empty')}</p>;
  return <Calls key={box.id} box={box} data={data} locale={locale} />;
}

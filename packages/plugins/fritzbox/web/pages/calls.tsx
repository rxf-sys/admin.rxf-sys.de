import { type EntityResponse, queryKeys } from '@rxf/contracts';
import { Button, Head, List, Note, Row, Section, SelectField } from '@rxf/ui';
import type { Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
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
    <Row
      state={t(`type.${type}`)}
      title={name ?? number ?? t(type === 'other' ? 'calls.unknown' : 'calls.withheld')}
      sub={sub.filter(Boolean).join(' · ')}
    />
  );
}

function CallList({ calls, locale }: { calls: readonly Call[]; locale: Locale }) {
  const t = translator(locale);
  const [filter, setFilter] = useState<Filter>('all');
  if (calls.length === 0) return <Note>{t('calls.empty')}</Note>;
  const types: readonly CallType[] | null = FILTERS[filter];
  const shown = types ? calls.filter((call) => types.includes(call.type)) : calls;
  return (
    <>
      <SelectField
        label={t('calls.filter')}
        value={filter}
        options={(Object.keys(FILTERS) as Filter[]).map((name) => [name, t(`filter.${name}`)])}
        onChange={setFilter}
      />
      <Note role="status">
        {shown.length === 0 ? t('calls.noMatch') : t('calls.shown', { shown: shown.length, total: calls.length })}
      </Note>
      <List>
        {shown.map((call, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: calls have no id here, and the rows hold no state
          <CallRow key={index} call={call} locale={locale} />
        ))}
      </List>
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
    return <Note>{t('page.operatorsOnly')}</Note>;
  }
  return (
    <Section>
      <Head>
        <Note>{t('calls.help')}</Note>
        <Button disabled={calls.isFetching} onClick={() => void calls.refetch()}>
          {t('calls.reload')}
        </Button>
      </Head>
      <Note role="status" tone={calls.isError ? 'crit' : undefined}>
        {calls.isFetching ? t('widget.loading') : calls.isError ? failureText(calls.error, locale) : ''}
      </Note>
      {calls.data ? <CallList calls={calls.data.calls} locale={locale} /> : null}
    </Section>
  );
}

/** The last calls. Names and numbers come from the box on request, for operators and admins. */
export default function CallsPage({ instanceId, data, locale }: PageProps) {
  const t = translator(locale);
  const hosts = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Host'),
    queryFn: () => data.entities(instanceId, 'Host'),
  });
  if (hosts.isPending) return <Note>{t('widget.loading')}</Note>;
  if (hosts.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  const [box] = hosts.data;
  if (!box) return <Note>{t('widget.empty')}</Note>;
  return <Calls key={box.id} box={box} data={data} locale={locale} />;
}

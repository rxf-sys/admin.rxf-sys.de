import { type EntityResponse, queryKeys } from '@rxf/contracts';
import { Button, FieldGrid, Head, List, Note, Row, Section, SelectField, TextField } from '@rxf/ui';
import type { Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { failureText, formatTime, translator } from '../i18n.ts';
import { byRole } from '../widgets/device.ts';

interface Client {
  name: string | null;
  ip: string | null;
  type: 'wired' | 'wireless' | 'vpn' | 'teleport' | 'other';
  guest: boolean;
  connectedAt: number | null;
  deviceId: string | null;
}

interface ClientsResult {
  total: number;
  clients: Client[];
}

interface Filter {
  text: string;
  deviceId: string;
}

const byName = (a: Client, b: Client) =>
  (a.name ?? '\uffff').localeCompare(b.name ?? '\uffff', undefined, { numeric: true });

function matches(client: Client, { text, deviceId }: Filter): boolean {
  if (deviceId !== '' && client.deviceId !== deviceId) return false;
  const wanted = text.trim().toLowerCase();
  return [client.name, client.ip].some((value) => (value ?? '').toLowerCase().includes(wanted));
}

function ClientRow({ client, device, locale }: { client: Client; device: string | undefined; locale: Locale }) {
  const t = translator(locale);
  const sub = [
    client.ip,
    t(`client.${client.type}`),
    client.guest ? t('client.guest') : null,
    device ?? null,
    client.connectedAt !== null ? t('clients.since', { time: formatTime(client.connectedAt, locale) }) : null,
  ];
  return <Row title={client.name ?? t('clients.nameless')} sub={sub.filter(Boolean).join(' · ')} />;
}

function ClientList({
  result,
  devices,
  locale,
}: {
  result: ClientsResult;
  devices: readonly EntityResponse[];
  locale: Locale;
}) {
  const t = translator(locale);
  const [filter, setFilter] = useState<Filter>({ text: '', deviceId: '' });
  if (result.clients.length === 0) return <Note>{t('clients.empty')}</Note>;
  const names = new Map(devices.map((device) => [device.attrs.deviceId, device.name]));
  const shown = result.clients.filter((client) => matches(client, filter)).sort(byName);
  return (
    <>
      <FieldGrid>
        <TextField
          label={t('clients.search')}
          type="search"
          value={filter.text}
          onChange={(text) => setFilter({ ...filter, text })}
        />
        <SelectField
          label={t('clients.device')}
          value={filter.deviceId}
          options={[
            ['', t('clients.allDevices')],
            ...[...devices].sort(byRole).map((device) => [String(device.attrs.deviceId), device.name] as const),
          ]}
          onChange={(deviceId) => setFilter({ ...filter, deviceId })}
        />
      </FieldGrid>
      <Note role="status">
        {shown.length === 0
          ? t('clients.noMatch')
          : t('clients.shown', { shown: shown.length, total: Math.max(result.total, result.clients.length) })}
      </Note>
      <List>
        {shown.map((client, index) => (
          <ClientRow
            // biome-ignore lint/suspicious/noArrayIndexKey: names repeat, and the rows hold no state
            key={index}
            client={client}
            device={names.get(client.deviceId)}
            locale={locale}
          />
        ))}
      </List>
    </>
  );
}

function Clients({
  site,
  devices,
  data,
  locale,
}: { site: EntityResponse; devices: readonly EntityResponse[] } & Pick<PageProps, 'data' | 'locale'>) {
  const t = translator(locale);
  const clients = useQuery({
    queryKey: queryKeys.pluginQuery(site.instanceId, 'site.clients', site.id),
    queryFn: async () => (await data.query(site.instanceId, 'site.clients', site.id)) as unknown as ClientsResult,
    // Each run asks the console and is audited, so nothing repeats on its own; the answer goes with the page.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    // Without data a query counts as stale whatever `staleTime` says.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (clients.isError && (clients.error as { code?: unknown }).code === 'FORBIDDEN') {
    return <Note>{t('page.operatorsOnly')}</Note>;
  }
  return (
    <Section>
      <Head>
        <Note>{t('clients.help')}</Note>
        <Button disabled={clients.isFetching} onClick={() => void clients.refetch()}>
          {t('clients.reload')}
        </Button>
      </Head>
      <Note tone={clients.isError ? 'crit' : undefined} role="status">
        {clients.isFetching ? t('widget.loading') : clients.isError ? failureText(clients.error, locale) : ''}
      </Note>
      {clients.data ? <ClientList result={clients.data} devices={devices} locale={locale} /> : null}
    </Section>
  );
}

/** Who is connected right now. Names and addresses come from the console on request, for operators and admins. */
export default function ClientsPage({ instanceId, data, locale }: PageProps) {
  const t = translator(locale);
  const sites = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Service'),
    queryFn: () => data.entities(instanceId, 'Service'),
  });
  const devices = useQuery({
    queryKey: queryKeys.entities(instanceId, 'NetworkDevice'),
    queryFn: () => data.entities(instanceId, 'NetworkDevice'),
  });
  if (sites.isPending || devices.isPending) return <Note>{t('widget.loading')}</Note>;
  if (sites.isError || devices.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  const site = sites.data.find((s) => s.attrs.kind === 'site');
  if (!site) return <Note>{t('widget.empty')}</Note>;
  return <Clients key={site.id} site={site} devices={devices.data} data={data} locale={locale} />;
}

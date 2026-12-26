import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { failureText, formatTime, translator } from '../i18n.ts';
import styles from '../unifi.module.css';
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
  return (
    <li className={styles.client}>
      <span className={styles.title}>{client.name ?? t('clients.nameless')}</span>
      <span className={styles.sub}>{sub.filter(Boolean).join(' · ')}</span>
    </li>
  );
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
  if (result.clients.length === 0) return <p className={styles.help}>{t('clients.empty')}</p>;
  const names = new Map(devices.map((device) => [device.attrs.deviceId, device.name]));
  const shown = result.clients.filter((client) => matches(client, filter)).sort(byName);
  return (
    <>
      <div className={styles.grid}>
        <label className={styles.field}>
          <span className={styles.label}>{t('clients.search')}</span>
          <input
            type="search"
            className={styles.input}
            value={filter.text}
            onChange={(event) => setFilter({ ...filter, text: event.target.value })}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>{t('clients.device')}</span>
          <select
            className={styles.input}
            value={filter.deviceId}
            onChange={(event) => setFilter({ ...filter, deviceId: event.target.value })}
          >
            <option value="">{t('clients.allDevices')}</option>
            {[...devices].sort(byRole).map((device) => (
              <option key={device.id} value={String(device.attrs.deviceId)}>
                {device.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className={styles.help} role="status">
        {shown.length === 0
          ? t('clients.noMatch')
          : t('clients.shown', { shown: shown.length, total: Math.max(result.total, result.clients.length) })}
      </p>
      <ul className={styles.list}>
        {shown.map((client, index) => (
          <ClientRow
            // biome-ignore lint/suspicious/noArrayIndexKey: names repeat, and the rows hold no state
            key={index}
            client={client}
            device={names.get(client.deviceId)}
            locale={locale}
          />
        ))}
      </ul>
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
    return <p className={styles.help}>{t('page.operatorsOnly')}</p>;
  }
  return (
    <section className={styles.section}>
      <div className={styles.head}>
        <p className={styles.help}>{t('clients.help')}</p>
        <button
          type="button"
          className={styles.actionButton}
          disabled={clients.isFetching}
          onClick={() => void clients.refetch()}
        >
          {t('clients.reload')}
        </button>
      </div>
      <p className={clients.isError ? styles.error : styles.actionResult} role="status">
        {clients.isFetching ? t('widget.loading') : clients.isError ? failureText(clients.error, locale) : ''}
      </p>
      {clients.data ? <ClientList result={clients.data} devices={devices} locale={locale} /> : null}
    </section>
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
  if (sites.isPending || devices.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (sites.isError || devices.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  const site = sites.data.find((s) => s.attrs.kind === 'site');
  if (!site) return <p className={styles.help}>{t('widget.empty')}</p>;
  return <Clients key={site.id} site={site} devices={devices.data} data={data} locale={locale} />;
}

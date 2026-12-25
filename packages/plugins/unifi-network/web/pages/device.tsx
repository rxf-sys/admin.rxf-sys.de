import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { formatSpeed, formatTime, translator } from '../i18n.ts';
import styles from '../unifi.module.css';
import { roleOf, stateText } from '../widgets/device.ts';
import { DeviceActions } from '../widgets/restart.tsx';
import { UsageMeter } from '../widgets/usage.tsx';

interface Port {
  idx: number;
  state: 'up' | 'down' | 'unknown';
  connector: string | null;
  speedMbps: number | null;
  maxSpeedMbps: number | null;
  /** Null for a port without PoE. */
  poe: 'on' | 'off' | 'limited' | 'disabled' | 'unknown' | null;
}

interface Radio {
  ghz: number;
  standard: string | null;
  channel: number | null;
  widthMhz: number | null;
}

/** Written by the collector; null while the device is offline or the console did not answer. */
function listOf<T>(value: unknown): T[] | null {
  return Array.isArray(value) ? (value as T[]) : null;
}

function PortTable({ ports, locale }: { ports: readonly Port[]; locale: Locale }) {
  const t = translator(locale);
  const withPoe = ports.some((port) => port.poe !== null);
  return (
    <>
      <p className={styles.help}>
        {t('ports.summary', { up: ports.filter((port) => port.state === 'up').length, total: ports.length })}
      </p>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">{t('ports.port')}</th>
            <th scope="col">{t('ports.state')}</th>
            {withPoe ? <th scope="col">{t('ports.poe')}</th> : null}
          </tr>
        </thead>
        <tbody>
          {ports.map((port) => (
            <tr key={port.idx}>
              <th scope="row">{[port.idx, port.connector].filter((part) => part !== null).join(' · ')}</th>
              <td>
                <span className={styles.status} data-state={port.state}>
                  <span className={styles.dot} aria-hidden="true" />
                  {port.state === 'up' && port.speedMbps !== null
                    ? formatSpeed(port.speedMbps, locale)
                    : t(`port.${port.state}`)}
                </span>
              </td>
              {withPoe ? <td>{port.poe === null ? '–' : t(`poe.${port.poe}`)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function radioText(radio: Radio, locale: Locale): string {
  const t = translator(locale);
  return [
    radio.standard,
    radio.channel !== null ? t('radio.channel', { channel: radio.channel }) : null,
    radio.widthMhz !== null ? t('radio.width', { width: radio.widthMhz }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function RadioList({ radios, locale }: { radios: readonly Radio[]; locale: Locale }) {
  const t = translator(locale);
  const number = new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-GB');
  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>{t('radios.title')}</h2>
      <ul className={styles.list}>
        {radios.map((radio, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two radios can share a band and the order is the device's
          <li key={index} className={styles.client}>
            <span className={styles.title}>{t('radio.band', { ghz: number.format(radio.ghz) })}</span>
            <span className={styles.sub}>{radioText(radio, locale)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function facts(entity: EntityResponse, locale: Locale): string {
  const t = translator(locale);
  const { model, ip, firmware, uptimeS, clients, state } = entity.attrs;
  return [
    t(`role.${roleOf(entity)}`),
    typeof model === 'string' ? model : null,
    typeof ip === 'string' ? t('fact.ip', { ip }) : null,
    typeof firmware === 'string' ? t('fact.firmware', { version: firmware }) : null,
    typeof uptimeS === 'number' && entity.lastSeen !== null
      ? t('fact.since', { time: formatTime(entity.lastSeen - uptimeS * 1000, locale) })
      : null,
    typeof clients === 'number' && state === 'ONLINE' ? t('device.clients', { count: clients }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** One device with its ports and radios, all from the last run of the collector. */
export default function DevicePage({ instanceId, params, data, actions, locale, PageLink }: PageProps) {
  const t = translator(locale);
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  const devices = useQuery({
    queryKey: queryKeys.entities(instanceId, 'NetworkDevice'),
    queryFn: () => data.entities(instanceId, 'NetworkDevice'),
  });
  if (devices.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (devices.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  const entity = devices.data.find(({ externalId }) => externalId === params.externalId);
  if (!entity) {
    return (
      <>
        <h1>{t('page.device.missingTitle')}</h1>
        <p className={styles.help}>{t('page.device.missing')}</p>
      </>
    );
  }
  const { uplinkId, cpuPct, memPct } = entity.attrs;
  const uplink = typeof uplinkId === 'string' ? devices.data.find((d) => d.attrs.deviceId === uplinkId) : undefined;
  const ports = listOf<Port>(entity.attrs.ports);
  const radios = listOf<Radio>(entity.attrs.radios) ?? [];
  return (
    <>
      <h1 className={styles.pageTitle}>{entity.name}</h1>
      <section className={styles.section}>
        <span className={styles.status} data-status={entity.status}>
          <span className={styles.dot} aria-hidden="true" />
          {stateText(entity, t)}
        </span>
        <span className={styles.sub}>{facts(entity, locale)}</span>
        {uplink ? (
          <span className={styles.sub}>
            {t('fact.uplink')}{' '}
            <PageLink page="devices/$externalId" params={{ externalId: uplink.externalId }} className={styles.link}>
              {uplink.name}
            </PageLink>
          </span>
        ) : null}
        {entity.attrs.firmwareUpdatable === true ? <span className={styles.sub}>{t('device.update')}</span> : null}
        <UsageMeter what="cpu" pct={cpuPct} locale={locale} />
        <UsageMeter what="mem" pct={memPct} locale={locale} />
        <DeviceActions entity={entity} available={available.data ?? []} actions={actions} locale={locale} />
      </section>
      <section className={styles.section}>
        <h2 className={styles.heading}>{t('ports.title')}</h2>
        {ports === null ? <p className={styles.help}>{t('ports.unavailable')}</p> : null}
        {ports?.length === 0 ? <p className={styles.help}>{t('ports.none')}</p> : null}
        {ports && ports.length > 0 ? <PortTable ports={ports} locale={locale} /> : null}
      </section>
      {radios.length > 0 ? <RadioList radios={radios} locale={locale} /> : null}
    </>
  );
}

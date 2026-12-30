import { type EntityResponse, queryKeys } from '@rxf/contracts';
import { Detail, List, linkClass, Meter, Note, PageTitle, Row, Section, Status, Table } from '@rxf/ui';
import type { Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { formatSpeed, formatTime, translator } from '../i18n.ts';
import { roleOf, stateText } from '../widgets/device.ts';
import { DeviceActions } from '../widgets/restart.tsx';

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

const PORT_COLOR = { up: 'ok', down: 'off', unknown: 'unknown' } as const;

/** Written by the collector; null while the device is offline or the console did not answer. */
function listOf<T>(value: unknown): T[] | null {
  return Array.isArray(value) ? (value as T[]) : null;
}

function PortTable({ ports, locale }: { ports: readonly Port[]; locale: Locale }) {
  const t = translator(locale);
  const withPoe = ports.some((port) => port.poe !== null);
  return (
    <>
      <Note>{t('ports.summary', { up: ports.filter((port) => port.state === 'up').length, total: ports.length })}</Note>
      <Table>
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
                <Status status={PORT_COLOR[port.state]}>
                  {port.state === 'up' && port.speedMbps !== null
                    ? formatSpeed(port.speedMbps, locale)
                    : t(`port.${port.state}`)}
                </Status>
              </td>
              {withPoe ? <td>{port.poe === null ? '–' : t(`poe.${port.poe}`)}</td> : null}
            </tr>
          ))}
        </tbody>
      </Table>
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
    <Section title={t('radios.title')}>
      <List>
        {radios.map((radio, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two radios can share a band and the order is the device's
          <Row key={index} title={t('radio.band', { ghz: number.format(radio.ghz) })} sub={radioText(radio, locale)} />
        ))}
      </List>
    </Section>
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
  if (devices.isPending) return <Note>{t('widget.loading')}</Note>;
  if (devices.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  const entity = devices.data.find(({ externalId }) => externalId === params.externalId);
  if (!entity) {
    return (
      <>
        <h1>{t('page.device.missingTitle')}</h1>
        <Note>{t('page.device.missing')}</Note>
      </>
    );
  }
  const { uplinkId, cpuPct, memPct } = entity.attrs;
  const uplink = typeof uplinkId === 'string' ? devices.data.find((d) => d.attrs.deviceId === uplinkId) : undefined;
  const ports = listOf<Port>(entity.attrs.ports);
  const radios = listOf<Radio>(entity.attrs.radios) ?? [];
  return (
    <>
      <PageTitle>{entity.name}</PageTitle>
      <Section>
        <Status status={entity.status}>{stateText(entity, t)}</Status>
        <Detail>{facts(entity, locale)}</Detail>
        {uplink ? (
          <Detail>
            {t('fact.uplink')}{' '}
            <PageLink page="devices/$externalId" params={{ externalId: uplink.externalId }} className={linkClass}>
              {uplink.name}
            </PageLink>
          </Detail>
        ) : null}
        {entity.attrs.firmwareUpdatable === true ? <Detail>{t('device.update')}</Detail> : null}
        <Meter label={t('usage.cpu')} pct={cpuPct} />
        <Meter label={t('usage.mem')} pct={memPct} />
        <DeviceActions entity={entity} available={available.data ?? []} actions={actions} locale={locale} />
      </Section>
      <Section title={t('ports.title')}>
        {ports === null ? <Note>{t('ports.unavailable')}</Note> : null}
        {ports?.length === 0 ? <Note>{t('ports.none')}</Note> : null}
        {ports && ports.length > 0 ? <PortTable ports={ports} locale={locale} /> : null}
      </Section>
      {radios.length > 0 ? <RadioList radios={radios} locale={locale} /> : null}
    </>
  );
}

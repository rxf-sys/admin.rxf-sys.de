import { type EntityResponse, queryKeys } from '@rxf/contracts';
import type { Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import styles from '../fritz.module.css';
import { formatNumber, formatTime, translator } from '../i18n.ts';

type T = ReturnType<typeof translator>;

const ACCESS = ['dsl', 'cable', 'fiber', 'ethernet', 'mobile'] as const;

function stateText(entity: EntityResponse, t: T): string {
  if (entity.status === 'ok') return t('state.connected');
  if (entity.statusReason === 'WAN_CONNECTING') return t('state.connecting');
  if (entity.statusReason === 'WAN_DOWN') return t('state.down');
  if (entity.statusReason === 'WAN_UNCONFIGURED') return t('state.unconfigured');
  return t('state.unknown');
}

/** When something started that had been running for `seconds` at the last run. */
function startedAt(entity: EntityResponse, seconds: unknown, locale: Locale): string | null {
  if (typeof seconds !== 'number' || entity.lastSeen === null) return null;
  return formatTime(entity.lastSeen - seconds * 1000, locale);
}

const join = (parts: (string | null)[]) => parts.filter(Boolean).join(' · ');

function Row({ status, state, title, lines }: { status: string; state: string; title: string; lines: string[] }) {
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={status}>
        <span className={styles.dot} aria-hidden="true" />
        {state}
      </span>
      <span className={styles.name}>
        <span className={styles.title}>{title}</span>
        {lines.filter(Boolean).map((line) => (
          <span key={line} className={styles.sub}>
            {line}
          </span>
        ))}
      </span>
    </li>
  );
}

function InternetRow({ wan, locale }: { wan: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const { access, connectedS, linkUp, downMbps, upMbps, marginDownDb, marginUpDb } = wan.attrs;
  const known = ACCESS.find((name) => name === access);
  const since = startedAt(wan, connectedS, locale);
  const values = (down: unknown, up: unknown) => ({ down: formatNumber(down, locale), up: formatNumber(up, locale) });
  const hasSpeed = typeof downMbps === 'number' || typeof upMbps === 'number';
  const hasMargin = typeof marginDownDb === 'number' || typeof marginUpDb === 'number';
  return (
    <Row
      status={wan.status}
      state={stateText(wan, t)}
      title={t('internet.title')}
      lines={[
        wan.statusReason === 'WAN_UNCONFIGURED' ? t('internet.unconfigured') : '',
        join([
          known ? t(`access.${known}`) : null,
          since ? t('internet.since', { time: since }) : null,
          linkUp === false ? t('internet.linkDown') : null,
        ]),
        join([
          hasSpeed ? t('line.speed', values(downMbps, upMbps)) : null,
          hasMargin ? t('line.margin', values(marginDownDb, marginUpDb)) : null,
        ]),
      ]}
    />
  );
}

function BoxRow({ box, locale }: { box: EntityResponse; locale: Locale }) {
  const t = translator(locale);
  const { firmware, uptimeS, update } = box.attrs;
  const since = startedAt(box, uptimeS, locale);
  return (
    <Row
      status={box.status}
      state={box.status === 'ok' ? t('box.online') : t('state.unknown')}
      title={box.name}
      lines={[
        join([
          typeof firmware === 'string' ? t('box.firmware', { version: firmware }) : null,
          since ? t('box.since', { time: since }) : null,
        ]),
        typeof update === 'string' ? t('box.update', { version: update }) : '',
      ]}
    />
  );
}

/** The internet connection with its line, and the box with its firmware. */
export default function InternetWidget({ instanceId, data, locale }: WidgetProps) {
  const t = translator(locale);
  const services = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Service'),
    queryFn: () => data.entities(instanceId, 'Service'),
  });
  const hosts = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Host'),
    queryFn: () => data.entities(instanceId, 'Host'),
  });
  if (services.isPending || hosts.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (services.isError || hosts.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  const [wan] = services.data;
  const [box] = hosts.data;
  if (!wan && !box) return <p className={styles.help}>{t('widget.empty')}</p>;
  return (
    <ul className={styles.list}>
      {wan ? <InternetRow wan={wan} locale={locale} /> : null}
      {box ? <BoxRow box={box} locale={locale} /> : null}
    </ul>
  );
}

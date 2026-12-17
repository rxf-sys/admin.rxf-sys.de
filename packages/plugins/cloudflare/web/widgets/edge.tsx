import { type ActionSummary, type EntityResponse, queryKeys } from '@rxf/contracts';
import type { ActionAccess, WidgetProps } from '@rxf/web-sdk';
import { useMutation, useQuery } from '@tanstack/react-query';
import styles from '../cf.module.css';
import { translator } from '../i18n.ts';

type T = ReturnType<typeof translator>;
const TUNNEL_STATES = ['healthy', 'degraded', 'down', 'inactive'] as const;
const number = new Intl.NumberFormat('de-DE');

function tunnelState(entity: EntityResponse, t: T): string {
  const state = entity.attrs.state;
  return TUNNEL_STATES.includes(state as (typeof TUNNEL_STATES)[number])
    ? t(`tunnel.${state as (typeof TUNNEL_STATES)[number]}`)
    : t('tunnel.unknown');
}

function certText(cert: EntityResponse | undefined, t: T): string | null {
  if (!cert) return null;
  const days = cert.attrs.daysLeft;
  if (cert.statusReason === 'CERT_NONE') return t('cert.none');
  if (cert.statusReason === 'CERT_PACK_ISSUE') return t('cert.issue');
  if (typeof days !== 'number') return null;
  return cert.statusReason === 'CERT_EXPIRING' ? t('cert.expiring', { days }) : t('cert.ok', { days });
}

function trafficText(zone: EntityResponse, t: T): string {
  const { requests, cacheHitPct } = zone.attrs;
  if (typeof requests !== 'number') return t('zone.noTraffic');
  const count = number.format(requests);
  return typeof cacheHitPct === 'number'
    ? t('zone.traffic', { requests: count, hit: cacheHitPct })
    : t('zone.trafficNoHit', { requests: count });
}

function Purge({
  zone,
  action,
  actions,
  t,
}: {
  zone: EntityResponse;
  action: ActionSummary;
  actions: ActionAccess;
  t: T;
}) {
  const run = useMutation({
    mutationFn: () => actions.run(zone.instanceId, action, { entityId: zone.id, name: zone.name }),
  });
  const outcome = run.data
    ? run.data.status === 'succeeded'
      ? t('action.done')
      : t('action.failed', { code: run.data.errorCode ?? '' })
    : run.isError
      ? t('action.failed', { code: '' })
      : '';
  return (
    <span className={styles.actions}>
      <button
        type="button"
        className={styles.actionButton}
        disabled={run.isPending}
        aria-label={t('action.for', { action: action.label.de, name: zone.name })}
        onClick={() => run.mutate()}
      >
        {action.label.de}
      </button>
      <span className={styles.actionResult} role="status">
        {run.isPending ? t('action.running') : outcome}
      </span>
    </span>
  );
}

function Row({
  entity,
  state,
  sub,
  children,
}: {
  entity: EntityResponse;
  state: string;
  sub: string | null;
  children?: React.ReactNode;
}) {
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={entity.status}>
        <span className={styles.dot} aria-hidden="true" />
        {state}
      </span>
      <span className={styles.name}>
        <span className={styles.title}>{entity.name}</span>
        {sub ? <span className={styles.sub}>{sub}</span> : null}
      </span>
      {children}
    </li>
  );
}

/** Tunnels with their connectors, then zones with traffic, edge certificate and the purge button. */
export default function EdgeWidget({ instanceId, data, actions, locale }: WidgetProps) {
  const t = translator(locale);
  const services = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Service'),
    queryFn: () => data.entities(instanceId, 'Service'),
  });
  const certs = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Certificate'),
    queryFn: () => data.entities(instanceId, 'Certificate'),
  });
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  if (services.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (services.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  if (services.data.length === 0) return <p className={styles.help}>{t('widget.empty')}</p>;
  const tunnels = services.data.filter((e) => e.attrs.kind === 'tunnel');
  const zones = services.data.filter((e) => e.attrs.kind === 'zone');
  const purge = available.data?.find((a) => a.id === 'zone.purge-everything');
  const certFor = (zone: EntityResponse) =>
    certs.data?.find((c) => c.externalId === `cert/${zone.externalId.slice(5)}`);
  return (
    <div className={styles.widget}>
      {tunnels.length > 0 ? (
        <>
          <h4 className={styles.summary}>{t('tunnels.title')}</h4>
          <ul className={styles.list}>
            {tunnels.map((tunnel) => (
              <Row
                key={tunnel.id}
                entity={tunnel}
                state={tunnelState(tunnel, t)}
                sub={t('tunnel.detail', {
                  connectors: Number(tunnel.attrs.connectors ?? 0),
                  connections: Number(tunnel.attrs.connections ?? 0),
                })}
              />
            ))}
          </ul>
        </>
      ) : null}
      {zones.length > 0 ? (
        <>
          <h4 className={styles.summary}>{t('zones.title')}</h4>
          <ul className={styles.list}>
            {zones.map((zone) => {
              const cert = certFor(zone);
              const worst = cert && (cert.status === 'crit' || cert.status === 'warn') ? cert : zone;
              return (
                <Row
                  key={zone.id}
                  entity={worst}
                  state={zone.attrs.state === 'active' ? t('zone.active') : t('zone.inactive')}
                  sub={[trafficText(zone, t), certText(cert, t)].filter(Boolean).join(' · ')}
                >
                  {purge ? <Purge zone={zone} action={purge} actions={actions} t={t} /> : null}
                </Row>
              );
            })}
          </ul>
        </>
      ) : null}
    </div>
  );
}

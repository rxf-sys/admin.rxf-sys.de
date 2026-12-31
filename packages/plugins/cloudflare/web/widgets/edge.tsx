import { type ActionSummary, type EntityResponse, queryKeys } from '@rxf/contracts';
import { Actions, Button, List, Note, Row, Stack } from '@rxf/ui';
import type { ActionAccess, Locale, WidgetProps } from '@rxf/web-sdk';
import { useMutation, useQuery } from '@tanstack/react-query';
import styles from '../cf.module.css';
import { translator } from '../i18n.ts';

type T = ReturnType<typeof translator>;
const TUNNEL_STATES = ['healthy', 'degraded', 'down', 'inactive'] as const;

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
  return typeof cacheHitPct === 'number'
    ? t('zone.traffic', { requests, hit: cacheHitPct })
    : t('zone.trafficNoHit', { requests });
}

function Purge({
  zone,
  action,
  actions,
  locale,
}: {
  zone: EntityResponse;
  action: ActionSummary;
  actions: ActionAccess;
  locale: Locale;
}) {
  const t = translator(locale);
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
    <Actions result={run.isPending ? t('action.running') : outcome}>
      <Button
        disabled={run.isPending}
        aria-label={t('action.for', { action: action.label[locale], name: zone.name })}
        onClick={() => run.mutate()}
      >
        {action.label[locale]}
      </Button>
    </Actions>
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
  if (services.isPending) return <Note>{t('widget.loading')}</Note>;
  if (services.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  if (services.data.length === 0) return <Note>{t('widget.empty')}</Note>;
  const tunnels = services.data.filter((e) => e.attrs.kind === 'tunnel');
  const zones = services.data.filter((e) => e.attrs.kind === 'zone');
  const purge = available.data?.find((a) => a.id === 'zone.purge-everything');
  const certFor = (zone: EntityResponse) =>
    certs.data?.find((c) => c.externalId === `cert/${zone.externalId.slice(5)}`);
  return (
    <Stack>
      {tunnels.length > 0 ? (
        <>
          <h4 className={styles.heading}>{t('tunnels.title')}</h4>
          <List>
            {tunnels.map((tunnel) => (
              <Row
                key={tunnel.id}
                status={tunnel.status}
                state={tunnelState(tunnel, t)}
                title={tunnel.name}
                sub={t('tunnel.detail', {
                  connectors: Number(tunnel.attrs.connectors ?? 0),
                  connections: Number(tunnel.attrs.connections ?? 0),
                })}
              />
            ))}
          </List>
        </>
      ) : null}
      {zones.length > 0 ? (
        <>
          <h4 className={styles.heading}>{t('zones.title')}</h4>
          <List>
            {zones.map((zone) => {
              const cert = certFor(zone);
              const worst = cert && (cert.status === 'crit' || cert.status === 'warn') ? cert : zone;
              return (
                <Row
                  key={zone.id}
                  status={worst.status}
                  state={zone.attrs.state === 'active' ? t('zone.active') : t('zone.inactive')}
                  title={worst.name}
                  sub={[trafficText(zone, t), certText(cert, t)].filter(Boolean).join(' · ')}
                >
                  {purge ? <Purge zone={zone} action={purge} actions={actions} locale={locale} /> : null}
                </Row>
              );
            })}
          </List>
        </>
      ) : null}
    </Stack>
  );
}

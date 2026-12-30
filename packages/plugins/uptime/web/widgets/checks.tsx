import { type ActionSummary, type EntityResponse, queryKeys } from '@rxf/contracts';
import { Button, List, Note, Row, Stack, Value } from '@rxf/ui';
import type { ActionAccess, Locale, MetricRequest, WidgetProps } from '@rxf/web-sdk';
import { useMutation, useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import styles from '../uptime.module.css';
import { Sparkline } from './sparkline.tsx';

/** 24 hours in half-hour averages, about two pixels of the line each. */
const RESPONSE_TIMES: MetricRequest = { name: 'uptime.response_ms', spanMs: 24 * 60 * 60_000, points: 48 };

/** The status in words; a few reasons say more than "slow" or "failing". */
function statusLabel(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  switch (entity.statusReason) {
    case 'TLS_EXPIRING':
      return t('status.expiring');
    case 'TLS_EXPIRED':
      return t('status.expired');
    case 'ICMP_LOSS':
      return t('status.loss');
    case 'ICMP_UNAVAILABLE':
      return t('status.noPing');
    default:
      return t(`status.${entity.status}`);
  }
}

function valueText(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  const { daysLeft, responseMs } = entity.attrs;
  if (entity.attrs.type === 'tls' && typeof daysLeft === 'number') {
    return daysLeft < 0 ? t('widget.expired') : t('widget.daysLeft', { days: daysLeft });
  }
  return typeof responseMs === 'number' ? t('widget.responseTime', { ms: responseMs }) : t('widget.noResponse');
}

/** "Check now" for one check, when the action is enabled and the role allows it (ADR 0003). */
function RunButton({
  entity,
  action,
  actions,
  t,
}: {
  entity: EntityResponse;
  action: ActionSummary;
  actions: ActionAccess;
  t: ReturnType<typeof translator>;
}) {
  const run = useMutation({
    mutationFn: () => actions.run(entity.instanceId, action, { entityId: entity.id, name: entity.name }),
  });
  const result = run.data;
  const outcome = run.isError
    ? t('action.failed')
    : result
      ? result.status === 'succeeded'
        ? (result.message ?? t('action.done'))
        : t('action.failed')
      : '';
  return (
    <span className={styles.run}>
      <Button
        disabled={run.isPending}
        aria-label={t('action.runFor', { name: entity.name })}
        onClick={() => run.mutate()}
      >
        {run.isPending ? t('action.running') : t('action.run')}
      </Button>
      <span className={styles.runResult} role="status">
        {outcome}
      </span>
    </span>
  );
}

function CheckRow({
  entity,
  responseTimes,
  locale,
  action,
  actions,
}: {
  entity: EntityResponse;
  responseTimes: readonly (number | null)[];
  locale: Locale;
  action: ActionSummary | null;
  actions: ActionAccess;
}) {
  const t = translator(locale);
  const endpoint = typeof entity.attrs.endpoint === 'string' ? entity.attrs.endpoint : '';
  // `target` since Phase 5; older snapshots only carry the URL.
  const host =
    typeof entity.attrs.target === 'string'
      ? entity.attrs.target
      : URL.canParse(endpoint)
        ? new URL(endpoint).host
        : endpoint;
  return (
    <Row status={entity.status} state={statusLabel(entity, t)} title={entity.name} sub={host}>
      <span className={styles.cells}>
        <Sparkline values={responseTimes} locale={locale} />
        <Value>{valueText(entity, t)}</Value>
        {action ? <RunButton entity={entity} action={action} actions={actions} t={t} /> : null}
      </span>
    </Row>
  );
}

/** One row per check: status in words and colour, response time now and as a 24-hour sparkline. */
export default function ChecksWidget({ instanceId, data, actions, locale }: WidgetProps) {
  const t = translator(locale);
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  const runAction = available.data?.find((a) => a.id === 'check.run') ?? null;
  const checks = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Service'),
    queryFn: () => data.entities(instanceId, 'Service'),
  });
  const history = useQuery({
    queryKey: queryKeys.metricHistory(instanceId, RESPONSE_TIMES),
    queryFn: () => data.history(instanceId, RESPONSE_TIMES),
  });
  const responseTimes = new Map(history.data?.series.map(({ entityId, values }) => [entityId, values]));
  if (checks.isPending) return <Note>{t('widget.loading')}</Note>;
  if (checks.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  if (checks.data.length === 0) return <Note>{t('widget.empty')}</Note>;
  const up = checks.data.filter((check) => check.status === 'ok' || check.status === 'warn').length;
  return (
    <Stack>
      <Note>{t('widget.summary', { up, total: checks.data.length })}</Note>
      <List>
        {checks.data.map((entity) => (
          <CheckRow
            key={entity.id}
            entity={entity}
            responseTimes={responseTimes.get(entity.id) ?? []}
            locale={locale}
            action={runAction}
            actions={actions}
          />
        ))}
      </List>
    </Stack>
  );
}

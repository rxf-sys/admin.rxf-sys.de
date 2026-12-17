import { type ActionSummary, type EntityResponse, queryKeys } from '@rxf/contracts';
import type { ActionAccess, Locale, WidgetProps } from '@rxf/web-sdk';
import { useMutation, useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import styles from '../unifi.module.css';
import { UsageMeter } from './usage.tsx';

type T = ReturnType<typeof translator>;
const ROLES = ['gateway', 'switch', 'ap', 'other'] as const;
const ORDER: Record<string, number> = { gateway: 0, switch: 1, ap: 2, other: 3 };

function roleOf(entity: EntityResponse): (typeof ROLES)[number] {
  const role = entity.attrs.role;
  return ROLES.includes(role as (typeof ROLES)[number]) ? (role as (typeof ROLES)[number]) : 'other';
}

function stateText(entity: EntityResponse, t: T): string {
  if (entity.status === 'ok') return t('state.online');
  if (entity.statusReason === 'DEVICE_OFFLINE') return t('state.offline');
  if (entity.statusReason === 'DEVICE_INTERRUPTED') return t('state.interrupted');
  if (entity.statusReason === 'DEVICE_BUSY') return t('state.busy');
  return t('state.unknown');
}

/** The restart that fits the device: the gateway has its own high-risk action; the server checks again. */
function DeviceActions({
  entity,
  available,
  actions,
  locale,
}: {
  entity: EntityResponse;
  available: readonly ActionSummary[];
  actions: ActionAccess;
  locale: Locale;
}) {
  const t = translator(locale);
  const run = useMutation({
    mutationFn: (action: ActionSummary) =>
      actions.run(entity.instanceId, action, { entityId: entity.id, name: entity.name }),
  });
  const role = roleOf(entity);
  if (entity.attrs.state !== 'ONLINE' || role === 'other') return null;
  const action = available.find((a) => a.id === (role === 'gateway' ? 'gateway.restart' : 'device.restart'));
  if (!action) return null;
  const outcome = run.isError
    ? t('action.failed')
    : run.data
      ? run.data.status === 'succeeded'
        ? t('action.done')
        : t('action.failedCode', { code: run.data.errorCode ?? '' })
      : '';
  return (
    <span className={styles.actions}>
      <button
        type="button"
        className={styles.actionButton}
        disabled={run.isPending}
        aria-label={t('action.for', { action: action.label[locale], name: entity.name })}
        onClick={() => run.mutate(action)}
      >
        {action.label[locale]}
      </button>
      <span className={styles.actionResult} role="status">
        {run.isPending ? t('action.running') : outcome}
      </span>
    </span>
  );
}

function DeviceRow({
  entity,
  locale,
  available,
  actions,
}: {
  entity: EntityResponse;
  locale: Locale;
  available: readonly ActionSummary[];
  actions: ActionAccess;
}) {
  const t = translator(locale);
  const a = entity.attrs;
  const sub = [t(`role.${roleOf(entity)}`), typeof a.model === 'string' ? a.model : null];
  if (roleOf(entity) !== 'switch' && typeof a.clients === 'number' && a.state === 'ONLINE') {
    sub.push(t('device.clients', { count: a.clients }));
  }
  return (
    <li className={styles.row}>
      <span className={styles.status} data-status={entity.status}>
        <span className={styles.dot} aria-hidden="true" />
        {stateText(entity, t)}
      </span>
      <span className={styles.name}>
        <span className={styles.title}>{entity.name}</span>
        <span className={styles.sub}>{sub.filter(Boolean).join(' · ')}</span>
        {a.firmwareUpdatable === true ? <span className={styles.sub}>{t('device.update')}</span> : null}
      </span>
      <span className={styles.usage}>
        <UsageMeter what="cpu" pct={a.cpuPct} locale={locale} />
        <UsageMeter what="mem" pct={a.memPct} locale={locale} />
      </span>
      <DeviceActions entity={entity} available={available} actions={actions} locale={locale} />
    </li>
  );
}

/** Site summary, then gateway, switches and access points with state, load, clients and restart. */
export default function DevicesWidget({ instanceId, data, actions, locale }: WidgetProps) {
  const t = translator(locale);
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  const devices = useQuery({
    queryKey: queryKeys.entities(instanceId, 'NetworkDevice'),
    queryFn: () => data.entities(instanceId, 'NetworkDevice'),
  });
  const sites = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Service'),
    queryFn: () => data.entities(instanceId, 'Service'),
  });
  if (devices.isPending) return <p className={styles.help}>{t('widget.loading')}</p>;
  if (devices.isError) return <p className={styles.error}>{t('widget.error')}</p>;
  if (devices.data.length === 0) return <p className={styles.help}>{t('widget.empty')}</p>;
  const site = sites.data?.find((s) => s.attrs.kind === 'site');
  const online = devices.data.filter((d) => d.status === 'ok').length;
  const sorted = [...devices.data].sort(
    (a, b) => (ORDER[roleOf(a)] ?? 3) - (ORDER[roleOf(b)] ?? 3) || a.name.localeCompare(b.name),
  );
  const num = (value: unknown) => (typeof value === 'number' ? value : 0);
  return (
    <div className={styles.widget}>
      <p className={styles.summary}>
        {t('site.summary', { online, total: devices.data.length, clients: num(site?.attrs.clients) })}
      </p>
      {site ? (
        <p className={styles.help}>
          {t('site.split', { wired: num(site.attrs.wired), wireless: num(site.attrs.wireless) })}
        </p>
      ) : null}
      <ul className={styles.list}>
        {sorted.map((entity) => (
          <DeviceRow
            key={entity.id}
            entity={entity}
            locale={locale}
            available={available.data ?? []}
            actions={actions}
          />
        ))}
      </ul>
    </div>
  );
}

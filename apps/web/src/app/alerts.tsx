import type { AlertResponse } from '@rxf/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { okResponse, sendJson } from '../api.ts';
import { formatDateTime, hasMessage, t } from '../i18n.ts';
import { useRole } from '../session.ts';
import { errorText } from '../ui/errors.ts';
import { FormError } from '../ui/Field.tsx';
import ui from '../ui/ui.module.css';
import styles from './app.module.css';
import frames from './dashboard.module.css';
import { alertsQuery } from './queries.ts';

/** Rules of the core have no name of their own; the UI names them by origin. */
export function ruleLabel(rule: { name: string | null; origin: string }): string {
  if (rule.name !== null) return rule.name;
  const key = `alerts.rule.${rule.origin}`;
  return hasMessage(key) ? t(key) : rule.origin;
}

function alertText({ condition, value, unit, ruleName, ruleOrigin }: AlertResponse): string {
  if (condition.type === 'expiry' && value !== null) {
    return value < 0 ? t('alerts.expired') : t('alerts.expires', { days: value });
  }
  const label = ruleLabel({ name: ruleName, origin: ruleOrigin });
  return value === null ? label : `${label}: ${t('alerts.value', { value, unit: unit ?? '' }).trim()}`;
}

function AlertRow({ alert, canAct }: { alert: AlertResponse; canAct: boolean }) {
  const queryClient = useQueryClient();
  const acknowledge = useMutation({
    mutationFn: () => sendJson('POST', `/api/alerts/${alert.id}/acknowledge`, okResponse),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['alerts'] }),
  });
  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle}>
          {alert.targetName}
          <span className={styles.badge} data-severity={alert.severity}>
            {t(`alerts.severity.${alert.severity}`)}
          </span>
        </span>
        <span className={styles.rowMeta}>
          {[
            alertText(alert),
            alert.entityId === null ? null : alert.instanceName,
            t('alerts.since', { time: formatDateTime(alert.since) }),
            alert.acknowledgedAt === null
              ? null
              : t('alerts.acknowledgedBy', { name: alert.acknowledgedBy ?? t('alerts.someone') }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <FormError message={acknowledge.isError ? errorText(acknowledge.error) : null} />
      </div>
      {canAct && alert.acknowledgedAt === null ? (
        <button
          type="button"
          className={`${ui.btn} ${ui.outline} ${ui.small}`}
          aria-label={t('alerts.acknowledgeNamed', { name: alert.targetName })}
          disabled={acknowledge.isPending}
          onClick={() => acknowledge.mutate()}
        >
          {t('alerts.acknowledge')}
        </button>
      ) : null}
    </li>
  );
}

/** What needs attention right now, across all integrations. */
export function OpenAlerts({ labelledBy }: { labelledBy: string }) {
  const canAct = useRole() !== 'viewer';
  const active = useQuery(alertsQuery);
  const alerts = active.data?.alerts ?? [];
  return (
    <>
      <FormError message={active.isError ? errorText(active.error) : null} />
      {active.data && alerts.length === 0 ? <p className={ui.muted}>{t('alerts.none')}</p> : null}
      {alerts.length > 0 ? (
        <ul className={styles.list} aria-labelledby={labelledBy}>
          {alerts.map((alert) => (
            <AlertRow key={alert.id} alert={alert} canAct={canAct} />
          ))}
        </ul>
      ) : null}
    </>
  );
}

export function AlertsWidget() {
  return (
    <section className={frames.frame} aria-labelledby="alerts-title">
      <header className={frames.frameHead}>
        <h2 id="alerts-title" className={ui.cardTitle}>
          {t('alerts.title')}
        </h2>
        <Link to="/alerts" className={`${ui.btn} ${ui.ghost} ${ui.small}`}>
          {t('alerts.history')}
        </Link>
      </header>
      <OpenAlerts labelledBy="alerts-title" />
    </section>
  );
}

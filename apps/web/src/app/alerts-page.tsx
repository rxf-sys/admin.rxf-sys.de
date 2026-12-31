import { type AlertEventResponse, alertEventListResponse, queryKeys } from '@rxf/contracts';
import { useQuery } from '@tanstack/react-query';
import { getJson } from '../api.ts';
import { formatDateTime, t } from '../i18n.ts';
import { useIsAdmin } from '../session.ts';
import { errorText } from '../ui/errors.ts';
import { FormError } from '../ui/Field.tsx';
import ui from '../ui/ui.module.css';
import { OpenAlerts, ruleLabel } from './alerts.tsx';
import styles from './app.module.css';
import { healthNote } from './health.ts';
import { instancesQuery } from './queries.ts';

function EventRow({ event }: { event: AlertEventResponse }) {
  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle}>
          {event.targetName}
          <span className={styles.badge} data-severity={event.type === 'fired' ? event.severity : undefined}>
            {t(`alerts.event.${event.type}`)}
          </span>
        </span>
        <span className={styles.rowMeta}>
          {[
            formatDateTime(event.ts),
            ruleLabel({ name: event.ruleName, origin: event.ruleOrigin }),
            // An alert about the integration itself would name it twice.
            event.instanceName === event.targetName ? null : event.instanceName,
            event.userName,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
    </li>
  );
}

/** Channels that do not get their messages out: whoever relies on them has to learn it here. */
function FailingChannels() {
  const list = useQuery(instancesQuery);
  return list.data?.instances.map((instance) => {
    const note = instance.category === 'channel' && instance.status === 'active' ? healthNote(instance) : null;
    return note ? (
      <p key={instance.id} className={`${ui.callout} ${ui.warn}`}>
        {`${instance.name}: ${note}`}
      </p>
    ) : null;
  });
}

/** What is open, and what was; for every role. */
export function AlertsPage() {
  const isAdmin = useIsAdmin();
  const history = useQuery({
    queryKey: queryKeys.alertEvents,
    queryFn: () => getJson('/api/alerts/events', alertEventListResponse),
  });
  const events = history.data?.events ?? [];
  return (
    <>
      {isAdmin ? <FailingChannels /> : null}
      <section className={ui.card} aria-labelledby="open-title">
        <h2 id="open-title" className={ui.cardTitle}>
          {t('alerts.open')}
        </h2>
        <OpenAlerts labelledBy="open-title" />
      </section>
      <section className={ui.card} aria-labelledby="history-title">
        <h2 id="history-title" className={ui.cardTitle}>
          {t('alerts.history')}
        </h2>
        <FormError message={history.isError ? errorText(history.error) : null} />
        {history.data && events.length === 0 ? <p className={ui.muted}>{t('alerts.noHistory')}</p> : null}
        <ul className={styles.list} aria-labelledby="history-title" hidden={events.length === 0}>
          {events.map((event) => (
            <EventRow key={event.id} event={event} />
          ))}
        </ul>
      </section>
    </>
  );
}

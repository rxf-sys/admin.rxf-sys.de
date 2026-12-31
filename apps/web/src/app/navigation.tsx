import type { AlertResponse, InstanceResponse } from '@rxf/contracts';
import { Icon, type IconName, pluginIcon } from '@rxf/ui';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId } from 'react';
import { t } from '../i18n.ts';
import { useIsAdmin } from '../session.ts';
import ui from '../ui/ui.module.css';
import { healthNote } from './health.ts';
import { pageHref } from './page-link.tsx';
import { alertsQuery, hasPage, instancesQuery, problemsQuery } from './queries.ts';
import styles from './shell.module.css';

type Severity = AlertResponse['severity'];

/** What stands behind an entry that needs attention; `text` says it to those who do not see it. */
type Sign = { severity: Severity | null; text: string; number?: string };

export function useOpenAlerts(): number {
  return useQuery(alertsQuery).data?.alerts.length ?? 0;
}

function useAlertSign(): Sign | null {
  const alerts = useQuery(alertsQuery);
  if (alerts.isLoadingError) return { severity: null, text: t('nav.openUnknown'), number: '?' };
  const open = alerts.data?.alerts ?? [];
  if (open.length === 0) return null;
  return {
    severity: open.some(({ severity }) => severity === 'crit') ? 'crit' : 'warn',
    text: t('nav.open', { count: open.length }),
    number: String(open.length),
  };
}

/** The worst that is known about each integration: its open alerts, its objects, and whether it answers at all. */
function useSigns(instances: readonly InstanceResponse[]): { signs: Map<string, Severity>; unknown: boolean } {
  const alerts = useQuery(alertsQuery);
  const problems = useQuery(problemsQuery);
  const signs = new Map<string, Severity>();
  const mark = (instanceId: string, severity: Severity) => {
    if (signs.get(instanceId) !== 'crit') signs.set(instanceId, severity);
  };
  for (const { instanceId, severity } of alerts.data?.alerts ?? []) mark(instanceId, severity);
  for (const { instanceId, status } of problems.data?.entities ?? []) {
    mark(instanceId, status === 'crit' ? 'crit' : 'warn');
  }
  for (const instance of instances) {
    if (instance.status === 'active' && healthNote(instance)) mark(instance.id, 'warn');
  }
  return { signs, unknown: alerts.isLoadingError || problems.isLoadingError };
}

function Entry({ to, icon, sign, children }: { to: string; icon: IconName; sign?: Sign | null; children: ReactNode }) {
  return (
    <Link to={to} className={styles.entry}>
      <Icon name={icon} />
      <span className={styles.entryName}>{children}</span>{' '}
      {sign ? (
        <span className={styles.sign} data-severity={sign.severity}>
          {sign.severity ? <Icon name={sign.severity} small /> : null}
          {sign.number ? <span aria-hidden="true">{sign.number}</span> : null}
          <span className={ui.visuallyHidden}>{sign.text}</span>
        </span>
      ) : null}
    </Link>
  );
}

/** Everything the app holds: beside the page, or in the menu where the window has no room for it. */
export function Navigation() {
  const isAdmin = useIsAdmin();
  const alertSign = useAlertSign();
  const list = useQuery(instancesQuery);
  const instances = list.data?.instances.filter(hasPage) ?? [];
  const { signs, unknown } = useSigns(instances);
  const incomplete = unknown || list.isLoadingError;
  const groupTitle = useId();
  return (
    <nav aria-label={t('nav.main')} className={styles.nav}>
      <Entry to="/" icon="dashboard">
        {t('nav.overview')}
      </Entry>
      <Entry to="/alerts" icon="bell" sign={alertSign}>
        {t('alerts.title')}
      </Entry>
      {isAdmin ? (
        <Entry to="/audit" icon="log">
          {t('audit.title')}
        </Entry>
      ) : null}
      {instances.length > 0 || incomplete ? (
        <div className={styles.group}>
          <p id={groupTitle} className={styles.groupTitle}>
            {t('integrations.title')}
          </p>
          <ul aria-labelledby={groupTitle} className={styles.groupList}>
            {instances.map(({ id, icon, name }) => {
              const severity = signs.get(id);
              const sign = severity ? { severity, text: t(`alerts.severity.${severity}`) } : null;
              return (
                <li key={id}>
                  <Entry to={pageHref(id)} icon={pluginIcon(icon)} sign={sign}>
                    {name}
                  </Entry>
                </li>
              );
            })}
          </ul>
          {incomplete ? <p className={styles.groupNote}>{t('nav.stateUnknown')}</p> : null}
        </div>
      ) : null}
      <Entry to="/settings" icon="settings">
        {t('nav.settings')}
      </Entry>
    </nav>
  );
}

/** Within reach of the thumb, where the window has no room for the whole navigation. */
export function QuickBar({ menuOpen, onMenu }: { menuOpen: boolean; onMenu: () => void }) {
  const sign = useAlertSign();
  return (
    <nav aria-label={t('nav.quick')} className={styles.quick}>
      <Link to="/">
        <Icon name="dashboard" />
        {t('nav.overview')}
      </Link>
      <Link to="/alerts">
        <Icon name="bell" />
        {t('alerts.title')}{' '}
        {sign ? (
          <>
            <span className={styles.badge} data-severity={sign.severity} aria-hidden="true">
              {sign.number}
            </span>
            <span className={ui.visuallyHidden}>{sign.text}</span>
          </>
        ) : null}
      </Link>
      <button type="button" aria-haspopup="dialog" aria-expanded={menuOpen} onClick={onMenu}>
        <Icon name="menu" />
        {t('nav.menu')}
      </button>
    </nav>
  );
}

import { Link, Outlet } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useLogout } from '../auth/pages.tsx';
import { formatTime, t } from '../i18n.ts';
import { LiveProvider, useLive } from '../live.ts';
import { FormError } from '../ui/Field.tsx';
import { Logo } from '../ui/Logo.tsx';
import { Main } from '../ui/Main.tsx';
import { ReauthProvider } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';
import { ActionsProvider } from './actions.tsx';
import styles from './app.module.css';

/** Whether changes arrive by themselves; without a connection it says from when the values are. */
function LiveStatus() {
  const state = useLive();
  return (
    <span role="status" className={styles.live} data-live={state?.live}>
      {state?.live === true ? t('live.on') : null}
      {state?.live === false ? t('live.off', { time: formatTime(state.since) }) : null}
    </span>
  );
}

export function AppLayout({ name, username, isAdmin }: { name: string; username: string; isAdmin: boolean }) {
  const logout = useLogout();
  useEffect(() => {
    document.title = name;
    return () => {
      document.title = t('app.name');
    };
  }, [name]);
  return (
    <LiveProvider>
      <ReauthProvider>
        <ActionsProvider>
          <div className={styles.shell}>
            <header className={styles.top}>
              <span className={styles.brand}>
                <Logo size="small" />
                {name}
              </span>
              <nav aria-label={t('nav.main')} className={styles.nav}>
                <Link to="/" className={styles.navLink} activeOptions={{ exact: true }}>
                  {t('nav.overview')}
                </Link>
                {isAdmin ? (
                  <Link to="/settings/integrations" className={styles.navLink}>
                    {t('nav.integrations')}
                  </Link>
                ) : null}
                {isAdmin ? (
                  <Link to="/settings/accounts" className={styles.navLink}>
                    {t('nav.accounts')}
                  </Link>
                ) : null}
                {isAdmin ? (
                  <Link to="/settings/audit" className={styles.navLink}>
                    {t('nav.audit')}
                  </Link>
                ) : null}
                {isAdmin ? (
                  <Link to="/settings/instance" className={styles.navLink}>
                    {t('nav.instance')}
                  </Link>
                ) : null}
                <Link to="/settings/security" className={styles.navLink}>
                  {t('nav.settings')}
                </Link>
              </nav>
              <LiveStatus />
              <span className={styles.user} title={t('nav.signedInAs', { name: username })}>
                {username}
              </span>
              <button
                type="button"
                className={`${ui.btn} ${ui.ghost} ${ui.small}`}
                onClick={() => logout.mutate()}
                disabled={logout.isPending}
              >
                {t('nav.logout')}
              </button>
            </header>
            <Main className={styles.main}>
              <FormError message={logout.isError ? t('nav.logoutError') : null} />
              <Outlet />
            </Main>
          </div>
        </ActionsProvider>
      </ReauthProvider>
    </LiveProvider>
  );
}

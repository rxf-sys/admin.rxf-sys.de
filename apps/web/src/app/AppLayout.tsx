import { Link, Outlet } from '@tanstack/react-router';
import { useLogout } from '../auth/pages.tsx';
import { t } from '../i18n.ts';
import { LiveProvider } from '../live.ts';
import { ReauthProvider } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';
import { ActionsProvider } from './actions.tsx';
import styles from './app.module.css';

export function AppLayout({ username, isAdmin }: { username: string; isAdmin: boolean }) {
  const logout = useLogout();
  return (
    <LiveProvider>
      <ReauthProvider>
        <ActionsProvider>
          <div className={styles.shell}>
            <header className={styles.top}>
              <span className={styles.brand}>{t('app.name')}</span>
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
                <Link to="/settings/security" className={styles.navLink}>
                  {t('nav.settings')}
                </Link>
              </nav>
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
            <main id="main" className={styles.main} tabIndex={-1}>
              <Outlet />
            </main>
          </div>
        </ActionsProvider>
      </ReauthProvider>
    </LiveProvider>
  );
}

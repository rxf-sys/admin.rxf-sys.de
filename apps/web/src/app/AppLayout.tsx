import { Icon } from '@rxf/ui';
import { Outlet } from '@tanstack/react-router';
import { type MouseEvent, type ReactNode, type ToggleEvent, useEffect, useRef, useState } from 'react';
import { useLogout } from '../auth/pages.tsx';
import { formatTime, t } from '../i18n.ts';
import { LiveProvider, useLive } from '../live.ts';
import { useRole } from '../session.ts';
import { FormError } from '../ui/Field.tsx';
import { Logo } from '../ui/Logo.tsx';
import { Main } from '../ui/Main.tsx';
import { ReauthProvider } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';
import { ActionsProvider } from './actions.tsx';
import { Appearance } from './appearance.tsx';
import { Navigation, QuickBar, useOpenAlerts } from './navigation.tsx';
import styles from './shell.module.css';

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

/** Who is signed in. Opened, it holds what belongs to this browser alone, and the way out. */
function Account({ username, logout }: { username: string; logout: ReturnType<typeof useLogout> }) {
  const role = useRole();
  // In the menu it opens below the edge of the window.
  const onToggle = ({ currentTarget }: ToggleEvent<HTMLDetailsElement>) => {
    if (currentTarget.open) currentTarget.scrollIntoView({ block: 'nearest' });
  };
  return (
    <details className={styles.account} onToggle={onToggle}>
      <summary title={t('nav.signedInAs', { name: username })}>
        <span className={styles.user}>
          <span className={styles.userName}>{username}</span> {role ? t(`accounts.role.${role}`) : null}
        </span>
        <Icon name="chevron" small />
      </summary>
      <div className={styles.accountBody}>
        <Appearance />
        <button
          type="button"
          className={`${ui.btn} ${ui.outline} ${ui.small}`}
          onClick={() => logout.mutate()}
          disabled={logout.isPending}
        >
          {t('nav.logout')}
        </button>
      </div>
    </details>
  );
}

/** The navigation where the window has no room for it. Every choice closes it, and so does a click beside it. */
function Menu({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  const onClick = ({ target }: MouseEvent) => {
    // What lies beside it belongs to the dialog itself.
    const done = target === dialog.current || (target instanceof Element && target.closest('a, button'));
    // Closed, not just taken away: only this gives the focus back to the button that opened it.
    if (done) dialog.current?.close();
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: keys click the links and buttons inside, and Esc closes a dialog.
    <dialog ref={dialog} className={styles.menu} aria-label={t('nav.menu')} onClose={onClose} onClick={onClick}>
      <div className={styles.menuBody}>
        <button type="button" className={styles.menuClose} aria-label={t('nav.menuClose')}>
          <Icon name="close" />
        </button>
        {children}
      </div>
    </dialog>
  );
}

/** The button is always within reach, but this stands at the top of the page, which may have scrolled away. */
function LogoutError({ failed }: { failed: boolean }) {
  const message = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failed) message.current?.scrollIntoView({ block: 'nearest' });
  }, [failed]);
  if (!failed) return null;
  return (
    <div ref={message}>
      <FormError message={t('nav.logoutError')} />
    </div>
  );
}

/** The frame of every page: the navigation beside it, or on a narrow window a bar at the top and one at the bottom. */
export function AppLayout({ name, username }: { name: string; username: string }) {
  const logout = useLogout();
  const openAlerts = useOpenAlerts();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    document.title = openAlerts > 0 ? `(${openAlerts}) ${name}` : name;
    return () => {
      document.title = t('app.name');
    };
  }, [name, openAlerts]);
  const account = <Account username={username} logout={logout} />;
  return (
    <LiveProvider>
      <ReauthProvider>
        <ActionsProvider>
          <div className={styles.shell}>
            <header className={styles.side}>
              <span className={styles.brand}>
                <Logo size="small" />
                {name}
              </span>
              <Navigation />
              <LiveStatus />
              {account}
            </header>
            <Main className={styles.main}>
              <LogoutError failed={logout.isError} />
              <Outlet />
            </Main>
            <QuickBar menuOpen={menuOpen} onMenu={() => setMenuOpen(true)} />
          </div>
          {menuOpen ? (
            <Menu onClose={() => setMenuOpen(false)}>
              <Navigation />
              {account}
            </Menu>
          ) : null}
        </ActionsProvider>
      </ReauthProvider>
    </LiveProvider>
  );
}

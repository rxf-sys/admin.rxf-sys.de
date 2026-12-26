import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  type RouterHistory,
  useParams,
  useRouterState,
} from '@tanstack/react-router';
import { AppLayout } from './app/AppLayout.tsx';
import { AccountsPage } from './app/accounts.tsx';
import { AlertsPage } from './app/alert-rules.tsx';
import { AuditPage } from './app/audit.tsx';
import { DashboardPage } from './app/dashboard.tsx';
import { InstancePage } from './app/instance.tsx';
import { EditIntegrationPage, IntegrationsPage } from './app/integrations.tsx';
import { OnboardingPage } from './app/onboarding.tsx';
import { SecurityPage } from './app/pages.tsx';
import { PluginPage } from './app/plugin-page.tsx';
import { EnrolPage, LoginPage, SetupPage, VerifyPage } from './auth/pages.tsx';
import { t } from './i18n.ts';
import { stageOf, stagePaths, useSession } from './session.ts';
import ui from './ui/ui.module.css';

function Status({ text }: { text: string }) {
  return (
    <main id="main" className={`${ui.card} ${ui.standalone}`} tabIndex={-1}>
      <p role="status">{text}</p>
    </main>
  );
}

/**
 * Sends every visitor to the screen their session allows (ADR 0005): setup, sign-in, second factor,
 * enrolment or the app. The server still checks every request; this only picks the screen.
 */
function Root() {
  const session = useSession();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  if (session.isPending) return <Status text={t('app.loading')} />;
  // Only without a session to show: one failed refresh must not take away what is open, e.g. backup codes.
  if (session.isLoadingError) return <Status text={t('app.offline')} />;
  const stage = stageOf(session.data);
  if (stage !== 'app') {
    const target = stagePaths[stage];
    return pathname === target ? <Outlet /> : <Navigate to={target} replace />;
  }
  if (Object.values(stagePaths).includes(pathname)) return <Navigate to="/" replace />;
  return <Outlet />;
}

function useIsAdmin(): boolean {
  const session = useSession();
  return session.data?.authenticated === true && session.data.user.role === 'admin';
}

function Dashboard() {
  const session = useSession();
  return session.data?.authenticated ? <DashboardPage role={session.data.user.role} /> : null;
}

function Alerts() {
  return <AlertsPage isAdmin={useIsAdmin()} />;
}

/** Only admins configure plugins (ADR 0005); the server enforces it, the UI just does not offer it. */
function Onboarding() {
  return useIsAdmin() ? <OnboardingPage /> : <Navigate to="/" replace />;
}

function Integrations() {
  return useIsAdmin() ? <IntegrationsPage /> : <Navigate to="/" replace />;
}

function EditIntegration() {
  const { instanceId } = useParams({ strict: false });
  return useIsAdmin() && instanceId ? <EditIntegrationPage instanceId={instanceId} /> : <Navigate to="/" replace />;
}

/** Every role may read plugin pages, like the widgets; the API checks what it hands out. */
function Plugin() {
  const { instanceId } = useParams({ strict: false });
  return instanceId ? <PluginPage instanceId={instanceId} /> : null;
}

function Accounts() {
  const session = useSession();
  const isAdmin = useIsAdmin();
  if (!session.data?.authenticated || !isAdmin) return <Navigate to="/" replace />;
  return <AccountsPage ownId={session.data.user.id} />;
}

function Audit() {
  return useIsAdmin() ? <AuditPage /> : <Navigate to="/" replace />;
}

function Instance() {
  return useIsAdmin() ? <InstancePage /> : <Navigate to="/" replace />;
}

function SignedIn() {
  const session = useSession();
  const isAdmin = useIsAdmin();
  if (!session.data?.authenticated) return null;
  const { user, instance } = session.data;
  return <AppLayout name={instance.name} username={user.username} isAdmin={isAdmin} />;
}

const rootRoute = createRootRoute({ component: Root });
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app', component: SignedIn });

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/setup', component: SetupPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/login', component: LoginPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/login/verify', component: VerifyPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/enrol', component: EnrolPage }),
  appRoute.addChildren([
    createRoute({ getParentRoute: () => appRoute, path: '/', component: Dashboard }),
    createRoute({ getParentRoute: () => appRoute, path: '/p/$instanceId/$', component: Plugin }),
    createRoute({ getParentRoute: () => appRoute, path: '/onboarding', component: Onboarding }),
    createRoute({ getParentRoute: () => appRoute, path: '/alerts', component: Alerts }),
    createRoute({ getParentRoute: () => appRoute, path: '/settings/integrations', component: Integrations }),
    createRoute({
      getParentRoute: () => appRoute,
      path: '/settings/integrations/$instanceId',
      component: EditIntegration,
    }),
    createRoute({ getParentRoute: () => appRoute, path: '/settings/accounts', component: Accounts }),
    createRoute({ getParentRoute: () => appRoute, path: '/settings/audit', component: Audit }),
    createRoute({ getParentRoute: () => appRoute, path: '/settings/instance', component: Instance }),
    createRoute({ getParentRoute: () => appRoute, path: '/settings/security', component: SecurityPage }),
  ]),
]);

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    ...(history ? { history } : {}),
    defaultNotFoundComponent: () => <Navigate to="/" />,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
